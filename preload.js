'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chikku', {
  // Text-to-speech
  // `language` selects the voice: one neural voice speaks one language, so
  // Tamil text sent to the English voice comes out as mispronounced phonemes.
  tts: {
    speak:      (text, language) => ipcRenderer.invoke('tts:speak', { text, language }),
    stop:       ()        => ipcRenderer.invoke('tts:stop'),
    // Pre-synthesised filler clips for one language, keyed by stage.
    // Warms that language on first call.
    fillers:    (language) => ipcRenderer.invoke('tts:fillers', language),
    // Queued synthesis — does not cancel work already in flight.
    speakQueued: (text, language) => ipcRenderer.invoke('tts:speak-queued', { text, language }),
    cancelAll:  ()        => ipcRenderer.invoke('tts:cancel-all'),
    setEnabled: (enabled) => ipcRenderer.invoke('tts:set-enabled', enabled),
    // volume: 0.0 – 1.0
    setVolume:  (volume)  => ipcRenderer.invoke('tts:set-volume', volume),
  },

  // Speech-to-text
  stt: {
    // audioArray: Uint8Array (WAV file bytes)
    // `language`: 'ta' / 'en' pins the decoder, 'auto' detects. Resolves
    // { success, text, language } — the resolved language drives both the backend
    // request and the reply's voice.
    transcribe: (audio, language) => ipcRenderer.invoke('stt:transcribe', { audio, language }),
  },

  // Backend API
  api: {
    healthCheck: () => ipcRenderer.invoke('api:health'),
    newConversation: () => ipcRenderer.invoke('api:new-conversation'),
    sendMessage: (query, conversationId, language) =>
      ipcRenderer.invoke('api:send-message', { query, conversationId, language }),
    // Resolves when the stream ends; events arrive on the 'chat:event' channel.
    sendMessageStream: (query, conversationId, language) =>
      ipcRenderer.invoke('api:send-message-stream', { query, conversationId, language }),
    cancelStream: () => ipcRenderer.invoke('api:cancel-stream'),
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
    const allowedChannels = ['whisper:ready', 'whisper:error', 'chat:event'];
    if (allowedChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },
});
