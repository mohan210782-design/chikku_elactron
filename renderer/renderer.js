'use strict';

// ─── State ────────────────────────────────────────────────────────────────────

const state = {
  conversationId: null,
  messageCount: 0,
  isRecording: false,
  isProcessing: false,
  whisperReady: false,
  // audio capture
  audioContext: null,
  mediaStream: null,
  scriptProcessor: null,
  pcmChunks: [],
  // TTS
  ttsEnabled: true,
};

// ─── DOM refs ─────────────────────────────────────────────────────────────────

const pages = {
  splash:  document.getElementById('page-splash'),
  loading: document.getElementById('page-loading'),
  voice:   document.getElementById('page-voice'),
};

const ui = {
  loadingStatus: document.getElementById('loading-status'),
  loadingError:  document.getElementById('loading-error'),
  chatDisplay:   document.getElementById('chat-display'),
  statusLabel:   document.getElementById('status-label'),
  liveQuery:     document.getElementById('live-query'),
  btnMic:        document.getElementById('btn-mic'),
  btnExit:       document.getElementById('btn-exit'),
  btnNewChat:    document.getElementById('btn-new-chat'),
  btnMute:       document.getElementById('btn-mute'),
};

// ─── Page navigation ──────────────────────────────────────────────────────────

function showPage(name) {
  Object.entries(pages).forEach(([k, el]) => {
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

// ─── Splash → Loading ─────────────────────────────────────────────────────────

const SPLASH_MS = parseInt(window.__SPLASH_DURATION__ || '5000');

async function runLoading() {
  showPage('loading');
  setLoadingStatus('Connecting to API…');

  const healthRes = await window.chikku.api.healthCheck();
  if (!healthRes.healthy) {
    showLoadingError('API is not available.\nMake sure the saigonbot server is running.');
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
  // Whisper warmup runs in main process simultaneously — we wait for the event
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
  await delay(600); // let page render before speaking
  speak("Hello! I'm Chikku, your Hotel Saigon assistant. How can I help you today?");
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

    // Let the OS pick the native sample rate (macOS uses 44100 or 48000)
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
    setStatus('recording', '⏺ Recording… press again to stop');
    ui.btnMic.textContent = '⏹';
    ui.btnMic.classList.add('recording');
    log('info', `Recording started — native sample rate: ${state.audioContext.sampleRate}Hz`);
  } catch (err) {
    log('error', `Mic access error: ${err.message}`);
    setStatus('', `⚠ Microphone error: ${err.message}`);
  }
}

async function stopRecording() {
  if (!state.isRecording) return;

  state.isRecording = false;
  ui.btnMic.textContent = '🎤';
  ui.btnMic.classList.remove('recording');

  const nativeSampleRate = state.audioContext?.sampleRate || 44100;

  // Tear down audio pipeline
  state.scriptProcessor?.disconnect();
  state.mediaStream?.getTracks().forEach((t) => t.stop());
  await state.audioContext?.close().catch(() => {});

  const chunks = state.pcmChunks;
  state.pcmChunks = [];

  if (chunks.length === 0) {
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
  ui.btnMic.classList.add('disabled');
  setStatus('thinking', '🔍 Transcribing speech…');

  const sttRes = await window.chikku.stt.transcribe(wavUint8);

  if (!sttRes.success || !sttRes.text) {
    setStatus('', sttRes.error || 'Could not understand speech — try again');
    state.isProcessing = false;
    ui.btnMic.classList.remove('disabled');
    return;
  }

  const query = sttRes.text;
  showLiveQuery(query);
  appendUserMessage(query);

  setStatus('thinking', '⏳ Getting response…');
  const thinkingEl = appendThinking();

  const apiRes = await window.chikku.api.sendMessage(query, state.conversationId);

  thinkingEl.remove();
  hideLiveQuery();

  if (!apiRes.success || !apiRes.result) {
    const errMsg = '⚠ Sorry, I couldn\'t reach the server. Please try again.';
    appendBotMessage(errMsg);
    speak(errMsg);
    setStatus('', 'API error — try again');
  } else {
    const { response, items } = apiRes.result;
    appendBotMessage(response, items);
    speak(response);                          // 🔊 speak the response
    state.messageCount++;
    await window.chikku.session.update(state.messageCount);
    setStatus('success', '✓ Ready — press mic to speak');
  }

  state.isProcessing = false;
  ui.btnMic.classList.remove('disabled');
}

// ─── Chat UI helpers ──────────────────────────────────────────────────────────

function appendUserMessage(text) {
  const row = document.createElement('div');
  row.className = 'msg-row user';
  row.innerHTML = `<div class="user-bubble">${escHtml(text)}</div>`;
  ui.chatDisplay.appendChild(row);
  scrollChat();
}

function appendBotMessage(text, items) {
  const row = document.createElement('div');
  row.className = 'msg-row bot';

  let itemsHtml = '';
  if (items && items.length > 0) {
    const rows = items.map((item) => `
      <div class="item-row">
        <div>
          <div class="item-name">${escHtml(item.name || '')}</div>
          <div class="item-section">${escHtml(item.section || '')}</div>
          <div class="item-tags">${(item.tags || []).map((t) => `<span class="tag">${escHtml(t)}</span>`).join('')}</div>
        </div>
        <div class="item-price">${item.price ? `${item.price.toLocaleString()} ${item.currency || 'VND'}` : ''}</div>
      </div>
    `).join('');
    itemsHtml = `<div class="items-list">${rows}</div>`;
  }

  row.innerHTML = `<div class="bot-bubble">${renderMarkdown(text)}${itemsHtml}</div>`;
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

  // Split into blocks on double newlines (paragraphs / list groups)
  const blocks = text.split(/\n{2,}/);

  const rendered = blocks.map((block) => {
    const lines = block.split('\n');

    // Bullet list block
    if (lines.every((l) => /^\s*[-*]\s/.test(l) || l.trim() === '')) {
      const items = lines
        .filter((l) => /^\s*[-*]\s/.test(l))
        .map((l) => `<li>${inlineMarkdown(l.replace(/^\s*[-*]\s/, ''))}</li>`)
        .join('');
      return `<ul>${items}</ul>`;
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
    const joined = lines.map((l) => inlineMarkdown(l)).join('<br>');
    return `<p>${joined}</p>`;
  });

  return rendered.join('');
}

/** Apply inline markdown: **bold**, *italic*, `code` */
function inlineMarkdown(text) {
  return escHtml(text)
    // **bold**
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // *italic*  (single star, not part of bold)
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
    // `code`
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

function appendThinking() {
  const row = document.createElement('div');
  row.className = 'msg-row bot';
  row.innerHTML = `<div class="thinking"><span></span><span></span><span></span></div>`;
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
}

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Button events ────────────────────────────────────────────────────────────

ui.btnMic.addEventListener('click', async () => {
  if (ui.btnMic.classList.contains('disabled')) return;
  if (state.isRecording) {
    await stopRecording();
  } else {
    await startRecording();
  }
});

ui.btnExit.addEventListener('click', () => {
  window.close();
});

ui.btnNewChat.addEventListener('click', async () => {
  if (state.isRecording) await stopRecording();
  state.isProcessing = true;
  ui.btnMic.classList.add('disabled');
  setStatus('thinking', 'Creating new conversation…');

  const convRes = await window.chikku.api.newConversation();
  if (convRes.success && convRes.conversationId) {
    state.conversationId = convRes.conversationId;
    state.messageCount = 0;
    await window.chikku.session.save(state.conversationId, 0);
    // Clear chat
    ui.chatDisplay.innerHTML = `
      <div class="welcome-msg">
        <span class="bot-bubble">👋 Hello! I'm Chikku, your Hotel Saigon assistant.<br>Press the microphone button and speak your question.</span>
      </div>`;
    setStatus('success', '✓ New conversation started');
  } else {
    setStatus('', 'Could not create new conversation');
  }

  state.isProcessing = false;
  ui.btnMic.classList.remove('disabled');
});

// ─── Whisper events from main process ─────────────────────────────────────────

window.chikku.on('whisper:ready', () => {
  state.whisperReady = true;
  log('info', 'Whisper model ready');
});

window.chikku.on('whisper:error', (errMsg) => {
  log('error', `Whisper error: ${errMsg}`);
  // App still works for text but STT will fail gracefully
});

// ─── Text-to-Speech (native subprocess via main process) ─────────────────────

/** Speak text — delegates to main process (say on mac, Piper on Linux/Pi). */
function speak(text) {
  if (!state.ttsEnabled) return;
  window.chikku.tts.speak(text); // fire-and-forget; main process manages queue
}

/** Stop TTS immediately (called when user starts recording). */
function stopSpeaking() {
  window.chikku.tts.stop();
}

// Mute / unmute button
ui.btnMute.addEventListener('click', () => {
  state.ttsEnabled = !state.ttsEnabled;
  window.chikku.tts.setEnabled(state.ttsEnabled);
  if (!state.ttsEnabled) {
    ui.btnMute.textContent = '🔇 Muted';
    ui.btnMute.classList.add('muted');
  } else {
    ui.btnMute.textContent = '🔊 Voice';
    ui.btnMute.classList.remove('muted');
  }
});

// ─── Utils ────────────────────────────────────────────────────────────────────

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Boot sequence ────────────────────────────────────────────────────────────

(async () => {
  showPage('splash');
  await delay(5000);          // splash duration
  await runLoading();
})();
