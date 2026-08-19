'use strict';

const axios = require('axios');
const logger = require('./logger');

const BASE_URL = (process.env.API_BASE_URL || 'http://192.168.0.106:8000').replace(/\/$/, '');
const TIMEOUT_MS = parseInt(process.env.API_TIMEOUT || '180') * 1000;
const RETRY_ATTEMPTS = parseInt(process.env.API_RETRY_ATTEMPTS || '3');
const RETRY_DELAY_MS = parseInt(process.env.API_RETRY_DELAY || '2') * 1000;

class APIClient {
  constructor() {
    this.http = axios.create({
      baseURL: BASE_URL,
      timeout: TIMEOUT_MS,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    });
    logger.info(`APIClient initialized: ${BASE_URL}`);
  }

  async healthCheck() {
    try {
      const res = await this.http.get('/health', { timeout: 5000 });
      // Accept any status that isn't explicitly "unhealthy" (servers return "healthy" or "ok")
      const status = res.data?.status;
      return status && status !== 'unhealthy';
    } catch {
      return false;
    }
  }

  async createConversation() {
    const res = await this.http.post('/conversation/new');
    const id = res.data?.conversation_id || null;
    logger.info(`Created conversation: ${id}`);
    return id;
  }

  /**
   * @param {string} query
   * @param {string|null} conversationId
   * @param {string|null} [language] language the question was asked in, so the
   *   backend translates for retrieval and answers back in the same one
   */
  async sendMessage(query, conversationId, language = null, topK = null, rerankK = null) {
    const start = Date.now();
    const res = await this.http.post('/chat/text', {
      query,
      conversation_id: conversationId,
      language,
      top_k: topK,
      rerank_k: rerankK,
    });
    logger.info(`API response in ${((Date.now() - start) / 1000).toFixed(2)}s`);
    return res.data;
  }

  /**
   * Consume POST /chat/stream (Server-Sent Events).
   *
   * The backend emits, in order: one `language` event, one `items` event, then
   * `token` events as the LLM produces them, periodic `text` snapshots, and
   * finally `done`. `onEvent` is called once per parsed event.
   *
   * `language` arrives first and separately because the caller needs it before
   * the first token: it selects the TTS voice, and the backend may have resolved
   * a different language than the client guessed.
   *
   * Deliberately not wrapped in sendMessageWithRetry: a stream that fails
   * halfway has already delivered tokens, so replaying it would duplicate them.
   * The caller falls back to /chat/text instead.
   *
   * @param {string} query
   * @param {string|null} conversationId
   * @param {string|null} language
   * @param {(event: object) => void} onEvent
   * @param {AbortSignal} [signal]
   */
  async streamMessage(query, conversationId, language, onEvent, signal) {
    const start = Date.now();
    const res = await this.http.post(
      '/chat/stream',
      { query, conversation_id: conversationId, language, top_k: null, rerank_k: null },
      {
        responseType: 'stream',
        headers: { Accept: 'text/event-stream' },
        // No timeout: a long answer streams for longer than API_TIMEOUT, and
        // axios would abort mid-flight. Cancellation goes through `signal`.
        timeout: 0,
        signal,
      },
    );

    return new Promise((resolve, reject) => {
      let buf = '';

      res.data.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        // SSE frames are separated by a blank line. A chunk may split a frame,
        // so only complete frames are consumed and the remainder stays buffered.
        let sep;
        while ((sep = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try {
              onEvent(JSON.parse(payload));
            } catch (err) {
              logger.warn(`SSE parse failed: ${err.message}`);
            }
          }
        }
      });

      res.data.on('end', () => {
        logger.info(`Stream finished in ${((Date.now() - start) / 1000).toFixed(2)}s`);
        resolve();
      });
      res.data.on('error', reject);
    });
  }

  async sendMessageWithRetry(query, conversationId, language = null) {
    let lastErr;
    for (let i = 0; i < RETRY_ATTEMPTS; i++) {
      try {
        const result = await this.sendMessage(query, conversationId, language);
        if (result) return result;
      } catch (err) {
        lastErr = err;
        logger.warn(`API attempt ${i + 1}/${RETRY_ATTEMPTS} failed: ${err.message}`);
        if (i < RETRY_ATTEMPTS - 1) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }
    }
    throw lastErr || new Error('All API retry attempts failed');
  }
}

module.exports = APIClient;
