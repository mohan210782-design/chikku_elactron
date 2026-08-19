'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const logger = require('./src/logger');
const APIClient = require('./src/api-client');
const SessionManager = require('./src/session-manager');
const WhisperSTT = require('./src/whisper-stt');
const TTSEngine = require('./src/tts-engine');

// Deployment-specific wording. The same build ships to hotels, corporate
// receptions and malls, so nothing user-facing may name a vertical in code —
// defaults stay neutral and each site overrides them in .env.
const BRANDING = {
  assistantName: process.env.ASSISTANT_NAME || 'Chikku',
  venueName:     process.env.VENUE_NAME     || '',
  welcomeText:   process.env.WELCOME_TEXT   || '',
  backendName:   process.env.BACKEND_NAME   || 'the assistant server',
  // Language WELCOME_TEXT is written in, so the greeting gets the right voice.
  // A site that translates WELCOME_TEXT must set this to match.
  welcomeLanguage: (process.env.WELCOME_LANGUAGE || 'en').trim().toLowerCase(),
};

/**
 * "Chikku – Hotel Saigon" when a venue is set, otherwise just the name.
 * APP_TITLE overrides both — useful when name and venue would read redundantly
 * (assistant "Chikku" at venue "Chikku Robotics").
 */
function appTitle() {
  if (process.env.APP_TITLE) return process.env.APP_TITLE;
  return BRANDING.venueName
    ? `${BRANDING.assistantName} – ${BRANDING.venueName}`
    : BRANDING.assistantName;
}

/** Greeting spoken and shown at startup. Neutral unless .env says otherwise. */
function welcomeText() {
  if (BRANDING.welcomeText) return BRANDING.welcomeText;
  const where = BRANDING.venueName ? ` your ${BRANDING.venueName} assistant` : ' your virtual assistant';
  return `Hello! I'm ${BRANDING.assistantName},${where}. How can I help you today?`;
}

// Languages the on-screen switch offers, in cycle order. 'auto' lets Whisper
// detect; naming a language pins the decoder, which is both more accurate and
// faster (no detection pass). A single-entry list hides the switch entirely.
const KIOSK_LANGUAGES = (process.env.KIOSK_LANGUAGES || 'en,hi,ta,bn,gu,ml,kn,te,pa,auto')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

// Which layout the renderer uses. The UI ships two: the original landscape
// arrangement (avatar beside the chat) and a portrait one for vertically mounted
// panels (avatar full-bleed, chat floating over its lower half).
//
//   auto      — resolved in the renderer from the real window aspect ratio, and
//               re-resolved on resize, so a rotated screen just works
//   landscape — forced, whatever shape the window is
//   portrait  — forced, whatever shape the window is
//
// Forcing matters for testing: a dev machine can run the portrait layout in a
// landscape-shaped window, which 'auto' would never choose.
const DISPLAY_ORIENTATION = (() => {
  const raw = (process.env.DISPLAY_ORIENTATION || 'auto').trim().toLowerCase();
  if (['auto', 'landscape', 'portrait'].includes(raw)) return raw;
  logger.warn(`Unknown DISPLAY_ORIENTATION="${raw}" — falling back to 'auto'`);
  return 'auto';
})();

let mainWindow = null;

const apiClient = new APIClient();
let sessionManager = null;
const whisperSTT = new WhisperSTT();
const ttsEngine = new TTSEngine();

// ─── Window ──────────────────────────────────────────────────────────────────

function createWindow() {
  const width = parseInt(process.env.WINDOW_WIDTH || '1024');
  const height = parseInt(process.env.WINDOW_HEIGHT || '600');
  const fullscreen = process.env.FULLSCREEN_MODE === 'true';

  // Legal on a rotated display, where the OS reports the panel already turned —
  // but far more often it means only half of .env got updated.
  if (DISPLAY_ORIENTATION !== 'auto' && !fullscreen) {
    const windowIs = width >= height ? 'landscape' : 'portrait';
    if (windowIs !== DISPLAY_ORIENTATION) {
      logger.warn(
        `DISPLAY_ORIENTATION=${DISPLAY_ORIENTATION} but WINDOW_WIDTH/HEIGHT ` +
        `(${width}x${height}) is ${windowIs}. The ${DISPLAY_ORIENTATION} layout ` +
        `will render into a ${windowIs} window — intended only for testing.`
      );
    }
  }

  mainWindow = new BrowserWindow({
    width,
    height,
    fullscreen,
    frame: !fullscreen,
    resizable: true,
    backgroundColor: '#0a0e27',
    title: appTitle(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Grant microphone permission automatically (required on macOS)
  mainWindow.webContents.session.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      if (permission === 'media') {
        logger.info('Microphone permission granted');
        callback(true);
      } else {
        callback(false);
      }
    }
  );

  // Mirror renderer console output into the app log (dev only) — the kiosk runs
  // fullscreen with no devtools, so this is the only way to see UI errors.
  if (process.env.ELECTRON_DEV === 'true') {
    mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      const tag = ['debug', 'info', 'warn', 'error'][level] || 'info';
      logger.info(`[Renderer:${tag}] ${message} (${sourceId}:${line})`);
    });
  }

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    logger.info('Main window shown');
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ─── IPC: TTS ────────────────────────────────────────────────────────────────

// Returns the synthesised clip as base64; the renderer plays it with an
// HTML5 Audio element (see renderer.js playClip) so playback works the same on
// macOS, Linux and Windows without bundling afplay/mpg123/aplay.
ipcMain.handle('tts:speak', async (_event, { text, language } = {}) => {
  try {
    const clip = await ttsEngine.synthesize(text, language);
    return { success: true, clip };
  } catch (err) {
    logger.error('TTS error:', err.message);
    return { success: false, error: err.message };
  }
});

