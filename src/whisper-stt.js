'use strict';

const fs      = require('fs');
const path    = require('path');
const os      = require('os');
const { execFile } = require('child_process');
const logger  = require('./logger');

// Model default is multilingual on purpose. The `.en` variants are trained on an
// English-only subset and physically cannot decode another language — no flag or
// prompt recovers that, only a different model file. Sites that are certain they
// are English-only can set WHISPER_MODEL=small.en for a small accuracy win.
const MODEL_NAME = process.env.WHISPER_MODEL || 'small';

// Language passed to whisper.cpp. 'auto' detects per utterance, which is what a
// bilingual kiosk needs — pinning 'en' makes Tamil audio decode as English
// nonsense rather than failing visibly. Set a fixed code (e.g. 'ta') only for a
// deployment that is monolingual in that language.
const LANGUAGE = (process.env.WHISPER_LANG || 'auto').trim().toLowerCase();

// English-only weights with a non-English language request is the one
// combination that fails silently, so name it at startup instead.
const MODEL_IS_ENGLISH_ONLY = /\.en$/.test(MODEL_NAME);

// Map model name → ggml filename (same as nodejs-whisper's MODEL_OBJECT)
const MODEL_FILES = {
  'tiny':      'ggml-tiny.bin',
  'tiny.en':   'ggml-tiny.en.bin',
  'base':      'ggml-base.bin',
  'base.en':   'ggml-base.en.bin',
  'small':     'ggml-small.bin',
  'small.en':  'ggml-small.en.bin',
  'medium':    'ggml-medium.bin',
  'medium.en': 'ggml-medium.en.bin',
};

// Vocabulary hint for Whisper. This BIASES recognition toward the words it
// contains, so it must match the deployment: a restaurant word list running at a
// mall kiosk actively mis-transcribes ordinary questions into food terms.
//
// The default is domain-neutral (generic front-desk phrasing only). Set
// WHISPER_PROMPT in .env to the vocabulary of the site being deployed to —
// dishes for a hotel, department names for a mall, product lines for a company.
const DEFAULT_WHISPER_PROMPT =
  'Hello please thank you. Can you tell me where I can find. ' +
  'What are the timings, opening hours, location, directions, contact. ' +
  'Booking availability price information help.';

// Whisper takes one initial prompt, and it biases recognition toward the words in
// it. Two things about that are easy to get wrong, and both were measured here:
//
// 1. A LONG prompt gets echoed as the transcription. A ~540-character prompt made
//    a short utterance come back as the prompt itself, discarding what the visitor
//    actually said. Prompts must be short.
// 2. A prompt containing SENTENCES contributes those sentences. A prompt with the
//    phrase "உங்கள் அலுவலகம் எங்கே?" made an unrelated question transcribe as
//    exactly that. Prompts must be NOUNS, not phrasings.
//
// So the useful content is a short list of proper nouns. Those are also the words
// speech recognition most needs help with — ordinary words it already knows.
//
// WHISPER_PROMPT_NAMES is included for EVERY language, because brand and product
// names are said in their original form whatever language surrounds them: a Tamil
// speaker still says "S-Robot", not a Tamil translation of it. Keeping the names
// separate from the per-language vocabulary is what makes code-switched speech
// ("S-Robot பற்றி சொல்லுங்கள்") work — with the names present, that transcribes
// with "S-Robot" intact; without them it becomes "இஸ்ராப்பாட்".
const NAMES_PROMPT = (process.env.WHISPER_PROMPT_NAMES || '').trim();

// Per-language vocabulary, if a site wants any beyond the names. Optional, and
// worth leaving unset unless it demonstrably helps — see caveat 2 above.
const EXTRA_PROMPT_VARS = ['WHISPER_PROMPT_TA', 'WHISPER_PROMPT_HI', 'WHISPER_PROMPT_BN',
                           'WHISPER_PROMPT_GU', 'WHISPER_PROMPT_ML', 'WHISPER_PROMPT_KN',
                           'WHISPER_PROMPT_TE', 'WHISPER_PROMPT_PA'];

// Whisper truncates the prompt from the FRONT at ~224 tokens. Warn well before
// that: by the time it truncates, the echo problem has long since started.
const PROMPT_WARN_CHARS = 260;

