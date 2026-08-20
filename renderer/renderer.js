'use strict';

// Kiosk renderer — UI mirrors chikku_mobile/www (same markup, CSS and avatar
// engine). Speech, TTS and API work still go through the Electron main process.

// AVATAR_STATES / AvatarManager come from avatar-manager.js, which shares this
// global scope (both are classic scripts) — do not redeclare them here.
const CONFIG = window.CHIKKU_CONFIG || {};

// ─── State ────────────────────────────────────────────────────────────────────

const state = {
  conversationId: null,
  messageCount: 0,
  isRecording: false,
  isProcessing: false,
  isSpeaking: false,
  isError: false,
  whisperReady: false,
  offlineMode: false,
  // Language of the current turn: what Whisper detected, or what the backend
  // resolved for a typed query. Drives the API request and the TTS voice, and
  // persists between turns so fillers and the mic stay on the last language used.
  language: 'en',
  // What the on-screen switch is set to: a language code pins the speech
  // recogniser to it, 'auto' lets Whisper detect. Pinning is not just a hint —
  // detection can pick the wrong language, and a Tamil utterance decoded as
  // English comes back transliterated into Latin letters, which then fails every
  // stage after it. Naming the language removes that failure and the extra pass.
  languageMode: 'auto',
  // audio capture
  audioContext: null,
  mediaStream: null,
  scriptProcessor: null,
  pcmChunks: [],
  // TTS
  ttsEnabled: true,
};

const runtime = {
  volume: 80,
  volumeCollapseTimer: 0,
  weatherPollTimer: 0,
  healthPollTimer: 0,
  clockTimer: 0,
  suppressIdleOverlay: false,
  ttsAudio: null,          // currently playing HTMLAudioElement, if any
  ttsFinish: null,         // resolver for the in-flight playClip promise
  // Filler speech played over the silent stages of a turn
  fillerClips: {},         // { lang: { STAGE: [clip, …] } } once warmed by main
  fillerWarming: {},       // languages whose warm request is in flight
  fillerAudio: null,       // filler HTMLAudioElement, kept apart from ttsAudio
  fillerTimer: 0,          // grace-delay timer before a filler is allowed to speak
  fillerLastIdx: {},       // last phrase index played per lang+stage, avoids repeats
  fillerIdleTimer: 0,      // hysteresis before the avatar drops back to THINKING
};

const avatar = { manager: null };

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const pages = {
  splash:  document.getElementById('page-splash'),
  loading: document.getElementById('page-loading'),
  voice:   document.getElementById('page-voice'),
};

const ui = {
  btnLanguage:      document.getElementById('btn-language'),
  languageLabel:    document.getElementById('language-label'),
  languageDropdown: document.getElementById('language-dropdown'),
  loadingStatus: document.getElementById('loading-status'),
  loadingError:  document.getElementById('loading-error'),
  dingAudio:     document.getElementById('wakeword-ding'),
  // Avatar layer
  avatarRenderSpace: document.getElementById('kiosk-avatar-layer'),
  avatarOverlay:     document.getElementById('avatar-overlay'),
  avatarStatus:      document.getElementById('avatar-status'),
  // Kiosk layers
  glowRing:     document.getElementById('kiosk-glow-ring'),
  chatLayer:    document.getElementById('kiosk-chat-layer'),
  idleOverlay:  document.getElementById('kiosk-idle-overlay'),
  actionRow:    document.getElementById('action-row'),
  bargeIn:      document.getElementById('kiosk-barge-in'),
  errorOverlay: document.getElementById('kiosk-error-overlay'),
  errorRetry:   document.getElementById('error-overlay-retry'),
  // Status bar
  clock:          document.getElementById('clock'),
  networkIcon:    document.getElementById('status-network-icon'),
  connectionDot:  document.getElementById('status-connection-dot'),
  connectionText: document.getElementById('status-connection-text'),
  volumeIcon:     document.getElementById('status-volume-icon'),
  volumeDropdown: document.getElementById('volume-slider-dropdown'),
  volumeSlider:   document.getElementById('volume-slider-input'),
  // Weather
  weatherTemp: document.getElementById('weather-temp'),
  weatherDesc: document.getElementById('weather-desc'),
  weatherLoc:  document.getElementById('weather-loc'),
  weatherIcon: document.querySelector('.weather-icon'),
  // Text input panel
  textPanel:       document.getElementById('kiosk-text-input'),
  textPanelField:  document.getElementById('kiosk-text-input-field'),
  textPanelClear:  document.getElementById('btn-text-clear'),
  textPanelCancel: document.getElementById('btn-text-cancel'),
  textPanelSend:   document.getElementById('btn-text-send'),
  textPanelCount:  document.getElementById('text-input-char-count'),
  // Exit dialog
  exitDialog:        document.getElementById('kiosk-exit-dialog'),
  exitPasswordInput: document.getElementById('exit-password-input'),
  exitPasswordError: document.getElementById('exit-password-error'),
  btnExitCancel:     document.getElementById('btn-exit-cancel'),
  btnExitConfirm:    document.getElementById('btn-exit-confirm'),
  // Chat / controls
  chatDisplay: document.getElementById('chat-display'),
  statusLabel: document.getElementById('status-label'),
  liveQuery:   document.getElementById('live-query'),
  btnMic:      document.getElementById('btn-mic'),
  btnNewChat:  document.getElementById('btn-new-chat'),
  btnExit:     document.getElementById('btn-exit'),
  btnTapSpeak: document.getElementById('btn-tap-speak'),
  btnKeyboard: document.getElementById('btn-keyboard-toggle'),
  btnBargeIn:  document.getElementById('btn-barge-in'),
};

// Filled from .env via the main process at startup (see loadBranding). The
// fallbacks name no vertical — this build ships to hotels, offices and malls.
let WELCOME_TEXT = "Hello! I'm Chikku, your virtual assistant. How can I help you today?";
let BACKEND_NAME = 'the assistant server';
// Language WELCOME_TEXT is written in — a site that sets a Tamil WELCOME_TEXT
// must set WELCOME_LANGUAGE=ta too, or the greeting is read by the English voice.
let WELCOME_LANGUAGE = 'en';
// Languages the switch cycles through, from .env via the main process.
let LANGUAGE_MODES = ['en', 'hi', 'ta', 'bn', 'gu', 'ml', 'kn', 'te', 'pa', 'auto'];
// 'auto' | 'landscape' | 'portrait' — from DISPLAY_ORIENTATION in .env.
let ORIENTATION_MODE = 'auto';

async function loadBranding() {
  try {
    const b = await window.chikku.branding();
    if (b?.welcomeText) WELCOME_TEXT = b.welcomeText;
    if (b?.backendName) BACKEND_NAME = b.backendName;
    if (b?.welcomeLanguage) WELCOME_LANGUAGE = b.welcomeLanguage;
    if (b?.languages?.length) LANGUAGE_MODES = b.languages;
    if (b?.orientation) ORIENTATION_MODE = b.orientation;
  } catch { /* keep the neutral defaults */ }
  state.language = WELCOME_LANGUAGE;
  initLanguageSwitch();
  // Must run before the voice page is shown and before initAvatarSurface(),
  // which measures its container — the grid has to be in its final shape first.
  initOrientation();
}

// ─── Display orientation ──────────────────────────────────────────────────────
// The UI ships two layouts. Landscape puts the avatar beside the chat; portrait
// runs the avatar full-bleed with the chat floating over its lower half.
//
// 'auto' is resolved to a concrete value HERE rather than left to
// `@media (orientation: portrait)` in CSS, for two reasons: every portrait rule
// would otherwise need a second selector, and a forced layout that contradicts
// the window shape — the case that makes testing on a landscape dev machine
// possible — cannot be expressed as a media query at all.

/** Resolve the configured mode against the real window shape. */
function resolveOrientation() {
  if (ORIENTATION_MODE === 'portrait' || ORIENTATION_MODE === 'landscape') {
    return ORIENTATION_MODE;
  }
  // Square counts as landscape: the side-by-side layout degrades more gracefully
  // at 1:1 than the overlay one, which assumes real vertical room.
  return window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';
}

