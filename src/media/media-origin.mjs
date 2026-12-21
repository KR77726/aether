/**
 * Independent Loopback Media Origin (`http://127.0.0.1:<ephemeralPort>`) &
 * `/scene-live/*` WebWallGL Renderer Static Asset Server.
 *
 * Why a dedicated loopback origin?
 *   1. Bandwidth isolation: 100-350MB `scene.pkg` files stream directly over loopback
 *      with Range/ETag/304 & live byte-progress accounting without competing with API JSON.
 *   2. Sandbox origin isolation: Web wallpapers run inside `sandbox="allow-scripts"`
 *      opaque-origin iframes (`Origin: null`). Serving them from an independent loopback
 *      origin with `ACAO: *` + `CORP: cross-origin` + injected WE shim/seed/storage/focus-guard/rAF-cap
 *      ensures zero same-origin privilege escalation against the Host API server.
 */

import { randomBytes } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mimeForFile } from './transcode.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DEFAULT_WEBWALLGL_DIR = resolve(__dirname, '..', 'webwallgl');
const DEFAULT_ENGINE_DIR = resolve(__dirname, '..', '..', 'node_modules', 'webwallgl');

const WEB_STORAGE_SUBPATH = '__we-storage';
const WEB_STORAGE_MAX_BYTES = 256 * 1024;
const WEB_STORAGE_MAX_KEYS = 512;
const WEB_STORAGE_WRITES_PER_SEC = 20;
const PAYLOAD_LEDGER_MAX = 64;

const INJECT_MARK = `data-we-host-${randomBytes(8).toString('hex')}`;

// ── HTML <img> / <video> crossorigin="anonymous" Rewriter ──────────────────

const CORS_ATTR = ' crossorigin="anonymous"';
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title']);
const RAW_CLOSE_RE = new Map();

function rawCloseRe(name) {
  let re = RAW_CLOSE_RE.get(name);
  if (!re) {
    re = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    RAW_CLOSE_RE.set(name, re);
  }
  return re;
}

function tagEndAt(html, from) {
  let quote = '';
  for (let i = from; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') return i + 1;
  }
  return html.length;
}

function parseTag(tagText) {
  const nameM = /^<([a-zA-Z][^\s/>]*)/.exec(tagText);
  if (!nameM) return null;
  const name = nameM[1].toLowerCase();
  const attrs = new Map();
  const n = tagText.length;
  let i = nameM[0].length;
  while (i < n) {
    while (i < n && /\s/.test(tagText[i])) i++;
    if (i >= n) break;
    const ch = tagText[i];
    if (ch === '>' || (ch === '/' && tagText[i + 1] === '>')) break;
    if (ch === '/') { i++; continue; }
    let j = i;
    while (j < n && !/[\s/>=]/.test(tagText[j])) j++;
    const rawName = tagText.slice(i, j);
    if (!rawName) { i++; continue; }
    const attr = rawName.toLowerCase();
    i = j;
    while (i < n && /\s/.test(tagText[i])) i++;
    let value = '';
    if (tagText[i] === '=') {
      i++;
      while (i < n && /\s/.test(tagText[i])) i++;
      const q = tagText[i];
      if (q === '"' || q === "'") {
        const close = tagText.indexOf(q, i + 1);
        value = close < 0 ? tagText.slice(i + 1) : tagText.slice(i + 1, close);
        i = close < 0 ? n : close + 1;
      } else {
        let k = i;
        while (k < n && !/[\s>]/.test(tagText[k])) k++;
        value = tagText.slice(i, k);
        i = k;
      }
    }
    if (!attrs.has(attr)) attrs.set(attr, value);
  }
  return { name, attrs };
}

function refIsSameOrigin(value) {
  const v = String(value == null ? '' : value).trim();
  if (!v || v[0] === '#' || v[0] === '/' || v[0] === '\\') return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) return false;
  return true;
}

function srcsetIsSameOrigin(value) {
  let seen = 0;
  for (const part of String(value == null ? '' : value).split(',')) {
    const url = part.trim().split(/\s+/)[0] || '';
    if (!url) continue;
    if (!refIsSameOrigin(url)) return false;
    seen++;
  }
  return seen > 0;
}

