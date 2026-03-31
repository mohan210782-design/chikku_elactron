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

  async sendMessage(query, conversationId, topK = null, rerankK = null) {
    const start = Date.now();
    const res = await this.http.post('/chat/text', {
      query,
      conversation_id: conversationId,
      top_k: topK,
      rerank_k: rerankK,
    });
    logger.info(`API response in ${((Date.now() - start) / 1000).toFixed(2)}s`);
    return res.data;
  }

  async sendMessageWithRetry(query, conversationId) {
    let lastErr;
    for (let i = 0; i < RETRY_ATTEMPTS; i++) {
      try {
        const result = await this.sendMessage(query, conversationId);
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
