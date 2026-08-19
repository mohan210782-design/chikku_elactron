'use strict';

const { execFile, spawn } = require('child_process');
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const logger = require('./logger');

const PLATFORM = process.platform; // 'darwin' | 'linux' | 'win32'
const ARCH     = process.arch;     // 'x64' | 'arm64' | 'arm'
const IS_WIN   = PLATFORM === 'win32';
const EXE      = IS_WIN ? '.exe' : '';

// Piper binary + voice model live in tts/ next to package.json
const TTS_DIR     = path.join(__dirname, '..', 'tts');
const PIPER_BIN   = path.join(TTS_DIR, `piper${EXE}`);
const PIPER_MODEL = path.join(TTS_DIR, 'en_US-lessac-high.onnx');

// Edge TTS — Microsoft neural voices (requires internet)
//
// A voice speaks exactly one language: en-IN-Neerja reads Tamil text as
// mispronounced Latin phonemes rather than failing, so the voice has to be
// chosen per utterance from the language the answer is written in. Codes are
// ISO 639-1, matching what Whisper reports and what the backend returns.
const DEFAULT_VOICES = {
  en: 'en-IN-NeerjaExpressiveNeural',
  hi: 'hi-IN-SwaraNeural',
  ta: 'ta-IN-PallaviNeural',
  bn: 'bn-IN-TanishaaNeural',
  gu: 'gu-IN-DhwaniNeural',
  ml: 'ml-IN-SobhanaNeural',
  kn: 'kn-IN-SapnaNeural',
  te: 'te-IN-ShrutiNeural',
  vi: 'vi-VN-HoaiMyNeural',
  // Punjabi (pa) is deliberately absent: Microsoft ships no pa-* neural voice.
  // It stays a supported language — Whisper transcribes it and the backend
  // answers in it — so the reply is shown as text and read by the offline
  // fallback where one exists (espeak-ng on Linux). See SUPPORTED_LANGS.
};

// Languages the engine will accept, which is a wider set than the ones with a
// neural voice. Keeping these separate matters: collapsing an unvoiced language
// to English would hand Punjabi text to an English voice and mispronounce it,
// which is worse than saying nothing.
const SUPPORTED_LANGS = new Set([...Object.keys(DEFAULT_VOICES), 'pa']);

/** Per-language voice override: TTS_VOICE for English, TTS_VOICE_TA for Tamil, … */
function voiceFor(lang) {
  const code = normalizeLang(lang);
  const override = code === 'en'
    ? process.env.TTS_VOICE
    : process.env[`TTS_VOICE_${code.toUpperCase()}`];
  return (override && override.trim()) || DEFAULT_VOICES[code] || null;
}

/** Reduce 'ta-IN' / 'TA' to a language we support, else English. */
function normalizeLang(lang) {
  const base = String(lang || 'en').trim().toLowerCase().split(/[-_]/)[0];
  return SUPPORTED_LANGS.has(base) ? base : 'en';
}

const EDGE_RATE = process.env.TTS_RATE || '-5%';

/** Indic voices already read slowly; a further slow-down sounds laboured. */
function rateFor(lang) {
  const code = normalizeLang(lang);
  const override = code === 'en'
    ? process.env.TTS_RATE
    : process.env[`TTS_RATE_${code.toUpperCase()}`];
  return (override && override.trim()) || (code === 'en' ? EDGE_RATE : '+0%');
}

// Python versions to probe when looking for a pip --user install on Windows
const PY_VERSIONS = ['313', '312', '311', '310', '39'];

