'use strict';

// ── Renderer configuration ────────────────────────────────────────────────────
// Mirrors chikku_mobile/www/js/config.js so both apps share one UI contract.
// Backend URL / timeouts live in the main process (.env) — this file only holds
// values the renderer itself needs.

window.CHIKKU_CONFIG = {
  splashDurationMs: 3000,
  // Password required to exit the app (Exit button). Empty string disables the
  // gate and exits immediately.
  exitPassword: 'chikku',
  // Fallback weather location when geolocation is unavailable (Bengaluru).
  weather: {
    lat: 12.9716,
    lon: 77.5946,
    country: 'India',
  },
  debug: true,
  // Labels for the speech-language switch, keyed by ISO 639-1 code. A language
  // is shown in its own script — a visitor looking for Tamil scans for "தமிழ்",
  // not for "TA". The list of languages offered comes from the main process
  // (KIOSK_LANGUAGES in .env); anything missing here falls back to its code.
  // `native` is what a visitor scans for — they look for "தமிழ்", not "TA".
  // `name` is the English name, shown underneath so staff can read the list too.
  // `voiced: false` marks a language whose replies cannot be spoken aloud.
  languageLabels: {
    auto: { native: 'AUTO', name: 'Detect' },
    en:   { native: 'English', name: 'English' },
    hi:   { native: 'हिन्दी', name: 'Hindi' },
    ta:   { native: 'தமிழ்', name: 'Tamil' },
    bn:   { native: 'বাংলা', name: 'Bengali' },
    gu:   { native: 'ગુજરાતી', name: 'Gujarati' },
    ml:   { native: 'മലയാളം', name: 'Malayalam' },
    kn:   { native: 'ಕನ್ನಡ', name: 'Kannada' },
    te:   { native: 'తెలుగు', name: 'Telugu' },
    // Microsoft ships no Punjabi neural voice, so replies are shown but not read.
    pa:   { native: 'ਪੰਜਾਬੀ', name: 'Punjabi', voiced: false },
    vi:   { native: 'Tiếng Việt', name: 'Vietnamese' },
  },
  avatar: {
    transitionMs: 400,
    // 'canvas' = WebGL chroma-key compositing (GPU green-screen removal)
    // 'video'  = native <video> (only works if the video has a real alpha channel)
    renderMode: 'canvas',
    videoSources: {
      IDLE:      'assets/videos/idle-state-green.mp4',
      LISTENING: 'assets/videos/idle-state-green.mp4',
      THINKING:  'assets/videos/idle-state-green.mp4',
      SPEAKING:  'assets/videos/speaking-state-green.mp4',
    },
  },
};
