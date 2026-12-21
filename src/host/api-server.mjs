import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { PassThrough } from 'node:stream';
import { API_ROUTES, TOKEN_HEADER } from '../shared/contracts.js';

const LOOPBACK_HOST = '127.0.0.1';
const LOOPBACK_HOST_HEADER_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const ALLOWED_ORIGIN_RE =
  /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?|vscode-file:\/\/[a-z0-9._-]+|app:\/\/[a-z0-9._-]+|plugin:\/\/[a-z0-9._-]+)$/i;
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ALLOWED_MEDIA_ACTIONS = new Set(['play', 'pause', 'toggle', 'next', 'previous']);

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1MB
const MAX_FRAME_BODY_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024; // 512MB
const MAX_SSE_CLIENTS = 64;
const SSE_HEARTBEAT_MS = 25000;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const MIME_BY_EXT = Object.freeze({
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
});

function guessMime(filePath, fallback = 'application/octet-stream') {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(String(str || ''));
  } catch {
    return String(str || '');
  }
}

function parsePort(raw, { allowZero = true } = {}) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n)) return null;
  if (allowZero && n === 0) return 0;
  return n >= 1024 && n <= 65535 ? n : null;
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return { invalid: true };
  const rawStart = m[1];
  const rawEnd = m[2];
  if (!rawStart && !rawEnd) return { invalid: true };

  let start;
  let end;
  if (!rawStart) {
    const suffix = parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = parseInt(rawStart, 10);
    end = rawEnd ? parseInt(rawEnd, 10) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return { invalid: true };
  }
  end = Math.min(end, totalSize - 1);
  return { invalid: false, start, end };
}

export function streamFileSliceWithRange(
  req,
  res,
  filePath,
  baseOffset,
  sliceSize,
  contentType,
  extraHeaders = {}
) {
  const method = String(req.method || 'GET').toUpperCase();
  const headOnly = method === 'HEAD';
  const totalSize = Math.max(0, Number(sliceSize) || 0);
  const rangeHdr = typeof req.headers?.range === 'string' ? req.headers.range : '';

  const baseHeaders = {
    'Content-Type': contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };

  if (rangeHdr && totalSize > 0) {
    const parsed = parseRangeHeader(rangeHdr, totalSize);
    if (parsed?.invalid) {
      res.writeHead(416, {
        ...baseHeaders,
        'Content-Range': `bytes */${totalSize}`,
        'Content-Length': '0',
      });
      res.end();
      return;
    }
    if (parsed) {
      const { start, end } = parsed;
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': String(chunkLen),
      });
      if (headOnly) {
        res.end();
        return;
      }
      const rs = fs.createReadStream(filePath, {
        start: baseOffset + start,
        end: baseOffset + end,
      });
      rs.on('error', () => {
        try { res.destroy(); } catch {}
      });
      res.on('close', () => {
        if (!rs.destroyed) rs.destroy();
      });
      rs.pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': String(totalSize),
  });
  if (headOnly || totalSize === 0) {
    res.end();
    return;
  }
  const rs = fs.createReadStream(filePath, {
    start: baseOffset,
    end: baseOffset + totalSize - 1,
  });
  rs.on('error', () => {
    try { res.destroy(); } catch {}
  });
  res.on('close', () => {
    if (!rs.destroyed) rs.destroy();
  });
  rs.pipe(res);
}

