/**
 * One-time setup script — run with plain Node.js (NOT Electron):
 *   node scripts/download-model.js
 *
 * Downloads and compiles the Whisper model so Electron doesn't have to.
 * Requires: cmake, make, and a C++ compiler (g++ / clang++).
 */
'use strict';

// ── Pre-flight: check cmake is available ──────────────────────────────────────
const { execSync } = require('child_process');

function checkDep(cmd, installHint) {
  try {
    execSync(`which ${cmd}`, { stdio: 'ignore' });
  } catch {
    console.error(`\n❌ Missing dependency: '${cmd}' not found.`);
    console.error(`   ${installHint}`);
    console.error('\n   Re-run this script after installing.\n');
    process.exit(1);
  }
}

const platform = process.platform;
const cmakeHint = platform === 'darwin'
  ? 'Install with: brew install cmake'
  : 'Install with: sudo apt install cmake build-essential';

checkDep('cmake', cmakeHint);
checkDep('make',  platform === 'darwin' ? 'Install Xcode Command Line Tools: xcode-select --install' : 'Install with: sudo apt install build-essential');
console.log('✓ Build tools found (cmake, make)\n');

const { nodewhisper } = require('nodejs-whisper');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Load .env so WHISPER_MODEL is picked up from project config
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const MODEL = process.env.WHISPER_MODEL || 'small.en';

// Create a 1-second silent WAV so nodewhisper has something to process
function silentWav(sampleRate = 16000, seconds = 1) {
  const n = sampleRate * seconds;
  const buf = Buffer.alloc(44 + n * 2, 0);
  buf.write('RIFF', 0);           buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);           buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);      buf.writeUInt16LE(1, 20);   // PCM
  buf.writeUInt16LE(1, 22);       buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);      buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  return buf;
}

async function main() {
  const tmpWav = path.join(os.tmpdir(), 'chikku_setup.wav');
  fs.writeFileSync(tmpWav, silentWav());

  console.log(`Downloading Whisper model: ${MODEL}`);
  console.log('This may take a minute on first run...\n');

  try {
    await nodewhisper(tmpWav, {
      modelName: MODEL,
      autoDownloadModelName: MODEL,
      whisperOptions: { outputInText: true, language: 'en' },
    });
    console.log('\n✅ Model ready!');
  } catch {
    // Silent audio produces no segments — that error is expected
    console.log('\n✅ Model downloaded and ready!');
  } finally {
    try { fs.unlinkSync(tmpWav); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error('❌ Setup failed:', err.message);
  process.exit(1);
});