// Locate edge-tts binary using filesystem only (Electron has minimal PATH)
function findEdgeTts() {
  const candidates = [];

  if (IS_WIN) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const appData      = process.env.APPDATA      || path.join(os.homedir(), 'AppData', 'Roaming');

    // saigonbot venv — Windows venvs use Scripts\ rather than bin/
    candidates.push(path.join(__dirname, '..', '..', 'saigonbot', '.venv', 'Scripts', 'edge-tts.exe'));
    // Bundled venv shipped alongside the app
    candidates.push(path.join(__dirname, '..', 'python', 'Scripts', 'edge-tts.exe'));

    for (const v of PY_VERSIONS) {
      candidates.push(path.join(localAppData, 'Programs', 'Python', `Python${v}`, 'Scripts', 'edge-tts.exe'));
      candidates.push(path.join(appData, 'Python', `Python${v}`, 'Scripts', 'edge-tts.exe'));
    }
  } else {
    candidates.push(
      // saigonbot venv — most likely location
      path.join(__dirname, '..', '..', 'saigonbot', '.venv', 'bin', 'edge-tts'),
      // pip --user installs
      path.join(os.homedir(), '.local', 'bin', 'edge-tts'),
      path.join(os.homedir(), 'Library', 'Python', '3.11', 'bin', 'edge-tts'),
      path.join(os.homedir(), 'Library', 'Python', '3.12', 'bin', 'edge-tts'),
      path.join(os.homedir(), 'Library', 'Python', '3.10', 'bin', 'edge-tts'),
      // system-wide installs
      '/usr/local/bin/edge-tts',
      '/opt/homebrew/bin/edge-tts',
      '/usr/bin/edge-tts',
    );
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      logger.info(`findEdgeTts: found at ${c}`);
      return c;
    }
  }
  logger.warn('findEdgeTts: not found in any known location');
  return null;
}

const MIME_BY_EXT = {
  '.mp3':  'audio/mpeg',
  '.wav':  'audio/wav',
  '.aiff': 'audio/aiff',
};

// Short lines spoken to cover the silent stages of a turn (transcribe → query →
// synthesis). Synthesised once at startup and held in memory: generating one on
// demand would cost the same ~2s the filler exists to hide.
//
// Keep the defaults domain-neutral. The same build is deployed across verticals
// — hotel, corporate reception, mall — so nothing here may assume what is being
// asked about. Per-deployment wording goes in .env, not in this file.
//
// A filler spoken in the wrong language is worse than silence, so each language
// the kiosk answers in needs its own set. These stay generic ("one moment") —
// they say nothing about the venue, which is what makes them safe as defaults.
const DEFAULT_FILLERS = {
  en: {
    TRANSCRIBING: ['Just a moment…', 'Give me a second…'],
    THINKING:     ['Let me look that up…', 'Checking that for you…'],
    SYNTHESIZING: ['One moment…', 'Right away…'],
  },
  ta: {
    TRANSCRIBING: ['ஒரு நிமிடம்…', 'கொஞ்சம் பொறுங்கள்…'],
    THINKING:     ['பார்க்கிறேன்…', 'சரிபார்க்கிறேன்…'],
    SYNTHESIZING: ['ஒரு நொடி…', 'இப்போதே…'],
  },
};

const FILLER_STAGES = Object.keys(DEFAULT_FILLERS.en);

/**
 * A stage's phrases for one language, from .env if set.
 * English reads FILLER_THINKING; other languages read FILLER_TA_THINKING etc.
 * A language with no defaults and no .env entry gets no fillers at all rather
 * than English ones — silence is the lesser wrong.
 */
function fillerPhrases(lang, stage) {
  const code = normalizeLang(lang);
  const envName = code === 'en' ? `FILLER_${stage}` : `FILLER_${code.toUpperCase()}_${stage}`;
  const raw = process.env[envName];
  if (raw) {
    const parsed = raw.split('|').map((s) => s.trim()).filter(Boolean);
    if (parsed.length) return parsed;
  }
  return DEFAULT_FILLERS[code]?.[stage] || [];
}

class TTSEngine {
  constructor() {
    this._proc     = null;
    this._enabled  = true;
    this._volume   = 1;      // 0.0 – 1.0, kept for API compatibility
    this._edgeBin  = findEdgeTts();
    this._seq      = 0;      // temp-filename counter, avoids Date.now() collisions
    // Warmed filler clips, per language: { en: { STAGE: [{mime,data}, …] }, … }
    this._fillers  = {};
    this._fillersPromises = {};
    this._chain    = Promise.resolve();  // serialises queued synthesis
    this._gen      = 0;      // bumped by cancelAll() to drop queued jobs

    logger.info(`TTSEngine: platform=${PLATFORM} arch=${ARCH}`);
    logger.info(`TTSEngine: edge-tts binary = ${this._edgeBin || 'NOT FOUND — will use system TTS'}`);
    logger.info(`TTSEngine: voices = ${[...SUPPORTED_LANGS]
      .map((l) => `${l}:${voiceFor(l) || 'NONE (system TTS only)'}`).join(', ')}`);
  }

  get enabled()      { return this._enabled; }
  set enabled(value) { this._enabled = value; if (!value) this.stop(); }