function buildPrompt(lang) {
  const parts = [];

  // Names first and always — the one thing worth biasing in every language.
  if (NAMES_PROMPT) parts.push(NAMES_PROMPT);

  if (lang && lang !== 'auto') {
    if (lang === 'en') {
      const en = (process.env.WHISPER_PROMPT || '').trim();
      if (en) parts.push(en);
    } else {
      const own = (process.env[`WHISPER_PROMPT_${lang.toUpperCase()}`] || '').trim();
      if (own) parts.push(own);
    }
  } else {
    // 'auto' cannot choose: detection happens in the pass that consumes the
    // prompt. Every configured language contributes, which is another reason to
    // keep each list short — and a reason to prefer a chosen language.
    const en = (process.env.WHISPER_PROMPT || '').trim();
    if (en) parts.push(en);
    for (const name of EXTRA_PROMPT_VARS) {
      const v = (process.env[name] || '').trim();
      if (v) parts.push(v);
    }
  }

  // Nothing configured at all: the built-in default is domain-neutral phrasing,
  // which is only worth using when there is no name list to bias toward.
  const prompt = parts.length ? parts.join(' ') : DEFAULT_WHISPER_PROMPT;

  if (prompt.length > PROMPT_WARN_CHARS) {
    logger.warn(
      `Whisper prompt is ${prompt.length} chars for '${lang}'. Long prompts get ` +
      'echoed back as the transcription — trim WHISPER_PROMPT* to proper nouns.'
    );
  }
  return prompt;
}

