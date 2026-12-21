/**
 * GPU Live-Captured PNG Frame Store (`/api/scene-frame/:token`).
 *
 * Stores live WebWallGL canvas captures (`<token>_gpu.png`) and optional custom
 * frame overrides, parses PNG IHDR width/height to emit `X-WE-GPU-W` & `X-WE-GPU-H`,
 * enforces a strict 10MB max size + PNG magic/IHDR/IEND validation, and serializes
 * concurrent writes per token using atomic `.tmp` -> rename.
 */

import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const GPU_FRAME_MAX_BYTES = 10 * 1024 * 1024;
export const GPU_FRAME_MIN_BYTES = 67;

const TOKEN_SAFE_RE = /^[A-Za-z0-9_-]{1,128}$/;

function sanitizeToken(token) {
  const s = String(token || '').trim();
  return TOKEN_SAFE_RE.test(s) ? s : null;
}

export function validatePngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < GPU_FRAME_MIN_BYTES || buf.length > GPU_FRAME_MAX_BYTES) {
    return { ok: false, error: buf && buf.length > GPU_FRAME_MAX_BYTES ? 'PNG exceeds 10MB limit' : 'Invalid PNG length' };
  }
  const hasSig =
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  if (!hasSig) return { ok: false, error: 'Invalid PNG signature' };
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return { ok: false, error: 'Missing PNG IHDR chunk' };
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!(width > 0) || !(height > 0) || width > 16384 || height > 16384) {
    return { ok: false, error: 'Invalid PNG IHDR dimensions' };
  }
  const hasIend = buf.toString('latin1', buf.length - 8, buf.length - 4) === 'IEND';
  if (!hasIend) return { ok: false, error: 'Missing PNG IEND chunk' };
  return { ok: true, width, height };
}

