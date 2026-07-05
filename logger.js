const fs = require('fs');
const path = require('path');

const LOG_FILE = path.join(__dirname, 'errors.log');
const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024; // 5MB max, then rotate

// ─── Internal Write ───────────────────────────────────────────────────────────
function _write(level, message, extra = '') {
  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] [${level}] ${message}${extra ? '\n' + extra : ''}\n`;

  // Rotate if too big
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_SIZE_BYTES) {
      fs.renameSync(LOG_FILE, LOG_FILE + '.old');
    }
    fs.appendFileSync(LOG_FILE, line);
  } catch (_) { /* silent */ }
}

// ─── Public API ───────────────────────────────────────────────────────────────
function logError(err, req = null, context = '') {
  const route = req ? `${req.method} ${req.url}` : (context || 'SYSTEM');
  const ip    = req ? (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?') : '127.0.0.1';
  const msg   = err?.message || String(err);
  const stack = err?.stack   || '';
  console.error(`[ERROR] ${route} [${ip}]: ${msg}`);
  _write('ERROR', `[${route}] [IP:${ip}] ${msg}`, stack ? `STACK: ${stack}\n---` : '---');
}

function logInfo(message, context = '') {
  console.log(`[INFO] ${context}: ${message}`);
  _write('INFO', `[${context || 'APP'}] ${message}`);
}

function logSecurity(message, ip = '?') {
  console.warn(`[SECURITY] [IP:${ip}]: ${message}`);
  _write('SECURITY', `[IP:${ip}] ${message}`, '---');
}

// Returns array of recent log blocks (newest first)
function getRecentErrors(max = 50) {
  try {
    if (!fs.existsSync(LOG_FILE)) return [];
    const content = fs.readFileSync(LOG_FILE, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);
    return lines.slice(-max).reverse();
  } catch (e) {
    return [`[Logger read error: ${e.message}]`];
  }
}

// Clear log file (admin only)
function clearLog() {
  try { fs.writeFileSync(LOG_FILE, ''); } catch (_) {}
}

module.exports = { logError, logInfo, logSecurity, getRecentErrors, clearLog };