function* htmlTags(html, from = 0) {
  let i = from;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return;
    if (html.startsWith('<!--', lt)) {
      const stop = html.indexOf('-->', lt + 4);
      i = stop < 0 ? html.length : stop + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      i = tagEndAt(html, lt + 2);
      continue;
    }
    const closing = html.startsWith('</', lt);
    const end = tagEndAt(html, closing ? lt + 2 : lt + 1);
    const raw = html.slice(lt, end);
    const tag = parseTag(closing ? `<${raw.slice(2)}` : raw);
    if (!tag) { i = lt + 1; continue; }
    yield { start: lt, end, closing, tag };
    if (!closing && RAW_TEXT_ELEMENTS.has(tag.name)) {
      const closeRe = rawCloseRe(tag.name);
      closeRe.lastIndex = end;
      const m = closeRe.exec(html);
      i = m ? m.index : html.length;
      continue;
    }
    i = end;
  }
}

function hasForeignBase(html) {
  if (!/<base(?=[\s/>])/i.test(html)) return false;
  for (const t of htmlTags(html)) {
    if (t.closing || t.tag.name !== 'base') continue;
    const href = t.tag.attrs.get('href') || '';
    if (href && !refIsSameOrigin(href)) return true;
  }
  return false;
}

function videoSourcesAreSameOrigin(html, from) {
  const limit = Math.min(html.length, from + 2048);
  let seen = 0;
  let scanned = 0;
  for (const t of htmlTags(html, from)) {
    if (++scanned > 32 || t.start > limit) return false;
    if (t.closing) {
      if (t.tag.name === 'video') return seen > 0;
      continue;
    }
    if (t.tag.name !== 'source') continue;
    const src = t.tag.attrs.get('src');
    if (src === undefined || !refIsSameOrigin(src)) return false;
    seen++;
  }
  return false;
}

function mediaTagIsSameOrigin(tag, html, tagEnd) {
  const { attrs } = tag;
  if (tag.name === 'img') {
    let usable = 0;
    const src = attrs.get('src');
    if (src !== undefined) {
      if (!refIsSameOrigin(src)) return false;
      usable++;
    }
    const srcset = attrs.get('srcset');
    if (srcset !== undefined) {
      if (!srcsetIsSameOrigin(srcset)) return false;
      usable++;
    }
    return usable > 0;
  }
  const src = attrs.get('src');
  if (src !== undefined) {
    if (!refIsSameOrigin(src)) return false;
    const poster = attrs.get('poster');
    if (poster && !refIsSameOrigin(poster)) return false;
    return true;
  }
  return videoSourcesAreSameOrigin(html, tagEnd);
}

export function withMediaCrossOrigin(html) {
  const src = String(html == null ? '' : html);
  if (!/<(?:img|video)(?=[\s/>])/i.test(src)) return src;
  if (hasForeignBase(src)) return src;
  let out = null;
  let cursor = 0;
  for (const t of htmlTags(src)) {
    const raw = src.slice(t.start, t.end);
    if (
      t.closing
      || (t.tag.name !== 'img' && t.tag.name !== 'video')
      || t.tag.attrs.has('crossorigin')
      || !mediaTagIsSameOrigin(t.tag, src, t.end)
    ) {
      continue;
    }
    if (out === null) out = [];
    const nameEnd = /^<[a-zA-Z][^\s/>]*/.exec(raw)[0].length;
    out.push(src.slice(cursor, t.start), raw.slice(0, nameEnd) + CORS_ATTR + raw.slice(nameEnd));
    cursor = t.end;
  }
  if (out === null) return src;
  out.push(src.slice(cursor));
  return out.join('');
}

// ── WebWallGL Shim Extraction + Injected Guards & Bridges ──────────────────

function cookTemplateLiteral(raw) {
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e.length > 1) {
      return String.fromCodePoint(parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16));
    }
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === '\n' || e === '\r\n' || e === '\r') return '';
    return e in simple ? simple[e] : e;
  });
}