// whisper.cpp reports what it picked as:
//   whisper_full_with_state: auto-detected language: ta (p = 0.98…)
const DETECTED_LANG_RE = /auto-detected language:\s*([a-z]{2,3})/i;
const DETECTED_PROB_RE = /auto-detected language:\s*[a-z]{2,3}\s*\(p\s*=\s*([0-9.]+)/i;

// Set SAVE_RECORDINGS to a directory to keep every captured clip. Mis-recognition
// is almost never reproducible from the transcript alone — the useful question is
// what the microphone actually picked up, which needs the audio. Off by default:
// a kiosk records the public, so retaining that has to be a deliberate choice.
const SAVE_RECORDINGS_DIR = (process.env.SAVE_RECORDINGS || '').trim();

// In a packaged build node_modules lives inside app.asar, where an executable
// cannot be spawned. electron-builder's asarUnpack mirrors it to
// app.asar.unpacked — rewrite the path so both dev and packaged runs work.
const WHISPER_DIR = path.join(
  __dirname, '..', 'node_modules', 'nodejs-whisper', 'cpp', 'whisper.cpp'
).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

// whisper.cpp renamed the CLI from `main` to `whisper-cli` and moved it under
// build/bin; CMake on Windows adds a Release/ level. Probe all known layouts.
const EXE = process.platform === 'win32' ? '.exe' : '';
const BIN_CANDIDATES = [
  ['whisper-cli'], ['main'],
  ['build', 'bin', 'whisper-cli'], ['build', 'bin', 'main'],
  ['build', 'bin', 'Release', 'whisper-cli'], ['build', 'bin', 'Release', 'main'],
];

function findWhisperBin() {
  for (const parts of BIN_CANDIDATES) {
    const p = path.join(WHISPER_DIR, ...parts.slice(0, -1), `${parts.at(-1)}${EXE}`);
    if (fs.existsSync(p)) return p;
  }
  // Nothing found — return the conventional path so the error names it.
  return path.join(WHISPER_DIR, `whisper-cli${EXE}`);
}

const WHISPER_BIN = findWhisperBin();

class WhisperSTT {
  constructor() {
    this.modelName = MODEL_NAME;
    this.ready = false;
    logger.info(`WhisperSTT: model=${this.modelName}`);
    logger.info(`WhisperSTT: language=${LANGUAGE}`);
    logger.info(`WhisperSTT: binary=${WHISPER_BIN}`);
    if (MODEL_IS_ENGLISH_ONLY && LANGUAGE !== 'en') {
      logger.error(
        `WhisperSTT: WHISPER_MODEL=${MODEL_NAME} is English-only but WHISPER_LANG=${LANGUAGE}. ` +
        'The .en weights cannot decode any other language — non-English speech will come back ' +
        'as English nonsense, not as an error. Use a multilingual model (small, medium) instead.'
      );
    }
    if (!fs.existsSync(WHISPER_BIN)) {
      logger.error(
        `WhisperSTT: binary missing at ${WHISPER_BIN} — run "npm install" on this ` +
        'machine so whisper.cpp compiles for the current platform.'
      );
    }
  }

  /**
   * Pre-download the model and verify the binary works.
   * Called once at startup so the first real transcription is fast.
   */
  async warmup() {
    const silencePath = path.join(os.tmpdir(), 'chikku_warmup.wav');
    if (!fs.existsSync(silencePath)) {
      fs.writeFileSync(silencePath, this._silentWav(16000, 1));
    }
    try {
      // Run whisper-cli on 1s silence to warm up the model (loads weights into RAM).
      // Silent audio produces no output — that's expected; we ignore any error.
      await this._runWhisper(silencePath);
    } catch {
      // Silent audio may produce no segments — that is fine
    }
    this.ready = true;
    logger.info('WhisperSTT: warmup complete');
  }

  /**
   * Transcribe a WAV Buffer by calling whisper-cli directly.
   * This allows passing --prompt for better domain-specific accuracy.
   *
   * The detected language is part of the result, not a detail: the backend needs
   * it to answer in the same language, and the TTS voice is chosen from it.
   *
   * @param {Buffer} wavBuffer  16kHz mono PCM WAV bytes
   * @param {string} [languageOverride] 'ta' / 'en' / 'auto'. The kiosk's language
   *   switch sends this per turn. Naming the language is strictly better than
   *   detecting it: detection can pick the wrong one — a Tamil utterance read as
   *   English comes back phonetically transliterated into Latin letters, which
   *   then fails every downstream stage — and it costs an extra pass.
   * @returns {Promise<{text: string, language: string}>}
   */
  async transcribe(wavBuffer, languageOverride) {
    const tmpWav = path.join(os.tmpdir(), `chikku_${Date.now()}.wav`);
    const tmpTxt = `${tmpWav}.txt`;   // whisper writes output here with -otxt

    try {
      fs.writeFileSync(tmpWav, wavBuffer);

      const { language } = await this._runWhisper(tmpWav, languageOverride);

      const text = fs.existsSync(tmpTxt) ? fs.readFileSync(tmpTxt, 'utf-8').trim() : '';
      logger.info(`Whisper transcribed [${language}]: "${text}"`);
      this._saveRecording(tmpWav, language, text);
      return { text, language };
    } finally {
      for (const f of [tmpWav, tmpTxt]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    }
  }

  /**
   * Keep a copy of a clip for diagnosis, with the transcript beside it.
   * Never throws — a failure to save must not fail the turn it came from.
   */
  _saveRecording(wavPath, language, text) {
    if (!SAVE_RECORDINGS_DIR) return;
    try {
      fs.mkdirSync(SAVE_RECORDINGS_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const base = path.join(SAVE_RECORDINGS_DIR, `${stamp}_${language}`);
      fs.copyFileSync(wavPath, `${base}.wav`);
      fs.writeFileSync(
        `${base}.txt`,
        `model: ${this.modelName}\nlanguage: ${language}\ntext: ${text}\n`,
        'utf-8',
      );
      logger.info(`Saved recording: ${base}.wav`);
    } catch (err) {
      logger.warn(`Could not save recording: ${err.message}`);
    }
  }

  _runWhisper(wavPath, languageOverride) {
    const modelFile = MODEL_FILES[this.modelName] || `ggml-${this.modelName}.bin`;
    const modelPath = path.join(WHISPER_DIR, 'models', modelFile);

    // Per-turn override wins over WHISPER_LANG; an .en model can only ever be 'en'
    // and asking it for anything else produces English nonsense, not an error.
    const requested = (languageOverride || LANGUAGE || 'auto').trim().toLowerCase();
    const lang = MODEL_IS_ENGLISH_ONLY ? 'en' : requested;
    const prompt = buildPrompt(lang);

    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-l', lang,
      '--prompt', prompt,
      '-otxt',
      '--no-timestamps',
      '-ng',           // disable GPU — avoids Metal timeout on AMD Radeon
    ];

    logger.info(`Whisper: ${WHISPER_BIN} -m ${modelFile} -l ${lang}`);

    return new Promise((resolve, reject) => {
      execFile(WHISPER_BIN, args, { cwd: WHISPER_DIR }, (err, stdout, stderr) => {
        if (err) {
          logger.error(`Whisper error: ${err.message}`);
          return reject(err);
        }
        // With a pinned language whisper.cpp prints no detection line, so the
        // requested language IS the answer. Under 'auto' it prints one; if that
        // line is missing (older build, silent clip) fall back to English rather
        // than reporting a language nothing was decoded in.
        const detected = lang === 'auto'
          ? (DETECTED_LANG_RE.exec(stderr || '')?.[1] || 'en').toLowerCase()
          : lang;
        if (lang === 'auto') {
          // Worth logging even when it looks right: a confident-but-wrong
          // detection and an unsure one need different fixes, and the number is
          // the only way to tell them apart after the fact.
          const p = DETECTED_PROB_RE.exec(stderr || '')?.[1];
          logger.info(`Whisper auto-detected: ${detected}${p ? ` (p=${p})` : ''}`);
        }
        resolve({ language: detected });
      });
    });
  }

  /** Create a minimal 16-bit mono WAV file of silence. */
  _silentWav(sampleRate, durationSeconds) {
    const numSamples = sampleRate * durationSeconds;
    const buf = Buffer.alloc(44 + numSamples * 2, 0);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + numSamples * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);           // PCM
    buf.writeUInt16LE(1, 22);           // mono
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(numSamples * 2, 40);
    return buf;
  }
}

module.exports = WhisperSTT;
