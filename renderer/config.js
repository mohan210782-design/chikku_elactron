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