export function extractWebShimFromBundle(bundleText) {
  const m = /const shimSource = \x60((?:\\[\s\S]|[^\x60\\])*)\x60;/.exec(bundleText || '');
  return m && !/(^|[^\\])\$\{/.test(m[1]) ? cookTemplateLiteral(m[1]) : '';
}

function weFocusGuardInstall() {
  var w = window;
  if (w.__weFocusGuard) return;
  var guard = {
    calls: 0, blocked: 0, allowed: 0, installed: false, allow: false,
    elCalls: 0, elAllowed: 0, elBlocked: 0, elInstalled: false, svgInstalled: false,
    gestureAt: 0, gestureWindowMs: 1000, gestureIgnored: 0, injectDepth: 0,
  };
  w.__weFocusGuard = guard;
  try {
    var raw = w.focus;
    if (typeof raw === 'function') {
      var patched = function () {
        guard.calls += 1;
        if (guard.allow) { guard.allowed += 1; return raw.apply(this, arguments); }
        guard.blocked += 1;
        return undefined;
      };
      try { w.focus = patched; } catch {}
      if (w.focus !== patched) {
        try { Object.defineProperty(w, 'focus', { configurable: true, writable: true, value: patched }); } catch {}
      }
      guard.installed = w.focus === patched;
    }
  } catch {}
  try {
    var mark = function (ev) {
      if (guard.injectDepth > 0 || (ev && ev.isTrusted === true)) {
        guard.gestureAt = Date.now();
        return;
      }
      guard.gestureIgnored += 1;
    };
    try {
      var rawPush = w.__wePushPointer;
      if (typeof rawPush === 'function' && !rawPush.__weFocusGuardWrapped) {
        var wrappedPush = function () {
          guard.injectDepth += 1;
          try { return rawPush.apply(this, arguments); } finally { guard.injectDepth -= 1; }
        };
        wrappedPush.__weFocusGuardWrapped = true;
        w.__wePushPointer = wrappedPush;
      }
    } catch {}
    ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (evName) {
      try { w.addEventListener(evName, mark, true); } catch {}
    });
    var fenceProto = function (proto, key) {
      if (!proto || typeof proto.focus !== 'function') return;
      var orig = proto.focus;
      var fn = function () {
        guard.elCalls += 1;
        var fresh = guard.gestureAt > 0 && (Date.now() - guard.gestureAt) <= (guard.gestureWindowMs || 1000);
        if (guard.allow || fresh) { guard.elAllowed += 1; return orig.apply(this, arguments); }
        guard.elBlocked += 1;
      };
      try { proto.focus = fn; } catch {}
      if (proto.focus !== fn) {
        try { Object.defineProperty(proto, 'focus', { configurable: true, writable: true, value: fn }); } catch {}
      }
      guard[key] = proto.focus === fn;
    };
    if (w.HTMLElement && w.HTMLElement.prototype) fenceProto(w.HTMLElement.prototype, 'elInstalled');
    if (w.SVGElement && w.SVGElement.prototype) fenceProto(w.SVGElement.prototype, 'svgInstalled');
  } catch {}
}

function weFocusGuardSource() {
  return `(${weFocusGuardInstall.toString()})();`;
}

function weRafCapInstall() {
  var w = window;
  if (w.__weRafCapInstalled) return;
  w.__weRafCapInstalled = true;
  var origRaf = w.requestAnimationFrame ? w.requestAnimationFrame.bind(w) : null;
  var origCancel = w.cancelAnimationFrame ? w.cancelAnimationFrame.bind(w) : null;
  if (!origRaf || !origCancel) return;
  var targetFps = 0;
  var minInterval = 0;
  var nextId = 1;
  var pending = new Map();
  var lastRun = 0;
  var scheduled = false;

  function setFps(fps) {
    var n = Number(fps) || 0;
    targetFps = n > 0 && n < 120 ? n : 0;
    minInterval = targetFps > 0 ? (1000 / targetFps) : 0;
  }
  w.__weSetFps = setFps;
  w.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (d && typeof d === 'object' && d.type === 'we:setFps') setFps(d.fps);
  });

  function pump(ts) {
    scheduled = false;
    if (pending.size === 0) return;
    if (minInterval > 0 && lastRun > 0 && (ts - lastRun) < (minInterval - 1.5)) {
      scheduled = true;
      origRaf(pump);
      return;
    }
    lastRun = ts;
    var batch = Array.from(pending.entries());
    pending.clear();
    for (var i = 0; i < batch.length; i++) {
      try { batch[i][1](ts); } catch (err) {
        try { setTimeout(function (e) { throw e; }.bind(null, err), 0); } catch {}
      }
    }
  }

  w.requestAnimationFrame = function (cb) {
    if (typeof cb !== 'function') return 0;
    if (minInterval <= 0) return origRaf(cb);
    var id = nextId++;
    pending.set(id, cb);
    if (!scheduled) {
      scheduled = true;
      origRaf(pump);
    }
    return id;
  };
  w.cancelAnimationFrame = function (id) {
    if (pending.has(id)) {
      pending.delete(id);
      return;
    }
    origCancel(id);
  };
}

function weRafCapSource() {
  return `(${weRafCapInstall.toString()})();`;
}