/** Write the resolved orientation to <html>, which is what all the CSS keys off. */
function applyOrientation() {
  const resolved = resolveOrientation();
  if (document.documentElement.dataset.orientation === resolved) return false;
  document.documentElement.dataset.orientation = resolved;
  log('info', `Orientation: ${resolved} (DISPLAY_ORIENTATION=${ORIENTATION_MODE})`);
  return true;
}

function initOrientation() {
  applyOrientation();

  // Only 'auto' can change at runtime; a forced layout must survive a resize.
  if (ORIENTATION_MODE !== 'auto') return;

  let debounce = 0;
  window.addEventListener('resize', () => {
    clearTimeout(debounce);
    // A drag-resize fires continuously and each flip relays the whole grid, so
    // settle first. A real display rotation fires once and 150ms is invisible.
    debounce = setTimeout(applyOrientation, 150);
  });
}

// ─── Speech-language switch ───────────────────────────────────────────────────
// The pill shows the current language; tapping opens a picker listing every
// language the kiosk is configured for. A picker rather than a cycle button
// because a visitor must reach their own language in one tap — cycling past
// eight others to find Punjabi is not something anyone will do.
//
// The choice survives a restart: a kiosk deployed where most visitors speak
// Tamil should not revert to detection every morning.

const LANGUAGE_MODE_KEY = 'chikku_language_mode';

function languageInfo(mode) {
  const entry = (CONFIG.languageLabels || {})[mode];
  if (!entry) return { native: mode.toUpperCase(), name: mode, voiced: true };
  return { voiced: true, ...entry };
}

function initLanguageSwitch() {
  // One language configured means there is nothing to choose between.
  if (LANGUAGE_MODES.length < 2) {
    ui.btnLanguage?.classList.add('hidden');
    setLanguageMode(LANGUAGE_MODES[0] || 'auto', { persist: false });
    return;
  }

  buildLanguageOptions();

  let stored = null;
  try { stored = localStorage.getItem(LANGUAGE_MODE_KEY); } catch { /* ignore */ }
  // A stored mode that is no longer offered must not strand the kiosk on it.
  const initial = LANGUAGE_MODES.includes(stored) ? stored : LANGUAGE_MODES[0];
  setLanguageMode(initial, { persist: false });
}

/** Render one button per configured language. Built once, at startup. */
function buildLanguageOptions() {
  if (!ui.languageDropdown) return;
  ui.languageDropdown.innerHTML = '';

  for (const mode of LANGUAGE_MODES) {
    const info = languageInfo(mode);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lang-option' + (info.voiced ? '' : ' mute-warn');
    btn.dataset.mode = mode;
    btn.setAttribute('role', 'option');
    btn.innerHTML =
      `<span class="lang-native"></span><span class="lang-sub"></span>`;
    btn.querySelector('.lang-native').textContent = info.native;
    btn.querySelector('.lang-sub').textContent = info.name;
    if (!info.voiced) {
      btn.title = `${info.name}: replies are shown as text — no voice is available`;
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setLanguageMode(mode);
      closeLanguageDropdown();
    });
    ui.languageDropdown.appendChild(btn);
  }

  // Logged so a deployment can be checked from the log alone — a misspelt code in
  // KIOSK_LANGUAGES otherwise shows up only as a button nobody can read.
  log('info', `Language picker: ${LANGUAGE_MODES.map((m) => {
    const i = languageInfo(m);
    return `${m}=${i.native}${i.voiced ? '' : '(text only)'}`;
  }).join(', ')}`);
}

function setLanguageMode(mode, { persist = true } = {}) {
  state.languageMode = mode;
  const info = languageInfo(mode);

  if (ui.languageLabel) ui.languageLabel.textContent = info.native;
  ui.btnLanguage?.classList.toggle('pinned', mode !== 'auto');
  if (ui.btnLanguage) {
    ui.btnLanguage.title = mode === 'auto'
      ? 'Speech language: detected automatically — tap to pick one'
      : `Speech language: ${info.name} — tap to change`;
  }

  // Mark the chosen option so the picker shows state when reopened.
  ui.languageDropdown?.querySelectorAll('.lang-option').forEach((el) => {
    el.classList.toggle('active', el.dataset.mode === mode);
  });

  // A chosen language is also the language to speak in until a turn says
  // otherwise, so fillers and the voice follow the switch immediately.
  if (mode !== 'auto') {
    state.language = mode;
    void loadFillers(mode);
  }

  if (persist) {
    try { localStorage.setItem(LANGUAGE_MODE_KEY, mode); } catch { /* ignore */ }
  }
  log('info', `Language mode: ${mode}`);
}

function openLanguageDropdown() {
  collapseVolumeDropdown();          // never two panels open at once
  ui.languageDropdown?.classList.add('visible');
}

function closeLanguageDropdown() {
  ui.languageDropdown?.classList.remove('visible');
}

ui.btnLanguage?.addEventListener('click', (e) => {
  e.stopPropagation();
  // Switching mid-turn would leave the reply half in one voice and half in
  // another, so the tap is ignored while a turn is running.
  if (state.isProcessing || state.isRecording) return;
  if (ui.languageDropdown?.classList.contains('visible')) closeLanguageDropdown();
  else openLanguageDropdown();
});

// Tapping anywhere else dismisses the picker — a kiosk has no Escape key.
document.addEventListener('click', (e) => {
  if (!ui.languageDropdown?.classList.contains('visible')) return;
  if (ui.btnLanguage?.contains(e.target) || ui.languageDropdown.contains(e.target)) return;
  closeLanguageDropdown();
});

// ─── Page navigation ──────────────────────────────────────────────────────────

function showPage(name) {
  Object.entries(pages).forEach(([k, el]) => {
    if (!el) return;
    if (k === name) {
      el.style.display = 'flex';
      requestAnimationFrame(() => el.classList.add('active'));
    } else {
      el.classList.remove('active');
      setTimeout(() => { if (!el.classList.contains('active')) el.style.display = 'none'; }, 400);
    }
  });
}

// ─── Logging helper ───────────────────────────────────────────────────────────

function log(level, msg) {
  window.chikku.log(level, msg);
  console[level]?.(msg);
}

// ─── Avatar + kiosk overlays ──────────────────────────────────────────────────

function initAvatarSurface() {
  if (!ui.avatarRenderSpace || !window.AvatarManager) return;
  try {
    avatar.manager = new window.AvatarManager({
      ...(CONFIG.avatar || {}),
      overlayElement: ui.avatarOverlay,
      statusElement: ui.avatarStatus,
    });
    avatar.manager.init(ui.avatarRenderSpace);
  } catch (err) {
    console.warn('[AVATAR] init skipped:', err.message);
  }
}

/** Map app flags → avatar state, then push that state into every overlay. */
function syncAvatarState() {
  let appState;
  if (state.isError) {
    appState = AVATAR_STATES.ERROR;
  } else if (state.isSpeaking) {
    appState = AVATAR_STATES.SPEAKING;
  } else if (state.isRecording) {
    appState = AVATAR_STATES.LISTENING;
  } else if (state.isProcessing) {
    appState = AVATAR_STATES.THINKING;
  } else {
    // During brief transitions all flags are false for one tick; showing IDLE
    // there makes the hint bubble flash.
    appState = runtime.suppressIdleOverlay ? AVATAR_STATES.THINKING : AVATAR_STATES.IDLE;
  }

  avatar.manager?.setState(appState);
  syncKioskComponents(appState);
}

function syncKioskComponents(appState) {
  ui.glowRing?.setAttribute('data-state', appState);
  ui.bargeIn?.classList.toggle('visible', appState === AVATAR_STATES.SPEAKING);
  ui.idleOverlay?.classList.toggle('visible', appState === AVATAR_STATES.IDLE);
  ui.actionRow?.classList.toggle(
    'hidden-active',
    appState === AVATAR_STATES.THINKING || appState === AVATAR_STATES.SPEAKING,
  );
  ui.errorOverlay?.classList.toggle('visible', appState === AVATAR_STATES.ERROR);
}

