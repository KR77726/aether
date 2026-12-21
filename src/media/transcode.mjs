/**
 * Video/FFmpeg Pipeline, HTTP 206 Range Streaming (with virtual MP4 faststart),
 * FPS-capped MP4 transcoding, and video preview thumbnail extraction.
 *
 * FFmpeg resolution order:
 *   1. AG_WE_FFMPEG environment variable
 *   2. <pluginRoot>/bin/ffmpeg(.exe) or <dataDir>/bin/ffmpeg(.exe)
 *   3. System PATH (`ffmpeg`)
 *
 * Concurrency & Hygiene:
 *   - Max 1 active FPS-cap transcode at a time; switching to a different video/cap
 *     aborts the stale job and deletes its `.tmp<pid>_<seq>` output immediately.
 *   - Atomic `.tmp<pid>_<seq>` -> rename on completion.
 *   - Every child process spawned with `windowsHide: true` (zero flashing consoles).
 *   - Every open stream tracked and destroyed on `res.close` / `dispose()`.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { analyzeMp4VirtualFaststart, probeMp4 } from './mp4-probe.mjs';

const MIME_BY_EXT = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  apng: 'image/apng',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  wasm: 'application/wasm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
};

export function mimeForFile(filePath, fallback = 'application/octet-stream') {
  const s = String(filePath || '');
  const dot = s.lastIndexOf('.');
  if (dot < 0) return fallback;
  const ext = s.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

function notModifiedSince(req, etag, mtimeMs) {
  const headers = (req && req.headers) || {};
  const inm = headers['if-none-match'];
  if (typeof inm === 'string' && inm.trim()) {
    const list = inm.split(',').map((s) => s.trim().replace(/^W\//, ''));
    return list.includes('*') || list.includes(String(etag).replace(/^W\//, ''));
  }
  const ims = headers['if-modified-since'];
  if (typeof ims === 'string' && ims.trim()) {
    const t = Date.parse(ims);
    if (Number.isFinite(t)) return Math.floor(Number(mtimeMs) / 1000) * 1000 <= t;
  }
  return false;
}

function createVirtualLayoutStream(layout, filePath, start, end) {
  const parts = [];
  for (const seg of layout.segments) {
    const segEnd = seg.vStart + seg.len - 1;
    if (segEnd < start || seg.vStart > end) continue;
    parts.push({
      seg,
      from: Math.max(start, seg.vStart) - seg.vStart,
      to: Math.min(end, segEnd) - seg.vStart,
    });
  }
  if (!parts.length) return Readable.from([], { objectMode: false });
  if (parts.length === 1) {
    const { seg, from, to } = parts[0];
    if (seg.buf) return Readable.from([seg.buf.subarray(from, to + 1)], { objectMode: false });
    return createReadStream(filePath, { start: seg.srcStart + from, end: seg.srcStart + to });
  }
  return Readable.from(
    (async function* streamParts() {
      for (const { seg, from, to } of parts) {
        if (seg.buf) {
          yield seg.buf.subarray(from, to + 1);
          continue;
        }
        const rs = createReadStream(filePath, { start: seg.srcStart + from, end: seg.srcStart + to });
        try {
          for await (const chunk of rs) yield chunk;
        } finally {
          rs.destroy();
        }
      }
    })(),
    { objectMode: false },
  );
}

function renameWithRetry(src, dst) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      renameSync(src, dst);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code !== 'EBUSY' && err?.code !== 'EPERM') throw err;
    }
  }
  throw lastErr;
}

function resolveAbsPath(itemOrAbs) {
  if (!itemOrAbs) return null;
  if (typeof itemOrAbs === 'string') return itemOrAbs;
  if (typeof itemOrAbs === 'object') {
    if (typeof itemOrAbs.mainAbs === 'string') return itemOrAbs.mainAbs;
    if (typeof itemOrAbs.fileAbs === 'string') return itemOrAbs.fileAbs;
    if (typeof itemOrAbs.filePath === 'string') return itemOrAbs.filePath;
    if (typeof itemOrAbs.dir === 'string' && typeof itemOrAbs.mainFile === 'string') {
      return join(itemOrAbs.dir, itemOrAbs.mainFile);
    }
  }
  return null;
}

function resolveTokenKey(itemOrAbs) {
  if (itemOrAbs && typeof itemOrAbs === 'object' && typeof itemOrAbs.token === 'string') {
    return itemOrAbs.token;
  }
  return null;
}

/**
 * Create the FFmpeg transcode & HTTP Range media streaming service.
 */
