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
const EDGE_VOICE = process.env.TTS_VOICE || 'en-IN-NeerjaExpressiveNeural';
const EDGE_RATE  = process.env.TTS_RATE  || '-5%';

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
const DEFAULT_FILLERS = {
  TRANSCRIBING: ['Just a moment…', 'Give me a second…'],
  THINKING:     ['Let me look that up…', 'Checking that for you…'],
  SYNTHESIZING: ['One moment…', 'Right away…'],
};

/** Read a stage's phrases from .env (pipe-separated), else use the default. */
function fillerPhrases(stage) {
  const raw = process.env[`FILLER_${stage}`];
  if (!raw) return DEFAULT_FILLERS[stage];
  const parsed = raw.split('|').map((s) => s.trim()).filter(Boolean);
  return parsed.length ? parsed : DEFAULT_FILLERS[stage];
}

const FILLER_PHRASES = Object.fromEntries(
  Object.keys(DEFAULT_FILLERS).map((stage) => [stage, fillerPhrases(stage)])
);

class TTSEngine {
  constructor() {
    this._proc     = null;
    this._enabled  = true;
    this._volume   = 1;      // 0.0 – 1.0, kept for API compatibility
    this._edgeBin  = findEdgeTts();
    this._seq      = 0;      // temp-filename counter, avoids Date.now() collisions
    this._fillers  = null;   // { STAGE: [{mime,data}, …] } once warmed
    this._chain    = Promise.resolve();  // serialises queued synthesis
    this._gen      = 0;      // bumped by cancelAll() to drop queued jobs

    logger.info(`TTSEngine: platform=${PLATFORM} arch=${ARCH}`);
    logger.info(`TTSEngine: edge-tts binary = ${this._edgeBin || 'NOT FOUND — will use system TTS'}`);
    logger.info(`TTSEngine: voice = ${EDGE_VOICE}`);
    logger.info(`TTSEngine: rate  = ${EDGE_RATE}`);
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
   * @returns {Promise<{mime: string, data: string}|null>} base64 clip, or null
   */
  async synthesize(text) {
    if (!this._enabled || !text?.trim()) return null;
    this.stop();
    return this._synthClip(text);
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
  synthesizeQueued(text) {
    const gen = this._gen;
    const job = this._chain.then(() => {
      if (gen !== this._gen) return null;          // cancelAll() ran while queued
      if (!this._enabled || !text?.trim()) return null;
      return this._synthClip(text);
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
   * Warm the filler cache. Idempotent — repeated calls share one run.
   *
   * Deliberately driven by the renderer *after* the welcome message finishes:
   * synthesize() calls stop(), so warming concurrently with real speech would
   * have the two killing each other's child process.
   *
   * @returns {Promise<Object<string, Array<{mime:string,data:string}>>>}
   */
  warmFillers() {
    if (this._fillersPromise) return this._fillersPromise;

    this._fillersPromise = (async () => {
      const out = {};
      for (const [stage, phrases] of Object.entries(FILLER_PHRASES)) {
        out[stage] = [];
        for (const phrase of phrases) {
          try {
            const clip = await this._synthClip(phrase);
            if (clip) out[stage].push(clip);
          } catch (err) {
            // A missing filler is cosmetic — never let it break a real turn.
            logger.warn(`warmFillers: "${phrase}" failed — ${err.message}`);
          }
        }
      }
      this._fillers = out;
      const total = Object.values(out).reduce((n, arr) => n + arr.length, 0);
      logger.info(`TTSEngine: ${total} filler clips cached`);
      return out;
    })();

    return this._fillersPromise;
  }

  /** Cached filler clips, or null if warming has not finished. */
  get fillers() { return this._fillers; }

  /** Synthesise one clip. Shared by speech and filler warming. */
  async _synthClip(text) {
    const clean = this._cleanText(text);
    if (!clean) return null;
    logger.info(`TTS synthesising: "${clean.slice(0, 60)}…"`);

    let file = null;
    // Edge TTS (NeerjaNeural) — best quality, needs internet
    if (this._edgeBin) {
      try {
        file = await this._synthEdge(clean);
      } catch (err) {
        logger.warn(`Edge TTS failed (${err.message}), falling back to system TTS`);
      }
    }
    if (!file) {
      try {
        file = await this._synthSystem(clean);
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

  // ── Edge TTS: Microsoft NeerjaNeural (South Indian lady) ──────────────────
  async _synthEdge(text) {
    const out = this._tmpFile('.mp3');
    const args = [
      '--voice', EDGE_VOICE,
      `--rate=${EDGE_RATE}`,      // joined so -5% isn't mistaken as a flag
      '--text',  text,
      '--write-media', out,
    ];
    logger.info(`_synthEdge: ${this._edgeBin} --voice ${EDGE_VOICE}`);
    await this._run(this._edgeBin, args);
    return out;
  }

  // ── System TTS fallback ────────────────────────────────────────────────────
  _synthSystem(text) {
    if (IS_WIN)               return this._synthWindows(text);
    if (PLATFORM === 'darwin') return this._synthMac(text);
    return this._synthLinux(text);
  }

  // ── Windows: System.Speech via PowerShell ─────────────────────────────────
  async _synthWindows(text) {
    const out = this._tmpFile('.wav');
    // Base64 the text so quotes/newlines can't break out of the PS expression.
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const script = `
      Add-Type -AssemblyName System.Speech;
      $t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'));
      $s = New-Object System.Speech.Synthesis.SpeechSynthesizer;
      $f = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Gender -eq 'Female' } | Select-Object -First 1;
      if ($f) { $s.SelectVoice($f.VoiceInfo.Name) }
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
  _bestMacVoice() {
    const { execSync } = require('child_process');
    let available = '';
    try { available = execSync('say -v "?" 2>/dev/null').toString(); } catch { /* ignore */ }

    // Preference order: newest Apple neural female voices first
    const preferred = [
      'Flo (English (US))',     // warm, modern neural — best choice
      'Sandy (English (US))',   // clear, friendly neural
      'Shelley (English (US))', // bright, expressive neural
      'Karen',                  // Australian neural, very natural
      'Moira',                  // Irish neural, warm
      'Samantha',               // classic fallback
    ];

    for (const name of preferred) {
      if (available.includes(name)) return name;
    }
    return 'Samantha'; // universal fallback
  }

  // ── macOS: built-in `say`, rendered to a WAV instead of the speakers ──────
  async _synthMac(text) {
    const out = this._tmpFile('.wav');
    const voice = this._bestMacVoice();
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
  _synthLinux(text) {
    if (fs.existsSync(PIPER_BIN) && fs.existsSync(PIPER_MODEL)) {
      return this._synthPiper(text);
    }
    logger.warn('Piper not found — falling back to espeak-ng');
    return this._synthEspeak(text);
  }

  /** Piper TTS → WAV file */
  _synthPiper(text) {
    const out = this._tmpFile('.wav');
    return new Promise((resolve, reject) => {
      const piper = spawn(PIPER_BIN, [
        '--model', PIPER_MODEL,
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

  /** Fallback: espeak-ng (robotic but always available on Pi) */
  async _synthEspeak(text) {
    const out = this._tmpFile('.wav');
    await this._run('espeak-ng', [
      '-v', 'en-us+f3', '-s', '145', '-p', '55', '-w', out, '--', text,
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