// ─── Connection status pill ───────────────────────────────────────────────────

function updateConnectionStatus(online) {
  state.offlineMode = !online;

  if (ui.connectionDot) {
    ui.connectionDot.classList.toggle('disconnected', !online);
    ui.connectionDot.classList.toggle('connecting', false);
    ui.connectionDot.title = online ? 'Connected' : 'Disconnected';
  }
  if (ui.networkIcon) {
    ui.networkIcon.classList.toggle('online', online);
    ui.networkIcon.classList.toggle('offline', !online);
  }
  if (ui.connectionText) {
    ui.connectionText.textContent = online ? 'Connected' : 'Offline';
    ui.connectionText.classList.toggle('offline-mode', !online);
  }

  // Server unreachable → ERROR avatar + overlay (unless mid-interaction).
  const shouldError = !online && !state.isRecording && !state.isProcessing && !state.isSpeaking;
  if (state.isError !== shouldError) {
    state.isError = shouldError;
    syncAvatarState();
  }
}

const HEALTH_POLL_MS = 30_000;

function startHealthPoll() {
  if (runtime.healthPollTimer) clearInterval(runtime.healthPollTimer);
  runtime.healthPollTimer = setInterval(async () => {
    const res = await window.chikku.api.healthCheck();
    updateConnectionStatus(!!res.healthy);
  }, HEALTH_POLL_MS);
}

// ─── Clock ────────────────────────────────────────────────────────────────────

