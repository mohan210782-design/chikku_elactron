const AVATAR_STATES = Object.freeze({
  IDLE:      'IDLE',
  LISTENING: 'LISTENING',
  THINKING:  'THINKING',
  SPEAKING:  'SPEAKING',
  ERROR:     'ERROR',
});

const DEFAULT_OPTIONS = {
  transitionMs: 300,
  overlayElement: null,
  statusElement:  null,
  // 'canvas' = WebGL chroma-key compositing (GPU green-screen removal)
  // 'video'  = native <video> for WebM/MP4 with real alpha channel
  renderMode: 'canvas',
  videoSources: {
    IDLE:      'assets/videos/idle-state-green.mp4',
    LISTENING: 'assets/videos/idle-state-green.mp4',
    THINKING:  'assets/videos/idle-state-green.mp4',
    SPEAKING:  'assets/videos/speaking-state-green.mp4',
  },
  // ── Chroma-key parameters (used when renderMode === 'canvas') ──────────
  chromaKey: {
    similarity:    0.05,     // 0-1: how close to key color before becoming transparent
    blend:         0.00,     // 0-0.5: smoothness / edge falloff
    spillSuppress: 1.00,     // 0-1: green spill / despill strength
    keyColor:      '#00c512', // hex color of the green screen
  },
};

// ── WebGL Shader Sources ──────────────────────────────────────────────────────

const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const CHROMA_KEY_FRAGMENT_SRC = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uVideo;
uniform vec3 uKeyColor;
uniform float uSimilarity;
uniform float uBlend;
uniform float uSpill;