export function createTranscodeService({ cacheDir, dataDir, pluginRoot, onLog } = {}) {
  const log = (level, msg) => {
    try {
      if (typeof onLog === 'function') onLog(level, msg);
    } catch { /* ignore */ }
  };

  const baseCacheDir = cacheDir || (dataDir ? join(dataDir, 'cache') : '');
  const transcodesDir = () => join(baseCacheDir, 'transcodes');
  const previewsDir = () => join(baseCacheDir, 'previews');

  const activeStreams = new Set();
  const activeChildren = new Set();

  // Status ledger indexed by both `${abs}|${cap}` and `${token}|${cap}`
  const statusByKey = new Map();
  let currentJob = null; // { key, tokenKey, cachePath, tmpPath, ctrl, promise }
  let tmpSeq = 0;
  let disposed = false;

  // Preview extraction concurrency gate (max 2)
  const previewInflight = new Map();
  let previewActive = 0;
  const previewWaiters = [];

  // Cached ffmpeg availability info
  let ffmpegInfoCache = null;

  function ensureDir(dir) {
    if (!dir) return '';
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    return dir;
  }

  function ffmpegExeName() {
    return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  }

  function probeFfmpegBinarySync(binPath) {
    try {
      const stdout = execFileSync(binPath, ['-version'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const firstLine = String(stdout || '').split(/\r?\n/)[0] || '';
      const verMatch = /ffmpeg version\s+([^\s]+)/i.exec(firstLine);
      return {
        available: true,
        path: binPath,
        version: verMatch ? verMatch[1] : firstLine.slice(0, 64) || 'unknown',
      };
    } catch {
      return null;
    }
  }

  /**
   * Synchronous cached FFmpeg probe (compatible with both sync and `await` callers).
   */
  function getFfmpegInfo({ force = false } = {}) {
    if (!force && ffmpegInfoCache) return ffmpegInfoCache;
    const candidates = [];
    const envBin = (process.env.AG_WE_FFMPEG || '').trim();
    if (envBin) candidates.push(envBin);
    if (pluginRoot) {
      const localBin = join(pluginRoot, 'bin', ffmpegExeName());
      if (existsSync(localBin)) candidates.push(localBin);
    }
    if (dataDir) {
      const dataBin = join(dataDir, 'bin', ffmpegExeName());
      if (existsSync(dataBin)) candidates.push(dataBin);
    }
    candidates.push(ffmpegExeName());

    for (const cand of candidates) {
      const res = probeFfmpegBinarySync(cand);
      if (res) {
        ffmpegInfoCache = res;
        return res;
      }
    }
    ffmpegInfoCache = { available: false, path: null, version: null };
    return ffmpegInfoCache;
  }

  function setStatus(absKey, tokenKey, state) {
    statusByKey.set(absKey, state);
    if (tokenKey) statusByKey.set(tokenKey, state);
    if (statusByKey.size > 200) {
      const oldest = statusByKey.keys().next().value;
      if (oldest !== undefined) statusByKey.delete(oldest);
    }
  }

  function cachePathForTranscode(abs, fpsCap) {
    const st = statSync(abs);
    const hash = createHash('sha256')
      .update(`${abs}|${st.size}|${Math.round(st.mtimeMs)}|${fpsCap}`)
      .digest('hex')
      .slice(0, 20);
    return join(ensureDir(transcodesDir()), `${hash}_${fpsCap}.mp4`);
  }

  function runFfmpegCommand(ffPath, args, { signal, timeoutMs = 10 * 60 * 1000, onProgress } = {}) {
    return new Promise((resolveRun, rejectRun) => {
      if (disposed) {
        rejectRun(new Error('Transcode service disposed'));
        return;
      }
      if (signal?.aborted) {
        rejectRun(new Error('Transcode aborted'));
        return;
      }

      let proc;
      try {
        proc = spawn(ffPath, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        rejectRun(err);
        return;
      }

      activeChildren.add(proc);
      let settled = false;
      let stderrTail = '';
      let stdoutBuf = '';
      let timer = null;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        activeChildren.delete(proc);
        if (signal) signal.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        try { proc.kill(); } catch { /* ignore */ }
      };

      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      timer = setTimeout(() => {
        try { proc.kill(); } catch { /* ignore */ }
        if (!settled) {
          settled = true;
          cleanup();
          rejectRun(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      if (proc.stdout && typeof onProgress === 'function') {
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data', (chunk) => {
          stdoutBuf += chunk;
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() || '';
          for (const line of lines) {
            const idx = line.indexOf('=');
            if (idx > 0) {
              const k = line.slice(0, idx).trim();
              const v = line.slice(idx + 1).trim();
              if (k === 'out_time_us' || k === 'out_time_ms') {
                const us = Number(v);
                if (Number.isFinite(us) && us >= 0) onProgress(us / 1e6);
              }
            }
          }
        });
      }

      if (proc.stderr) {
        proc.stderr.setEncoding('utf8');
        proc.stderr.on('data', (chunk) => {
          stderrTail = (stderrTail + chunk).slice(-2048);
        });
      }

      proc.once('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectRun(err);
      });

      proc.once('exit', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (code === 0) {
          resolveRun();
        } else if (signal?.aborted) {
          rejectRun(new Error('Transcode aborted'));
        } else {
          const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
          rejectRun(new Error(`ffmpeg exited ${code}${detail ? `: ${detail}` : ''}`));
        }
      });
    });
  }

  async function resolveMediaFile(itemOrAbs, fpsCap = 0) {
    const abs = resolveAbsPath(itemOrAbs);
    if (!abs || !existsSync(abs)) {
      throw new Error('Media file not found');
    }

    const cap = Number(fpsCap) || 0;
    if (cap !== 30 && cap !== 60) {
      return { filePath: abs, transcoded: false, state: 'ready', progress: 1 };
    }

    const token = resolveTokenKey(itemOrAbs);
    const absKey = `${abs}|${cap}`;
    const tokenKey = token ? `${token}|${cap}` : null;

    const mediaInfo = probeMp4(abs);
    if (mediaInfo && mediaInfo.fps && mediaInfo.fps <= cap + 0.5) {
      setStatus(absKey, tokenKey, { state: 'ready', progress: 1, error: null, filePath: abs });
      return { filePath: abs, transcoded: false, state: 'ready', progress: 1 };
    }

    const cachePath = cachePathForTranscode(abs, cap);

    if (existsSync(cachePath)) {
      const readyState = { state: 'ready', progress: 1, error: null, filePath: cachePath };
      setStatus(absKey, tokenKey, readyState);
      return { filePath: cachePath, transcoded: true, state: 'ready', progress: 1 };
    }

    // If same job is already active, await it
    if (currentJob && currentJob.key === absKey) {
      const filePath = await currentJob.promise;
      return { filePath, transcoded: true, state: 'ready', progress: 1 };
    }

    // Concurrency limit = 1: abort stale job if user switched video/fpsCap
    if (currentJob) {
      log('info', `Cancelling stale transcode job (${currentJob.key}) for new request (${absKey})`);
      currentJob.ctrl.abort();
      try { unlinkSync(currentJob.tmpPath); } catch { /* ignore */ }
      setStatus(currentJob.key, currentJob.tokenKey, {
        state: 'idle',
        progress: 0,
        error: null,
      });
      currentJob = null;
    }

    const ffInfo = await getFfmpegInfo();
    if (!ffInfo.available || !ffInfo.path) {
      const errMsg = 'FFmpeg not available';
      setStatus(absKey, tokenKey, { state: 'error', progress: 0, error: errMsg });
      return { filePath: abs, transcoded: false, state: 'error', progress: 0, error: errMsg };
    }

    const ctrl = new AbortController();
    const tmpPath = `${cachePath}.tmp${process.pid}_${++tmpSeq}`;
    const durationSec = mediaInfo && mediaInfo.duration > 0 ? mediaInfo.duration : 0;

    const statusObj = { state: 'running', progress: 0, error: null };
    setStatus(absKey, tokenKey, statusObj);

    const jobPromise = (async () => {
      const baseArgs = [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-progress', 'pipe:1',
        '-i', abs,
        '-map', '0:v:0',
        '-map', '0:a?',
        '-vf', `fps=${cap}`,
        '-g', String(cap * 2),
        '-pix_fmt', 'yuv420p',
      ];
      if (durationSec > 0) {
        baseArgs.push('-t', String(durationSec));
      }

      const encoders = [
        ['-c:v', 'h264_nvenc', '-preset', 'p1', '-cq', '22'],
        ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'],
      ];

      let lastErr = null;
      for (const encArgs of encoders) {
        if (ctrl.signal.aborted) break;
        try { unlinkSync(tmpPath); } catch { /* ignore */ }
        try {
          await runFfmpegCommand(
            ffInfo.path,
            [
              ...baseArgs,
              ...encArgs,
              '-c:a', 'aac',
              '-b:a', '128k',
              '-movflags', '+faststart',
              '-f', 'mp4',
              tmpPath,
            ],
            {
              signal: ctrl.signal,
              timeoutMs: 10 * 60 * 1000,
              onProgress: (outSec) => {
                if (durationSec > 0) {
                  statusObj.progress = Math.max(0.01, Math.min(0.99, Math.round((outSec / durationSec) * 1000) / 1000));
                } else {
                  statusObj.progress = Math.min(0.95, statusObj.progress + 0.02);
                }
              },
            },
          );
          renameWithRetry(tmpPath, cachePath);
          setStatus(absKey, tokenKey, { state: 'ready', progress: 1, error: null, filePath: cachePath });
          return cachePath;
        } catch (err) {
          lastErr = err;
          if (ctrl.signal.aborted) break;
        }
      }

      try { unlinkSync(tmpPath); } catch { /* ignore */ }
      const errMsg = String(lastErr?.message || 'Transcode failed');
      setStatus(absKey, tokenKey, { state: 'error', progress: 0, error: errMsg });
      throw lastErr || new Error(errMsg);
    })();

    const job = { key: absKey, tokenKey, cachePath, tmpPath, ctrl, promise: jobPromise };
    currentJob = job;

    try {
      const outPath = await jobPromise;
      return { filePath: outPath, transcoded: true, state: 'ready', progress: 1 };
    } catch (err) {
      return {
        filePath: abs,
        transcoded: false,
        state: 'error',
        progress: 0,
        error: String(err?.message || err),
      };
    } finally {
      if (currentJob === job) currentJob = null;
    }
  }

  function getTranscodeStatus(tokenOrAbs, fpsCap = 0) {
    const cap = Number(fpsCap) || 0;
    if (cap !== 30 && cap !== 60) {
      return { ok: true, state: 'idle', progress: 0, error: null };
    }
    const key = `${tokenOrAbs}|${cap}`;
    const hit = statusByKey.get(key);
    if (hit) {
      return {
        ok: true,
        state: hit.state,
        progress: hit.progress,
        error: hit.error || null,
      };
    }
    if (typeof tokenOrAbs === 'string' && existsSync(tokenOrAbs)) {
      try {
        const cachePath = cachePathForTranscode(tokenOrAbs, cap);
        if (existsSync(cachePath)) {
          return { ok: true, state: 'ready', progress: 1, error: null };
        }
      } catch { /* ignore */ }
    }
    return { ok: true, state: 'idle', progress: 0, error: null };
  }

  function acquirePreviewSlot() {
    if (previewActive < 2) {
      previewActive += 1;
      return Promise.resolve();
    }
    return new Promise((r) => previewWaiters.push(r));
  }

  function releasePreviewSlot() {
    const next = previewWaiters.shift();
    if (next) next();
    else previewActive = Math.max(0, previewActive - 1);
  }

  async function extractVideoPreview(itemOrAbs) {
    const abs = resolveAbsPath(itemOrAbs);
    if (!abs || !existsSync(abs) || !baseCacheDir) return null;

    let st;
    try {
      st = statSync(abs);
      if (!st.isFile()) return null;
    } catch {
      return null;
    }

    const hash = createHash('sha256')
      .update(`${abs}|${st.size}|${Math.round(st.mtimeMs)}|960`)
      .digest('hex')
      .slice(0, 24);
    const outPath = join(ensureDir(previewsDir()), `pv_${hash}.jpg`);
    if (existsSync(outPath)) return outPath;

    if (previewInflight.has(outPath)) return previewInflight.get(outPath);

    const promise = (async () => {
      await acquirePreviewSlot();
      const tmpPath = `${outPath}.tmp${process.pid}_${++tmpSeq}`;
      try {
        if (existsSync(outPath)) return outPath;
        const ffInfo = await getFfmpegInfo();
        if (!ffInfo.available || !ffInfo.path) return null;

        for (const seekSec of [1, 0]) {
          try { unlinkSync(tmpPath); } catch { /* ignore */ }
          try {
            await runFfmpegCommand(
              ffInfo.path,
              [
                '-y', '-hide_banner', '-loglevel', 'error',
                '-ss', String(seekSec),
                '-i', abs,
                '-frames:v', '1',
                '-an',
                '-vf', "scale='min(960,iw)':-2",
                '-q:v', '3',
                '-update', '1',
                '-f', 'image2',
                tmpPath,
              ],
              { timeoutMs: 30 * 1000 },
            );
            if (existsSync(tmpPath) && statSync(tmpPath).size > 0) {
              renameWithRetry(tmpPath, outPath);
              return outPath;
            }
          } catch {
            /* try next seek offset */
          }
        }
        try { unlinkSync(tmpPath); } catch { /* ignore */ }
        return null;
      } finally {
        releasePreviewSlot();
      }
    })();

    previewInflight.set(outPath, promise);
    try {
      return await promise;
    } finally {
      if (previewInflight.get(outPath) === promise) previewInflight.delete(outPath);
    }
  }

  function trackStream(stream, res) {
    activeStreams.add(stream);
    const cleanup = () => {
      activeStreams.delete(stream);
      if (!stream.destroyed) {
        try { stream.destroy(); } catch { /* ignore */ }
      }
    };
    stream.once('end', cleanup);
    stream.once('error', (err) => {
      cleanup();
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      } else {
        try { res.destroy(); } catch { /* ignore */ }
      }
    });
    res.once('close', cleanup);
    stream.pipe(res);
    return stream;
  }

  /**
   * Stream a local file over HTTP with full 200/206 Range, ETag/304, HEAD, and virtual MP4 faststart support.
   */
  function streamFileWithRange(req, res, filePath, contentType, extraHeaders = {}) {
    let st;
    try {
      st = filePath ? statSync(filePath) : null;
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('not found');
      return;
    }

    const method = String(req?.method || 'GET').toUpperCase();
    const headOnly = method === 'HEAD';
    const mime = contentType || mimeForFile(filePath);
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (extraHeaders && typeof extraHeaders === 'object') {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) res.setHeader(k, String(v));
      }
    }

    const range = req?.headers?.range;
    if (!headOnly && !range && notModifiedSince(req, etag, st.mtimeMs)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    // Use virtual MP4 faststart layout for tail-moov MP4s (zero disk copy)
    let layout = null;
    if (mime === 'video/mp4' || mime === 'video/quicktime') {
      const vfs = analyzeMp4VirtualFaststart(filePath);
      if (vfs && vfs.kind === 'virtual') layout = vfs;
    }

    const size = layout ? layout.size : st.size;
    const openStream = (from, to) => (
      layout
        ? createVirtualLayoutStream(layout, filePath, from, to)
        : createReadStream(filePath, { start: from, end: to })
    );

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
        const suffix = parseInt(m[2], 10);
        start = Math.max(0, size - suffix);
        end = size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${size}`);
        res.end();
        return;
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (headOnly) {
        res.end();
        return;
      }
      trackStream(openStream(start, end), res);
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(size));
    if (headOnly) {
      res.end();
      return;
    }
    if (size === 0) {
      res.end();
      return;
    }
    trackStream(openStream(0, size - 1), res);
  }

  function sweepOrphans() {
    if (!baseCacheDir) return { removed: 0 };
    const ownPrefix = `.tmp${process.pid}_`;
    let removed = 0;
    for (const dir of [transcodesDir(), previewsDir()]) {
      let names;
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (name.includes(ownPrefix)) continue;
        if (/\.tmp\d*(_\d+)?$/.test(name) || /\.part\d*$/.test(name)) {
          try {
            unlinkSync(join(dir, name));
            removed += 1;
          } catch { /* ignore */ }
        }
      }
    }
    return { removed };
  }

  function dispose() {
    disposed = true;
    if (currentJob) {
      try { currentJob.ctrl.abort(); } catch { /* ignore */ }
      try { unlinkSync(currentJob.tmpPath); } catch { /* ignore */ }
      currentJob = null;
    }
    for (const proc of activeChildren) {
      try { proc.kill(); } catch { /* ignore */ }
    }
    activeChildren.clear();
    for (const stream of activeStreams) {
      try { stream.destroy(); } catch { /* ignore */ }
    }
    activeStreams.clear();
  }

  return {
    getFfmpegInfo,
    resolveMediaFile,
    getTranscodeStatus,
    extractVideoPreview,
    streamFileWithRange,
    sweepOrphans,
    dispose,
  };
}