export function readPngDimsFromFile(filePath) {
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const head = Buffer.alloc(33);
    if (readSync(fd, head, 0, 33, 0) < 24) return null;
    if (
      head[0] !== 0x89 || head[1] !== 0x50 || head[2] !== 0x4e || head[3] !== 0x47
      || head.toString('latin1', 12, 16) !== 'IHDR'
    ) {
      return null;
    }
    const width = head.readUInt32BE(16);
    const height = head.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Create the GPU frame store service.
 * @param {object} opts
 * @param {string} opts.liveFramesDir Directory for `<token>_gpu.png`
 * @param {string} [opts.overridesDir] Optional directory for custom override frames
 */
export function createFrameStore({ liveFramesDir, overridesDir } = {}) {
  const writeLocks = new Map();
  let tmpSeq = 0;

  function ensureDir(dir) {
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    return dir;
  }

  function gpuPathFor(token) {
    const safe = sanitizeToken(token);
    if (!safe || !liveFramesDir) return null;
    return join(liveFramesDir, `${safe}_gpu.png`);
  }

  function overridePathFor(token) {
    const safe = sanitizeToken(token);
    if (!safe || !overridesDir) return null;
    for (const ext of ['png', 'jpg', 'webp']) {
      const p = join(overridesDir, `${safe}.${ext}`);
      if (existsSync(p)) return { path: p, ext };
    }
    return null;
  }

  function locateFrame(token) {
    const gpuPath = gpuPathFor(token);
    if (gpuPath && existsSync(gpuPath)) {
      try {
        const st = statSync(gpuPath);
        if (st.isFile() && st.size >= GPU_FRAME_MIN_BYTES) {
          const dims = readPngDimsFromFile(gpuPath);
          return {
            filePath: gpuPath,
            size: st.size,
            mtimeMs: st.mtimeMs,
            mime: 'image/png',
            width: dims ? dims.width : null,
            height: dims ? dims.height : null,
            source: 'gpu',
          };
        }
      } catch { /* fall through */ }
    }

    const ov = overridePathFor(token);
    if (ov) {
      try {
        const st = statSync(ov.path);
        if (st.isFile() && st.size > 0) {
          const dims = ov.ext === 'png' ? readPngDimsFromFile(ov.path) : null;
          const mime = ov.ext === 'jpg' ? 'image/jpeg' : ov.ext === 'webp' ? 'image/webp' : 'image/png';
          return {
            filePath: ov.path,
            size: st.size,
            mtimeMs: st.mtimeMs,
            mime,
            width: dims ? dims.width : null,
            height: dims ? dims.height : null,
            source: 'override',
          };
        }
      } catch { /* ignore */ }
    }
    return null;
  }

  function buildHeaders(meta) {
    const headers = {
      'Content-Type': meta.mime,
      'Content-Length': String(meta.size),
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    };
    if (meta.width && meta.height) {
      headers['X-WE-GPU-W'] = String(meta.width);
      headers['X-WE-GPU-H'] = String(meta.height);
    }
    return headers;
  }

  function headFrame(token) {
    const meta = locateFrame(token);
    if (!meta) return { exists: false, headers: { 'Cache-Control': 'no-store' } };
    return {
      exists: true,
      ...meta,
      headers: buildHeaders(meta),
    };
  }

  function getFrame(token) {
    const meta = locateFrame(token);
    if (!meta) return null;
    return {
      ...meta,
      headers: buildHeaders(meta),
    };
  }

  async function putFrame(token, rawBuffer) {
    const safe = sanitizeToken(token);
    if (!safe) return { ok: false, status: 400, error: 'Invalid frame token' };
    if (!liveFramesDir) return { ok: false, status: 500, error: 'liveFramesDir not configured' };

    const buf = Buffer.isBuffer(rawBuffer)
      ? rawBuffer
      : (rawBuffer instanceof Uint8Array ? Buffer.from(rawBuffer) : null);
    const check = validatePngBuffer(buf);
    if (!check.ok) {
      const status = buf && buf.length > GPU_FRAME_MAX_BYTES ? 413 : 415;
      return { ok: false, status, error: check.error };
    }

    // Serialize writes per token
    const prev = writeLocks.get(safe) || Promise.resolve();
    let result;
    const next = prev.catch(() => {}).then(() => {
      ensureDir(liveFramesDir);
      const target = join(liveFramesDir, `${safe}_gpu.png`);
      const tmp = `${target}.tmp${process.pid}_${++tmpSeq}`;
      try {
        writeFileSync(tmp, buf);
        renameSync(tmp, target);
        result = {
          ok: true,
          status: 200,
          width: check.width,
          height: check.height,
          size: buf.length,
          filePath: target,
          headers: {
            'X-WE-GPU-W': String(check.width),
            'X-WE-GPU-H': String(check.height),
          },
        };
      } catch (err) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        result = { ok: false, status: 500, error: String(err?.message || err) };
      }
    });

    writeLocks.set(safe, next);
    try {
      await next;
    } finally {
      if (writeLocks.get(safe) === next) writeLocks.delete(safe);
    }
    return result;
  }

  async function deleteFrame(token) {
    const safe = sanitizeToken(token);
    if (!safe) return { ok: false, deleted: false };
    const prev = writeLocks.get(safe) || Promise.resolve();
    let deleted = false;
    const next = prev.catch(() => {}).then(() => {
      const target = gpuPathFor(safe);
      if (target && existsSync(target)) {
        try {
          unlinkSync(target);
          deleted = true;
        } catch { /* ignore */ }
      }
    });
    writeLocks.set(safe, next);
    try {
      await next;
    } finally {
      if (writeLocks.get(safe) === next) writeLocks.delete(safe);
    }
    return { ok: true, deleted };
  }

  /**
   * Convenience HTTP handler for HEAD/GET/PUT/DELETE `/api/scene-frame/:token`.
   */
  function serveFrame(req, res, token) {
    const method = String(req?.method || 'GET').toUpperCase();
    if (method === 'HEAD') {
      const info = headFrame(token);
      if (!info.exists) {
        res.statusCode = 404;
        res.setHeader('Cache-Control', 'no-store');
        res.end();
        return;
      }
      res.writeHead(200, info.headers);
      res.end();
      return;
    }

    if (method === 'GET') {
      const frame = getFrame(token);
      if (!frame) {
        res.statusCode = 404;
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: 'frame not found' }));
        return;
      }
      res.writeHead(200, frame.headers);
      const rs = createReadStream(frame.filePath);
      rs.on('error', () => {
        try { res.destroy(); } catch { /* ignore */ }
      });
      res.once('close', () => {
        if (!rs.destroyed) {
          try { rs.destroy(); } catch { /* ignore */ }
        }
      });
      rs.pipe(res);
      return;
    }

    if (method === 'DELETE') {
      deleteFrame(token).then((out) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(out));
      });
      return;
    }

    if (method === 'PUT') {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        if (aborted) return;
        total += chunk.length;
        if (total > GPU_FRAME_MAX_BYTES) {
          aborted = true;
          res.writeHead(413, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ ok: false, error: 'PNG exceeds 10MB limit' }));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', async () => {
        if (aborted) return;
        const out = await putFrame(token, Buffer.concat(chunks, total));
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...(out.headers || {}),
        };
        res.writeHead(out.status || (out.ok ? 200 : 400), headers);
        res.end(JSON.stringify({
          ok: out.ok,
          width: out.width || null,
          height: out.height || null,
          size: out.size || 0,
          ...(out.error ? { error: out.error } : {}),
        }));
      });
      req.on('error', () => {
        if (!aborted && !res.headersSent) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'request error' }));
        }
      });
      return;
    }

    res.writeHead(405, { 'Cache-Control': 'no-store' });
    res.end('method not allowed');
  }

  return {
    headFrame,
    getFrame,
    putFrame,
    deleteFrame,
    serveFrame,
  };
}