void main() {
  vec4 fgColor = texture2D(uVideo, vUv);

  // Distance from key colour, normalised to [0, 1]
  float dist = distance(fgColor.rgb, uKeyColor) / sqrt(3.0);

  // Alpha from chroma key (smoothstep for soft edges)
  float alpha = smoothstep(uSimilarity, uSimilarity + uBlend, dist);

  // Despill: suppress green bleed at edges
  vec3 rgb = fgColor.rgb;
  float avgRB = (rgb.r + rgb.b) * 0.5;
  rgb.g = mix(min(rgb.g, avgRB), rgb.g, alpha * uSpill + (1.0 - uSpill));

  // Output with straight alpha — canvas is transparent,
  // CSS background shows through where alpha == 0.
  gl_FragColor = vec4(rgb, alpha);
}`;

// ── Helpers ───────────────────────────────────────────────────────────────────

function hexToRgb(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return [r, g, b];
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[AVATAR] Shader compile error:', gl.getShaderInfoLog(shader));
  }
  return shader;
}

// ── AvatarManager ─────────────────────────────────────────────────────────────

/**
 * AvatarManager — dual-slot WebGL chroma-key compositing
 *
 * Uses green-screen MP4 videos rendered through WebGL shaders for GPU-accelerated
 * background removal on Android WebView. The shader outputs straight alpha so the
 * canvas itself is transparent and the page/CSS background shows through.
 *
 * Architecture:
 *   - Two hidden <video> elements serve as frame sources.
 *   - Two <canvas> elements render the chroma-keyed output via WebGL.
 *   - Only the active canvas runs a requestAnimationFrame draw loop.
 *   - Crossfade between slots via CSS opacity transition on <canvas>.
 */
class AvatarManager {
  constructor(options = {}) {
    this.options = {
      ...DEFAULT_OPTIONS,
      ...options,
      videoSources: { ...DEFAULT_OPTIONS.videoSources, ...(options.videoSources || {}) },
      chromaKey: {
        ...DEFAULT_OPTIONS.chromaKey,
        ...(options.chromaKey || {}),
      },
    };
    this.renderMode = this.options.renderMode === 'video' ? 'video' : 'canvas';
    this.container = null;
    this.slots     = [];          // { video, canvas, animFrameId, gl, program, videoTex, uKeyColor, uSimilarity, uBlend, uSpill }
    this.current   = AVATAR_STATES.IDLE;
    this.objectUrls = new Map();
    this.boundResumePlayback = () => { this.resumePlayback(); };
  }

  /**
   * @param {HTMLElement} containerElement  – the render-space div
   */
  init(containerElement) {
    if (!(containerElement instanceof HTMLElement)) {
      throw new Error('AvatarManager requires a container element');
    }

    this.container = containerElement;
    this.container.dataset.avatarReady = 'true';
    this.container.dataset.avatarState = this.current.toLowerCase();
    this.container.style.setProperty('--avatar-crossfade-ms', `${this.options.transitionMs}ms`);

    this.slots = this.collectSlots(containerElement);
    const slotA = this.slots[0];
    const slotB = this.slots[1];

    if (this.renderMode === 'video') {
      // Native video mode: show videos, hide canvases
      slotA.canvas.style.display = 'none';
      slotB.canvas.style.display = 'none';
      slotA.video.style.display = 'block';
      slotB.video.style.display = 'block';
      slotA.video.classList.add('is-active');
      slotA.video.dataset.avatarRole = this.current.toLowerCase();
      slotB.video.classList.remove('is-active');
      slotB.video.dataset.avatarRole = AVATAR_STATES.SPEAKING.toLowerCase();
    } else {
      // WebGL canvas mode: hide videos, show canvases
      slotA.video.style.display = 'none';
      slotB.video.style.display = 'none';
      slotA.canvas.style.display = 'block';
      slotB.canvas.style.display = 'block';
      slotA.canvas.classList.add('is-active');
      slotA.canvas.dataset.avatarRole = this.current.toLowerCase();
      slotB.canvas.classList.remove('is-active');
      slotB.canvas.dataset.avatarRole = AVATAR_STATES.SPEAKING.toLowerCase();

      // Initialise WebGL for both slots
      this.initWebGL(slotA);
      this.initWebGL(slotB);

      this.startDrawLoop(slotA);
    }

    this.attachPlaybackRecovery(slotA.video);
    this.attachPlaybackRecovery(slotB.video);

    const basePromise = this.loadVideoSource(slotA.video, this.getBaseSource()).then(() => {
      this.ensurePlayback(slotA.video);
    });
    const overlayPromise = this.loadVideoSource(slotB.video,
      this.options.videoSources[AVATAR_STATES.SPEAKING]);
    Promise.all([basePromise, overlayPromise]).catch(() => {});

    document.addEventListener('visibilitychange', this.boundResumePlayback);
    window.addEventListener('pageshow', this.boundResumePlayback);
    window.addEventListener('focus', this.boundResumePlayback);

    this.setStatus('');
    return this;
  }

  // ── Slot management ─────────────────────────────────────────────────────

  collectSlots(containerElement) {
    const videos = Array.from(containerElement.querySelectorAll('.avatar-video-src'));
    const canvases = Array.from(containerElement.querySelectorAll('.avatar-canvas'));

    while (videos.length < 2) {
      const v = document.createElement('video');
      v.className = 'avatar-video-src';
      containerElement.appendChild(v);
      videos.push(v);
    }
    while (canvases.length < 2) {
      const c = document.createElement('canvas');
      c.className = 'avatar-canvas';
      containerElement.appendChild(c);
      canvases.push(c);
    }

    return videos.slice(0, 2).map((video, index) => {
      const canvas = canvases[index];
      video.defaultMuted = true;
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.controls = false;
      video.setAttribute('muted', '');
      video.setAttribute('autoplay', '');
      video.setAttribute('loop', '');
      video.setAttribute('playsinline', '');
      canvas.classList.toggle('is-active', index === 0);
      return { video, canvas, animFrameId: 0 };
    });
  }

  getBaseSlot()    { return this.slots[0] || null; }
  getOverlaySlot() { return this.slots[1] || null; }
  getBaseVideo()   { return this.slots[0]?.video || null; }
  getOverlayVideo(){ return this.slots[1]?.video || null; }
  getBaseSource()  { return this.options.videoSources[AVATAR_STATES.IDLE]; }

  // ── WebGL initialisation ─────────────────────────────────────────────────

  /**
   * Create a WebGL context, compile shaders, and set up geometry for a slot.
   * Idempotent — skips if the slot already has a GL context.
   */
  initWebGL(slot) {
    if (!slot || !slot.canvas) return;
    if (slot.gl) return; // already initialised

    const canvas = slot.canvas;
    const gl = canvas.getContext('webgl', {
      premultipliedAlpha: false,
      alpha: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      console.warn('[AVATAR] WebGL not supported — chroma-key disabled');
      slot.gl = null;
      return;
    }
    slot.gl = gl;

    // Compile & link shader program
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, CHROMA_KEY_FRAGMENT_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[AVATAR] Program link error:', gl.getProgramInfoLog(prog));
    }
    gl.useProgram(prog);
    slot.program = prog;

    // Full-screen quad geometry
    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    // Uniform locations
    slot.uKeyColor   = gl.getUniformLocation(prog, 'uKeyColor');
    slot.uSimilarity = gl.getUniformLocation(prog, 'uSimilarity');
    slot.uBlend      = gl.getUniformLocation(prog, 'uBlend');
    slot.uSpill      = gl.getUniformLocation(prog, 'uSpill');

    // Apply chroma-key defaults
    this.applyChromaParams(slot);

    // Create video-frame texture (unit 0)
    const videoTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    slot.videoTex = videoTex;

    // Bind texture sampler
    const uVideoLoc = gl.getUniformLocation(prog, 'uVideo');
    gl.uniform1i(uVideoLoc, 0);
  }

  /**
   * Push current chroma-key options to a slot's WebGL uniforms.
   */
  applyChromaParams(slot) {
    if (!slot || !slot.gl || !slot.program) return;
    const gl = slot.gl;
    gl.useProgram(slot.program);

    const ck = this.options.chromaKey;
    const [r, g, b] = hexToRgb(ck.keyColor);

    gl.uniform3f(slot.uKeyColor, r, g, b);
    gl.uniform1f(slot.uSimilarity, ck.similarity);
    gl.uniform1f(slot.uBlend, ck.blend);
    gl.uniform1f(slot.uSpill, ck.spillSuppress);
  }

  // ── Draw loop (WebGL chroma-key) ────────────────────────────────────────

  /**
   * Start the requestAnimationFrame draw loop for a slot.
   *
   * Each frame uploads the video to a WebGL texture, runs the chroma-key
   * shader, and draws to the canvas — all on the GPU.
   */
  startDrawLoop(slot) {
    if (!slot || !slot.video || !slot.canvas) return;
    if (slot.animFrameId) return;

    const draw = () => {
      if (!this.container) return;

      const active = slot.canvas.classList.contains('is-active');
      // When the canvas loses .is-active, stop the draw loop. The last
      // rendered frame stays visible while CSS opacity fades it out.
      if (!active) { slot.animFrameId = 0; return; }

      const video = slot.video;
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        slot.animFrameId = requestAnimationFrame(draw);
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) { slot.animFrameId = requestAnimationFrame(draw); return; }

      const canvas = slot.canvas;
      const dpr = window.devicePixelRatio || 1;
      const outW = vw * dpr;
      const outH = vh * dpr;

      if (canvas.width !== outW || canvas.height !== outH) {
        canvas.width = outW;
        canvas.height = outH;
      }

      // ── WebGL path ──
      if (slot.gl && slot.program) {
        const gl = slot.gl;
        gl.viewport(0, 0, outW, outH);

        // Upload current video frame to texture unit 0
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, slot.videoTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      slot.animFrameId = requestAnimationFrame(draw);
    };

    slot.animFrameId = requestAnimationFrame(draw);
  }

  stopDrawLoop(slot) {
    if (!slot || !slot.animFrameId) return;
    cancelAnimationFrame(slot.animFrameId);
    slot.animFrameId = 0;
  }

  // ── Video loading ───────────────────────────────────────────────────────

  async fetchAsObjectURL(src) {
    if (!src) return null;
    const cached = this.objectUrls.get(src);
    if (cached) return cached;

    const MAX_ATTEMPTS = 3;
    let lastErr = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${src}`);
        const buffer = await res.arrayBuffer();
        const blob = new Blob([buffer], { type: 'video/mp4' });
        const objectUrl = URL.createObjectURL(blob);
        this.objectUrls.set(src, objectUrl);
        return objectUrl;
      } catch (err) {
        lastErr = err;
        if (attempt < MAX_ATTEMPTS) {
          const delay = 200 * Math.pow(2, attempt - 1);
          console.warn(`[AVATAR] fetch failed (${attempt}/${MAX_ATTEMPTS})`, src);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }
    throw lastErr || new Error(`Failed to fetch ${src}`);
  }

  async loadVideoSource(video, src) {
    if (!video) return;
    if (video.dataset.avatarSrc === src) {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return;
      return this.waitForReadable(video);
    }
    return this.assignVideoSource(video, src);
  }

  async assignVideoSource(video, src) {
    this.cancelSourceRetry(video);
    video.dataset.avatarSrc = src;
    try {
      const objectUrl = await this.fetchAsObjectURL(src);
      if (video.dataset.avatarSrc !== src) return;
      if (!objectUrl) throw new Error(`No URL for ${src}`);
      video.src = objectUrl;
      video.load();
    } catch {
      // Electron loads the renderer over file://, where fetch() is blocked by
      // CORS. The <video> element itself can still read the file directly, so
      // fall back to a plain src assignment before giving up.
      if (video.dataset.avatarSrc !== src) return;
      try {
        video.src = src;
        video.load();
      } catch {
        this.scheduleSourceRetry(video, src, 1);
        return;
      }
    }
    return this.waitForReadable(video).catch(() => {
      this.scheduleSourceRetry(video, src, 1);
    });
  }

  waitForReadable(video) {
    return new Promise((resolve, reject) => {
      if (!video) { resolve(); return; }
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) { resolve(); return; }
      let settled = false;
      const onReady = () => { if (settled) return; settled = true; cleanup(); resolve(); };
      const onErr   = () => { if (settled) return; settled = true; cleanup(); reject(new Error('video load error')); };
      const cleanup = () => {
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('playing', onReady);
        video.removeEventListener('error', onErr);
      };
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('playing', onReady);
      video.addEventListener('error', onErr);
    });
  }

  cancelSourceRetry(video) {
    const timer = Number(video.dataset.avatarRetryTimer || 0);
    if (timer) window.clearTimeout(timer);
    delete video.dataset.avatarRetryTimer;
    delete video.dataset.avatarRetryAttempt;
  }

  scheduleSourceRetry(video, src, attempt) {
    if (!video || video.dataset.avatarSrc !== src) return;
    const delay = Math.min(8000, 500 * Math.pow(2, attempt - 1));
    console.warn('[AVATAR] retry', { src, attempt, delayMs: delay });
    const timer = window.setTimeout(() => {
      delete video.dataset.avatarRetryTimer;
      if (video.dataset.avatarSrc !== src) return;
      this.revokeObjectUrl(src);
      this.assignVideoSource(video, src).then(() => {
        delete video.dataset.avatarRetryAttempt;
        this.ensurePlayback(video);
      }).catch(() => {
        if (attempt < 6) this.scheduleSourceRetry(video, src, attempt + 1);
      });
    }, delay);
    video.dataset.avatarRetryTimer = String(timer);
    video.dataset.avatarRetryAttempt = String(attempt);
  }

  ensurePlayback(video) {
    if (!video) return;
    video.play().catch(() => {});
  }

  isSlotVisibleForCurrentState(slot) {
    if (this.current === AVATAR_STATES.SPEAKING) return slot === this.getOverlaySlot();
    return slot === this.getBaseSlot();
  }

  attachPlaybackRecovery(video) {
    if (!video || video.dataset.avatarRecoveryBound === 'true') return;
    const slot = this.slots.find((s) => s.video === video);
    if (!slot) return;

    const recover = () => {
      if (!this.container || document.visibilityState === 'hidden') return;
      if (!this.isSlotVisibleForCurrentState(slot)) return;
      this.ensurePlayback(video);
      this.startDrawLoop(slot);
    };

    for (const e of ['loadeddata', 'canplay', 'canplaythrough', 'playing'])
      video.addEventListener(e, recover);

    video.addEventListener('pause', () => {
      if (!this.isSlotVisibleForCurrentState(slot)) return;
      window.setTimeout(recover, 60);
    });

    video.addEventListener('error', () => {
      const src = video.dataset.avatarSrc;
      if (!src) return;
      this.scheduleSourceRetry(video, src, (Number(video.dataset.avatarRetryAttempt) || 0) + 1);
    });

    video.dataset.avatarRecoveryBound = 'true';
  }

  resumePlayback() {
    const baseSlot = this.getBaseSlot();
    const overlaySlot = this.getOverlaySlot();
    if (overlaySlot && this.current === AVATAR_STATES.SPEAKING) {
      this.ensurePlayback(overlaySlot.video);
      this.startDrawLoop(overlaySlot);
      return;
    }
    if (baseSlot) { this.ensurePlayback(baseSlot.video); this.startDrawLoop(baseSlot); }
    if (overlaySlot) this.ensurePlayback(overlaySlot.video);
  }

  revokeObjectUrl(src) {
    const url = this.objectUrls.get(src);
    if (url) { URL.revokeObjectURL(url); this.objectUrls.delete(src); }
  }

  resetVideo(video) {
    if (!video) return;
    this.cancelSourceRetry(video);
    const src = video.dataset.avatarSrc;
    if (src) this.revokeObjectUrl(src);
    video.pause();
    video.removeAttribute('src');
    delete video.dataset.avatarSrc;
    video.load();
  }

  // ── State transitions ────────────────────────────────────────────────────

  setState(nextState) {
    if (!AVATAR_STATES[nextState]) throw new Error(`Unsupported state: ${nextState}`);
    if (this.current === nextState) return this.current;

    const base = this.getBaseSlot();
    const overlay = this.getOverlaySlot();

    // Pick the visible element based on render mode
    const getEl = (slot) => this.renderMode === 'video' ? slot.video : slot.canvas;

    if (nextState === AVATAR_STATES.SPEAKING) {
      if (overlay) {
        getEl(overlay).dataset.avatarRole = nextState.toLowerCase();
        const reveal = () => {
          const el = getEl(overlay);
          if (el.classList.contains('is-active')) return;
          const ov = overlay.video;
          if (Number.isFinite(ov.duration) && ov.duration > 0) try { ov.currentTime = 0; } catch (_) {}
          this.ensurePlayback(ov);
          el.classList.add('is-active');
          if (this.renderMode === 'canvas') this.startDrawLoop(overlay);
          if (base) { getEl(base).classList.remove('is-active'); if (this.renderMode === 'canvas') this.stopDrawLoop(base); base.video.pause(); }
        };

        const ov = overlay.video;
        if (ov.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
          reveal();
        } else {
          const src = this.options.videoSources[AVATAR_STATES.SPEAKING];
          (ov.dataset.avatarSrc === src ? Promise.resolve() : this.loadVideoSource(ov, src))
            .then(() => {
              if (this.current !== AVATAR_STATES.SPEAKING) return;
              this.ensurePlayback(ov);
              if (ov.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) reveal();
              else { ov.addEventListener('canplaythrough', reveal, { once: true }); ov.addEventListener('canplay', reveal, { once: true }); }
            }).catch(() => {});
        }
      }
    } else {
      if (base) {
        getEl(base).dataset.avatarRole = nextState.toLowerCase();
        this.ensurePlayback(base.video);
        getEl(base).classList.add('is-active');
        if (this.renderMode === 'canvas') this.startDrawLoop(base);
      }
      if (overlay) {
        getEl(overlay).classList.remove('is-active');
        if (this.renderMode === 'canvas') this.stopDrawLoop(overlay);
        const ov = overlay.video;
        if (Number.isFinite(ov.duration) && ov.duration > 0) { ov.pause(); ov.currentTime = 0; }
      }
    }

    this.current = nextState;
    if (this.container) this.container.dataset.avatarState = nextState.toLowerCase();
    return this.current;
  }

  setStatus(message, isError = false) {
    if (this.options.statusElement) {
      this.options.statusElement.textContent = message;
      this.options.statusElement.style.color = isError ? 'var(--red)' : '';
    }
  }

  hideOverlay() {
    if (this.options.overlayElement) this.options.overlayElement.classList.add('hidden');
  }

  // ── Cleanup ──────────────────────────────────────────────────────────────

  destroy() {
    document.removeEventListener('visibilitychange', this.boundResumePlayback);
    window.removeEventListener('pageshow', this.boundResumePlayback);
    window.removeEventListener('focus', this.boundResumePlayback);
    for (const slot of this.slots) {
      this.stopDrawLoop(slot);
      if (slot.video) this.resetVideo(slot.video);
      // Release WebGL resources
      if (slot.gl && slot.program) {
        try { slot.gl.deleteProgram(slot.program); } catch (_) {}
        if (slot.videoTex) try { slot.gl.deleteTexture(slot.videoTex); } catch (_) {}
        slot.gl = null;
        slot.program = null;
        slot.videoTex = null;
      }
    }
    for (const url of this.objectUrls.values()) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    this.slots = [];
    this.container = null;
  }
}

// Classic-script export (Electron loads renderer over file://, where ES modules are blocked).
window.AVATAR_STATES = AVATAR_STATES;
window.AvatarManager = AvatarManager;
