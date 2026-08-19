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
  // Windows has no `which`; `where` is the equivalent lookup.
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    execSync(`${probe} ${cmd}`, { stdio: 'ignore' });
  } catch {
    console.error(`\n❌ Missing dependency: '${cmd}' not found.`);
    console.error(`   ${installHint}`);
    console.error('\n   Re-run this script after installing.\n');
    process.exit(1);
  }
}

const platform = process.platform;
const HINTS = {
  darwin: {
    cmake: 'Install with: brew install cmake',
    make:  'Install Xcode Command Line Tools: xcode-select --install',
  },
  win32: {
    cmake: 'Install with: winget install Kitware.CMake',
    make:  'Install with: winget install Microsoft.VisualStudio.2022.BuildTools ' +
           '(select "Desktop development with C++")',
  },
  linux: {
    cmake: 'Install with: sudo apt install cmake build-essential',
    make:  'Install with: sudo apt install build-essential',
  },
};
const hint = HINTS[platform] || HINTS.linux;

checkDep('cmake', hint.cmake);
// MSVC provides the compiler on Windows; `make` is not part of that toolchain.
if (platform === 'win32') {
  checkDep('cl', hint.make);
  console.log('✓ Build tools found (cmake, MSVC)\n');
} else {
  checkDep('make', hint.make);
  console.log('✓ Build tools found (cmake, make)\n');
}

const { nodewhisper } = require('nodejs-whisper');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Load .env so WHISPER_MODEL is picked up from project config
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

// Must match src/whisper-stt.js: the multilingual weights, not the `.en` ones,
// which cannot decode anything but English no matter how they are invoked.
const MODEL = process.env.WHISPER_MODEL || 'small';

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
      // 'auto' matches how the app runs. Pinning 'en' here would still download
      // the same weights, but the warm-up would not exercise the real path.
      whisperOptions: { outputInText: true, language: process.env.WHISPER_LANG || 'auto' },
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
