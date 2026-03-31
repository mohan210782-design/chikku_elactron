'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const logger = require('./logger');

class SessionManager {
  constructor() {
    const dataDir = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    this.sessionFile = path.join(dataDir, 'session.json');
    logger.info(`Session file: ${this.sessionFile}`);
  }

  load() {
    try {
      if (!fs.existsSync(this.sessionFile)) return null;
      return JSON.parse(fs.readFileSync(this.sessionFile, 'utf-8'));
    } catch (err) {
      logger.warn(`Could not load session: ${err.message}`);
      return null;
    }
  }

  save(conversationId, messageCount = 0) {
    const data = {
      conversation_id: conversationId,
      created_at: new Date().toISOString(),
      last_used: new Date().toISOString(),
      message_count: messageCount,
    };
    fs.writeFileSync(this.sessionFile, JSON.stringify(data, null, 2), 'utf-8');
    logger.info(`Session saved: ${conversationId}`);
  }

  update(messageCount) {
    const session = this.load();
    if (!session) return;
    session.last_used = new Date().toISOString();
    if (messageCount != null) session.message_count = messageCount;
    fs.writeFileSync(this.sessionFile, JSON.stringify(session, null, 2), 'utf-8');
  }

  getConversationId() {
    return this.load()?.conversation_id || null;
  }

  clear() {
    if (fs.existsSync(this.sessionFile)) fs.unlinkSync(this.sessionFile);
  }
}

module.exports = SessionManager;
