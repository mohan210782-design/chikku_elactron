'use strict';

const fs      = require('fs');
const path    = require('path');
const os      = require('os');
const { execFile } = require('child_process');
const logger  = require('./logger');

const MODEL_NAME = process.env.WHISPER_MODEL || 'base.en';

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

// Restaurant vocabulary prompt — helps Whisper recognise domain terms correctly
const WHISPER_PROMPT =
  'Restaurant menu food order. Non-veg vegetarian vegan. ' +
  'Chicken mutton fish prawn seafood egg. ' +
  'Breakfast lunch dinner dessert drinks. ' +
  'Idly dosa vada sambar chutney biryani curry naan roti. ' +
  'Spicy mild price recommend starter main course.';

const WHISPER_DIR = path.join(
  __dirname, '..', 'node_modules', 'nodejs-whisper', 'cpp', 'whisper.cpp'
);
const WHISPER_BIN = path.join(WHISPER_DIR, 'main');

class WhisperSTT {
  constructor() {
    this.modelName = MODEL_NAME;
    this.ready = false;
    logger.info(`WhisperSTT: model=${this.modelName}`);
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
   * @param {Buffer} wavBuffer  16kHz mono PCM WAV bytes
   * @returns {Promise<string>} transcribed text
   */
  async transcribe(wavBuffer) {
    const tmpWav = path.join(os.tmpdir(), `chikku_${Date.now()}.wav`);
    const tmpTxt = `${tmpWav}.txt`;   // whisper writes output here with -otxt

    try {
      fs.writeFileSync(tmpWav, wavBuffer);

      await this._runWhisper(tmpWav);

      if (!fs.existsSync(tmpTxt)) return '';
      const text = fs.readFileSync(tmpTxt, 'utf-8').trim();
      logger.info(`Whisper transcribed: "${text}"`);
      return text;
    } finally {
      for (const f of [tmpWav, tmpTxt]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    }
  }

  _runWhisper(wavPath) {
    const modelFile = MODEL_FILES[this.modelName] || `ggml-${this.modelName}.bin`;
    const modelPath = path.join(WHISPER_DIR, 'models', modelFile);

    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-l', 'en',
      '--prompt', WHISPER_PROMPT,
      '-otxt',
      '--no-timestamps',
      '-ng',           // disable GPU — avoids Metal timeout on AMD Radeon
    ];

    logger.info(`Whisper: ${WHISPER_BIN} -m ${modelFile}`);

    return new Promise((resolve, reject) => {
      execFile(WHISPER_BIN, args, { cwd: WHISPER_DIR }, (err, stdout, stderr) => {
        if (err) {
          logger.error(`Whisper error: ${err.message}`);
          return reject(err);
        }
        resolve();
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