function startClock() {
  const tick = () => {
    if (!ui.clock) return;
    const now = new Date();
    ui.clock.textContent =
      `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  };
  tick();
  runtime.clockTimer = setInterval(tick, 15_000);
}

// ─── Weather (open-meteo, no API key) ─────────────────────────────────────────

const WEATHER_POLL_MS = 30 * 60 * 1000;

const WMO_DESCRIPTIONS = {
  0: 'Clear Sky', 1: 'Mainly Clear', 2: 'Partly Cloudy', 3: 'Overcast',
  45: 'Foggy', 48: 'Rime Fog', 51: 'Light Drizzle', 53: 'Drizzle', 55: 'Heavy Drizzle',
  61: 'Light Rain', 63: 'Rain', 65: 'Heavy Rain', 71: 'Light Snow', 73: 'Snow',
  75: 'Heavy Snow', 80: 'Rain Showers', 81: 'Rain Showers', 82: 'Heavy Showers',
  95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm',
};

async function fetchWeather() {
  try {
    const lat = CONFIG.weather?.lat ?? 12.9716;
    const lon = CONFIG.weather?.lon ?? 77.5946;

    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
      + '&current=temperature_2m,relative_humidity_2m,weather_code&timezone=auto&forecast_days=0';
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const current = data.current;
    if (!current) throw new Error('No current weather data');

    const temp = Math.round(current.temperature_2m);
    const code = current.weather_code;
    const city = data.timezone ? data.timezone.replace(/_/g, ' ').split('/').pop() : '';

    if (ui.weatherTemp) ui.weatherTemp.textContent = `${temp}°C`;
    if (ui.weatherDesc) ui.weatherDesc.textContent = WMO_DESCRIPTIONS[code] || 'Unknown';
    if (ui.weatherLoc) {
      const parts = [];
      if (city) parts.push(city);
      if (CONFIG.weather?.country) parts.push(CONFIG.weather.country);
      ui.weatherLoc.textContent = parts.join(', ');
    }
    updateWeatherIcon(code);
  } catch (err) {
    console.warn('[WEATHER] Fetch failed:', err.message);
  }
}

function updateWeatherIcon(code) {
  if (!ui.weatherIcon) return;
  const sunEl = ui.weatherIcon.querySelector('circle');
  const cloudEl = ui.weatherIcon.querySelector('path');

  const hour = new Date().getHours();
  const isNight = hour < 6 || hour >= 19;
  const isCloudy = code === 2 || code === 3;
  const isRain = (code >= 51 && code <= 67) || (code >= 80 && code <= 82);
  const isStorm = code >= 95;

  if (sunEl) {
    if (isNight)                          sunEl.setAttribute('fill', '#C4C9D9');
    else if (isCloudy || isRain || isStorm) sunEl.setAttribute('fill', '#B0B8C8');
    else                                  sunEl.setAttribute('fill', '#FFC94D');
  }
  if (cloudEl) {
    if (isRain)       cloudEl.setAttribute('fill', '#8899AA');
    else if (isStorm) cloudEl.setAttribute('fill', '#667788');
    else              cloudEl.setAttribute('fill', '#EAF2FA');
  }
}

function startWeather() {
  void fetchWeather();
  runtime.weatherPollTimer = setInterval(() => void fetchWeather(), WEATHER_POLL_MS);
}

// ─── Splash → Loading ─────────────────────────────────────────────────────────

async function runLoading() {
  showPage('loading');
  setLoadingStatus('Connecting to API…');

  await loadBranding();   // greeting + server label come from .env

  const healthRes = await window.chikku.api.healthCheck();
  updateConnectionStatus(!!healthRes.healthy);
  if (!healthRes.healthy) {
    showLoadingError(`API is not available.\nMake sure ${BACKEND_NAME} is running.`);
    return;
  }

  setLoadingStatus('Restoring session…');
  const sessionRes = await window.chikku.session.get();
  let conversationId = sessionRes.session?.conversation_id || null;

  if (!conversationId) {
    setLoadingStatus('Creating new session…');
    const convRes = await window.chikku.api.newConversation();
    if (!convRes.success || !convRes.conversationId) {
      showLoadingError('Failed to create a session.\nCheck API connection.');
      return;
    }
    conversationId = convRes.conversationId;
    await window.chikku.session.save(conversationId, 0);
  }

  state.conversationId = conversationId;
  state.messageCount = sessionRes.session?.message_count || 0;

  setLoadingStatus('Loading speech model…');
  if (!state.whisperReady) {
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 30_000); // give up waiting after 30s
      window.chikku.on('whisper:ready', () => { clearTimeout(timeout); resolve(); });
      window.chikku.on('whisper:error', () => { clearTimeout(timeout); resolve(); });
    });
  }

  setLoadingStatus('Ready!');
  await delay(400);

  showPage('voice');
  initAvatarSurface();
  syncAvatarState();
  startHealthPoll();

  setStatus('idle', 'Tap the mic to speak');

  await delay(600); // let the page render before speaking

  // Same rule as a normal reply: the greeting bubble appears with the voice.
  let greeted = false;
  const showGreeting = () => { if (!greeted) { greeted = true; appendBotMessage(WELCOME_TEXT); } };
  // WELCOME_TEXT comes from .env and no visitor has spoken yet, so the greeting
  // is pinned to the app's own language rather than the last one used.
  await speak(WELCOME_TEXT, showGreeting, WELCOME_LANGUAGE);
  showGreeting();   // TTS muted or unavailable — still show the greeting

  // Warm filler clips only now: synthesis is single-slot in main, so warming
  // earlier would fight the welcome message for the TTS child process.
  loadFillers(WELCOME_LANGUAGE);
}

function setLoadingStatus(msg) {
  ui.loadingStatus.textContent = msg;
  log('info', `Loading: ${msg}`);
}

function showLoadingError(msg) {
  ui.loadingError.textContent = msg;
  ui.loadingError.classList.remove('hidden');
  ui.loadingStatus.classList.add('hidden');
  log('error', `Loading error: ${msg}`);
}

// ─── Audio recording ──────────────────────────────────────────────────────────

async function startRecording() {
  if (state.isRecording || state.isProcessing) return;

  try {
    state.pcmChunks = [];

    stopSpeaking(); // stop TTS if Chikku is still talking
    state.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    // Use native sample rate — we resample to 16 kHz on stop
    state.audioContext = new AudioContext();
    const source = state.audioContext.createMediaStreamSource(state.mediaStream);
    state.scriptProcessor = state.audioContext.createScriptProcessor(4096, 1, 1);

    state.scriptProcessor.onaudioprocess = (e) => {
      if (state.isRecording) {
        state.pcmChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      }
    };

    source.connect(state.scriptProcessor);
    state.scriptProcessor.connect(state.audioContext.destination);

    state.isRecording = true;
    syncAvatarState();
    playDing();
    setStatus('recording', '⏺ Listening… tap again to send');
    setMicActive(true);
    log('info', `Recording started — native sample rate: ${state.audioContext.sampleRate}Hz`);
  } catch (err) {
    log('error', `Mic access error: ${err.message}`);
    setStatus('', `⚠ Microphone error: ${err.message}`);
  }
}

async function stopRecording() {
  if (!state.isRecording) return;

  state.isRecording = false;
  runtime.suppressIdleOverlay = true;
  setMicActive(false);
  syncAvatarState();

  const nativeSampleRate = state.audioContext?.sampleRate || 44100;

  // Tear down audio pipeline
  state.scriptProcessor?.disconnect();
  state.mediaStream?.getTracks().forEach((t) => t.stop());
  await state.audioContext?.close().catch(() => {});

  const chunks = state.pcmChunks;
  state.pcmChunks = [];

  if (chunks.length === 0) {
    runtime.suppressIdleOverlay = false;
    syncAvatarState();
    setStatus('', 'No audio captured — try again');
    return;
  }

  // Concatenate Float32 chunks
  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const combined = new Float32Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.length; }

  // Resample to 16 kHz if needed (Whisper requires 16 kHz)
  const TARGET_RATE = 16000;
  const resampled = nativeSampleRate === TARGET_RATE
    ? combined
    : resample(combined, nativeSampleRate, TARGET_RATE);

  log('info', `Audio: ${nativeSampleRate}Hz → ${TARGET_RATE}Hz, ${resampled.length} samples`);

  const wavBuffer = encodeWAV(resampled, TARGET_RATE);
  await transcribeAndSend(new Uint8Array(wavBuffer));
}

/**
 * Linear interpolation resampler.
 * Works well for downsampling 44100/48000 → 16000.
 */
function resample(input, fromRate, toRate) {
  const ratio = fromRate / toRate;
  const outputLength = Math.round(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? 0;
    output[i] = a + frac * (b - a);
  }
  return output;
}

// ─── WAV encoder (16-bit PCM, mono) ──────────────────────────────────────────

function encodeWAV(samples, sampleRate) {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);

  const str = (offset, s) => { for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i)); };

  str(0, 'RIFF');
  v.setUint32(4,  36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1,  true);           // PCM
  v.setUint16(22, 1,  true);           // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2,  true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return buf;
}

// ─── STT → API pipeline ───────────────────────────────────────────────────────

async function transcribeAndSend(wavUint8) {
  state.isProcessing = true;
  runtime.suppressIdleOverlay = false;
  syncAvatarState();
  setMicDisabled(true);
  setStatus('thinking', '🔍 Transcribing speech…');

  startFiller('TRANSCRIBING');
  const sttRes = await window.chikku.stt.transcribe(wavUint8, state.languageMode);
  stopFiller();

  if (!sttRes.success || !sttRes.text) {
    setStatus('', sttRes.error || 'Could not understand speech — try again');
    state.isProcessing = false;
    syncAvatarState();
    setMicDisabled(false);
    return;
  }

  // Whisper detected the language of this utterance; the rest of the turn — the
  // backend request, the reply, the voice — has to follow it.
  if (sttRes.language) state.language = sttRes.language;

  showLiveQuery(sttRes.text);
  await handleQuery(sttRes.text, { alreadyProcessing: true, language: sttRes.language });
}

/**
 * Send a query (spoken or typed) and render the answer.
 *
 * Prefers POST /chat/stream so speech can begin on the first finished sentence
 * instead of after the whole reply plus its synthesis. Falls back to the
 * blocking /chat/text path if streaming fails before delivering anything.
 */
async function handleQuery(query, { alreadyProcessing = false, language = null } = {}) {
  if (!alreadyProcessing) {
    state.isProcessing = true;
    syncAvatarState();
    setMicDisabled(true);
  }

  appendUserMessage(query);
  setStatus('thinking', '⏳ Getting response…');
  const thinkingEl = appendThinking();

  // null for a typed query: the backend infers the language from the script and
  // reports it back, which is more reliable than guessing here.
  const streamed = STREAMING_ENABLED
    ? await runStreamingTurn(query, thinkingEl, language)
    : false;
  if (!streamed) await runBlockingTurn(query, thinkingEl, language);

  // Warm this language's fillers now the turn is over — synthesis in main is
  // single-slot, so doing it mid-turn would fight the answer for the process.
  void loadFillers(state.language);

  state.isProcessing = false;
  state.isSpeaking = false;
  runtime.suppressIdleOverlay = false;
  setMicDisabled(false);
  // Must re-sync: the turn cleared isSpeaking while isProcessing was still set,
  // so the avatar was left on THINKING — which keeps the action row hidden and
  // the mic button off screen.
  syncAvatarState();
  setStatus('idle', 'Tap the mic to speak');
}

/** Original non-streaming turn. Kept as the fallback path. */
async function runBlockingTurn(query, thinkingEl, language = null) {
  startFiller('THINKING', language || state.language);
  const apiRes = await window.chikku.api.sendMessage(query, state.conversationId, language);
  stopFiller();

  hideLiveQuery();

  // The bubble is rendered when the voice starts, not when the reply arrives —
  // text, audio and the speaking avatar then all land on the same frame. The
  // typing dots stay up until that moment so the wait doesn't look like a stall.
  let reply = null;
  let renderReply;
  if (!apiRes.success || !apiRes.result) {
    reply = '⚠ Sorry, I couldn\'t reach the server. Please try again.';
    renderReply = () => appendBotMessage(reply, null, { isError: true });
    updateConnectionStatus(false);
    setStatus('', 'API error — try again');
  } else {
    const { response, items } = apiRes.result;
    reply = response;
    // The backend is the authority on what language it answered in — it may have
    // resolved one for a typed query, or fallen back if translation failed.
    if (apiRes.result.language) state.language = apiRes.result.language;
    renderReply = () => appendBotMessage(response, items);
    updateConnectionStatus(true);
    state.messageCount++;
    await window.chikku.session.update(state.messageCount);
  }

  // Render at most once, whichever comes first: voice starting, or speak()
  // returning (TTS muted, synthesis failed, barge-in — the text must not vanish).
  let rendered = false;
  const showReply = () => {
    if (rendered) return;
    rendered = true;
    thinkingEl.remove();
    renderReply();
  };

  // The error string above is English UI chrome; a real reply speaks its own
  // language. `isError` distinguishes them without re-inspecting the text.
  await speak(reply, showReply, apiRes.success ? state.language : 'en');
  showReply();
}

// ─── Streaming turn ───────────────────────────────────────────────────────────
// /chat/stream emits: one `items` event, then `token` events, periodic `text`
// snapshots (ignored — tokens are accumulated here), and finally `done`.
//
// Tokens are buffered into sentences. Each finished sentence is sent for
// synthesis immediately, so sentence N+1 renders while sentence N is still
// playing, and its text appears the moment its own audio starts.

const STREAMING_ENABLED = CONFIG.streaming !== false;
const SENTENCE_MIN_CHARS = 24;   // below this, keep buffering — avoids choppy clips

// Trailing abbreviations whose full stop does not end a sentence.
const ABBREV_RE = /\b(?:mr|mrs|ms|dr|prof|sr|jr|st|rs|no|vs|etc|approx|dept|inc|ltd|e\.g|i\.e)\.$/i;

let streamTurn = null;   // the in-flight turn, so barge-in can abort it

/**
 * Index just past the first sentence boundary in `buf`, or -1 if none.
 * Skips decimals ("3.5", "Rs. 1,250.00") and common abbreviations, both of
 * which are everywhere in a price-bearing knowledge base.
 */
function sentenceEnd(buf) {
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === '\n') return i + 1;
    if (c !== '.' && c !== '!' && c !== '?' && c !== '…') continue;
    // 3.5 — a decimal point, not a full stop
    if (c === '.' && /\d/.test(buf[i - 1] || '') && /\d/.test(buf[i + 1] || '')) continue;
    // Must be followed by whitespace (or end of buffer) to be a boundary
    const after = buf[i + 1];
    if (after && !/[\s"'’”)\]]/.test(after)) continue;
    if (ABBREV_RE.test(buf.slice(0, i + 1).trimEnd())) continue;
    return i + 1;
  }
  return -1;
}

/** Create the reply bubble on first reveal, replacing the typing dots. */
function ensureStreamBubble(s) {
  if (s.body) return;
  s.thinkingEl?.remove();
  const row = document.createElement('div');
  row.className = 'msg-row bot';
  // Divs, not spans: renderMarkdown emits block elements (<p>, <ul>, <hr>).
  row.innerHTML = '<div class="bot-bubble"><div class="stream-body"></div><div class="stream-items"></div></div>';
  ui.chatDisplay.appendChild(row);
  s.body = row.querySelector('.stream-body');
  s.itemsSlot = row.querySelector('.stream-items');
  scrollChat();
}

/** Show a chunk of the reply. Markdown is re-rendered over all revealed text. */
function revealChunk(s, text) {
  if (!text) return;
  ensureStreamBubble(s);
  s.revealed += text;
  s.body.innerHTML = renderMarkdown(s.revealed);
  scrollChat();
}

/**
 * Queue one sentence for speech. Synthesis starts now (main serialises jobs in
 * call order); playback is drained separately so synthesis runs ahead.
 */
function dispatchSpeech(s, text) {
  if (!text) return;

  // With speech off nothing waits on audio, so reveal straight away.
  if (!state.ttsEnabled || runtime.volume === 0) { revealChunk(s, text); return; }

  // A whitespace-only chunk is nothing to say but everything to layout: the
  // backend separates bullets with a blank line, and the splitter hands the
  // second newline over on its own. Drop it and markdown sees no list block.
  //
  // It still has to go through the queue. Revealing it on arrival would put it
  // ahead of sentences that are only revealed when their audio starts, which
  // reorders the text and destroys the block structure.
  const promise = text.trim()
    ? window.chikku.tts.speakQueued(text.trim(), s.language).catch(() => null)
    : Promise.resolve(null);   // no audio; the pump reveals it in order

  s.clips.push({ text, promise });
  void pumpStreamPlayback(s);
}

/** Play queued clips strictly in order, revealing each one's text as it starts. */
async function pumpStreamPlayback(s) {
  if (s.pumping) return;
  s.pumping = true;
  while (s.clips.length && !s.aborted) {
    const { text, promise } = s.clips.shift();
    const res = await promise;
    if (s.aborted) break;
    if (res?.success && res.clip) {
      await playClip(res.clip, () => revealChunk(s, text));
    } else {
      revealChunk(s, text);   // synthesis failed — never lose the text
    }
  }
  s.pumping = false;
}

/** Abort the in-flight streaming turn (barge-in, new chat). */
function abortStreamingTurn() {
  const s = streamTurn;
  if (!s || s.aborted) return;
  s.aborted = true;
  s.clips.length = 0;
  window.chikku.api.cancelStream?.();
  window.chikku.tts.cancelAll?.();
}

/**
 * Run one turn over /chat/stream.
 * @returns {Promise<boolean>} false if nothing was delivered — caller falls back
 */
async function runStreamingTurn(query, thinkingEl, language = null) {
  const s = {
    thinkingEl,
    // Voice for every sentence of this reply. Starts from what the client knows
    // and is replaced by the backend's `language` event, which always arrives
    // before the first token.
    language: language || state.language,
    pending: '',      // received but not yet dispatched for speech
    revealed: '',     // already shown in the bubble
    full: '',         // everything received
    items: null,
    body: null, itemsSlot: null,
    clips: [], pumping: false,
    aborted: false, gotText: false, backendError: null,
  };
  streamTurn = s;
  runtime.suppressIdleOverlay = true;
  syncAvatarState();

  s.onEvent = (ev) => {
    if (s.aborted) return;
    if (ev.type === 'language') {
      // Arrives before any token precisely so the voice is settled before the
      // first sentence is queued for synthesis.
      if (ev.language) { s.language = ev.language; state.language = ev.language; }
    } else if (ev.type === 'items') {
      s.items = ev.items || null;
    } else if (ev.type === 'token') {
      s.gotText = true;
      s.pending += ev.content || '';
      s.full += ev.content || '';
      // Dispatch every complete sentence that is long enough to be worth a clip.
      let cut;
      while ((cut = sentenceEnd(s.pending)) !== -1) {
        if (cut < SENTENCE_MIN_CHARS && cut === s.pending.length) break; // wait for more
        dispatchSpeech(s, s.pending.slice(0, cut));
        s.pending = s.pending.slice(cut);
      }
    } else if (ev.type === 'error') {
      s.backendError = ev.content || 'stream error';
    }
    // 'text' snapshots are ignored; 'done' is handled after the stream resolves.
  };

  startFiller('THINKING', s.language);   // covers the wait before the first sentence
  let res;
  try {
    res = await window.chikku.api.sendMessageStream(query, state.conversationId, language);
  } catch (err) {
    res = { success: false, error: err.message };
  }
  stopFiller();
  hideLiveQuery();

  if (s.aborted) { streamTurn = null; return true; }

  // Nothing arrived — let the caller fall back to /chat/text.
  if (!s.gotText) {
    streamTurn = null;
    runtime.suppressIdleOverlay = false;
    if (s.backendError) log('warn', `Stream backend error: ${s.backendError}`);
    if (res && !res.success) log('warn', `Stream unavailable: ${res.error || 'no tokens'}`);
    return false;
  }

  // Speak whatever is left over as the final sentence.
  if (s.pending.trim()) { dispatchSpeech(s, s.pending); s.pending = ''; }

  // Wait for the queue to drain so the avatar and status stay correct.
  while ((s.clips.length || s.pumping) && !s.aborted) await delay(80);

  // Safety net: reveal anything speech never covered (aborted clip, mute, etc).
  if (!s.aborted && s.revealed.length < s.full.length) {
    revealChunk(s, s.full.slice(s.revealed.length));
  }
  if (s.items?.length && s.itemsSlot) {
    s.itemsSlot.innerHTML = renderItemsHtml(s.items);
    scrollChat();
  }

  updateConnectionStatus(true);
  state.messageCount++;
  await window.chikku.session.update(state.messageCount);

  state.isSpeaking = false;
  runtime.suppressIdleOverlay = false;
  syncAvatarState();
  streamTurn = null;
  return true;
}

// ─── Chat UI helpers ──────────────────────────────────────────────────────────

function appendUserMessage(text) {
  const row = document.createElement('div');
  row.className = 'msg-row user';
  row.innerHTML = `<div class="user-bubble">${escHtml(text)}</div>`;
  ui.chatDisplay.appendChild(row);
  scrollChat();
}

/** Item cards appended under a reply. Shared by the blocking and stream paths. */
function renderItemsHtml(items) {
  if (!items || items.length === 0) return '';
  const rows = items.map((item) => {
    const priceText = item.price
      ? `${item.price.toLocaleString()} ${item.currency || 'VND'}`
      : '';
    return `
      <div class="item-row">
        <div>
          <div class="item-name">${escHtml(item.name || '')}</div>
          <div class="item-section">${escHtml(item.section || '')}</div>
          <div class="item-tags">${(item.tags || []).map((t) => `<span class="tag">${escHtml(t)}</span>`).join('')}</div>
        </div>
        <div class="item-price">${escHtml(priceText)}</div>
      </div>`;
  }).join('');
  return `<div class="items-list">${rows}</div>`;
}

function appendBotMessage(text, items, options = {}) {
  const row = document.createElement('div');
  row.className = 'msg-row bot';

  const bubbleClass = options.isError ? 'bot-bubble error-bubble' : 'bot-bubble';
  row.innerHTML = `<div class="${bubbleClass}">${renderMarkdown(text)}${renderItemsHtml(items)}</div>`;
  ui.chatDisplay.appendChild(row);
  scrollChat();
}

/**
 * Convert the markdown subset used by saigonbot into safe HTML.
 * Handles: **bold**, *italic*, bullet lists (- item), numbered lists,
 * line breaks, and horizontal rules.
 */
function renderMarkdown(text) {
  if (!text) return '';

  const blocks = text.split(/\n{2,}/);

  return blocks.map((block) => {
    // Streaming can leave a block of pure whitespace between paragraphs. Emit
    // nothing for it — the list branches below match blank lines vacuously and
    // would produce an empty <ul>/<ol>.
    if (!block.trim()) return '';

    const lines = block.split('\n');

    // Bullet list block. A block of only blank lines satisfies every() too, so
    // require at least one real item — otherwise it emits an empty <ul>.
    if (lines.every((l) => /^\s*[-*]\s/.test(l) || l.trim() === '')) {
      const items = lines
        .filter((l) => /^\s*[-*]\s/.test(l))
        .map((l) => `<li>${inlineMarkdown(l.replace(/^\s*[-*]\s/, ''))}</li>`)
        .join('');
      if (items) return `<ul>${items}</ul>`;
    }

    // Numbered list block
    if (lines.every((l) => /^\s*\d+\.\s/.test(l) || l.trim() === '')) {
      const items = lines
        .filter((l) => /^\s*\d+\.\s/.test(l))
        .map((l) => `<li>${inlineMarkdown(l.replace(/^\s*\d+\.\s/, ''))}</li>`)
        .join('');
      return `<ol>${items}</ol>`;
    }

    // Horizontal rule
    if (/^[-*]{3,}$/.test(block.trim())) return '<hr>';

    // Regular paragraph — join lines with <br> for single newlines
    return `<p>${lines.map((l) => inlineMarkdown(l)).join('<br>')}</p>`;
  }).join('');
}

/** Apply inline markdown: **bold**, *italic*, `code` */
function inlineMarkdown(text) {
  return escHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

function appendThinking() {
  const row = document.createElement('div');
  row.className = 'msg-row bot';
  row.innerHTML = '<div class="thinking"><span></span><span></span><span></span></div>';
  ui.chatDisplay.appendChild(row);
  scrollChat();
  return row;
}

function scrollChat() {
  ui.chatDisplay.scrollTop = ui.chatDisplay.scrollHeight;
}

function showLiveQuery(text) {
  ui.liveQuery.textContent = `"${text}"`;
  ui.liveQuery.classList.remove('hidden');
}

function hideLiveQuery() {
  ui.liveQuery.classList.add('hidden');
}

function setStatus(type, msg) {
  ui.statusLabel.textContent = msg;
  ui.statusLabel.className = 'status-label' + (type ? ` ${type}` : '');
  ui.statusLabel.classList.toggle('hidden', !msg);
}

function setMicActive(active) {
  ui.btnTapSpeak?.classList.toggle('recording', active);
  const label = ui.btnTapSpeak?.querySelector('.mic-label');
  if (label) label.textContent = active ? 'Tap to Send' : 'Tap to Speak';
}

function setMicDisabled(disabled) {
  ui.btnTapSpeak?.classList.toggle('disabled', disabled);
  if (ui.btnTapSpeak) ui.btnTapSpeak.disabled = disabled;
}

function playDing() {
  try { ui.dingAudio.currentTime = 0; void ui.dingAudio.play(); } catch { /* ignore */ }
}

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Text-to-Speech (synthesised in main, played here) ───────────────────────

/**
 * Play a base64 clip from the main process and resolve when it finishes.
 * Playback lives here rather than in main so one code path covers every
 * platform and the volume slider maps straight onto Audio.volume.
 */
function playClip(clip, onStart) {
  return new Promise((resolve) => {
    stopClip();
    const audio = new Audio(`data:${clip.mime};base64,${clip.data}`);
    audio.volume = Math.max(0, Math.min(1, runtime.volume / 100));

    // Resolve exactly once, whether playback ends, fails, or is barged in on.
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (runtime.ttsAudio === audio) { runtime.ttsAudio = null; runtime.ttsFinish = null; }
      resolve();
    };

    runtime.ttsAudio  = audio;
    runtime.ttsFinish = finish;   // lets stopClip() release the awaiting speak()

    // Switch to the speaking avatar only once sound is genuinely coming out.
    // 'playing' fires when the element actually starts producing audio, unlike
    // 'play', which fires on the play() call while decoding may still be pending.
    audio.onplaying = () => {
      state.isSpeaking = true;
      runtime.suppressIdleOverlay = false;
      syncAvatarState();
      onStart?.();          // chat bubble appears on this frame too
    };
    audio.onended = finish;
    audio.onerror = () => { log('warn', 'TTS playback failed'); finish(); };
    audio.play().catch((err) => { log('warn', `TTS play blocked: ${err.message}`); finish(); });
  });
}

/** Halt in-progress playback, if any, and release whoever is awaiting it. */
function stopClip() {
  const audio  = runtime.ttsAudio;
  const finish = runtime.ttsFinish;
  runtime.ttsAudio = null;
  runtime.ttsFinish = null;
  if (audio) {
    try { audio.pause(); audio.src = ''; } catch { /* already torn down */ }
  }
  // Must run after the refs are cleared, or finish() would re-null a new clip.
  if (finish) finish();
}

// ─── Filler speech ────────────────────────────────────────────────────────────
// Transcription, the backend call and voice synthesis each leave the kiosk
// silent for seconds. A short pre-synthesised line covers each of those gaps.
// Rules: never add latency (clips are cached, and a stage that finishes inside
// the grace window says nothing), and never overlap the real answer.

const FILLER_GRACE_MS   = 700;   // a stage must outlast this before we speak
const FILLER_FADE_MS    = 80;    // fade on cut — kills the click, not the pace
const FILLER_IDLE_HOLD  = 500;   // hysteresis before the avatar leaves SPEAKING

/**
 * Warm the filler cache for one language. Called for English once the welcome
 * speech is done, and for another language after the first turn that used it.
 *
 * Never awaited by a turn: synthesis in main is single-slot, so warming has to
 * happen between turns, and a turn that arrives before its language is warm
 * simply runs without filler.
 */
async function loadFillers(lang = 'en') {
  if (runtime.fillerClips[lang] || runtime.fillerWarming[lang]) return;
  runtime.fillerWarming[lang] = true;
  try {
    const res = await window.chikku.tts.fillers(lang);
    if (res?.success && res.fillers) {
      runtime.fillerClips[lang] = res.fillers;
      const n = Object.values(res.fillers).reduce((sum, a) => sum + a.length, 0);
      log('info', `Filler clips ready for ${lang}: ${n}`);
    }
  } catch (err) {
    log('warn', `Filler warm failed for ${lang}: ${err.message}`);   // cosmetic
  } finally {
    runtime.fillerWarming[lang] = false;
  }
}

/** Pick a clip for a stage, avoiding an immediate repeat of the same phrase. */
function pickFiller(stage, lang) {
  const clips = runtime.fillerClips[lang]?.[stage];
  if (!clips?.length) return null;
  if (clips.length === 1) return clips[0];
  const key = `${lang}:${stage}`;
  const last = runtime.fillerLastIdx[key] ?? -1;
  let idx = Math.floor(Math.random() * clips.length);
  if (idx === last) idx = (idx + 1) % clips.length;
  runtime.fillerLastIdx[key] = idx;
  return clips[idx];
}

/**
 * Arm a filler for `stage`. Nothing is spoken unless the stage is still running
 * FILLER_GRACE_MS later, so quick turns stay silent.
 */
function startFiller(stage, lang = state.language) {
  stopFiller();
  if (!state.ttsEnabled || runtime.volume === 0) return;   // muted — stay quiet
  // Speaking a filler in the wrong language is worse than the silence it covers,
  // so an unwarmed language gets no filler rather than an English one.
  //
  // Deliberately does NOT start a warm. Warming is six edge-tts subprocesses, and
  // the moment this is reached is the moment Whisper is running — on the first
  // Tamil turn that collision took a 4-second clip from ~5s to 22s of
  // transcription. Warming happens between turns only: on startup, when a
  // language is chosen on the picker, and at the end of each turn.
  if (!runtime.fillerClips[lang]) return;
  // Guard on the answer's audio, not state.isSpeaking: that flag stays true
  // through the hysteresis hold and would suppress the next stage's filler.
  if (runtime.ttsAudio) return;

  runtime.fillerTimer = setTimeout(() => {
    runtime.fillerTimer = 0;
    const clip = pickFiller(stage, lang);
    if (!clip || runtime.ttsAudio) return;

    const audio = new Audio(`data:${clip.mime};base64,${clip.data}`);
    audio.volume = Math.max(0, Math.min(1, runtime.volume / 100));
    runtime.fillerAudio = audio;

    // Filler is speech, so the mouth must move with it — same rule as the answer.
    audio.onplaying = () => {
      clearTimeout(runtime.fillerIdleTimer);
      runtime.fillerIdleTimer = 0;
      state.isSpeaking = true;
      runtime.suppressIdleOverlay = false;
      syncAvatarState();
    };
    const clear = () => { if (runtime.fillerAudio === audio) runtime.fillerAudio = null; };
    audio.onended = () => { clear(); releaseFillerAvatar(); };
    audio.onerror = clear;
    audio.play().catch(clear);
  }, FILLER_GRACE_MS);
}

/**
 * Cut the filler now. The stage it covered has finished, so latency wins over
 * politeness — but fade briefly so the cut is not an audible click.
 */
function stopFiller() {
  clearTimeout(runtime.fillerTimer);
  runtime.fillerTimer = 0;

  const audio = runtime.fillerAudio;
  if (!audio) return;
  runtime.fillerAudio = null;

  const step = audio.volume / (FILLER_FADE_MS / 20);
  const fade = setInterval(() => {
    const next = audio.volume - step;
    if (next <= 0) {
      clearInterval(fade);
      try { audio.pause(); audio.src = ''; } catch { /* already torn down */ }
    } else {
      audio.volume = next;
    }
  }, 20);

  releaseFillerAvatar();
}

/**
 * Drop the avatar out of SPEAKING once filler stops — but only after a short
 * hold. Stages run back to back, so without this the face flickers
 * SPEAKING→THINKING→SPEAKING at every boundary.
 */
function releaseFillerAvatar() {
  clearTimeout(runtime.fillerIdleTimer);
  runtime.fillerIdleTimer = setTimeout(() => {
    runtime.fillerIdleTimer = 0;
    // The real answer may have started talking in the meantime — leave it alone.
    if (runtime.fillerAudio || runtime.ttsAudio) return;
    state.isSpeaking = false;
    syncAvatarState();
  }, FILLER_IDLE_HOLD);
}

/**
 * Speak text and hold the SPEAKING avatar state until playback finishes.
 * @param {string} [lang] language of `text`. One voice speaks one language, so
 *   this is not cosmetic — the wrong voice mispronounces rather than fails.
 */
async function speak(text, onStart, lang = state.language) {
  if (!state.ttsEnabled || !text) return;

  // Synthesis (edge-tts hits the network) runs before a single sample exists.
  // Hold THINKING for that window — playClip flips to SPEAKING on 'playing', so
  // the talking avatar and the audio start together instead of it miming first.
  runtime.suppressIdleOverlay = true;
  syncAvatarState();

  try {
    startFiller('SYNTHESIZING', lang);
    const res = await window.chikku.tts.speak(text, lang);
    stopFiller();   // must never overlap the answer
    if (res?.success && res.clip) await playClip(res.clip, onStart);
    else if (res?.error) log('warn', `TTS error: ${res.error}`);
  } catch (err) {
    log('warn', `TTS error: ${err.message}`);
  }

  state.isSpeaking = false;
  runtime.suppressIdleOverlay = false;
  syncAvatarState();
}

/** Stop TTS immediately (barge-in, or when the user starts recording). */
function stopSpeaking() {
  abortStreamingTurn();       // stop the stream and drop queued sentences
  stopFiller();               // barge-in silences filler too
  stopClip();                 // kill playback in this process
  window.chikku.tts.stop();   // kill any in-flight synthesis in main
  if (state.isSpeaking) {
    state.isSpeaking = false;
    syncAvatarState();
  }
}

// ─── Action row (Tap to Speak / Type) ─────────────────────────────────────────

async function toggleRecording() {
  if (state.isProcessing) return;
  if (state.isRecording) {
    await stopRecording();
  } else {
    await startRecording();
  }
}

ui.btnTapSpeak?.addEventListener('click', () => {
  if (ui.btnTapSpeak.classList.contains('disabled')) return;
  void toggleRecording();
});

ui.btnMic?.addEventListener('click', () => { void toggleRecording(); });

ui.btnKeyboard?.addEventListener('click', () => toggleTextPanel());

// ─── Barge-in button (interrupt TTS during SPEAKING) ──────────────────────────

ui.btnBargeIn?.addEventListener('click', () => {
  stopSpeaking();
  setStatus('idle', 'Tap the mic to speak');
});

// ─── New chat ─────────────────────────────────────────────────────────────────

ui.btnNewChat?.addEventListener('click', async () => {
  if (state.isRecording) await stopRecording();
  stopSpeaking();

  state.isProcessing = true;
  syncAvatarState();
  setMicDisabled(true);
  setStatus('thinking', 'Creating new conversation…');

  const convRes = await window.chikku.api.newConversation();
  if (convRes.success && convRes.conversationId) {
    state.conversationId = convRes.conversationId;
    state.messageCount = 0;
    await window.chikku.session.save(state.conversationId, 0);
    ui.chatDisplay.innerHTML = '';
    appendBotMessage(WELCOME_TEXT);
    // A fresh conversation drops the previous visitor's language — but not a
    // language an operator pinned on the switch.
    state.language = state.languageMode === 'auto' ? WELCOME_LANGUAGE : state.languageMode;
    setStatus('success', '✓ New conversation started');
  } else {
    setStatus('', 'Could not create new conversation');
  }

  state.isProcessing = false;
  syncAvatarState();
  setMicDisabled(false);
});

// ─── Exit (password-gated) ────────────────────────────────────────────────────
// Tapping Exit opens a centered password dialog (config.exitPassword). Only a
// correct password quits the app — prevents visitors from closing the kiosk.
// Empty exitPassword disables the gate.

function getExitPassword() {
  return (CONFIG.exitPassword ?? '').toString();
}

function closeExitDialog() {
  if (!ui.exitDialog) return;
  ui.exitDialog.classList.remove('visible');
  if (ui.exitPasswordInput) ui.exitPasswordInput.value = '';
  if (ui.exitPasswordError) ui.exitPasswordError.textContent = '';
}

function openExitDialog() {
  if (!getExitPassword() || !ui.exitDialog) { void performExit(); return; }
  ui.exitDialog.classList.add('visible');
  if (ui.exitPasswordError) ui.exitPasswordError.textContent = '';
  setTimeout(() => { ui.exitPasswordInput?.focus(); }, 50);
}

async function performExit() {
  // Release audio resources before terminating so no mic/TTS artifacts survive
  // the exit transition.
  if (state.isRecording) { try { await stopRecording(); } catch { /* ignore */ } }
  stopSpeaking();

  if (runtime.healthPollTimer)  clearInterval(runtime.healthPollTimer);
  if (runtime.weatherPollTimer) clearInterval(runtime.weatherPollTimer);
  if (runtime.clockTimer)       clearInterval(runtime.clockTimer);
  if (runtime.volumeCollapseTimer) clearTimeout(runtime.volumeCollapseTimer);

  try { avatar.manager?.destroy(); } catch (err) { console.warn('[EXIT] avatar:', err.message); }
  avatar.manager = null;

  window.close();
}

ui.btnExit?.addEventListener('click', () => openExitDialog());
ui.btnExitCancel?.addEventListener('click', () => closeExitDialog());

ui.btnExitConfirm?.addEventListener('click', () => {
  const entered = ui.exitPasswordInput?.value ?? '';
  if (entered === getExitPassword()) {
    closeExitDialog();
    void performExit();
  } else {
    if (ui.exitPasswordError) ui.exitPasswordError.textContent = 'Incorrect password. Try again.';
    ui.exitPasswordInput?.focus();
    ui.exitPasswordInput?.select();
  }
});

ui.exitPasswordInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    ui.btnExitConfirm?.click();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeExitDialog();
  }
});

// ─── Volume slider (status bar dropdown) ──────────────────────────────────────

const VOLUME_KEY = 'chikku_volume';
const VOLUME_AUTO_COLLAPSE_MS = 3000;

function getStoredVolume() {
  try {
    const stored = localStorage.getItem(VOLUME_KEY);
    if (stored !== null) return Math.max(0, Math.min(100, parseInt(stored, 10) || 80));
  } catch { /* ignore */ }
  return 80;
}

function persistVolume(vol) {
  try { localStorage.setItem(VOLUME_KEY, String(vol)); } catch { /* ignore */ }
}

function updateVolumeIcon(vol) {
  const svg = ui.volumeIcon?.querySelector('svg');
  if (!svg) return;
  const wave1 = svg.querySelector('.vol-wave-1');
  const wave2 = svg.querySelector('.vol-wave-2');
  const speaker = svg.querySelector('.vol-speaker');

  if (vol === 0) {
    if (wave1) wave1.style.opacity = '0';
    if (wave2) wave2.style.opacity = '0';
    if (speaker) speaker.style.opacity = '0.4';
  } else if (vol < 40) {
    if (wave1) wave1.style.opacity = '0.7';
    if (wave2) wave2.style.opacity = '0';
    if (speaker) speaker.style.opacity = '0.9';
  } else {
    if (wave1) wave1.style.opacity = '1';
    if (wave2) wave2.style.opacity = '0.5';
    if (speaker) speaker.style.opacity = '0.9';
  }
}

function applyVolume(vol) {
  runtime.volume = vol;
  state.ttsEnabled = vol > 0;
  // Retarget the clip that is playing right now, not just the next one.
  if (runtime.ttsAudio) runtime.ttsAudio.volume = Math.max(0, Math.min(1, vol / 100));
  window.chikku.tts.setVolume?.(vol / 100);
  window.chikku.tts.setEnabled(state.ttsEnabled);
  if (vol === 0) stopSpeaking();
  updateVolumeIcon(vol);
}

function expandVolumeDropdown() {
  if (!ui.volumeDropdown) return;
  closeLanguageDropdown();           // never two panels open at once
  ui.volumeDropdown.classList.add('visible');
  if (runtime.volumeCollapseTimer) clearTimeout(runtime.volumeCollapseTimer);
  runtime.volumeCollapseTimer = setTimeout(() => {
    ui.volumeDropdown?.classList.remove('visible');
  }, VOLUME_AUTO_COLLAPSE_MS);
}

function collapseVolumeDropdown() {
  ui.volumeDropdown?.classList.remove('visible');
  if (runtime.volumeCollapseTimer) {
    clearTimeout(runtime.volumeCollapseTimer);
    runtime.volumeCollapseTimer = 0;
  }
}

ui.volumeIcon?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (ui.volumeDropdown?.classList.contains('visible')) {
    collapseVolumeDropdown();
  } else {
    expandVolumeDropdown();
  }
});

ui.volumeSlider?.addEventListener('input', () => {
  const vol = Math.max(0, Math.min(100, parseInt(ui.volumeSlider.value, 10) || 0));
  applyVolume(vol);
  persistVolume(vol);
  expandVolumeDropdown(); // keep the dropdown open while dragging
});

document.addEventListener('click', (e) => {
  if (!ui.volumeDropdown?.classList.contains('visible')) return;
  if (ui.volumeIcon?.contains(e.target) || ui.volumeDropdown.contains(e.target)) return;
  collapseVolumeDropdown();
});

// ─── Text input panel (slide-up) ──────────────────────────────────────────────

const TEXT_MAX_CHARS = 500;
const TEXT_WARN_THRESHOLD = 400;

function toggleTextPanel() {
  if (!ui.textPanel) return;
  if (ui.textPanel.classList.contains('visible')) closeTextPanel();
  else openTextPanel();
}

function openTextPanel() {
  if (!ui.textPanel) return;
  ui.textPanel.classList.add('visible');
  if (ui.textPanelField) {
    ui.textPanelField.value = '';
    updateTextCharCount();
    setTimeout(() => ui.textPanelField.focus(), 150);
  }
}

function closeTextPanel() {
  if (!ui.textPanel) return;
  ui.textPanel.classList.remove('visible');
  if (ui.textPanelField) {
    ui.textPanelField.blur();
    ui.textPanelField.value = '';
  }
  updateTextCharCount();
}

function updateTextCharCount() {
  if (!ui.textPanelCount || !ui.textPanelField) return;
  const len = ui.textPanelField.value.length;
  if (len > TEXT_WARN_THRESHOLD) {
    ui.textPanelCount.textContent = `${len}/${TEXT_MAX_CHARS}`;
    ui.textPanelCount.classList.toggle('near-limit', len >= TEXT_MAX_CHARS - 20);
  } else {
    ui.textPanelCount.textContent = '';
    ui.textPanelCount.classList.remove('near-limit');
  }
}

async function submitTextPanel() {
  if (!ui.textPanelField) return;
  const text = ui.textPanelField.value.trim();
  if (!text || state.isProcessing) return;
  closeTextPanel();
  // Stop the mic first — otherwise it records the spoken answer.
  if (state.isRecording) await stopRecordingWithoutSubmit();
  stopSpeaking();
  // A pinned language applies to typed text as well; under AUTO the backend
  // infers it from the script, which is exact for the Indic languages.
  await handleQuery(text, {
    language: state.languageMode === 'auto' ? null : state.languageMode,
  });
}

/** Tear the mic down and throw away the captured audio (typed query wins). */
async function stopRecordingWithoutSubmit() {
  state.isRecording = false;
  setMicActive(false);
  state.scriptProcessor?.disconnect();
  state.mediaStream?.getTracks().forEach((t) => t.stop());
  await state.audioContext?.close().catch(() => {});
  state.pcmChunks = [];
  syncAvatarState();
}

ui.textPanelCancel?.addEventListener('click', () => closeTextPanel());
ui.textPanelSend?.addEventListener('click', () => void submitTextPanel());
ui.textPanelClear?.addEventListener('click', () => {
  if (!ui.textPanelField) return;
  ui.textPanelField.value = '';
  updateTextCharCount();
  ui.textPanelField.focus();
});

ui.textPanelField?.addEventListener('input', updateTextCharCount);
ui.textPanelField?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void submitTextPanel();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeTextPanel();
  }
});

// Tapping the idle avatar starts listening, same as the mic button.
ui.idleOverlay?.addEventListener('click', () => {
  if (!state.isRecording && !state.isProcessing && !state.isSpeaking) void toggleRecording();
});

// ─── Whisper events from main process ─────────────────────────────────────────

// Registered once — preload adds a listener per call, so this must not go
// inside the per-turn streaming code.
window.chikku.on('chat:event', (ev) => { streamTurn?.onEvent(ev); });

window.chikku.on('whisper:ready', () => {
  state.whisperReady = true;
  log('info', 'Whisper model ready');
});

window.chikku.on('whisper:error', (errMsg) => {
  log('error', `Whisper error: ${errMsg}`);
  // App still works for typed queries; STT will fail gracefully
});

// ─── Utils ────────────────────────────────────────────────────────────────────

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Boot sequence ────────────────────────────────────────────────────────────

(async () => {
  startClock();
  startWeather();

  const vol = getStoredVolume();
  if (ui.volumeSlider) ui.volumeSlider.value = String(vol);
  applyVolume(vol);

  showPage('splash');
  await delay(parseInt(CONFIG.splashDurationMs || 3000, 10));
  await runLoading();
})();
