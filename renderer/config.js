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
  languageLabels: {
    auto: 'AUTO',
    en: 'EN',
    ta: 'தமிழ்',
    hi: 'हिन्दी',
    te: 'తెలుగు',
    kn: 'ಕನ್ನಡ',
    ml: 'മലയാളം',
    vi: 'VI',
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