export function builtinStreamFileWithRange(req, res, filePath, contentType, extraHeaders = {}) {
  let st;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'file_not_found' }));
      return;
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'file_not_found' }));
    return;
  }

  const etag = `"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
  if (req.headers?.['if-none-match'] === etag && !req.headers?.range) {
    res.writeHead(304, {
      ETag: etag,
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...extraHeaders,
    });
    res.end();
    return;
  }

  streamFileSliceWithRange(req, res, filePath, 0, st.size, contentType || guessMime(filePath), {
    ETag: etag,
    ...extraHeaders,
  });
}

function sendBufferWithRange(req, res, buf, contentType, extraHeaders = {}) {
  const method = String(req.method || 'GET').toUpperCase();
  const headOnly = method === 'HEAD';
  const totalSize = buf.length;
  const rangeHdr = typeof req.headers?.range === 'string' ? req.headers.range : '';
  const baseHeaders = {
    'Content-Type': contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };

  if (rangeHdr && totalSize > 0) {
    const parsed = parseRangeHeader(rangeHdr, totalSize);
    if (parsed?.invalid) {
      res.writeHead(416, {
        ...baseHeaders,
        'Content-Range': `bytes */${totalSize}`,
        'Content-Length': '0',
      });
      res.end();
      return;
    }
    if (parsed) {
      const slice = buf.subarray(parsed.start, parsed.end + 1);
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
        'Content-Length': String(slice.length),
      });
      res.end(headOnly ? undefined : slice);
      return;
    }
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': String(totalSize),
  });
  res.end(headOnly ? undefined : buf);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    let tooLarge = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    const contentLen = Number(req.headers?.['content-length']);
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      tooLarge = true;
      req.resume();
      finish({ ok: false, status: 413, error: 'payload_too_large' });
      return;
    }

    req.on('data', (chunk) => {
      if (settled || tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        req.resume();
        finish({ ok: false, status: 413, error: 'payload_too_large' });
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled || tooLarge) return;
      finish({ ok: true, buffer: Buffer.concat(chunks, total) });
    });
    req.on('error', () => finish({ ok: false, status: 400, error: 'request_stream_error' }));
  });
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const raw = await readRawBody(req, maxBytes);
  if (!raw.ok) return raw;
  if (raw.buffer.length === 0) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(raw.buffer.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'invalid_json_object' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' };
  }
}

function extractPropsDefaults(schema) {
  const defaults = {};
  if (!Array.isArray(schema)) return defaults;
  for (const prop of schema) {
    if (!prop || typeof prop !== 'object') continue;
    const key = typeof prop.key === 'string' ? prop.key : (typeof prop.name === 'string' ? prop.name : '');
    if (!key) continue;
    if (prop.defaultValue !== undefined) defaults[key] = prop.defaultValue;
    else if (prop.value !== undefined) defaults[key] = prop.value;
    else if (prop.default !== undefined) defaults[key] = prop.default;
  }
  return defaults;
}

function unwrapSafeFileResult(res) {
  if (!res) return null;
  if (typeof res === 'string') return res;
  if (typeof res === 'object') {
    if (res.exists === false) return null;
    if (typeof res.absPath === 'string') return res.absPath;
    if (typeof res.filePath === 'string') return res.filePath;
    if (typeof res.path === 'string') return res.path;
  }
  return null;
}

function getMediaOriginBase(mediaOrigin) {
  if (!mediaOrigin) return '';
  if (typeof mediaOrigin.getBase === 'function') return mediaOrigin.getBase() || '';
  if (typeof mediaOrigin.getBaseUrl === 'function') return mediaOrigin.getBaseUrl() || '';
  return '';
}

export function createApiServer({
  configStore,
  inventoryService = null,
  transcodeService = null,
  mediaOrigin = null,
  frameStore = null,
  winMediaBridge = null,
  updaterService = null,
  getClientBundle = null,
  getDaemonStatus = null,
  onSettingsChanged = null,
  onLog = () => {},
  port = undefined,
  token = undefined,
} = {}) {
  const sessionToken = (
    typeof token === 'string' && token.trim()
      ? token.trim()
      : (typeof process.env.AG_WE_API_TOKEN === 'string' && process.env.AG_WE_API_TOKEN.trim()
        ? process.env.AG_WE_API_TOKEN.trim()
        : crypto.randomBytes(24).toString('hex'))
  );
  const sessionTokenBuf = Buffer.from(sessionToken, 'utf8');

  let server = null;
  let boundPort = 0;
  const startedAt = Date.now();
  const sockets = new Set();
  const sseClients = new Set();
  const readyTranscodes = new Set();
  let sseHeartbeatTimer = null;

  function resolveTargetPort() {
    if (port !== undefined && port !== null && port !== '') {
      const p = parsePort(port, { allowZero: true });
      if (p !== null) return p;
    }
    const fromEnv = parsePort(process.env.AG_WE_API_PORT, { allowZero: true });
    return fromEnv !== null ? fromEnv : 0;
  }

  function getPort() {
    return boundPort;
  }

  function getBaseUrl() {
    return boundPort > 0 ? `http://${LOOPBACK_HOST}:${boundPort}` : '';
  }

  function getToken() {
    return sessionToken;
  }

  function verifyHostHeader(req) {
    const raw = req?.headers?.host;
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    return Boolean(trimmed && trimmed.length <= 64 && LOOPBACK_HOST_HEADER_RE.test(trimmed));
  }

  function verifyOriginHeader(req, { allowNullOrigin = false } = {}) {
    const raw = req?.headers?.origin;
    if (raw === undefined || raw === null || raw === '') {
      return { ok: true, echoOrigin: '' };
    }
    if (typeof raw !== 'string') return { ok: false, echoOrigin: '' };
    const trimmed = raw.trim();
    if (allowNullOrigin && trimmed === 'null') {
      return { ok: true, echoOrigin: '' };
    }
    if (trimmed.length <= 160 && ALLOWED_ORIGIN_RE.test(trimmed)) {
      return { ok: true, echoOrigin: trimmed };
    }
    return { ok: false, echoOrigin: '' };
  }

  function verifyToken(req, urlObj) {
    const fromHeader = typeof req?.headers?.[TOKEN_HEADER] === 'string' ? req.headers[TOKEN_HEADER].trim() : '';
    const fromQuery = urlObj ? String(urlObj.searchParams.get('token') || '').trim() : '';
    const candidate = fromHeader || fromQuery;
    if (!candidate) return false;
    const candBuf = Buffer.from(candidate, 'utf8');
    return candBuf.length === sessionTokenBuf.length && crypto.timingSafeEqual(candBuf, sessionTokenBuf);
  }

  function buildHeaders(extra = {}, echoOrigin = '') {
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...extra,
    };
    if (echoOrigin) {
      headers['Access-Control-Allow-Origin'] = echoOrigin;
      headers.Vary = 'Origin';
      headers['Access-Control-Allow-Methods'] = 'GET, HEAD, POST, PUT, DELETE, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, X-AgWe-Token, X-AgWe-Filename, X-AgWe-Title, Range';
      headers['Access-Control-Expose-Headers'] =
        'X-WE-GPU, X-WE-GPU-W, X-WE-GPU-H, Content-Range, Accept-Ranges, Content-Length';
      headers['Access-Control-Max-Age'] = '600';
    }
    return headers;
  }

  function sendJson(res, status, payload, echoOrigin = '', headOnly = false, extra = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, buildHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      ...extra,
    }, echoOrigin));
    res.end(headOnly ? undefined : body);
  }

  function broadcastEvent(eventName, payload = {}) {
    if (sseClients.size === 0) return 0;
    const envelope = {
      type: String(eventName || 'message'),
      ts: Date.now(),
      ...(payload && typeof payload === 'object' ? payload : { data: payload }),
    };
    const wire = `data: ${JSON.stringify(envelope)}\n\n`;
    let delivered = 0;
    for (const client of [...sseClients]) {
      try {
        if (client.writableEnded || client.destroyed) {
          sseClients.delete(client);
          continue;
        }
        client.write(wire);
        delivered += 1;
      } catch {
        sseClients.delete(client);
      }
    }
    return delivered;
  }

  function streamFile(req, res, filePath, contentType, extraHeaders = {}) {
    if (typeof transcodeService?.streamFileWithRange === 'function') {
      return transcodeService.streamFileWithRange(req, res, filePath, contentType, extraHeaders);
    }
    return builtinStreamFileWithRange(req, res, filePath, contentType, extraHeaders);
  }

  function handleSse(req, res, echoOrigin) {
    if (sseClients.size >= MAX_SSE_CLIENTS) {
      const oldest = sseClients.values().next().value;
      if (oldest) {
        sseClients.delete(oldest);
        try { oldest.end(); } catch {}
      }
    }
    res.writeHead(200, buildHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }, echoOrigin));
    res.write(': connected\n\n');
    sseClients.add(res);

    const cleanup = () => {
      sseClients.delete(res);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  async function handleHealth(res, echoOrigin, headOnly) {
    const daemonStatus = (typeof getDaemonStatus === 'function' ? await getDaemonStatus() : null) || {};
    const ffmpeg = typeof transcodeService?.getFfmpegInfo === 'function'
      ? await transcodeService.getFfmpegInfo()
      : { available: false, path: null };
    const mediaBridge = typeof winMediaBridge?.getStatus === 'function'
      ? await winMediaBridge.getStatus()
      : { backend: 'unavailable', audio: { status: 'unavailable' }, nowPlaying: { status: 'unavailable' }, occlusion: { supported: false, status: 'unavailable' } };

    let steam = { weRoot: null, workshopDirs: [], counts: {} };
    if (typeof inventoryService?.getSteamSummary === 'function') {
      try {
        steam = await inventoryService.getSteamSummary();
      } catch {}
    } else if (typeof inventoryService?.getInventory === 'function') {
      try {
        const inv = await inventoryService.getInventory({ forceRescan: false });
        steam = {
          weRoot: inv?.weRoot || null,
          workshopDirs: Array.isArray(inv?.workshopDirs) ? inv.workshopDirs : [],
          counts: inv?.stats || {},
        };
      } catch {}
    }

    let bundle = null;
    if (typeof getClientBundle === 'function') {
      try {
        const b = getClientBundle();
        if (typeof b === 'string' && b) {
          bundle = {
            ready: true,
            codeHash: crypto.createHash('sha256').update(b, 'utf8').digest('hex').slice(0, 16),
            bytes: Buffer.byteLength(b, 'utf8'),
          };
        } else if (b && typeof b === 'object') {
          bundle = {
            ready: Boolean(b.code),
            codeHash: b.codeHash || null,
            bytes: b.code ? Buffer.byteLength(b.code, 'utf8') : 0,
          };
        }
      } catch {}
    }

    return sendJson(res, 200, {
      ok: true,
      version: daemonStatus.version || '1.0.0',
      pid: process.pid,
      apiBase: getBaseUrl(),
      mediaOriginBase: getMediaOriginBase(mediaOrigin),
      cdpPort: daemonStatus.cdpPort ?? null,
      targets: Array.isArray(daemonStatus.targets) ? daemonStatus.targets : [],
      uptimeMs: Math.max(0, Date.now() - startedAt),
      steam,
      ffmpeg,
      mediaBridge,
      ...(bundle ? { bundle } : {}),
    }, echoOrigin, headOnly);
  }

  async function handlePreview(req, res, tokenParam, echoOrigin, headOnly) {
    if (!SAFE_TOKEN_RE.test(tokenParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
    }
    if (!inventoryService) {
      return sendJson(res, 503, { ok: false, error: 'inventory_unavailable' }, echoOrigin, headOnly);
    }
    const item = await inventoryService.getItemByToken?.(tokenParam);
    if (!item) {
      return sendJson(res, 404, { ok: false, error: 'item_not_found' }, echoOrigin, headOnly);
    }

    const extraHeaders = {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'public, max-age=3600',
      ...(echoOrigin ? { 'Access-Control-Allow-Origin': echoOrigin, Vary: 'Origin' } : {}),
    };

    const paths = await inventoryService.getItemPaths?.(tokenParam);
    let previewPath = paths?.previewAbs || paths?.previewPath || item.previewPath || null;
    if (!previewPath && item.previewFile && typeof inventoryService.resolveSafeFile === 'function') {
      previewPath = unwrapSafeFileResult(await inventoryService.resolveSafeFile(tokenParam, item.previewFile));
    }

    if (previewPath && fs.existsSync(previewPath)) {
      return streamFile(req, res, previewPath, guessMime(previewPath, 'image/jpeg'), extraHeaders);
    }

    const mainPath = paths?.mainAbs || paths?.mainPath || item.filePath || (
      item.mainFile && typeof inventoryService.resolveSafeFile === 'function'
        ? unwrapSafeFileResult(await inventoryService.resolveSafeFile(tokenParam, item.mainFile))
        : null
    );

    if (item.type === 'image' && mainPath && fs.existsSync(mainPath)) {
      return streamFile(req, res, mainPath, guessMime(mainPath, 'image/png'), extraHeaders);
    }

    if (item.type === 'video' && typeof transcodeService?.extractVideoPreview === 'function') {
      try {
        const extracted = await transcodeService.extractVideoPreview(
          mainPath ? { ...item, mainAbs: mainPath, filePath: mainPath, mainPath } : item
        );
        const extractedPath = typeof extracted === 'string'
          ? extracted
          : (extracted?.filePath || extracted?.path || null);
        if (extractedPath && fs.existsSync(extractedPath)) {
          return streamFile(req, res, extractedPath, extracted?.mime || guessMime(extractedPath, 'image/jpeg'), extraHeaders);
        }
        if (Buffer.isBuffer(extracted?.buffer)) {
          return sendBufferWithRange(req, res, extracted.buffer, extracted.mime || 'image/jpeg', extraHeaders);
        }
      } catch (err) {
        onLog(`[warn] preview extraction failed for ${tokenParam}: ${err?.message || err}`);
      }
    }

    if (frameStore && typeof frameStore.getFrame === 'function') {
      const gpuFrame = await frameStore.getFrame(tokenParam);
      if (gpuFrame) {
        if (gpuFrame.filePath && fs.existsSync(gpuFrame.filePath)) {
          return streamFile(req, res, gpuFrame.filePath, gpuFrame.mime || 'image/png', {
            ...extraHeaders,
            'Cache-Control': 'no-store',
          });
        }
        const buf = Buffer.isBuffer(gpuFrame) ? gpuFrame : gpuFrame.buffer;
        if (Buffer.isBuffer(buf)) {
          return sendBufferWithRange(req, res, buf, 'image/png', {
            ...extraHeaders,
            'Cache-Control': 'no-store',
          });
        }
      }
    }

    return sendJson(res, 404, { ok: false, error: 'preview_not_found' }, echoOrigin, headOnly);
  }

  async function handleMedia(req, res, urlObj, tokenParam, echoOrigin, headOnly) {
    if (!SAFE_TOKEN_RE.test(tokenParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
    }
    if (!inventoryService) {
      return sendJson(res, 503, { ok: false, error: 'inventory_unavailable' }, echoOrigin, headOnly);
    }
    const item = await inventoryService.getItemByToken?.(tokenParam);
    if (!item) {
      return sendJson(res, 404, { ok: false, error: 'item_not_found' }, echoOrigin, headOnly);
    }

    const paths = await inventoryService.getItemPaths?.(tokenParam);
    const mainPath = paths?.mainAbs || paths?.mainPath || item.filePath || (
      item.mainFile && typeof inventoryService.resolveSafeFile === 'function'
        ? unwrapSafeFileResult(await inventoryService.resolveSafeFile(tokenParam, item.mainFile))
        : null
    );

    const rawFpsCap = parseInt(urlObj.searchParams.get('fpsCap') || '0', 10);
    const fpsCap = rawFpsCap === 30 || rawFpsCap === 60 ? rawFpsCap : 0;

    let targetPath = mainPath;
    let targetMime = null;
    if (item.type === 'video' && fpsCap > 0 && typeof transcodeService?.resolveMediaFile === 'function') {
      const resolved = await transcodeService.resolveMediaFile(
        mainPath ? { ...item, mainAbs: mainPath, filePath: mainPath, mainPath } : item,
        fpsCap
      );
      if (typeof resolved === 'string' && resolved) {
        targetPath = resolved;
        readyTranscodes.add(`${tokenParam}|${fpsCap}`);
      } else if (resolved && typeof resolved === 'object') {
        targetPath = resolved.filePath || resolved.path || resolved.fallbackPath || mainPath;
        if (resolved.mime) targetMime = resolved.mime;
        if (resolved.state === 'ready' || resolved.transcoded === true) {
          readyTranscodes.add(`${tokenParam}|${fpsCap}`);
        }
      }
    }

    if (!targetPath || !fs.existsSync(targetPath)) {
      return sendJson(res, 404, { ok: false, error: 'media_file_not_found' }, echoOrigin, headOnly);
    }

    const extraHeaders = {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(echoOrigin ? { 'Access-Control-Allow-Origin': echoOrigin, Vary: 'Origin' } : {}),
    };
    return streamFile(req, res, targetPath, targetMime || guessMime(targetPath), extraHeaders);
  }

  async function handleSceneVideo(req, res, tokenParam, echoOrigin, headOnly) {
    if (!SAFE_TOKEN_RE.test(tokenParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
    }
    if (!inventoryService || typeof inventoryService.getEmbeddedVideo !== 'function') {
      return sendJson(res, 404, { ok: false, error: 'scene_video_unavailable' }, echoOrigin, headOnly);
    }
    const embedded = await inventoryService.getEmbeddedVideo(tokenParam);
    if (!embedded) {
      return sendJson(res, 404, { ok: false, error: 'scene_video_not_found' }, echoOrigin, headOnly);
    }

    const extraHeaders = {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(echoOrigin ? { 'Access-Control-Allow-Origin': echoOrigin, Vary: 'Origin' } : {}),
    };

    if (typeof embedded === 'string') {
      return streamFile(req, res, embedded, guessMime(embedded, 'video/mp4'), extraHeaders);
    }
    if (embedded.pkgPath && Number.isFinite(embedded.offset) && Number.isFinite(embedded.size)) {
      return streamFileSliceWithRange(
        req,
        res,
        embedded.pkgPath,
        embedded.offset,
        embedded.size,
        embedded.mime || 'video/mp4',
        extraHeaders
      );
    }
    const filePath = embedded.filePath || embedded.path;
    if (filePath && fs.existsSync(filePath)) {
      return streamFile(req, res, filePath, embedded.mime || guessMime(filePath, 'video/mp4'), extraHeaders);
    }
    if (Buffer.isBuffer(embedded.buffer)) {
      return sendBufferWithRange(req, res, embedded.buffer, embedded.mime || 'video/mp4', extraHeaders);
    }
    return sendJson(res, 404, { ok: false, error: 'scene_video_not_found' }, echoOrigin, headOnly);
  }

  async function handleSlide(req, res, tokenParam, indexParam, echoOrigin, headOnly) {
    if (!SAFE_TOKEN_RE.test(tokenParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
    }
    if (!/^\d+$/.test(indexParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_slide_index' }, echoOrigin, headOnly);
    }
    if (!inventoryService) {
      return sendJson(res, 503, { ok: false, error: 'inventory_unavailable' }, echoOrigin, headOnly);
    }
    const index = parseInt(indexParam, 10);
    let slidePath = null;
    if (typeof inventoryService.resolveSlideFile === 'function') {
      slidePath = unwrapSafeFileResult(await inventoryService.resolveSlideFile(tokenParam, index));
    } else {
      const item = await inventoryService.getItemByToken?.(tokenParam);
      if (item && Array.isArray(item.slides) && index >= 0 && index < item.slides.length) {
        slidePath = unwrapSafeFileResult(await inventoryService.resolveSafeFile?.(tokenParam, item.slides[index]));
      }
    }
    if (!slidePath || !fs.existsSync(slidePath)) {
      return sendJson(res, 404, { ok: false, error: 'slide_not_found' }, echoOrigin, headOnly);
    }
    const extraHeaders = {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'public, max-age=3600',
      ...(echoOrigin ? { 'Access-Control-Allow-Origin': echoOrigin, Vary: 'Origin' } : {}),
    };
    return streamFile(req, res, slidePath, guessMime(slidePath, 'image/jpeg'), extraHeaders);
  }

  async function handleSceneFrame(req, res, method, tokenParam, echoOrigin) {
    const headOnly = method === 'HEAD';
    if (!SAFE_TOKEN_RE.test(tokenParam)) {
      return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
    }
    if (!frameStore) {
      return sendJson(res, 503, { ok: false, error: 'frame_store_unavailable' }, echoOrigin, headOnly);
    }

    if (method === 'HEAD') {
      const meta = await frameStore.headFrame?.(tokenParam);
      if (!meta || meta.exists === false) {
        return sendJson(res, 404, { ok: false, error: 'frame_not_found' }, echoOrigin, true);
      }
      const extra = {
        'Content-Type': 'image/png',
        'Content-Length': String(meta.size || meta.bytes || 0),
        'X-WE-GPU': '1',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'no-store',
      };
      if (meta.width) extra['X-WE-GPU-W'] = String(meta.width);
      if (meta.height) extra['X-WE-GPU-H'] = String(meta.height);
      res.writeHead(200, buildHeaders(extra, echoOrigin));
      res.end();
      return;
    }

    if (method === 'GET') {
      const frame = await frameStore.getFrame?.(tokenParam);
      if (!frame) {
        return sendJson(res, 404, { ok: false, error: 'frame_not_found' }, echoOrigin);
      }
      if (frame.filePath && fs.existsSync(frame.filePath)) {
        const extra = {
          'Content-Type': frame.mime || 'image/png',
          'Content-Length': String(frame.size || fs.statSync(frame.filePath).size),
          'X-WE-GPU': '1',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Cache-Control': 'no-store',
        };
        if (frame.width) extra['X-WE-GPU-W'] = String(frame.width);
        if (frame.height) extra['X-WE-GPU-H'] = String(frame.height);
        res.writeHead(200, buildHeaders(extra, echoOrigin));
        const rs = fs.createReadStream(frame.filePath);
        rs.on('error', () => {
          try { res.destroy(); } catch {}
        });
        res.on('close', () => {
          if (!rs.destroyed) rs.destroy();
        });
        rs.pipe(res);
        return;
      }
      const buf = Buffer.isBuffer(frame) ? frame : frame.buffer;
      if (!Buffer.isBuffer(buf)) {
        return sendJson(res, 404, { ok: false, error: 'frame_not_found' }, echoOrigin);
      }
      const extra = {
        'Content-Type': 'image/png',
        'Content-Length': String(buf.length),
        'X-WE-GPU': '1',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'no-store',
      };
      if (frame.width) extra['X-WE-GPU-W'] = String(frame.width);
      if (frame.height) extra['X-WE-GPU-H'] = String(frame.height);
      res.writeHead(200, buildHeaders(extra, echoOrigin));
      res.end(buf);
      return;
    }

    if (method === 'PUT') {
      const bodyRes = await readRawBody(req, MAX_FRAME_BODY_BYTES);
      if (!bodyRes.ok) {
        return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
      }
      const buf = bodyRes.buffer;
      if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_png' }, echoOrigin);
      }
      const saved = await frameStore.putFrame?.(tokenParam, buf);
      if (saved && saved.ok === false) {
        return sendJson(res, saved.status || 400, { ok: false, error: saved.error || 'frame_save_failed' }, echoOrigin);
      }
      const extra = {};
      if (saved?.width) extra['X-WE-GPU-W'] = String(saved.width);
      if (saved?.height) extra['X-WE-GPU-H'] = String(saved.height);
      return sendJson(res, 200, {
        ok: true,
        width: saved?.width ?? null,
        height: saved?.height ?? null,
        bytes: saved?.size ?? saved?.bytes ?? buf.length,
      }, echoOrigin, false, extra);
    }

    if (method === 'DELETE') {
      const delRes = await frameStore.deleteFrame?.(tokenParam);
      const deleted = typeof delRes === 'boolean' ? delRes : Boolean(delRes?.deleted);
      return sendJson(res, 200, { ok: true, deleted }, echoOrigin);
    }

    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
  }

  async function handleProps(req, res, method, rawId, echoOrigin) {
    const id = safeDecodeURIComponent(rawId).trim();
    if (!id || id.length > 256) {
      return sendJson(res, 400, { ok: false, error: 'invalid_wallpaper_id' }, echoOrigin);
    }
    if (!configStore) {
      return sendJson(res, 503, { ok: false, error: 'config_store_unavailable' }, echoOrigin);
    }

    if (method === 'GET' || method === 'HEAD') {
      const overrides = configStore.getProps(id);
      let schema = [];
      let schemaValues = {};
      if (typeof inventoryService?.getPropsSchema === 'function') {
        const schemaRes = await inventoryService.getPropsSchema(id, overrides);
        if (Array.isArray(schemaRes)) {
          schema = schemaRes;
          schemaValues = extractPropsDefaults(schema);
        } else if (schemaRes && typeof schemaRes === 'object') {
          schema = Array.isArray(schemaRes.schema) ? schemaRes.schema : [];
          schemaValues = schemaRes.values && typeof schemaRes.values === 'object'
            ? schemaRes.values
            : extractPropsDefaults(schema);
        }
      }
      const values = { ...schemaValues, ...overrides };
      return sendJson(res, 200, { ok: true, schema, values }, echoOrigin, method === 'HEAD');
    }

    if (method === 'POST') {
      const bodyRes = await readJsonBody(req);
      if (!bodyRes.ok) {
        return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
      }
      const rawValues = bodyRes.data.values && typeof bodyRes.data.values === 'object' && !Array.isArray(bodyRes.data.values)
        ? bodyRes.data.values
        : bodyRes.data;
      const saved = await configStore.setProps(id, rawValues);
      broadcastEvent('props', { id, values: saved });
      return sendJson(res, 200, { ok: true, values: saved }, echoOrigin);
    }

    if (method === 'DELETE') {
      await configStore.resetProps(id);
      let defaults = {};
      if (typeof inventoryService?.getPropsSchema === 'function') {
        const schemaRes = await inventoryService.getPropsSchema(id, {});
        if (Array.isArray(schemaRes)) defaults = extractPropsDefaults(schemaRes);
        else if (schemaRes?.values && typeof schemaRes.values === 'object') defaults = schemaRes.values;
        else if (Array.isArray(schemaRes?.schema)) defaults = extractPropsDefaults(schemaRes.schema);
      }
      broadcastEvent('props', { id, values: defaults });
      return sendJson(res, 200, { ok: true, values: defaults }, echoOrigin);
    }

    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
  }

  async function handleUploadPost(req, res, urlObj, echoOrigin) {
    if (!inventoryService || typeof inventoryService.uploadFile !== 'function') {
      return sendJson(res, 503, { ok: false, error: 'upload_unavailable' }, echoOrigin);
    }

    const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const bodyRes = await readJsonBody(req, 64 * 1024 * 1024);
      if (!bodyRes.ok) {
        return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
      }
      const filename = String(bodyRes.data.filename || '').trim();
      const title = String(bodyRes.data.title || '').trim();
      const b64 = String(bodyRes.data.dataBase64 || '');
      if (!filename || !b64) {
        return sendJson(res, 400, { ok: false, error: 'missing_upload_fields' }, echoOrigin);
      }
      const buffer = Buffer.from(b64, 'base64');
      const item = await inventoryService.uploadFile({
        buffer,
        streamOrBuffer: buffer,
        filename,
        title,
      });
      broadcastEvent('inventory', { reason: 'upload', item });
      return sendJson(res, 200, { ok: true, item }, echoOrigin);
    }

    const contentLen = Number(req.headers?.['content-length']);
    if (Number.isFinite(contentLen) && contentLen > MAX_UPLOAD_BYTES) {
      req.resume();
      return sendJson(res, 413, { ok: false, error: 'upload_too_large' }, echoOrigin);
    }

    const rawFilename = req.headers?.['x-agwe-filename'] || urlObj.searchParams.get('filename') || '';
    const rawTitle = req.headers?.['x-agwe-title'] || urlObj.searchParams.get('title') || '';
    const filename = safeDecodeURIComponent(rawFilename).trim();
    const title = safeDecodeURIComponent(rawTitle).trim();
    if (!filename) {
      req.resume();
      return sendJson(res, 400, { ok: false, error: 'missing_filename_header' }, echoOrigin);
    }

    const limited = new PassThrough();
    let receivedBytes = 0;
    let exceeded = false;

    let limitErr = null;

    limited.on('error', () => {});

    req.on('data', (chunk) => {
      if (exceeded) return;
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_UPLOAD_BYTES) {
        exceeded = true;
        limitErr = new Error('Upload exceeds 512MB limit');
        limitErr.code = 'UPLOAD_TOO_LARGE';
        limitErr.status = 413;
        limited.destroy(limitErr);
        req.resume();
        return;
      }
      if (!limited.write(chunk)) {
        req.pause();
        limited.once('drain', () => {
          if (!exceeded) req.resume();
        });
      }
    });
    req.on('end', () => {
      if (!exceeded) limited.end();
    });
    req.on('error', (err) => {
      limited.destroy(err);
    });
    req.on('aborted', () => {
      limited.destroy(new Error('Upload aborted'));
    });

    let item;
    try {
      item = await inventoryService.uploadFile({
        stream: limited,
        streamOrBuffer: limited,
        filename,
        title,
      });
    } catch (err) {
      if (!limited.destroyed) limited.destroy();
      req.resume();
      throw limitErr || err;
    }
    if (limitErr) throw limitErr;
    broadcastEvent('inventory', { reason: 'upload', item });
    return sendJson(res, 200, { ok: true, item }, echoOrigin);
  }

  async function handleRequest(req, res) {
    if (!verifyHostHeader(req)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden_host' });
    }

    let urlObj;
    try {
      urlObj = new URL(String(req.url || '/'), `http://${LOOPBACK_HOST}`);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad_url' });
    }

    const pathname = urlObj.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const isGetOrHead = method === 'GET' || method === 'HEAD';
    const headOnly = method === 'HEAD';
    const isSceneLive = pathname === API_ROUTES.SCENE_LIVE || pathname.startsWith(`${API_ROUTES.SCENE_LIVE}/`);

    const originCheck = verifyOriginHeader(req, { allowNullOrigin: isSceneLive && isGetOrHead });
    if (!originCheck.ok) {
      return sendJson(res, 403, { ok: false, error: 'forbidden_origin' });
    }
    const echoOrigin = originCheck.echoOrigin;

    if (method === 'OPTIONS') {
      res.writeHead(204, buildHeaders({ 'Content-Length': '0' }, echoOrigin));
      res.end();
      return;
    }

    // Scene live WebWallGL renderer routes (delegated to mediaOrigin, token-less for relative script loads)
    if (isSceneLive) {
      if (!isGetOrHead) {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      }
      if (!mediaOrigin || typeof mediaOrigin.handleSceneLiveRequest !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'media_origin_unavailable' }, echoOrigin, headOnly);
      }
      const subPath = pathname.slice(API_ROUTES.SCENE_LIVE.length) || '/';
      return mediaOrigin.handleSceneLiveRequest(req, res, subPath);
    }

    if (!pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'not_found' }, echoOrigin, headOnly);
    }

    // All /api/* routes require valid session token
    if (!verifyToken(req, urlObj)) {
      return sendJson(res, 401, { ok: false, error: 'unauthorized' }, echoOrigin, headOnly);
    }

    // 1. Health & Diagnostics
    if (pathname === API_ROUTES.HEALTH) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      return handleHealth(res, echoOrigin, headOnly);
    }

    if (pathname === API_ROUTES.DIAG) {
      if (isGetOrHead) {
        const limit = parseInt(urlObj.searchParams.get('limit') || '200', 10);
        const lines = configStore ? configStore.getDiagLines(limit) : [];
        return sendJson(res, 200, { ok: true, lines }, echoOrigin, headOnly);
      }
      if (method === 'POST') {
        const bodyRes = await readJsonBody(req);
        if (!bodyRes.ok) return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
        const { tag = 'client', msg = '', level = 'info' } = bodyRes.data;
        configStore?.appendDiag?.(tag, msg, level);
        return sendJson(res, 200, { ok: true }, echoOrigin);
      }
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
    }

    // 2. Settings & SSE Events
    if (pathname === '/api/events') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      return handleSse(req, res, echoOrigin);
    }

    if (pathname === API_ROUTES.SETTINGS) {
      if (!configStore) return sendJson(res, 503, { ok: false, error: 'config_store_unavailable' }, echoOrigin, headOnly);
      if (isGetOrHead) {
        return sendJson(res, 200, { ok: true, settings: configStore.getSettings() }, echoOrigin, headOnly);
      }
      if (method === 'POST') {
        const bodyRes = await readJsonBody(req);
        if (!bodyRes.ok) return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
        const prev = configStore.getSettings();
        const patch = bodyRes.data.patch && typeof bodyRes.data.patch === 'object' && !Array.isArray(bodyRes.data.patch)
          ? bodyRes.data.patch
          : bodyRes.data;
        const settings = await configStore.updateSettings(patch);
        try {
          await onSettingsChanged?.(settings, prev);
        } catch (err) {
          onLog(`[warn] onSettingsChanged hook error: ${err?.message || err}`);
        }
        broadcastEvent('settings', { settings });
        return sendJson(res, 200, { ok: true, settings }, echoOrigin);
      }
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
    }

    if (pathname === API_ROUTES.SETTINGS_RESET) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!configStore) return sendJson(res, 503, { ok: false, error: 'config_store_unavailable' }, echoOrigin);
      const bodyRes = await readJsonBody(req);
      if (!bodyRes.ok) return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
      const prev = configStore.getSettings();
      const scope = typeof bodyRes.data.scope === 'string' ? bodyRes.data.scope : 'all';
      const settings = await configStore.resetSettings(scope);
      try {
        await onSettingsChanged?.(settings, prev);
      } catch (err) {
        onLog(`[warn] onSettingsChanged hook error: ${err?.message || err}`);
      }
      broadcastEvent('settings', { settings });
      return sendJson(res, 200, { ok: true, settings }, echoOrigin);
    }

    // 3. Wallpaper Inventory
    if (pathname === API_ROUTES.INVENTORY) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!inventoryService) return sendJson(res, 503, { ok: false, error: 'inventory_unavailable' }, echoOrigin, headOnly);
      const inv = await inventoryService.getInventory({ forceRescan: false });
      return sendJson(res, 200, {
        ok: true,
        items: [],
        playlists: [],
        stats: {},
        weRoot: null,
        workshopDirs: [],
        mediaOriginBase: getMediaOriginBase(mediaOrigin),
        scannedAt: Date.now(),
        ...(inv && typeof inv === 'object' ? inv : {}),
        ...(inv?.mediaOriginBase ? {} : { mediaOriginBase: getMediaOriginBase(mediaOrigin) }),
      }, echoOrigin, headOnly);
    }

    if (pathname === API_ROUTES.INVENTORY_RESCAN) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!inventoryService) return sendJson(res, 503, { ok: false, error: 'inventory_unavailable' }, echoOrigin);
      const inv = await inventoryService.getInventory({ forceRescan: true });
      const count = Array.isArray(inv?.items) ? inv.items.length : 0;
      const scannedAt = inv?.scannedAt || Date.now();
      broadcastEvent('inventory', { reason: 'rescan', count, scannedAt });
      return sendJson(res, 200, { ok: true, count, scannedAt }, echoOrigin);
    }

    // 4. Media Streaming, Previews & Transcoding
    if (pathname.startsWith(`${API_ROUTES.PREVIEW}/`)) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const tok = pathname.slice(API_ROUTES.PREVIEW.length + 1);
      return handlePreview(req, res, tok, echoOrigin, headOnly);
    }

    if (pathname.startsWith(`${API_ROUTES.MEDIA}/`)) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const tok = pathname.slice(API_ROUTES.MEDIA.length + 1);
      return handleMedia(req, res, urlObj, tok, echoOrigin, headOnly);
    }

    if (pathname.startsWith(`${API_ROUTES.TRANSCODE_STATUS}/`)) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const tok = pathname.slice(API_ROUTES.TRANSCODE_STATUS.length + 1);
      if (!SAFE_TOKEN_RE.test(tok)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
      }
      const rawFpsCap = parseInt(urlObj.searchParams.get('fpsCap') || '30', 10);
      const fpsCap = rawFpsCap === 30 || rawFpsCap === 60 ? rawFpsCap : 30;
      let status = typeof transcodeService?.getTranscodeStatus === 'function'
        ? await transcodeService.getTranscodeStatus(tok, fpsCap)
        : { state: 'idle', progress: 0, error: null };
      if ((!status || status.state === 'idle') && typeof transcodeService?.getTranscodeStatus === 'function') {
        const paths = await inventoryService?.getItemPaths?.(tok);
        const abs = paths?.mainAbs || paths?.mainPath;
        if (abs) {
          const byAbs = await transcodeService.getTranscodeStatus(abs, fpsCap);
          if (byAbs && byAbs.state && byAbs.state !== 'idle') status = byAbs;
        }
      }
      if ((!status || status.state === 'idle') && readyTranscodes.has(`${tok}|${fpsCap}`)) {
        status = { state: 'ready', progress: 1, error: null };
      }
      return sendJson(res, 200, {
        ok: true,
        state: status?.state || 'idle',
        progress: Number.isFinite(Number(status?.progress)) ? Number(status.progress) : 0,
        error: status?.error ?? null,
      }, echoOrigin, headOnly);
    }

    if (pathname.startsWith(`${API_ROUTES.SCENE_VIDEO}/`)) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const tok = pathname.slice(API_ROUTES.SCENE_VIDEO.length + 1);
      return handleSceneVideo(req, res, tok, echoOrigin, headOnly);
    }

    if (pathname.startsWith(`${API_ROUTES.SLIDE}/`)) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const rest = pathname.slice(API_ROUTES.SLIDE.length + 1);
      const slashIdx = rest.indexOf('/');
      if (slashIdx <= 0) {
        return sendJson(res, 400, { ok: false, error: 'invalid_slide_route' }, echoOrigin, headOnly);
      }
      const tok = rest.slice(0, slashIdx);
      const idx = rest.slice(slashIdx + 1);
      return handleSlide(req, res, tok, idx, echoOrigin, headOnly);
    }

    // 5. Scene Payload Progress & GPU Frame Cache
    if (pathname === API_ROUTES.SCENE_PROGRESS) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const tok = String(urlObj.searchParams.get('mediaToken') || urlObj.searchParams.get('token') || '').trim();
      if (tok && !SAFE_TOKEN_RE.test(tok)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_token' }, echoOrigin, headOnly);
      }
      const progress = typeof mediaOrigin?.getPayloadProgress === 'function'
        ? await mediaOrigin.getPayloadProgress(tok)
        : { bytesServed: 0, totalBytes: 0, active: false, lastChunkAt: 0 };
      return sendJson(res, 200, {
        ok: true,
        bytesServed: Number(progress?.bytesServed) || 0,
        totalBytes: Number(progress?.totalBytes) || 0,
        active: Boolean(progress?.active),
        lastChunkAt: Number(progress?.lastChunkAt) || 0,
      }, echoOrigin, headOnly);
    }

    if (pathname.startsWith(`${API_ROUTES.SCENE_FRAME}/`)) {
      const tok = pathname.slice(API_ROUTES.SCENE_FRAME.length + 1);
      return handleSceneFrame(req, res, method, tok, echoOrigin);
    }

    // 6. Wallpaper Properties
    if (pathname.startsWith(`${API_ROUTES.PROPS}/`)) {
      const rawId = pathname.slice(API_ROUTES.PROPS.length + 1);
      return handleProps(req, res, method, rawId, echoOrigin);
    }

    // 7. Custom Uploads
    if (pathname === API_ROUTES.UPLOADS) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      return handleUploadPost(req, res, urlObj, echoOrigin);
    }

    if (pathname.startsWith(`${API_ROUTES.UPLOADS}/`)) {
      if (method !== 'DELETE') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!inventoryService || typeof inventoryService.deleteUpload !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'upload_unavailable' }, echoOrigin);
      }
      const id = safeDecodeURIComponent(pathname.slice(API_ROUTES.UPLOADS.length + 1)).trim();
      if (!id) return sendJson(res, 400, { ok: false, error: 'invalid_upload_id' }, echoOrigin);
      const delRes = await inventoryService.deleteUpload(id);
      if (delRes === false || delRes?.deleted === false || delRes?.ok === false) {
        return sendJson(res, 404, { ok: false, error: 'upload_not_found' }, echoOrigin);
      }
      broadcastEvent('inventory', { reason: 'delete', id });
      return sendJson(res, 200, { ok: true }, echoOrigin);
    }

    // 8. Glass Presets
    if (pathname === API_ROUTES.PRESETS) {
      if (!configStore) return sendJson(res, 503, { ok: false, error: 'config_store_unavailable' }, echoOrigin, headOnly);
      if (isGetOrHead) {
        return sendJson(res, 200, { ok: true, presets: configStore.getPresets() }, echoOrigin, headOnly);
      }
      if (method === 'POST') {
        const bodyRes = await readJsonBody(req);
        if (!bodyRes.ok) return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
        const preset = await configStore.savePreset(bodyRes.data);
        broadcastEvent('presets', { presets: configStore.getPresets() });
        return sendJson(res, 200, { ok: true, preset }, echoOrigin);
      }
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
    }

    if (pathname.startsWith(`${API_ROUTES.PRESETS}/`)) {
      if (method !== 'DELETE') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!configStore) return sendJson(res, 503, { ok: false, error: 'config_store_unavailable' }, echoOrigin);
      const id = safeDecodeURIComponent(pathname.slice(API_ROUTES.PRESETS.length + 1)).trim();
      const resDel = await configStore.deletePreset(id);
      if (!resDel.deleted) {
        return sendJson(res, 404, { ok: false, error: 'preset_not_found' }, echoOrigin);
      }
      broadcastEvent('presets', { presets: configStore.getPresets() });
      return sendJson(res, 200, { ok: true }, echoOrigin);
    }

    // 9. Windows Audio Spectrum, Now Playing & Occlusion
    if (pathname === API_ROUTES.AUDIO_SPECTRUM) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const data = typeof winMediaBridge?.getSpectrum === 'function'
        ? await winMediaBridge.getSpectrum()
        : { ok: true, running: false, status: 'unavailable', hint: 'Windows media bridge unavailable', bands: new Array(64).fill(0) };
      return sendJson(res, 200, {
        ok: true,
        running: Boolean(data?.running),
        status: data?.status || 'unavailable',
        hint: data?.hint || '',
        bands: Array.isArray(data?.bands) ? data.bands : new Array(64).fill(0),
      }, echoOrigin, headOnly);
    }

    if (pathname === API_ROUTES.NOW_PLAYING) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const data = typeof winMediaBridge?.getNowPlaying === 'function'
        ? await winMediaBridge.getNowPlaying()
        : { ok: true, status: 'unavailable', hint: 'Windows media bridge unavailable', media: null };
      return sendJson(res, 200, {
        ok: true,
        status: data?.status || 'unavailable',
        hint: data?.hint || '',
        media: data?.media ?? null,
      }, echoOrigin, headOnly);
    }

    if (pathname === API_ROUTES.NOW_PLAYING_ARTWORK) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const art = typeof winMediaBridge?.getArtwork === 'function'
        ? await winMediaBridge.getArtwork()
        : null;
      if (!art || !Buffer.isBuffer(art.buffer) || art.buffer.length === 0) {
        return sendJson(res, 404, { ok: false, error: 'no_artwork' }, echoOrigin, headOnly);
      }
      res.writeHead(200, buildHeaders({
        'Content-Type': art.mime || 'image/png',
        'Content-Length': String(art.buffer.length),
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'no-store',
      }, echoOrigin));
      res.end(headOnly ? undefined : art.buffer);
      return;
    }

    if (pathname === API_ROUTES.NOW_PLAYING_CONTROL) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const bodyRes = await readJsonBody(req);
      if (!bodyRes.ok) return sendJson(res, bodyRes.status, { ok: false, error: bodyRes.error }, echoOrigin);
      const action = typeof bodyRes.data.action === 'string' ? bodyRes.data.action.trim().toLowerCase() : '';
      if (!ALLOWED_MEDIA_ACTIONS.has(action)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_media_action' }, echoOrigin);
      }
      if (!winMediaBridge || typeof winMediaBridge.control !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'media_bridge_unavailable' }, echoOrigin);
      }
      const ctrlRes = await winMediaBridge.control(action);
      const ok = ctrlRes === true || ctrlRes?.ok !== false;
      return sendJson(res, ok ? 200 : 500, { ok, ...(ctrlRes?.error ? { error: ctrlRes.error } : {}) }, echoOrigin);
    }

    if (pathname === API_ROUTES.OCCLUSION) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const data = typeof winMediaBridge?.getOcclusion === 'function'
        ? await winMediaBridge.getOcclusion()
        : { ok: true, occluded: false, reason: 'unavailable' };
      return sendJson(res, 200, {
        ok: true,
        occluded: Boolean(data?.occluded),
        reason: String(data?.reason || 'visible'),
      }, echoOrigin, headOnly);
    }

    // 10. Version Update Checker & Safe Hot-Updater
    if (pathname === API_ROUTES.UPDATE_STATUS) {
      if (!isGetOrHead) return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      const st = typeof updaterService?.getStatus === 'function'
        ? updaterService.getStatus()
        : { ok: true, status: 'unconfigured', updateAvailable: false, hint: '更新服务未启用' };
      return sendJson(res, 200, st, echoOrigin, headOnly);
    }

    if (pathname === API_ROUTES.UPDATE_CHECK) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!updaterService || typeof updaterService.checkForUpdate !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'updater_unavailable' }, echoOrigin);
      }
      const st = await updaterService.checkForUpdate({ force: true });
      return sendJson(res, 200, st, echoOrigin);
    }

    if (pathname === API_ROUTES.UPDATE_APPLY) {
      if (method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, echoOrigin);
      if (!updaterService || typeof updaterService.applyUpdate !== 'function') {
        return sendJson(res, 503, { ok: false, error: 'updater_unavailable' }, echoOrigin);
      }
      const resApply = await updaterService.applyUpdate();
      return sendJson(res, resApply.ok ? 200 : 400, resApply, echoOrigin);
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' }, echoOrigin, headOnly);
  }

  async function start() {
    if (server?.listening) {
      return { port: boundPort, apiBase: getBaseUrl(), token: sessionToken };
    }
    const targetPort = resolveTargetPort();

    const srv = http.createServer((req, res) => {
      Promise.resolve(handleRequest(req, res)).catch((err) => {
        const status = Number.isInteger(err?.status) ? err.status : 500;
        const code = err?.code || (status === 500 ? 'internal_error' : 'request_error');
        if (status >= 500) {
          onLog(`[error] API ${req.method} ${req.url}: ${err?.message || err}`);
        }
        if (!res.headersSent) {
          const originCheck = verifyOriginHeader(req);
          sendJson(res, status, { ok: false, error: code, message: err?.message || String(err) }, originCheck.echoOrigin);
        } else {
          try { res.end(); } catch {}
        }
      });
    });

    srv.on('connection', (sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      srv.once('error', onError);
      srv.listen(targetPort, LOOPBACK_HOST, () => {
        srv.removeListener('error', onError);
        resolve();
      });
    });

    const addr = srv.address();
    boundPort = addr && typeof addr === 'object' ? addr.port : targetPort;
    server = srv;

    sseHeartbeatTimer = setInterval(() => {
      for (const client of [...sseClients]) {
        try {
          if (client.writableEnded || client.destroyed) {
            sseClients.delete(client);
          } else {
            client.write(': ping\n\n');
          }
        } catch {
          sseClients.delete(client);
        }
      }
    }, SSE_HEARTBEAT_MS);
    sseHeartbeatTimer.unref?.();

    onLog(`[api] listening on http://${LOOPBACK_HOST}:${boundPort}`);
    return { port: boundPort, apiBase: getBaseUrl(), token: sessionToken };
  }

  async function stop() {
    if (sseHeartbeatTimer) {
      clearInterval(sseHeartbeatTimer);
      sseHeartbeatTimer = null;
    }
    for (const client of [...sseClients]) {
      try { client.end(); } catch {}
    }
    sseClients.clear();

    for (const sock of [...sockets]) {
      try { sock.destroy(); } catch {}
    }
    sockets.clear();

    const srv = server;
    server = null;
    boundPort = 0;
    if (!srv) return;
    await new Promise((resolve) => {
      try {
        srv.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  return {
    start,
    stop,
    getPort,
    getBaseUrl,
    getBase: getBaseUrl,
    getToken,
    token: sessionToken,
    broadcastEvent,
    get server() {
      return server;
    },
  };
}
