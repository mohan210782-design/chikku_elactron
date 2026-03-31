'use strict';

const log = require('electron-log');

log.transports.file.level = 'info';
log.transports.console.level = process.env.ELECTRON_DEV ? 'debug' : 'info';
log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}';
log.transports.console.format = '[{h}:{i}:{s}] [{level}] {text}';

module.exports = log;
