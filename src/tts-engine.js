'use strict';

const { execFile, spawn } = require('child_process');
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const logger = require('./logger');

const PLATFORM = process.platform; // 'darwin' | 'linux'
const ARCH     = process.arch;     // 'x64' | 'arm64' | 'arm'

// Piper binary + voice model live in tts/ next to package.json
const TTS_DIR     = path.join(__dirname, '..', 'tts');
const PIPER_BIN   = path.join(TTS_DIR, 'piper');
const PIPER_MODEL = path.join(TTS_DIR, 'en_US-lessac-high.onnx');

// Edge TTS — Microsoft neural voices (requires internet)
const EDGE_VOICE = process.env.TTS_VOICE || 'en-IN-NeerjaExpressiveNeural';
const EDGE_RATE  = process.env.TTS_RATE  || '-5%';

// Locate edge-tts binary using filesystem only (Electron has minimal PATH)
function findEdgeTts() {
  const candidates = [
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
  ];

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      logger.info(`findEdgeTts: found at ${c}`);
      return c;
    }
  }
  logger.warn('findEdgeTts: not found in any known location');
  return null;
}

class TTSEngine {
  constructor() {
    this._proc     = null;
    this._enabled  = true;
    this._edgeBin  = findEdgeTts();

    logger.info(`TTSEngine: platform=${PLATFORM} arch=${ARCH}`);
    logger.info(`TTSEngine: edge-tts binary = ${this._edgeBin || 'NOT FOUND — will use system TTS'}`);
    logger.info(`TTSEngine: voice = ${EDGE_VOICE}`);
    logger.info(`TTSEngine: rate  = ${EDGE_RATE}`);
  }

  get enabled()      { return this._enabled; }
  set enabled(value) { this._enabled = value; if (!value) this.stop(); }

  /** Stop any currently playing speech. */
  stop() {
    if (this._proc) {
      try { this._proc.kill('SIGTERM'); } catch { /* already dead */ }
      this._proc = null;
    }
  }

  /**
   * Speak text. Returns a Promise that resolves when speech finishes.
   * Automatically stops any previous speech.
   */
  async speak(text) {
    if (!this._enabled || !text?.trim()) return;
    this.stop();

    const clean = this._cleanText(text);
    logger.info(`TTS speaking: "${clean.slice(0, 60)}…"`);

    // Edge TTS (NeerjaNeural) — best quality, needs internet
    if (this._edgeBin) {
      return this._speakEdge(clean).catch((err) => {
        logger.warn(`Edge TTS failed (${err.message}), falling back to system TTS`);
        return this._speakSystem(clean);
      });
    }

    return this._speakSystem(clean);
  }

  // ── Edge TTS: Microsoft NeerjaNeural (South Indian lady) ──────────────────
  _speakEdge(text) {
    return new Promise((resolve, reject) => {
      const tmpMp3 = path.join(os.tmpdir(), `chikku_${Date.now()}.mp3`);

      const args = [
        '--voice', EDGE_VOICE,
        `--rate=${EDGE_RATE}`,      // joined so -5% isn't mistaken as a flag
        '--text',  text,
        '--write-media', tmpMp3,
      ];

      logger.info(`_speakEdge: ${this._edgeBin} --voice ${EDGE_VOICE}`);

      execFile(this._edgeBin, args, (err) => {
        if (err) { try { fs.unlinkSync(tmpMp3); } catch {} return reject(err); }

        // Play the mp3
        const player = PLATFORM === 'darwin' ? 'afplay' : 'mpg123';
        this._proc = execFile(player, [tmpMp3], (playErr) => {
          this._proc = null;
          try { fs.unlinkSync(tmpMp3); } catch {}
          if (playErr && !playErr.killed) logger.warn(`Player error: ${playErr.message}`);
          resolve();
        });
      });
    });
  }

  // ── System TTS fallback ────────────────────────────────────────────────────
  _speakSystem(text) {
    if (PLATFORM === 'darwin') return this._speakMac(text);
    return this._speakLinux(text);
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

  // ── macOS: built-in `say` command ─────────────────────────────────────────
  _speakMac(text) {
    return new Promise((resolve) => {
      // Pick the best available lady voice (newer neural voices first)
      const voice = this._bestMacVoice();
      logger.info(`TTS voice: ${voice}`);
      const args = ['-v', voice, '-r', '160', text];
      this._proc = execFile('say', args, (err) => {
        this._proc = null;
        if (err && !err.killed) logger.warn(`TTS say error: ${err.message}`);
        resolve();
      });
    });
  }

  // ── Linux / Raspberry Pi / Jetson ─────────────────────────────────────────
  _speakLinux(text) {
    if (fs.existsSync(PIPER_BIN) && fs.existsSync(PIPER_MODEL)) {
      return this._speakPiper(text);
    }
    logger.warn('Piper not found — falling back to espeak-ng');
    return this._speakEspeak(text);
  }

  /** Piper TTS → pipe raw PCM → aplay */
  _speakPiper(text) {
    return new Promise((resolve) => {
      const piper = spawn(PIPER_BIN, [
        '--model', PIPER_MODEL,
        '--output_raw',
      ], { stdio: ['pipe', 'pipe', 'inherit'] });

      const aplay = spawn('aplay', [
        '-r', '22050',
        '-f', 'S16_LE',
        '-t', 'raw',
        '-c', '1',
        '-',
      ], { stdio: ['pipe', 'inherit', 'inherit'] });

      piper.stdout.pipe(aplay.stdin);
      piper.stdin.write(text, 'utf8');
      piper.stdin.end();

      this._proc = piper;

      aplay.on('close', () => { this._proc = null; resolve(); });
      piper.on('error', (e) => { logger.error(`Piper error: ${e.message}`); resolve(); });
      aplay.on('error', (e) => { logger.error(`aplay error: ${e.message}`); resolve(); });
    });
  }

  /** Fallback: espeak-ng (robotic but always available on Pi) */
  _speakEspeak(text) {
    return new Promise((resolve) => {
      const args = ['-v', 'en-us+f3', '-s', '145', '-p', '55', '--', text];
      this._proc = execFile('espeak-ng', args, (err) => {
        this._proc = null;
        if (err && !err.killed) logger.warn(`espeak-ng error: ${err.message}`);
        resolve();
      });
    });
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
      .replace(/🌟|🙏|😊|👋|🧑‍🍳|📞|📍/g, '') // strip emojis that TTS reads weirdly
      .replace(/\n{2,}/g, '. ')              // paragraph → pause
      .replace(/\n/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
}

module.exports = TTSEngine;