function webStorageBootstrapSource(seed) {
  const seedJson = JSON.stringify({ localStorage: seed && typeof seed === 'object' ? seed : {} })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const subpath = JSON.stringify(WEB_STORAGE_SUBPATH);
  return `window.__weStorageSeed=${seedJson};(function(){try{`
    + `var w=window;var seed=w.__weStorageSeed&&typeof w.__weStorageSeed==="object"?w.__weStorageSeed:{};`
    + `var data=Object.create(null);var seedData=seed.localStorage&&typeof seed.localStorage==="object"?seed.localStorage:{};`
    + `for(var sk in seedData){if(Object.prototype.hasOwnProperty.call(seedData,sk)){try{data[sk]=String(seedData[sk]);}catch(e){}}}`
    + `function has(k){return Object.prototype.hasOwnProperty.call(data,k);}`
    + `var pending=false,timer=null;`
    + `function snapshot(){var o=Object.create(null);for(var k in data){if(has(k))o[k]=data[k];}return o;}`
    + `function flush(){timer=null;if(!pending)return;pending=false;try{`
    + `var root=w.__weSiteRoot;if(typeof root!=="string"||root.charAt(0)!=="/"){return;}`
    + `var url=root+${subpath};var body=JSON.stringify({storage:snapshot()});`
    + `if(typeof w.fetch==="function"){w.fetch(url,{method:"POST",headers:{"Content-Type":"text/plain;charset=UTF-8"},body:body,credentials:"omit",keepalive:true}).catch(function(){});}`
    + `}catch(e){}}`
    + `function schedule(){pending=true;if(timer!==null)return;try{timer=w.setTimeout(flush,200);}catch(e){flush();}}`
    + `var base={};`
    + `Object.defineProperty(base,"getItem",{configurable:true,enumerable:false,writable:true,value:function(k){k=String(k);return has(k)?data[k]:null;}});`
    + `Object.defineProperty(base,"setItem",{configurable:true,enumerable:false,writable:true,value:function(k,v){k=String(k);data[k]=String(v);schedule();}});`
    + `Object.defineProperty(base,"removeItem",{configurable:true,enumerable:false,writable:true,value:function(k){k=String(k);if(has(k)){delete data[k];schedule();}}});`
    + `Object.defineProperty(base,"clear",{configurable:true,enumerable:false,writable:true,value:function(){data=Object.create(null);schedule();}});`
    + `Object.defineProperty(base,"key",{configurable:true,enumerable:false,writable:true,value:function(i){var ks=Object.keys(data);var n=Number(i)||0;return n>=0&&n<ks.length?ks[n]:null;}});`
    + `Object.defineProperty(base,"length",{configurable:true,enumerable:false,get:function(){return Object.keys(data).length;}});`
    + `var store=typeof Proxy==="function"?new Proxy(base,{`
    + `get:function(t,p){if(typeof p!=="string"||p in t)return t[p];return has(p)?data[p]:undefined;},`
    + `set:function(t,p,v){if(typeof p!=="string"||p in t){t[p]=v;return true;}data[p]=String(v);schedule();return true;},`
    + `has:function(t,p){return (typeof p==="string"&&has(p))||(p in t);},`
    + `deleteProperty:function(t,p){if(typeof p==="string"&&has(p)){delete data[p];schedule();return true;}delete t[p];return true;},`
    + `ownKeys:function(){return Object.keys(data);},`
    + `getOwnPropertyDescriptor:function(t,p){if(typeof p==="string"&&has(p))return {configurable:true,enumerable:true,writable:true,value:data[p]};return Object.getOwnPropertyDescriptor(t,p);}`
    + `}):base;`
    + `try{Object.defineProperty(w,"localStorage",{configurable:true,enumerable:true,get:function(){return store;}});}catch(e){}`
    + `try{w.addEventListener("pagehide",flush);}catch(e){}`
    + `try{if(w.document&&w.document.addEventListener){w.document.addEventListener("visibilitychange",function(){if(w.document.visibilityState==="hidden")flush();});}}catch(e){}`
    + `}catch(e){}})();`;
}

function sanitizeWebStoragePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'storage must be a plain object' };
  }
  const entries = Object.entries(raw);
  if (entries.length > WEB_STORAGE_MAX_KEYS) {
    return { ok: false, error: `too many storage keys (max ${WEB_STORAGE_MAX_KEYS})` };
  }
  const clean = {};
  for (const [k, v] of entries) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const key = String(k).slice(0, 256);
    if (v === undefined) continue;
    clean[key] = v;
  }
  let serialized;
  try {
    serialized = JSON.stringify(clean);
  } catch {
    return { ok: false, error: 'storage is not JSON-serializable' };
  }
  if (Buffer.byteLength(serialized, 'utf8') > WEB_STORAGE_MAX_BYTES) {
    return { ok: false, error: 'storage exceeds 256KB limit' };
  }
  return { ok: true, data: clean };
}