// Warms the filler cache on first call, then returns it. The renderer calls
// this once the welcome message has finished speaking, so warming never
// competes with real speech for the TTS child process.
// Warmed per language: the renderer asks for the one it is about to speak in,
// so a second language costs nothing until a visitor actually uses it.
ipcMain.handle('tts:fillers', async (_event, language) => {
  try {
    const fillers = await ttsEngine.warmFillers(language);
    return { success: true, fillers };
  } catch (err) {
    logger.warn('Filler warm failed:', err.message);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('tts:stop', () => {
  ttsEngine.stop();
  return { success: true };
});

// Queued variant — used for sentence-by-sentence streaming speech, where a new
// sentence must not cancel the one still rendering.
ipcMain.handle('tts:speak-queued', async (_event, { text, language } = {}) => {
  try {
    const clip = await ttsEngine.synthesizeQueued(text, language);
    return { success: true, clip };
  } catch (err) {
    logger.error('Queued TTS error:', err.message);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('tts:cancel-all', () => {
  ttsEngine.cancelAll();
  return { success: true };
});

ipcMain.handle('tts:set-enabled', (_event, enabled) => {
  ttsEngine.enabled = enabled;
  return { success: true };
});

ipcMain.handle('tts:set-volume', (_event, volume) => {
  ttsEngine.volume = volume;
  return { success: true };
});

// ─── IPC: STT ────────────────────────────────────────────────────────────────

// `language` is the kiosk's language switch: 'ta' / 'en' pins the decoder,
// 'auto' (or absent) lets Whisper detect.
ipcMain.handle('stt:transcribe', async (_event, { audio, language } = {}) => {
  try {
    const wavBuffer = Buffer.from(audio);
    const { text, language: detected } = await whisperSTT.transcribe(wavBuffer, language);
    logger.info(`STT result [${detected}]: "${text}"`);
    return { success: true, text, language: detected };
  } catch (err) {
    logger.error('STT error:', err.message);
    return { success: false, error: err.message };
  }
});

// ─── IPC: API ────────────────────────────────────────────────────────────────

ipcMain.handle('api:health', async () => {
  try {
    const healthy = await apiClient.healthCheck();
    return { success: true, healthy };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('api:new-conversation', async () => {
  try {
    const conversationId = await apiClient.createConversation();
    return { success: true, conversationId };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('api:send-message', async (_event, { query, conversationId, language }) => {
  try {
    const result = await apiClient.sendMessageWithRetry(query, conversationId, language);
    return { success: true, result };
  } catch (err) {
    logger.error('API send-message error:', err.message);
    return { success: false, error: err.message };
  }
});

// ─── IPC: Streaming chat ─────────────────────────────────────────────────────

// Unlike every other channel here, this one pushes: the handler stays open for
// the life of the stream and forwards each SSE event to the renderer as it
// arrives, resolving only when the stream ends.
let activeStream = null;

ipcMain.handle('api:send-message-stream', async (event, { query, conversationId, language }) => {
  activeStream?.abort();                 // only one stream at a time
  const controller = new AbortController();
  activeStream = controller;
  const wc = event.sender;

  try {
    await apiClient.streamMessage(query, conversationId, language, (ev) => {
      if (!wc.isDestroyed()) wc.send('chat:event', ev);
    }, controller.signal);
    return { success: true };
  } catch (err) {
    if (controller.signal.aborted) return { success: false, aborted: true };
    logger.warn(`Stream failed: ${err.message}`);
    return { success: false, error: err.message };
  } finally {
    if (activeStream === controller) activeStream = null;
  }
});

ipcMain.handle('api:cancel-stream', () => {
  activeStream?.abort();
  activeStream = null;
  return { success: true };
});

// ─── IPC: Session ────────────────────────────────────────────────────────────

ipcMain.handle('session:get', () => {
  try {
    const session = sessionManager.load();
    return { success: true, session };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('session:save', (_event, { conversationId, messageCount }) => {
  try {
    sessionManager.save(conversationId, messageCount || 0);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('session:update', (_event, { messageCount }) => {
  try {
    sessionManager.update(messageCount);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── IPC: Logging ────────────────────────────────────────────────────────────

ipcMain.handle('app:log', (_event, level, message) => {
  if (logger[level]) logger[level](`[Renderer] ${message}`);
});

// ─── IPC: Branding ───────────────────────────────────────────────────────────

// Deployment wording lives in .env, which only the main process reads.
ipcMain.handle('app:branding', () => ({
  languages:       KIOSK_LANGUAGES,
  orientation:     DISPLAY_ORIENTATION,
  assistantName:   BRANDING.assistantName,
  welcomeText:     welcomeText(),
  backendName:     BRANDING.backendName,
  welcomeLanguage: BRANDING.welcomeLanguage,
}));

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  // SessionManager needs app.getPath which requires app to be ready
  sessionManager = new SessionManager();

  createWindow();

  // Pre-warm Whisper (downloads model if needed)
  logger.info('Pre-warming Whisper model...');
  whisperSTT.warmup()
    .then(() => {
      logger.info('Whisper model ready');
      mainWindow?.webContents.send('whisper:ready');
    })
    .catch((err) => {
      logger.error('Whisper warmup failed:', err.message);
      mainWindow?.webContents.send('whisper:error', err.message);
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