  get volume()      { return this._volume; }
  set volume(value) {
    const v = Number(value);
    this._volume = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  }

  /** Stop any in-flight synthesis. Playback itself is stopped by the renderer. */
  stop() {
    if (this._proc) {
      try { this._proc.kill('SIGTERM'); } catch { /* already dead */ }
      this._proc = null;
    }
  }

  /**
   * Synthesise speech to an audio clip and return it as bytes.
   *
   * Playback deliberately happens in the renderer (HTML5 Audio) rather than by
   * spawning a player here: afplay/mpg123/aplay do not all exist on every
   * platform, and Chromium gives us a working volume control for free.
   *
   * @param {string} text
   * @param {string} [lang]  language of `text` — picks the voice
   * @returns {Promise<{mime: string, data: string}|null>} base64 clip, or null
   */
  async synthesize(text, lang) {
    if (!this._enabled || !text?.trim()) return null;
    this.stop();
    return this._synthClip(text, lang);
  }

  /**
   * Synthesise without cancelling what is already running.
   *
   * Streaming speaks a reply sentence by sentence, so sentence 2 must be
   * rendering while sentence 1 still plays. synthesize() cannot do that — it
   * calls stop(), which would kill the previous sentence's child process
   * mid-write. Jobs here run strictly in call order, which is also the order
   * the renderer plays them in.
   *
   * @returns {Promise<{mime,data}|null>} null if cancelled while queued
   */
  synthesizeQueued(text, lang) {
    const gen = this._gen;
    const job = this._chain.then(() => {
      if (gen !== this._gen) return null;          // cancelAll() ran while queued
      if (!this._enabled || !text?.trim()) return null;
      return this._synthClip(text, lang);
    });
    // Keep the chain alive regardless of this job's outcome.
    this._chain = job.then(() => {}, () => {});
    return job;
  }

  /** Drop every queued job and kill the running one (barge-in, new chat). */
  cancelAll() {
    this._gen += 1;
    this.stop();
  }

  /**
   * Warm the filler cache for one language. Idempotent per language — repeated
   * calls for the same one share a single run.
   *
   * Deliberately driven by the renderer *after* the welcome message finishes:
   * synthesize() calls stop(), so warming concurrently with real speech would
   * have the two killing each other's child process. For the same reason a
   * second language is warmed lazily, on the first turn that needs it, rather
   * than doubling the startup synthesis every kiosk pays for.
   *
   * @param {string} [lang]
   * @returns {Promise<Object<string, Array<{mime:string,data:string}>>>}
   */
  warmFillers(lang) {
    const code = normalizeLang(lang);
    if (this._fillersPromises[code]) return this._fillersPromises[code];

    this._fillersPromises[code] = (async () => {
      const out = {};
      for (const stage of FILLER_STAGES) {
        out[stage] = [];
        for (const phrase of fillerPhrases(code, stage)) {
          try {
            const clip = await this._synthClip(phrase, code);
            if (clip) out[stage].push(clip);
          } catch (err) {
            // A missing filler is cosmetic — never let it break a real turn.
            logger.warn(`warmFillers[${code}]: "${phrase}" failed — ${err.message}`);
          }
        }
      }
      this._fillers[code] = out;
      const total = Object.values(out).reduce((n, arr) => n + arr.length, 0);
      logger.info(`TTSEngine: ${total} filler clips cached for ${code}`);
      return out;
    })();

    return this._fillersPromises[code];
  }

  /** Cached filler clips for a language, or null if warming has not finished. */
  fillersFor(lang) { return this._fillers[normalizeLang(lang)] || null; }