function notModifiedSince(req, etag, mtimeMs) {
  const headers = (req && req.headers) || {};
  const inm = headers['if-none-match'];
  if (typeof inm === 'string' && inm.trim()) {
    const want = inm.split(',').map((s) => s.trim().replace(/^W\//, ''));
    return want.includes('*') || want.includes(String(etag).replace(/^W\//, ''));
  }
  const ims = headers['if-modified-since'];
  if (typeof ims === 'string' && ims.trim()) {
    const t = Date.parse(ims);
    if (Number.isFinite(t)) return Math.floor(Number(mtimeMs) / 1000) * 1000 <= t;
  }
  return false;
}

/**
 * Create the independent loopback Media Origin + `/scene-live/*` handler.
 */
export function createMediaOrigin({
  getInventoryService,
  getConfigStore,
  getWebWallGlDir,
  getEngineDir,
  onDiag,
  onLog,
} = {}) {
  const resolveVal = (v, fallback) => {
    try {
      const out = typeof v === 'function' ? v() : v;
      return out || fallback;
    } catch {
      return fallback;
    }
  };
  const log = (level, msg) => {
    try {
      if (typeof onLog === 'function') onLog(level, msg);
    } catch { /* ignore */ }
  };
  const diag = (tag, msg, level = 'info') => {
    try {
      if (typeof onDiag === 'function') onDiag(tag, msg, level);
    } catch { /* ignore */ }
  };

  let server = null;
  let port = null;
  let base = '';
  let startPromise = null;
  let webShimCache = '';
  const activeStreams = new Set();
  const fallbackWebStorage = new Map();
  const writeRateBudget = new Map();

  // Payload byte-progress ledger (per wallpaper token)
  const payloadLedger = new Map();
  const payloadOpen = new Map();
  let payloadTransferSeq = 0;

  function payloadEntry(token) {
    let entry = payloadLedger.get(token);
    if (!entry) {
      entry = {
        bytesServed: 0,
        totalBytes: 0,
        activeCount: 0,
        transfers: 0,
        completed: 0,
        lastChunkAt: 0,
      };
      payloadLedger.set(token, entry);
      while (payloadLedger.size > PAYLOAD_LEDGER_MAX) {
        const oldest = payloadLedger.keys().next().value;
        if (oldest === undefined) break;
        payloadLedger.delete(oldest);
      }
    } else {
      payloadLedger.delete(token);
      payloadLedger.set(token, entry);
    }
    return entry;
  }

  function payloadBegin(token, size) {
    const entry = payloadEntry(token);
    const id = ++payloadTransferSeq;
    entry.activeCount += 1;
    entry.transfers += 1;
    entry.totalBytes = Math.max(entry.totalBytes, Number(size) || 0);
    payloadOpen.set(id, { entry, settled: false });
    return id;
  }

  function payloadBytes(id, n) {
    const open = payloadOpen.get(id);
    if (!open || !n) return;
    open.entry.bytesServed += n;
    open.entry.lastChunkAt = Date.now();
  }

  function payloadSettle(id, completed) {
    const open = payloadOpen.get(id);
    if (!open || open.settled) return;
    open.settled = true;
    payloadOpen.delete(id);
    open.entry.activeCount = Math.max(0, open.entry.activeCount - 1);
    if (completed) open.entry.completed += 1;
  }

  function getPayloadProgress(token) {
    const key = String(token || '');
    const entry = key ? payloadLedger.get(key) : null;
    if (!entry) {
      return {
        ok: false,
        bytesServed: 0,
        totalBytes: 0,
        active: false,
        lastChunkAt: 0,
      };
    }
    return {
      ok: true,
      bytesServed: entry.bytesServed,
      totalBytes: entry.totalBytes,
      active: entry.activeCount > 0,
      lastChunkAt: entry.lastChunkAt,
    };
  }

  function readWebShim() {
    if (webShimCache) return webShimCache;
    const engineDir = resolveVal(getEngineDir, DEFAULT_ENGINE_DIR);
    try {
      const bundle = readFileSync(join(engineDir, 'webwallgl.mjs'), 'utf8');
      webShimCache = extractWebShimFromBundle(bundle);
    } catch {
      webShimCache = '';
    }
    return webShimCache;
  }

  function readWebStorage(token) {
    const store = resolveVal(getConfigStore, null);
    if (store && typeof store.getWebStorage === 'function') {
      try {
        const res = store.getWebStorage(token);
        return res && typeof res === 'object' ? res : {};
      } catch {
        return {};
      }
    }
    return fallbackWebStorage.get(token) || {};
  }

  async function saveWebStorage(token, data) {
    const store = resolveVal(getConfigStore, null);
    if (store && typeof store.saveWebStorage === 'function') {
      await store.saveWebStorage(token, data);
      return;
    }
    fallbackWebStorage.set(token, data);
  }

  function buildSeedScript(inventory, item) {
    if (!inventory || !item) return '';
    try {
      const store = resolveVal(getConfigStore, null);
      const userOverrides = (store && typeof store.getProps === 'function')
        ? (store.getProps(item.id) || {})
        : {};
      const parsed = inventory.getPropsSchema(item.id, userOverrides);
      if (!parsed || !Array.isArray(parsed.schema) || !parsed.schema.length) return '';
      const wire = {};
      for (const def of parsed.schema) {
        if (def.value === null || def.value === undefined) continue;
        wire[def.name] = { value: def.value };
      }
      if (!Object.keys(wire).length) return '';
      return `window.__weSeedProps(${JSON.stringify(wire)});`;
    } catch {
      return '';
    }
  }

  function injectWebEntryHtml(rawHtml, token, inventory, item) {
    let html = rawHtml;
    try {
      html = withMediaCrossOrigin(html);
    } catch { /* fall back to original HTML */ }

    const shim = readWebShim();
    if (!shim || html.includes(INJECT_MARK)) return html;

    const esc = (x) => String(x || '').replace(/<\/script/gi, '<\\/script');
    const siteRoot = `/scene-files/${token}/`;
    const seed = buildSeedScript(inventory, item);
    const storageScript = webStorageBootstrapSource(readWebStorage(token));

    const injection =
      `<script ${INJECT_MARK}="1" data-we-site-root="host">window.__weSiteRoot=${JSON.stringify(siteRoot)};</script>`
      + `<script data-we-shim="host">${esc(shim)}</script>`
      + `<script data-we-focus-guard="host">${esc(weFocusGuardSource())}</script>`
      + `<script data-we-raf-cap="host">${esc(weRafCapSource())}</script>`
      + (seed ? `<script data-we-seed="host">${esc(seed)}</script>` : '')
      + `<script data-we-storage="host">${esc(storageScript)}</script>`;

    const headMatch = /<head[^>]*>/i.exec(html);
    return headMatch
      ? html.slice(0, headMatch.index + headMatch[0].length) + injection + html.slice(headMatch.index + headMatch[0].length)
      : injection + html;
  }

  function allowWebStorageWrite(token) {
    const now = Date.now();
    if (writeRateBudget.size > 256) {
      for (const [k, rec] of writeRateBudget) {
        if (now - rec.at > 60_000) writeRateBudget.delete(k);
      }
    }
    const rec = writeRateBudget.get(token);
    if (!rec || now - rec.at >= 1000) {
      writeRateBudget.set(token, { at: now, n: 1 });
      return true;
    }
    rec.n += 1;
    return rec.n <= WEB_STORAGE_WRITES_PER_SEC;
  }

  function handleWebStorage(req, res, token) {
    const method = String(req.method || 'GET').toUpperCase();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (method === 'GET' || method === 'HEAD') {
      const storage = readWebStorage(token);
      res.statusCode = 200;
      if (method === 'HEAD') { res.end(); return; }
      res.end(JSON.stringify({ ok: true, storage, data: storage }));
      return;
    }

    if (method !== 'POST') {
      res.statusCode = 405;
      res.end(JSON.stringify({ ok: false, error: 'method not allowed' }));
      return;
    }

    if (!allowWebStorageWrite(token)) {
      res.statusCode = 429;
      res.setHeader('Retry-After', '1');
      res.end(JSON.stringify({ ok: false, error: 'too many writes' }));
      return;
    }

    const chunks = [];
    let total = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > WEB_STORAGE_MAX_BYTES + 4096) {
        aborted = true;
        res.statusCode = 413;
        res.end(JSON.stringify({ ok: false, error: 'payload too large' }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', async () => {
      if (aborted) return;
      let parsed;
      try {
        const text = Buffer.concat(chunks, total).toString('utf8');
        parsed = JSON.parse(text || '{}');
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: 'invalid JSON' }));
        return;
      }
      const raw = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed.storage !== undefined ? parsed.storage : parsed)
        : undefined;
      const clean = sanitizeWebStoragePayload(raw);
      if (!clean.ok) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: clean.error }));
        return;
      }
      try {
        await saveWebStorage(token, clean.data);
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, keys: Object.keys(clean.data).length }));
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: String(err?.message || 'write failed') }));
      }
    });

    req.on('error', () => {
      if (!aborted && !res.headersSent) {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: 'request error' }));
      }
    });
  }

  function serveTrackedFile(absPath, req, res, { headOnly = false, payloadToken = '', cacheControl = 'private, max-age=0, must-revalidate' } = {}) {
    let st;
    try {
      st = statSync(absPath);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end('not found');
      return;
    }

    const size = st.size;
    const etag = `W/"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    res.setHeader('Content-Type', mimeForFile(absPath));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());
    res.setHeader('Cache-Control', cacheControl);

    const range = req.headers?.range;
    if (!headOnly && !range && notModifiedSince(req, etag, st.mtimeMs)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const beginTracking = (bytes) => {
      if (headOnly || !payloadToken) return 0;
      const id = payloadBegin(payloadToken, bytes);
      res.once('finish', () => payloadSettle(id, true));
      res.once('close', () => payloadSettle(id, false));
      return id;
    };

    const pipeTracked = (from, to, bytes) => {
      const payloadId = beginTracking(bytes);
      const stream = createReadStream(absPath, { start: from, end: to });
      activeStreams.add(stream);
      const cleanup = () => {
        activeStreams.delete(stream);
        if (!stream.destroyed) {
          try { stream.destroy(); } catch { /* ignore */ }
        }
      };
      stream.once('end', cleanup);
      stream.once('error', () => {
        cleanup();
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('stream error');
        } else {
          try { res.destroy(); } catch { /* ignore */ }
        }
      });
      res.once('close', cleanup);
      stream.pipe(res);
      if (payloadId) {
        stream.on('data', (chunk) => {
          try { payloadBytes(payloadId, chunk ? chunk.length : 0); } catch { /* ignore */ }
        });
      }
    };

    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (!m || (!m[1] && !m[2]) || size === 0) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }
      let start;
      let end;
      if (m[1] && m[2]) {
        start = parseInt(m[1], 10);
        end = Math.min(parseInt(m[2], 10), size - 1);
      } else if (m[1]) {
        start = parseInt(m[1], 10);
        end = size - 1;
      } else {
        start = Math.max(0, size - parseInt(m[2], 10));
        end = size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }
      const len = end - start + 1;
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', String(len));
      if (headOnly) { res.end(); return; }
      pipeTracked(start, end, len);
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(size));
    if (headOnly || size === 0) { res.end(); return; }
    pipeTracked(0, size - 1, size);
  }

  function handleSceneFiles(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'range, content-type',
        'Access-Control-Max-Age': '600',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      res.statusCode = 400;
      res.end('bad request');
      return;
    }

    const prefix = '/scene-files/';
    if (!pathname.startsWith(prefix)) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }

    let rest;
    try {
      rest = decodeURIComponent(pathname.slice(prefix.length));
    } catch {
      res.statusCode = 400;
      res.end('bad encoding');
      return;
    }

    const slashIdx = rest.indexOf('/');
    const token = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const subpath = slashIdx >= 0 ? rest.slice(slashIdx + 1).replace(/^\/+/, '') : '';

    const inventory = resolveVal(getInventoryService, null);
    const item = inventory ? inventory.getItemByToken(token) : null;
    if (!item) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end('unknown-token');
      return;
    }

    if (!subpath) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end('missing-subpath');
      return;
    }

    if (subpath === WEB_STORAGE_SUBPATH) {
      handleWebStorage(req, res, token);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Cache-Control', 'no-store');
      res.end('method not allowed');
      return;
    }

    const resolved = inventory.resolveSafeFile(token, subpath);
    const absPath = typeof resolved === 'string'
      ? resolved
      : (resolved && typeof resolved === 'object' ? (resolved.absPath || resolved.filePath || resolved.path || '') : '');
    if (!absPath) {
      diag('fence', `Blocked scene-files path traversal: token=${token} subpath=${subpath.slice(0, 120)}`, 'warn');
      log('warn', `Blocked scene-files traversal: ${subpath}`);
      res.statusCode = 403;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('forbidden');
      return;
    }

    const fileExists = typeof resolved === 'string'
      ? existsSync(absPath)
      : Boolean(resolved.exists ?? existsSync(absPath));
    if (!fileExists) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end('not found');
      return;
    }

    if (method === 'GET' && /\.html?$/i.test(absPath)) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (String(req.headers?.['sec-fetch-dest'] || '') === 'document') {
        res.setHeader('Content-Security-Policy', "sandbox allow-scripts; frame-ancestors 'none'");
      }
      let rawHtml;
      try {
        rawHtml = readFileSync(absPath, 'utf8');
      } catch {
        res.statusCode = 500;
        res.end('read failed');
        return;
      }
      const injected = injectWebEntryHtml(rawHtml, token, inventory, item);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(injected);
      return;
    }

    serveTrackedFile(absPath, req, res, {
      headOnly: method === 'HEAD',
      payloadToken: token,
      cacheControl: 'private, max-age=0, must-revalidate',
    });
  }

  function handleDiagBeacon(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-store');

    try {
      const u = new URL(req.url || '/diag', 'http://127.0.0.1');
      const msg = u.searchParams.get('msg');
      const lvl = u.searchParams.get('lvl') || 'info';
      const tag = u.searchParams.get('tag') || 'scene-live';
      if (msg) diag(tag, msg.slice(0, 600), lvl);
    } catch { /* ignore */ }

    res.statusCode = 204;
    res.end();
  }

  /**
   * Serve `/scene-live/*` assets (mounted on the Host API server AND optionally on Media Origin).
   */
  function handleSceneLiveRequest(req, res, rawSubPath) {
    const method = String(req?.method || 'GET').toUpperCase();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.end('method not allowed');
      return;
    }

    const clean = String(rawSubPath || '').split('?')[0].replace(/^\/+/, '');
    const webWallGlDir = resolveVal(getWebWallGlDir, DEFAULT_WEBWALLGL_DIR);
    const engineDir = resolveVal(getEngineDir, DEFAULT_ENGINE_DIR);

    let filePath = null;
    let cacheControl = 'no-cache';

    if (clean === '' || clean === 'index.html') {
      filePath = join(webWallGlDir, 'index.html');
    } else if (clean === 'renderer.js') {
      filePath = join(webWallGlDir, 'renderer.js');
    } else if (clean === 'default-wallpaper.html' || clean === 'default-wallpaper/index.html') {
      filePath = join(webWallGlDir, 'default-wallpaper.html');
    } else if (clean === 'engine/webwallgl.global.min.js') {
      filePath = join(engineDir, 'webwallgl.global.min.js');
      cacheControl = 'public, max-age=3600';
    }

    if (!filePath || !existsSync(filePath)) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.end('not found');
      return;
    }

    serveTrackedFile(filePath, req, res, {
      headOnly: method === 'HEAD',
      cacheControl,
    });
  }

  function start() {
    if (server && port) return Promise.resolve({ port, base });
    if (startPromise) return startPromise;

    startPromise = new Promise((resolveStart, rejectStart) => {
      const srv = createServer((req, res) => {
        let pathname = '';
        try {
          pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        } catch {
          res.statusCode = 400;
          res.end('bad request');
          return;
        }

        if (pathname === '/diag') {
          handleDiagBeacon(req, res);
          return;
        }
        if (pathname.startsWith('/scene-files/')) {
          handleSceneFiles(req, res);
          return;
        }
        if (pathname.startsWith('/scene-live/')) {
          handleSceneLiveRequest(req, res, pathname.slice('/scene-live/'.length));
          return;
        }

        res.statusCode = 404;
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('not found');
      });

      srv.on('clientError', (_err, socket) => {
        try { socket.destroy(); } catch { /* ignore */ }
      });

      srv.once('error', (err) => {
        startPromise = null;
        rejectStart(err);
      });

      // Unref server & keep-alive sockets so clean Node exit never hangs
      try { srv.unref(); } catch { /* ignore */ }
      srv.on('connection', (socket) => {
        try { socket.unref(); } catch { /* ignore */ }
      });

      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const boundPort = addr && typeof addr === 'object' ? addr.port : 0;
        if (!boundPort) {
          startPromise = null;
          rejectStart(new Error('Media Origin failed to bind ephemeral loopback port'));
          return;
        }
        server = srv;
        port = boundPort;
        base = `http://127.0.0.1:${boundPort}`;
        log('info', `Media Origin listening on ${base}`);
        resolveStart({ port, base });
      });
    });

    return startPromise;
  }

  function stop() {
    for (const stream of activeStreams) {
      try { stream.destroy(); } catch { /* ignore */ }
    }
    activeStreams.clear();
    const srv = server;
    server = null;
    port = null;
    base = '';
    startPromise = null;
    if (!srv) return Promise.resolve();
    return new Promise((done) => {
      try {
        srv.close(() => done());
        if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      } catch {
        done();
      }
    });
  }

  return {
    start,
    stop,
    getBase: () => base,
    getPort: () => port,
    getPayloadProgress,
    handleSceneFiles,
    handleSceneLiveRequest,
  };
}
