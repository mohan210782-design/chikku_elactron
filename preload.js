'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chikku', {
  // Text-to-speech
  tts: {
    speak:      (text)    => ipcRenderer.invoke('tts:speak', text),
    stop:       ()        => ipcRenderer.invoke('tts:stop'),
    // Pre-synthesised filler clips, keyed by stage. Warms on first call.
    fillers:    ()        => ipcRenderer.invoke('tts:fillers'),
    setEnabled: (enabled) => ipcRenderer.invoke('tts:set-enabled', enabled),
    // volume: 0.0 – 1.0
    setVolume:  (volume)  => ipcRenderer.invoke('tts:set-volume', volume),
  },

  // Speech-to-text
  stt: {
    // audioArray: Uint8Array (WAV file bytes)
    transcribe: (audioArray) => ipcRenderer.invoke('stt:transcribe', audioArray),
  },

  // Backend API
  api: {
    healthCheck: () => ipcRenderer.invoke('api:health'),
    newConversation: () => ipcRenderer.invoke('api:new-conversation'),
    sendMessage: (query, conversationId) =>
      ipcRenderer.invoke('api:send-message', { query, conversationId }),
  },

  // Session persistence
  session: {
    get: () => ipcRenderer.invoke('session:get'),
    save: (conversationId, messageCount) =>
      ipcRenderer.invoke('session:save', { conversationId, messageCount }),
    update: (messageCount) =>
      ipcRenderer.invoke('session:update', { messageCount }),
  },

  // Logging from renderer → main
  log: (level, message) => ipcRenderer.invoke('app:log', level, message),

  // Deployment-specific wording (assistant name, greeting, backend label)
  branding: () => ipcRenderer.invoke('app:branding'),

  // Events from main → renderer
  on: (channel, callback) => {
    const allowedChannels = ['whisper:ready', 'whisper:error'];
    if (allowedChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },
});