  /** Synthesise one clip. Shared by speech and filler warming. */
  async _synthClip(text, lang) {
    const clean = this._cleanText(text);
    if (!clean) return null;
    const code = normalizeLang(lang);
    logger.info(`TTS synthesising [${code}]: "${clean.slice(0, 60)}…"`);

    let file = null;
    // Edge TTS neural voices — best quality, needs internet. Skipped entirely for
    // a language with no voice (Punjabi), rather than sent to the wrong one.
    if (this._edgeBin && voiceFor(code)) {
      try {
        file = await this._synthEdge(clean, code);
      } catch (err) {
        logger.warn(`Edge TTS failed (${err.message}), falling back to system TTS`);
      }
    } else if (!voiceFor(code)) {
      logger.warn(`No neural voice exists for '${code}' — using system TTS`);
    }
    if (!file) {
      try {
        file = await this._synthSystem(clean, code);
      } catch (err) {
        logger.error(`System TTS failed: ${err.message}`);
        return null;
      }
    }
    if (!file || !fs.existsSync(file)) return null;

    try {
      const data = fs.readFileSync(file).toString('base64');
      const mime = MIME_BY_EXT[path.extname(file).toLowerCase()] || 'audio/wav';
      return { mime, data };
    } finally {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }

  /** Allocate a unique temp path for one utterance. */
  _tmpFile(ext) {
    this._seq += 1;
    return path.join(os.tmpdir(), `chikku_tts_${process.pid}_${this._seq}${ext}`);
  }

  /** Run a child process, tracking it so stop() can kill it. */
  _run(bin, args, opts = {}) {
    return new Promise((resolve, reject) => {
      this._proc = execFile(bin, args, opts, (err) => {
        this._proc = null;
        if (err && !err.killed) return reject(err);
        resolve();
      });
    });
  }

  // ── Edge TTS: Microsoft neural voice for the answer's language ─────────────
  async _synthEdge(text, lang) {
    const out = this._tmpFile('.mp3');
    const voice = voiceFor(lang);
    const args = [
      '--voice', voice,
      `--rate=${rateFor(lang)}`,  // joined so -5% isn't mistaken as a flag
      '--text',  text,
      '--write-media', out,
    ];
    logger.info(`_synthEdge: ${this._edgeBin} --voice ${voice}`);
    await this._run(this._edgeBin, args);
    return out;
  }

  // ── System TTS fallback ────────────────────────────────────────────────────
  _synthSystem(text, lang) {
    if (IS_WIN)                return this._synthWindows(text, lang);
    if (PLATFORM === 'darwin') return this._synthMac(text, lang);
    return this._synthLinux(text, lang);
  }

  // ── Windows: System.Speech via PowerShell ─────────────────────────────────
  //
  // Matches the voice on culture first (a Tamil answer needs a ta-* voice) and
  // only falls back to any female voice for English. A non-English answer with
  // no matching voice installed throws instead, for the same reason as macOS.
  async _synthWindows(text, lang) {
    const out = this._tmpFile('.wav');
    const code = normalizeLang(lang);
    // Base64 the text so quotes/newlines can't break out of the PS expression.
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const pickVoice = code === 'en'
      ? "$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Gender -eq 'Female' } | Select-Object -First 1;"
      : `$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq '${code}' } | Select-Object -First 1;
         if (-not $v) { throw 'no installed Windows voice for ${code}' };`;
    const script = `
      Add-Type -AssemblyName System.Speech;
      $t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'));
      $s = New-Object System.Speech.Synthesis.SpeechSynthesizer;
      ${pickVoice}
      if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }
      $s.Rate = -1;
      $s.SetOutputToWaveFile('${out.replace(/'/g, "''")}');
      $s.Speak($t);
      $s.Dispose();
    `.replace(/\s+/g, ' ').trim();

    await this._run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ]);
    return out;
  }

  // ── macOS: pick best available lady voice ─────────────────────────────────
  // Indic voices are not part of a stock macOS install and have to be added in
  // System Settings › Accessibility › Spoken Content. If the requested language
  // has none, `say` is skipped entirely rather than reading Tamil text with an
  // English voice — mispronounced speech is harder to sit through than silence,
  // and this path is only reached when edge-tts is already unavailable.
  MAC_VOICES_BY_LANG = {
    en: [
      'Flo (English (US))',     // warm, modern neural — best choice
      'Sandy (English (US))',   // clear, friendly neural
      'Shelley (English (US))', // bright, expressive neural
      'Karen',                  // Australian neural, very natural
      'Moira',                  // Irish neural, warm
      'Samantha',               // classic fallback
    ],
    hi: ['Lekha'],
    ta: ['Vani', 'Geeta'],
    bn: ['Piya'],
    gu: ['Kalpana'],
    ml: ['Veena'],
    kn: ['Soumya'],
    te: ['Geeta'],
    pa: ['Gurdeep'],
    vi: ['Linh'],
  };

  _bestMacVoice(lang) {
    const code = normalizeLang(lang);
    const { execSync } = require('child_process');
    let available = '';
    try { available = execSync('say -v "?" 2>/dev/null').toString(); } catch { /* ignore */ }

    for (const name of this.MAC_VOICES_BY_LANG[code] || []) {
      if (available.includes(name)) return name;
    }
    if (code === 'en') return 'Samantha'; // always installed
    return null;                          // caller must not guess
  }

  // ── macOS: built-in `say`, rendered to a WAV instead of the speakers ──────
  async _synthMac(text, lang) {
    const out = this._tmpFile('.wav');
    const voice = this._bestMacVoice(lang);
    if (!voice) {
      throw new Error(
        `no macOS voice installed for '${normalizeLang(lang)}' — add one in ` +
        'System Settings › Accessibility › Spoken Content › System Voice › Manage Voices'
      );
    }
    logger.info(`TTS voice: ${voice}`);
    await this._run('say', [
      '-v', voice,
      '-r', '160',
      '--data-format=LEI16@22050',
      '-o', out,
      '--', text,
    ]);
    return out;
  }

  // ── Linux / Raspberry Pi / Jetson ─────────────────────────────────────────
  //
  // One Piper model speaks one language. The English model ships in tts/; other
  // languages point at their own .onnx via PIPER_MODEL_TA and friends. Without
  // one, espeak-ng covers the language — robotic, but intelligible and offline.
  _piperModelFor(lang) {
    const code = normalizeLang(lang);
    if (code === 'en') return PIPER_MODEL;
    const override = process.env[`PIPER_MODEL_${code.toUpperCase()}`];
    if (!override) return null;
    return path.isAbsolute(override) ? override : path.join(TTS_DIR, override);
  }

  _synthLinux(text, lang) {
    const model = this._piperModelFor(lang);
    if (fs.existsSync(PIPER_BIN) && model && fs.existsSync(model)) {
      return this._synthPiper(text, model);
    }
    logger.warn(`Piper model unavailable for '${normalizeLang(lang)}' — falling back to espeak-ng`);
    return this._synthEspeak(text, lang);
  }

  /** Piper TTS → WAV file */
  _synthPiper(text, model) {
    const out = this._tmpFile('.wav');
    return new Promise((resolve, reject) => {
      const piper = spawn(PIPER_BIN, [
        '--model', model,
        '--output_file', out,
      ], { stdio: ['pipe', 'ignore', 'inherit'] });

      this._proc = piper;
      piper.stdin.write(text, 'utf8');
      piper.stdin.end();

      piper.on('close', (code) => {
        this._proc = null;
        if (code === 0) resolve(out);
        else reject(new Error(`piper exited ${code}`));
      });
      piper.on('error', (e) => { this._proc = null; reject(e); });
    });
  }

  // espeak-ng voice names per language. Unlike `say`, espeak-ng ships every one
  // of these in its base data, so this always resolves.
  ESPEAK_VOICES = {
    en: 'en-us', hi: 'hi', ta: 'ta', bn: 'bn', gu: 'gu',
    ml: 'ml', kn: 'kn', te: 'te', pa: 'pa', vi: 'vi',
  };

  /** Fallback: espeak-ng (robotic but always available on Pi) */
  async _synthEspeak(text, lang) {
    const out = this._tmpFile('.wav');
    const code = normalizeLang(lang);
    // '+f3' selects a female variant. It applies to any base voice, so the
    // fallback keeps the same apparent speaker across languages.
    const voice = `${this.ESPEAK_VOICES[code] || 'en-us'}+f3`;
    await this._run('espeak-ng', [
      '-v', voice, '-s', '145', '-p', '55', '-w', out, '--', text,
    ]);
    return out;
  }

  /** Strip markdown and normalise text for speech. */
  _cleanText(text) {
    return text
      .replace(/\*\*(.+?)\*\*/g, '$1')     // **bold**
      .replace(/\*(.+?)\*/g, '$1')           // *italic*
      .replace(/`(.+?)`/g, '$1')             // `code`
      .replace(/^#{1,6}\s+/gm, '')           // ## headings
      .replace(/^[-*]\s+/gm, '')             // - bullets
      .replace(/^\d+\.\s+/gm, '')            // 1. numbered
      .replace(/\[(.+?)\]\(.+?\)/g, '$1')   // [link](url)
      // Strip emoji and pictographs wholesale — a hardcoded list missed things
      // like 🤖, which the backend uses freely and TTS reads aloud.
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
      .replace(/\n{2,}/g, '. ')              // paragraph → pause
      .replace(/\n/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
}

module.exports = TTSEngine;
