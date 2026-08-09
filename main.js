'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const logger = require('./src/logger');
const APIClient = require('./src/api-client');
const SessionManager = require('./src/session-manager');
const WhisperSTT = require('./src/whisper-stt');
const TTSEngine = require('./src/tts-engine');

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

  mainWindow = new BrowserWindow({
    width,
    height,
    fullscreen,
    frame: !fullscreen,
    resizable: true,
    backgroundColor: '#0a0e27',
    title: 'Chikku – Hotel Saigon Chatbot',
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
ipcMain.handle('tts:speak', async (_event, text) => {
  try {
    const clip = await ttsEngine.synthesize(text);
    return { success: true, clip };
  } catch (err) {
    logger.error('TTS error:', err.message);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('tts:stop', () => {
  ttsEngine.stop();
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

ipcMain.handle('stt:transcribe', async (_event, audioArray) => {
  try {
    const wavBuffer = Buffer.from(audioArray);
    const text = await whisperSTT.transcribe(wavBuffer);
    logger.info(`STT result: "${text}"`);
    return { success: true, text };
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

ipcMain.handle('api:send-message', async (_event, { query, conversationId }) => {
  try {
    const result = await apiClient.sendMessageWithRetry(query, conversationId);
    return { success: true, result };
  } catch (err) {
    logger.error('API send-message error:', err.message);
    return { success: false, error: err.message };
  }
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
