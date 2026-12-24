import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXCLUDED_SCHEME_RE =
  /^(?:devtools:\/\/|(?:data|about|chrome(?:-extension)?|edge|blob|plugin|agy-[a-z0-9_-]*):)/i;
const LAUNCHPAD_TITLE_RE = /^(?:untitled|launchpad)$/i;
const LAUNCHPAD_URL_RE = /\/launchpad(?:\.html)?(?:[?#]|$)/i;
const SWARM_BOARD_RE = /swarm--swarm_board-\d+/i;
const LOOPBACK_HTTP_RE = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i;
const EXCLUDED_LOOPBACK_PATH_RE = /^\/(?:viewer|sandbox|stream|api|scene-live|scene-files)(?:\/|$)/i;
const ANTIGRAVITY_SPA_ROUTE_RE = /^\/(?:c\/[0-9a-f-]{8,}|settings-standalone(?:\/|$)|workbench(?:\/|$))/i;
const SENSITIVE_URL_QUERY_RE =
  /([?&](?:token|auth|signature|key|secret|csrf|_workstationAccessToken|_cloudshellAccessToken)=)[^&\s#"']+/gi;

export function redactSensitiveUrl(rawUrl) {
  if (rawUrl === null || rawUrl === undefined) return '';
  return String(rawUrl)
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***@')
    .replace(SENSITIVE_URL_QUERY_RE, '$1<REDACTED>');
}

export function resolvePortFile({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
} = {}) {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  if (platform === 'win32') {
    const appData = env?.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  const configHome = env?.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(configHome, 'Antigravity', 'DevToolsActivePort');
}

function parsePortNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = parseInt(String(raw).trim(), 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

export async function discoverActivePort({
  portFile = null,
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 1500,
  verify = true,
} = {}) {
  let candidate = parsePortNumber(env?.AG_WE_CDP_PORT);

  if (!candidate) {
    const resolvedFile = portFile || resolvePortFile({ env, platform, homeDir });
    try {
      const text = fs.readFileSync(resolvedFile, 'utf8');
      const firstLine = text.split(/\r?\n/)[0] || '';
      candidate = parsePortNumber(firstLine);
    } catch {
      return null;
    }
  }

  if (!candidate) return null;
  if (!verify) return candidate;
  if (typeof fetchImpl !== 'function') return candidate;

  try {
    const res = await fetchImpl(`http://127.0.0.1:${candidate}/json/version`, {
      signal: AbortSignal.timeout(Math.max(250, Number(timeoutMs) || 1500)),
    });
    if (!res || !res.ok) return null;
    const info = await res.json();
    if (!info || typeof info !== 'object') return null;
    return candidate;
  } catch {
    return null;
  }
}

export function isEligibleTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;

  const lowUrl = url.toLowerCase();
  if (EXCLUDED_SCHEME_RE.test(lowUrl)) return false;
  if (SWARM_BOARD_RE.test(lowUrl) || SWARM_BOARD_RE.test(title)) return false;
  if (LAUNCHPAD_TITLE_RE.test(title) || LAUNCHPAD_URL_RE.test(lowUrl)) return false;

  if (lowUrl.startsWith('vscode-file://') || lowUrl.startsWith('app://')) {
    return true;
  }

  if (lowUrl.startsWith('file://')) {
    return /workbench|antigravity/i.test(lowUrl) || /\bantigravity\b/i.test(title);
  }

  const m = LOOPBACK_HTTP_RE.exec(url);
  if (!m) return false;

  const pathname = (m[3] || '/').toLowerCase();
  if (EXCLUDED_LOOPBACK_PATH_RE.test(pathname)) return false;

  if (/\bantigravity\b|反重力/i.test(title)) return true;
  if (!title || /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(title)) {
    return true;
  }
  if (/workbench/i.test(pathname) || ANTIGRAVITY_SPA_ROUTE_RE.test(pathname)) return true;
  return false;
}

export async function listEligiblePages(port, { fetchImpl = globalThis.fetch, timeoutMs = 3500 } = {}) {
  const validPort = parsePortNumber(port);
  if (!validPort || typeof fetchImpl !== 'function') return [];

  const res = await fetchImpl(`http://127.0.0.1:${validPort}/json/list`, {
    signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 3500)),
  });
  if (!res || !res.ok) {
    throw new Error(`CDP /json/list failed with status ${res?.status ?? 'unknown'}`);
  }
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  return targets.filter(isEligibleTarget);
}

export class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.onClose = null;

    ws.addEventListener('message', (evt) => {
      let msg;
      try {
        const raw = typeof evt.data === 'string' ? evt.data : String(evt.data ?? '');
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) {
          for (const cb of [...cbs]) {
            try {
              cb(msg.params, msg);
            } catch {}
          }
        }
        return;
      }
      const entry = msg.id && this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
    });

    const markClosed = (reason) => {
      if (this.closed) return;
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason || 'CDP connection closed'));
      }
      this.pending.clear();
      this.listeners.clear();
      if (typeof this.onClose === 'function') {
        try {
          this.onClose(reason);
        } catch {}
      }
    };

    ws.addEventListener('close', () => markClosed('CDP connection closed'));
    ws.addEventListener('error', () => markClosed('CDP socket error'));
  }

  static connect(wsUrl, optsOrTimeout = 3000) {
    const opts = typeof optsOrTimeout === 'number'
      ? { timeoutMs: optsOrTimeout }
      : (optsOrTimeout || {});
    const timeoutMs = Math.max(250, Number(opts.timeoutMs) || 3000);
    const WebSocketImpl = opts.WebSocketImpl || globalThis.WebSocket;
    if (typeof WebSocketImpl !== 'function') {
      return Promise.reject(new Error('Native WebSocket implementation unavailable'));
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try {
        ws = new WebSocketImpl(wsUrl);
      } catch (err) {
        reject(err);
        return;
      }
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error('CDP connect timeout'));
      }, timeoutMs);
      timer.unref?.();

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new CdpSession(ws));
      }, { once: true });

      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('CDP connect failed'));
      }, { once: true });
    });
  }

  send(method, params = {}, timeoutMs = 5000) {
    if (this.closed) {
      return Promise.reject(new Error('CDP connection closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timeout`));
      }, Math.max(250, Number(timeoutMs) || 5000));
      timer.unref?.();

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  on(method, callback) {
    if (!method || typeof callback !== 'function') return;
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(callback);
  }

  off(method, callback) {
    const set = this.listeners.get(method);
    if (!set) return;
    set.delete(callback);
    if (set.size === 0) this.listeners.delete(method);
  }

  async evaluate(expression, optsOrAwait = false, positionalTimeoutMs = 5000) {
    const opts = typeof optsOrAwait === 'object' && optsOrAwait !== null
      ? optsOrAwait
      : { awaitPromise: Boolean(optsOrAwait), timeoutMs: positionalTimeoutMs };
    const params = {
      expression,
      returnByValue: true,
      awaitPromise: Boolean(opts.awaitPromise),
    };
    if (typeof opts.contextId === 'number') {
      params.contextId = opts.contextId;
    }
    const res = await this.send('Runtime.evaluate', params, opts.timeoutMs || 5000);
    if (res && res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'CDP evaluation error');
    }
    return res && res.result ? res.result.value : undefined;
  }

  close() {
    if (this.closed) return;
    try {
      this.ws.close();
    } catch {}
  }
}
