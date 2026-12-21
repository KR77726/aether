/**
 * media-bridge.mjs — Tiered Windows Media & Occlusion Bridge for Antigravity Wallpaper Engine.
 *
 * Tiers:
 *   1. `upstream-bridge`: Optional external `AG_WE_MEDIA_BRIDGE` binary (upstream stdio NDJSON).
 *   2. `native-win-media` (default on Windows): Compiles once (SHA-256 cached <5ms) and supervises
 *      our native C# helper `ag-we-win-media.exe` providing:
 *        - WASAPI Loopback 64-band audio spectrum (zero Stereo Mix / VB-Cable needed!)
 *        - Windows GSMTC Now Playing + album artwork + play/pause/toggle/next/previous controls
 *        - Native Win32 + DWM window occlusion probe
 *   3. `ffmpeg-fallback`: If compilation or native helper fatally fails, falls back gracefully to
 *      `ffmpeg dshow` (Stereo Mix / VB-Cable) for audio spectrum and clean `unavailable` status
 *      for Now Playing / Occlusion. NEVER throws or crashes the host!
 */

import { execFile, spawn as spawnDefault } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureWinMediaHelper } from './helper-compiler.mjs';

const BANDS = 64;
const ARTWORK_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_CALL_TIMEOUT_MS = 5000;
const BOOT_TIMEOUT_MS = 15000;
const CONTROL_TIMEOUT_MS = 5000;
const OCCLUSION_TIMEOUT_MS = 2500;
const KILL_GRACE_MS = 1200;
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 5 * 60 * 1000;
const AUDIO_OFF_HINT = '已在设置中关闭「系统音频反应」';

const NATIVE_CONTROL_MAP = Object.freeze({
  play: 'play',
  pause: 'pause',
  toggle: 'toggle',
  playPause: 'toggle',
  'play-pause': 'toggle',
  next: 'next',
  skipNext: 'next',
  'skip-next': 'next',
  previous: 'previous',
  prev: 'previous',
  skipPrevious: 'previous',
  'skip-previous': 'previous',
});

const UPSTREAM_CONTROL_MAP = Object.freeze({
  play: 'play',
  pause: 'pause',
  toggle: 'play-pause',
  playPause: 'play-pause',
  'play-pause': 'play-pause',
  next: 'next',
  skipNext: 'next',
  'skip-next': 'next',
  previous: 'previous',
  prev: 'previous',
  skipPrevious: 'previous',
  'skip-previous': 'previous',
});

// ── Image Sniffing ───────────────────────────────────────────────────────────

function sniffImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return '';
}

function readArtworkFileSafe(filePath, hintedMime = '') {
  if (!filePath || typeof filePath !== 'string') return null;
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (st.size <= 0 || st.size > ARTWORK_MAX_BYTES) return null;
    const buffer = readFileSync(filePath);
    const mime = sniffImageMime(buffer) || (String(hintedMime).startsWith('image/') ? hintedMime : '');
    if (!mime) return null;
    return { buffer, mime };
  } catch {
    return null;
  }
}

// ── Radix-2 FFT (used by Tier 3 FFmpeg fallback) ─────────────────────────────

function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const ur = re[a];
        const ui = im[a];
        const vr = re[b] * cwr - im[b] * cwi;
        const vi = re[b] * cwi + im[b] * cwr;
        re[a] = ur + vr;
        im[a] = ui + vi;
        re[b] = ur - vr;
        im[b] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
}

function bandsFromPcm(samples, out) {
  const n = samples.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    re[i] = samples[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  fftInPlace(re, im);
  const half = n / 2;
  const usable = half * 0.72;
  const lo = 2;
  for (let b = 0; b < BANDS; b++) {
    const f0 = lo + Math.floor(usable * (b / BANDS) ** 2);
    const f1 = Math.max(f0 + 1, lo + Math.floor(usable * ((b + 1) / BANDS) ** 2));
    let peak = 0;
    for (let f = f0; f < f1 && f < half; f++) {
      const mag = Math.sqrt(re[f] * re[f] + im[f] * im[f]) / n;
      if (mag > peak) peak = mag;
    }
    const db = 20 * Math.log10(Math.max(peak, 1e-7));
    const norm = Math.max(0, Math.min(1, (db + 70) / 70));
    out[b] = Math.round(norm * 255);
  }
  return out;
}

function execFileAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { ...opts, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
        resolve({
          err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        });
      });
    } catch (err) {
      resolve({ err, stdout: '', stderr: '', code: 1 });
    }
  });
}

async function detectWindowsDshowDevice(ffmpegBin = 'ffmpeg') {
  const r = await execFileAsync(
    ffmpegBin,
    ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
    { timeout: 5000 },
  );
  const text = `${r.stdout}\n${r.stderr}`;
  const m = /"([^"]*(?:Stereo Mix|立体声混音|CABLE Output|VB-Audio)[^"]*)"/i.exec(text);
  return m ? m[1] : null;
}

function zeroBands() {
  return new Array(BANDS).fill(0);
}

function clampBandList(raw) {
  const out = new Array(BANDS).fill(0);
  if (!Array.isArray(raw)) return out;
  const n = Math.min(BANDS, raw.length);
  for (let i = 0; i < n; i++) {
    const v = Number(raw[i]);
    out[i] = Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
  }
  return out;
}

function stateCodeFromString(state) {
  if (state === 'playing') return 1;
  if (state === 'paused') return 2;
  return 0;
}

// ── Main Exported Factory ────────────────────────────────────────────────────

/**
 * Create the tiered Windows Media & Occlusion Bridge.
 *
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {string} [opts.cacheDir]
 * @param {(msg: string, level?: string) => void} [opts.onLog]
 * @param {string} [opts.processName]
 * @param {string} [opts.helperSourcePath]
 * @param {string} [opts.ffmpegPath]
 * @param {Record<string, string|undefined>} [opts.env]
 * @param {typeof spawnDefault} [opts.spawnImpl]
 * @param {typeof ensureWinMediaHelper} [opts.compileImpl]
 */
export function createWinMediaBridge({
  dataDir,
  cacheDir = dataDir ? join(dataDir, 'cache') : '',
  onLog = () => {},
  processName = 'Antigravity',
  helperSourcePath = undefined,
  ffmpegPath = 'ffmpeg',
  env = process.env,
  spawnImpl = spawnDefault,
  compileImpl = ensureWinMediaHelper,
} = {}) {
  const spawn = spawnImpl || spawnDefault;

  // Lifecycle state
  let started = false;
  let stopped = false;
  let audioEnabled = false;
  let backend = 'idle'; // 'idle' | 'upstream-bridge' | 'native-win-media' | 'ffmpeg-fallback'
  let fallbackReason = '';
  let features = [];

  // Process supervisor state (used by Tier 1 & Tier 2)
  let child = null;
  let childMode = ''; // 'native' | 'upstream'
  let childReady = false;
  let stdoutBuf = '';
  let lastStderr = '';
  let reqSeq = 0;
  const pendingRpc = new Map();
  let bootPromise = null;
  let compiledExePath = '';
  let restartTimer = null;
  const restartTimestamps = [];
  let fatalNative = false;

  // Tier 3 FFmpeg fallback state
  let ffmpegProc = null;
  let ffmpegGen = 0;

  // Cached telemetry snapshots
  let spectrum = zeroBands();
  let audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
  let nowPlayingStatus = { status: 'idle', hint: '' };
  let occlusionStatus = { supported: false, status: 'idle' };
  let rawMedia = null;
  let artworkCache = null; // { key, buffer, mime }
  let inFlightOcclusion = null;

  // ── Shared RPC Helpers ─────────────────────────────────────────────────────

  function drainPendingRpc(err) {
    for (const [, p] of pendingRpc) {
      clearTimeout(p.timer);
      try { p.reject(err); } catch { /* ignore */ }
    }
    pendingRpc.clear();
  }

  function sendRpc(payload, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!child || !child.stdin || child.stdin.destroyed) {
        reject(new Error('win-media helper not running'));
        return;
      }
      const id = ++reqSeq;
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`RPC timeout (${payload.cmd || payload.method || 'unknown'})`));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      pendingRpc.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  function killChildProcess(proc) {
    if (!proc) return;
    try { proc.stdin?.end(); } catch { /* ignore */ }
    if (proc.pid !== undefined) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      const t = setTimeout(() => {
        try {
          if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL');
        } catch { /* ignore */ }
      }, KILL_GRACE_MS);
      if (t.unref) t.unref();
    } else {
      proc.once('spawn', () => {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      });
    }
  }

  function detachAndStopChild() {
    const p = child;
    child = null;
    childReady = false;
    stdoutBuf = '';
    drainPendingRpc(new Error('win-media helper stopped'));
    if (!p) return;
    if (childMode === 'native' && p.stdin && !p.stdin.destroyed) {
      try { p.stdin.write('{"id":0,"cmd":"shutdown"}\n'); } catch { /* ignore */ }
    }
    killChildProcess(p);
  }

  // ── Artwork Management ─────────────────────────────────────────────────────

  function updateArtworkFromNative(media) {
    if (!media || !media.hasArtwork) {
      artworkCache = null;
      return;
    }
    const key = String(media.artworkKey || `${media.sourceAppId || ''}|${media.title || ''}|${media.artist || ''}`);
    if (artworkCache && artworkCache.key === key && artworkCache.buffer) return;

    if (media.artworkPath) {
      const loaded = readArtworkFileSafe(media.artworkPath, media.artworkMime);
      if (loaded) {
        artworkCache = { key, buffer: loaded.buffer, mime: loaded.mime };
        return;
      }
    }
    if (typeof media.artworkBase64 === 'string' && media.artworkBase64.length > 0) {
      try {
        const buffer = Buffer.from(media.artworkBase64, 'base64');
        const mime = sniffImageMime(buffer) || String(media.artworkMime || 'image/jpeg');
        if (buffer.length > 0 && buffer.length <= ARTWORK_MAX_BYTES && mime) {
          artworkCache = { key, buffer, mime };
          return;
        }
      } catch { /* ignore */ }
    }
  }

  function applyNativeMedia(media) {
    if (!media || !media.hasMedia) {
      rawMedia = null;
      artworkCache = null;
      return;
    }
    rawMedia = {
      hasMedia: true,
      title: String(media.title || ''),
      artist: String(media.artist || ''),
      album: String(media.album || ''),
      albumArtist: String(media.albumArtist || ''),
      playing: Boolean(media.playing),
      state: Number.isFinite(Number(media.state)) ? Number(media.state) : (media.playing ? 1 : 2),
      playbackStatus: String(media.playbackStatus || (media.playing ? 'playing' : 'paused')),
      positionMs: Math.max(0, Number(media.positionMs) || (Number(media.position) || 0) * 1000),
      durationMs: Math.max(0, Number(media.durationMs) || (Number(media.duration) || 0) * 1000),
      rate: Number.isFinite(Number(media.rate)) && Number(media.rate) > 0 ? Number(media.rate) : 1,
      updatedAtMs: Number(media.updatedAtMs) || Date.now(),
      shuffle: media.shuffle === true,
      loopMode: String(media.loopMode || 'none'),
      appName: String(media.appName || ''),
      sourceAppId: String(media.sourceAppId || ''),
      hasArtwork: Boolean(media.hasArtwork),
      artworkKey: String(media.artworkKey || ''),
      artworkMime: String(media.artworkMime || ''),
      artworkPath: String(media.artworkPath || ''),
    };
    updateArtworkFromNative(media);
  }

  function applyUpstreamSnapshot(snap, refMs) {
    if (!snap || !snap.hasMedia || !snap.track) {
      rawMedia = null;
      artworkCache = null;
      return;
    }
    const t = snap.track;
    const pb = snap.playback || {};
    const playing = pb.state === 'playing';
    const durMs = Math.max(0, Number(pb.durationMs) || Number(t.durationMs) || 0);
    const posMs = Math.max(0, Number(pb.positionMs) || 0);
    const updatedAtMs =
      pb.positionSource === 'interpolated' && refMs ? refMs : (Number(pb.updatedAtMs) || refMs || Date.now());
    const art = t.artwork && t.artwork.path ? t.artwork : null;
    rawMedia = {
      hasMedia: true,
      title: String(t.title || ''),
      artist: String(t.artist || ''),
      album: String(t.album || ''),
      albumArtist: String(t.albumArtist || ''),
      playing,
      state: stateCodeFromString(pb.state),
      playbackStatus: String(pb.state || (playing ? 'playing' : 'paused')),
      positionMs: posMs,
      durationMs: durMs,
      rate: Number.isFinite(Number(pb.rate)) && Number(pb.rate) > 0 ? Number(pb.rate) : 1,
      updatedAtMs,
      shuffle: pb.shuffle === true,
      loopMode: String(pb.loopMode || 'none'),
      appName: String((t.source && t.source.appName) || ''),
      sourceAppId: String((t.source && t.source.appId) || ''),
      hasArtwork: Boolean(art && art.path),
      artworkKey: art ? `${t.title || ''}|${t.artist || ''}|${art.path}` : '',
      artworkMime: art ? String(art.mime || '') : '',
      artworkPath: art ? String(art.path || '') : '',
    };
    if (art && art.path) {
      updateArtworkFromNative(rawMedia);
    } else {
      artworkCache = null;
    }
  }

  // ── Child Stdout Event & Response Dispatcher ───────────────────────────────

  function handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // Unsolicited events
    if (typeof msg.event === 'string') {
      if (childMode === 'native') {
        handleNativeEvent(msg);
      } else if (childMode === 'upstream') {
        handleUpstreamEvent(msg);
      }
      return;
    }

    // RPC response
    if (msg.id !== undefined && msg.id !== null && pendingRpc.has(msg.id)) {
      const entry = pendingRpc.get(msg.id);
      pendingRpc.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  }

  function handleNativeEvent(ev) {
    switch (ev.event) {
      case 'spectrum':
        if (audioEnabled && Array.isArray(ev.bands)) {
          spectrum = clampBandList(ev.bands);
        }
        break;
      case 'audio_status':
        if (!audioEnabled) {
          audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
        } else {
          audioStatus = {
            status: String(ev.status || 'idle'),
            hint: String(ev.hint || ''),
          };
        }
        break;
      case 'now_playing':
        nowPlayingStatus = {
          status: String(ev.status || 'running'),
          hint: String(ev.hint || ''),
        };
        applyNativeMedia(ev.media || null);
        break;
      default:
        break;
    }
  }

  function handleUpstreamEvent(ev) {
    const ts = Number(ev.tsMs) || Date.now();
    switch (ev.event) {
      case 'track':
      case 'playback':
        if (ev.now) applyUpstreamSnapshot(ev.now, ts);
        nowPlayingStatus = { status: 'running', hint: 'upstream media-bridge' };
        break;
      case 'artwork':
        if (ev.artwork && ev.artwork.path) {
          const loaded = readArtworkFileSafe(ev.artwork.path, ev.artwork.mime);
          if (loaded) {
            artworkCache = {
              key: `${ev.artwork.path}:${ev.artwork.bytes || 0}`,
              buffer: loaded.buffer,
              mime: loaded.mime,
            };
            if (rawMedia) rawMedia.hasArtwork = true;
          }
        }
        break;
      case 'spectrum':
        if (audioEnabled && ev.frame && Array.isArray(ev.frame.bands)) {
          spectrum = clampBandList(ev.frame.bands);
          if (audioStatus.status !== 'running') {
            audioStatus = { status: 'running', hint: 'upstream media-bridge' };
          }
        }
        break;
      case 'status':
        if (ev.status && Array.isArray(ev.status.sources)) {
          for (const s of ev.status.sources) {
            if (!s) continue;
            if (s.name === 'audio' && audioEnabled) {
              audioStatus = {
                status: s.state === 'error' ? 'unavailable' : String(s.state || 'idle'),
                hint: String(s.hint || ''),
              };
            } else if (s.name === 'metadata') {
              nowPlayingStatus = {
                status: s.state === 'error' ? 'unavailable' : String(s.state || 'idle'),
                hint: String(s.hint || ''),
              };
            }
          }
        }
        break;
      default:
        break;
    }
  }

  function attachChildStreams(p, mode) {
    stdoutBuf = '';
    lastStderr = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (chunk) => {
      if (child !== p) return;
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) handleLine(line);
      }
      if (stdoutBuf.length > 4 * 1024 * 1024) stdoutBuf = '';
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (chunk) => {
      if (child !== p) return;
      const text = String(chunk).trim();
      if (text) lastStderr = text.slice(0, 400);
    });
    p.on('error', (err) => {
      if (child !== p) return;
      onLog(`win-media 子进程错误 (${mode}): ${err.message || err}`, 'warn');
    });
    p.on('exit', (code, signal) => {
      if (child !== p) return;
      child = null;
      childReady = false;
      drainPendingRpc(new Error(`win-media helper exited (code=${code}, signal=${signal})`));
      if (stopped) return;
      handleUnexpectedExit(mode, code, signal);
    });
  }

  function awaitChildSpawn(p, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error('spawn timeout'));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      p.once('spawn', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      });
      p.once('error', (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function handleUnexpectedExit(mode, code, signal) {
    const now = Date.now();
    restartTimestamps.push(now);
    while (restartTimestamps.length && now - restartTimestamps[0] > RESTART_WINDOW_MS) {
      restartTimestamps.shift();
    }
    const summary = `${mode} helper 退出 (code=${code}${signal ? ', ' + signal : ''})${lastStderr ? ': ' + lastStderr : ''}`;
    if (restartTimestamps.length > MAX_RESTARTS) {
      fatalNative = true;
      onLog(`${summary} — 超过重试上限 (${MAX_RESTARTS})，回落 FFmpeg 降级模式`, 'warn');
      activateFfmpegFallback(`连续重启失败 (${summary})`);
      return;
    }
    const delayMs = 500 * Math.pow(2, Math.max(0, restartTimestamps.length - 1));
    onLog(`${summary}，${delayMs}ms 后自动重启 (第 ${restartTimestamps.length}/${MAX_RESTARTS} 次)`, 'warn');
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopped && !fatalNative) {
        bootBackend().catch(() => {});
      }
    }, delayMs);
    if (restartTimer.unref) restartTimer.unref();
  }

  // ── Tier 1: Upstream Media Bridge Binary ───────────────────────────────────

  async function bootUpstreamBridge(binPath) {
    const args = ['serve', '--cache-dir', String(cacheDir || ''), '--poll-ms', '1000', '--no-online'];
    if (!audioEnabled) args.push('--no-audio');

    const p = spawn(binPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    await awaitChildSpawn(p);
    if (stopped) {
      killChildProcess(p);
      return false;
    }

    child = p;
    childMode = 'upstream';
    attachChildStreams(p, 'upstream');

    try {
      const helloRes = await sendRpc({ method: 'hello', params: {} }, BOOT_TIMEOUT_MS);
      const h = helloRes && helloRes.ok ? helloRes.result : null;
      if (!h || Number(h.protocol) !== 1) {
        throw new Error(`upstream protocol mismatch: ${h && h.protocol}`);
      }
      const events = ['track', 'playback', 'artwork', 'status'];
      if (audioEnabled) events.push('spectrum');
      await sendRpc(
        {
          method: 'subscribe',
          params: audioEnabled ? { events, intervalMs: 50 } : { events },
        },
        BOOT_TIMEOUT_MS,
      );
      const nowRes = await sendRpc({ method: 'now', params: { interpolate: false } }, BOOT_TIMEOUT_MS);
      if (nowRes && nowRes.ok && nowRes.result) {
        applyUpstreamSnapshot(nowRes.result, Date.now());
      }
      backend = 'upstream-bridge';
      childReady = true;
      features = Array.isArray(h.features) ? h.features : ['audio', 'now-playing'];
      nowPlayingStatus = { status: 'running', hint: `upstream media-bridge (${h.provider || 'native'})` };
      audioStatus = audioEnabled
        ? { status: 'running', hint: 'upstream media-bridge' }
        : { status: 'off', hint: AUDIO_OFF_HINT };
      occlusionStatus = { supported: false, status: 'unavailable' };
      onLog(`媒体桥已连接上游 media-bridge (${binPath})`, 'info');
      return true;
    } catch (err) {
      detachAndStopChild();
      onLog(`上游 media-bridge 握手失败 (${err.message || err})，将切换原生 Windows 助手`, 'warn');
      return false;
    }
  }

  // ── Tier 2: Native Windows C# Helper (WASAPI + SMTC + Occlusion) ───────────

  async function bootNativeHelper() {
    if (process.platform !== 'win32') {
      activateFfmpegFallback('非 Windows 平台');
      return false;
    }
    if (!compiledExePath || !existsSync(compiledExePath)) {
      const comp = await compileImpl({
        dataDir,
        onLog,
        sourcePath: helperSourcePath,
      });
      if (stopped) return false;
      if (!comp || !comp.ok || !comp.exePath) {
        activateFfmpegFallback((comp && comp.error) || '原生助手编译失败');
        return false;
      }
      compiledExePath = comp.exePath;
    }

    const args = ['--process', String(processName || 'Antigravity')];
    if (cacheDir) {
      args.push('--cache-dir', String(cacheDir));
    }
    args.push(audioEnabled ? '--audio' : '--no-audio');

    let p;
    try {
      p = spawn(compiledExePath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      await awaitChildSpawn(p);
    } catch (err) {
      activateFfmpegFallback(`启动原生助手失败: ${err.message || err}`);
      return false;
    }

    if (stopped) {
      killChildProcess(p);
      return false;
    }

    child = p;
    childMode = 'native';
    attachChildStreams(p, 'native');

    try {
      const hello = await sendRpc({ cmd: 'hello' }, BOOT_TIMEOUT_MS);
      if (!hello || !hello.ok || Number(hello.protocol) !== 1) {
        throw new Error(`handshake failed: ${JSON.stringify(hello)}`);
      }
      features = Array.isArray(hello.features) ? hello.features : ['wasapi', 'smtc', 'occlusion'];
      childReady = true;
      backend = 'native-win-media';
      fallbackReason = '';
      occlusionStatus = {
        supported: features.includes('occlusion'),
        status: features.includes('occlusion') ? 'ready' : 'unavailable',
      };

      // Sync audio gating explicitly (in case audioEnabled toggled while compiling/booting)
      const audioRes = await sendRpc({ cmd: 'set_audio', enabled: audioEnabled }, DEFAULT_CALL_TIMEOUT_MS);
      if (!audioEnabled) {
        spectrum = zeroBands();
        audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
      } else if (audioRes && audioRes.ok) {
        audioStatus = {
          status: String(audioRes.status || 'starting'),
          hint: String(audioRes.hint || ''),
        };
      }

      // Initial Now Playing snapshot
      try {
        const npRes = await sendRpc({ cmd: 'now_playing' }, DEFAULT_CALL_TIMEOUT_MS);
        if (npRes && npRes.ok) {
          nowPlayingStatus = {
            status: String(npRes.status || 'running'),
            hint: String(npRes.hint || ''),
          };
          applyNativeMedia(npRes.media || null);
        }
      } catch {
        // Non-fatal; background poller will update
      }

      onLog(`原生 Windows 媒体助手就绪 (pid=${hello.pid}, features=${features.join(',')}, audio=${audioEnabled ? 'on' : 'off'})`, 'info');
      return true;
    } catch (err) {
      detachAndStopChild();
      activateFfmpegFallback(`原生助手握手失败: ${err.message || err}`);
      return false;
    }
  }

  // ── Tier 3: FFmpeg DirectShow Fallback ─────────────────────────────────────

  function stopFfmpegAudio() {
    ffmpegGen += 1;
    const p = ffmpegProc;
    ffmpegProc = null;
    if (p && p.pid !== undefined) {
      try { p.kill(); } catch { /* ignore */ }
    }
    spectrum = zeroBands();
  }

  async function startFfmpegAudio() {
    if (stopped || !audioEnabled) return;
    const gen = ++ffmpegGen;
    const dev = await detectWindowsDshowDevice(ffmpegPath);
    if (stopped || !audioEnabled || gen !== ffmpegGen) return;
    if (!dev) {
      audioStatus = {
        status: 'unavailable',
        hint: '未检测到系统音频采集设备（可在声音录制中启用「立体声混音」或安装 VB-Cable，未启用时自动回落模拟频谱）',
      };
      return;
    }

    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'dshow', '-i', `audio=${dev}`,
      '-f', 's16le', '-ac', '1', '-ar', '16000', '-',
    ];

    let carry = Buffer.alloc(0);
    const N = 1024;
    const need = N * 2;
    const p = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    ffmpegProc = p;
    audioStatus = { status: 'running', hint: `FFmpeg dshow: ${dev}` };

    p.stdout.on('data', (chunk) => {
      if (ffmpegProc !== p || !audioEnabled) return;
      carry = Buffer.concat([carry, chunk]);
      while (carry.length >= need) {
        const slice = carry.subarray(0, need);
        carry = carry.subarray(need);
        const samples = new Float32Array(N);
        for (let i = 0; i < N; i++) {
          samples[i] = slice.readInt16LE(i * 2) / 32768;
        }
        const next = new Array(BANDS).fill(0);
        bandsFromPcm(samples, next);
        spectrum = next;
      }
    });
    p.on('error', (err) => {
      if (ffmpegProc === p) ffmpegProc = null;
      if (!stopped && audioEnabled && gen === ffmpegGen) {
        audioStatus = { status: 'unavailable', hint: `FFmpeg 启动失败: ${err.message || err}` };
      }
    });
    p.on('exit', (code) => {
      if (ffmpegProc === p) ffmpegProc = null;
      if (!stopped && audioEnabled && gen === ffmpegGen && audioStatus.status === 'running') {
        audioStatus = { status: 'unavailable', hint: `FFmpeg 退出 (code=${code})` };
      }
    });
  }

  function activateFfmpegFallback(reason) {
    fallbackReason = String(reason || 'native helper unavailable');
    backend = 'ffmpeg-fallback';
    features = [];
    nowPlayingStatus = {
      status: 'unavailable',
      hint: `原生 Windows SMTC 不可用 (${fallbackReason})`,
    };
    occlusionStatus = { supported: false, status: 'unavailable' };
    rawMedia = null;
    artworkCache = null;

    if (!audioEnabled) {
      stopFfmpegAudio();
      audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
    } else {
      startFfmpegAudio().catch(() => {});
    }
  }

  // ── Unified Boot Orchestrator ──────────────────────────────────────────────

  function bootBackend() {
    if (bootPromise) return bootPromise;
    if (stopped) return Promise.resolve({ ok: false, backend: 'stopped' });

    bootPromise = (async () => {
      const upstreamPath = String((env && env.AG_WE_MEDIA_BRIDGE) || '').trim();
      if (upstreamPath && existsSync(upstreamPath)) {
        const upOk = await bootUpstreamBridge(upstreamPath);
        if (upOk) return { ok: true, backend };
      }

      if (!fatalNative) {
        const natOk = await bootNativeHelper();
        if (natOk) return { ok: true, backend };
      } else {
        activateFfmpegFallback(fallbackReason || 'native helper fatal');
      }

      return { ok: backend !== 'idle', backend };
    })().finally(() => {
      bootPromise = null;
    });

    return bootPromise;
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  return {
    /**
     * Start the Windows media bridge (idempotent).
     * Audio capture defaults to OFF (`audioEnabled: false`) for strict playbackMode gating.
     */
    async start({ audioEnabled: initAudio = false } = {}) {
      if (stopped) return { ok: false, backend: 'stopped' };
      const wantAudio = Boolean(initAudio);
      if (!started) {
        started = true;
        audioEnabled = wantAudio;
        if (!wantAudio) {
          spectrum = zeroBands();
          audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
        }
        return bootBackend();
      }
      if (audioEnabled !== wantAudio) {
        await this.setAudioEnabled(wantAudio);
      }
      if (bootPromise) return bootPromise;
      return { ok: backend !== 'idle', backend };
    },

    /**
     * Stop all child processes, capture threads, and timers cleanly.
     */
    stop() {
      stopped = true;
      started = false;
      audioEnabled = false;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      detachAndStopChild();
      stopFfmpegAudio();
      spectrum = zeroBands();
      audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
    },

    /**
     * Strictly gate WASAPI / FFmpeg system audio capture.
     * When `false`, stops capture immediately and resets spectrum to 64 zeros.
     */
    async setAudioEnabled(enabled) {
      const want = Boolean(enabled);
      audioEnabled = want;

      if (!want) {
        spectrum = zeroBands();
        audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
      }

      if (stopped) {
        return { ok: true, enabled: want, status: audioStatus.status, hint: audioStatus.hint };
      }

      if (!started) {
        if (!want) {
          return { ok: true, enabled: false, status: 'off', hint: AUDIO_OFF_HINT };
        }
        // Keep recorded state; start() will apply it once started
        audioStatus = { status: 'idle', hint: '' };
        return { ok: true, enabled: true, status: 'idle', hint: '' };
      }

      if (bootPromise) {
        try { await bootPromise; } catch { /* ignore */ }
      }
      if (stopped) {
        return { ok: true, enabled: false, status: 'off', hint: AUDIO_OFF_HINT };
      }

      if (backend === 'native-win-media' && childReady && child) {
        try {
          const res = await sendRpc({ cmd: 'set_audio', enabled: want }, DEFAULT_CALL_TIMEOUT_MS);
          if (!audioEnabled) {
            spectrum = zeroBands();
            audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
          } else if (res && res.ok) {
            audioStatus = {
              status: String(res.status || 'starting'),
              hint: String(res.hint || ''),
            };
          }
        } catch (err) {
          if (audioEnabled) {
            audioStatus = { status: 'unavailable', hint: String(err.message || err) };
          }
        }
        return { ok: true, enabled: audioEnabled, status: audioStatus.status, hint: audioStatus.hint };
      }

      if (backend === 'upstream-bridge') {
        // Upstream binary requires restart to switch --no-audio flag
        const upstreamPath = String((env && env.AG_WE_MEDIA_BRIDGE) || '').trim();
        detachAndStopChild();
        if (upstreamPath && existsSync(upstreamPath)) {
          await bootUpstreamBridge(upstreamPath);
        }
        return { ok: true, enabled: audioEnabled, status: audioStatus.status, hint: audioStatus.hint };
      }

      if (backend === 'ffmpeg-fallback') {
        if (!want) {
          stopFfmpegAudio();
          audioStatus = { status: 'off', hint: AUDIO_OFF_HINT };
        } else {
          startFfmpegAudio().catch(() => {});
        }
        return { ok: true, enabled: audioEnabled, status: audioStatus.status, hint: audioStatus.hint };
      }

      return { ok: true, enabled: audioEnabled, status: audioStatus.status, hint: audioStatus.hint };
    },

    /**
     * Current 64-band audio spectrum (0..255 integers).
     */
    getSpectrum() {
      if (!audioEnabled || stopped) {
        return {
          ok: true,
          running: false,
          status: 'off',
          hint: AUDIO_OFF_HINT,
          bands: zeroBands(),
        };
      }
      return {
        ok: true,
        running: audioStatus.status === 'running',
        status: audioStatus.status,
        hint: audioStatus.hint,
        bands: spectrum.slice(),
      };
    },

    /**
     * Current Now Playing metadata (with live extrapolated playback position when playing).
     */
    getNowPlaying() {
      if (!rawMedia || !rawMedia.hasMedia) {
        return {
          ok: true,
          status: nowPlayingStatus.status,
          hint: nowPlayingStatus.hint,
          media: null,
        };
      }
      let posMs = rawMedia.positionMs;
      const durMs = rawMedia.durationMs;
      if (rawMedia.playing && rawMedia.updatedAtMs > 0) {
        posMs += Math.max(0, Date.now() - rawMedia.updatedAtMs) * rawMedia.rate;
        if (durMs > 0 && posMs > durMs) posMs = durMs;
      }
      const hasArtwork = Boolean(artworkCache && artworkCache.buffer && artworkCache.buffer.length > 0);
      return {
        ok: true,
        status: nowPlayingStatus.status,
        hint: nowPlayingStatus.hint,
        media: {
          hasMedia: true,
          title: rawMedia.title,
          artist: rawMedia.artist,
          album: rawMedia.album,
          albumArtist: rawMedia.albumArtist,
          playing: rawMedia.playing,
          state: rawMedia.state,
          playbackStatus: rawMedia.playbackStatus,
          position: Math.max(0, posMs) / 1000,
          duration: durMs / 1000,
          positionMs: Math.round(Math.max(0, posMs)),
          durationMs: Math.round(durMs),
          rate: rawMedia.rate,
          shuffle: rawMedia.shuffle,
          loopMode: rawMedia.loopMode,
          appName: rawMedia.appName,
          hasArtwork,
          thumbnail: hasArtwork ? '/api/now-playing/artwork' : undefined,
        },
      };
    },

    /**
     * Cached album artwork bytes & MIME type, or `null` if none available.
     */
    getArtwork() {
      if (artworkCache && artworkCache.buffer && artworkCache.mime) {
        return { buffer: artworkCache.buffer, mime: artworkCache.mime };
      }
      if (rawMedia && rawMedia.artworkPath) {
        const loaded = readArtworkFileSafe(rawMedia.artworkPath, rawMedia.artworkMime);
        if (loaded) {
          artworkCache = { key: rawMedia.artworkKey || rawMedia.artworkPath, ...loaded };
          return loaded;
        }
      }
      return null;
    },

    /**
     * Send media transport command ('play' | 'pause' | 'toggle' | 'next' | 'previous')
     * to the active Windows SMTC session (or upstream bridge).
     */
    async control(action) {
      const key = String(action || '').trim();
      const nativeAction = NATIVE_CONTROL_MAP[key];
      if (!nativeAction) {
        return { ok: false, error: 'unknown-action' };
      }
      if (stopped) {
        return { ok: false, error: 'bridge-stopped' };
      }
      if (bootPromise) {
        try { await bootPromise; } catch { /* ignore */ }
      }

      if (backend === 'native-win-media' && childReady && child) {
        try {
          const res = await sendRpc({ cmd: 'control', action: nativeAction }, CONTROL_TIMEOUT_MS);
          if (res && res.media !== undefined) {
            applyNativeMedia(res.media);
          }
          if (res && res.ok) {
            return { ok: true, action: nativeAction, accepted: Boolean(res.accepted) };
          }
          return { ok: false, action: nativeAction, error: String((res && res.error) || 'control-failed') };
        } catch (err) {
          return { ok: false, action: nativeAction, error: String(err.message || err) };
        }
      }

      if (backend === 'upstream-bridge' && childReady && child) {
        const upAction = UPSTREAM_CONTROL_MAP[key];
        try {
          const res = await sendRpc({ method: 'control', params: { action: upAction } }, CONTROL_TIMEOUT_MS);
          if (res && res.ok) {
            if (res.result && res.result.now) applyUpstreamSnapshot(res.result.now, Date.now());
            return { ok: true, action: nativeAction, accepted: true };
          }
          return {
            ok: false,
            action: nativeAction,
            error: String((res && res.error && res.error.message) || 'control-failed'),
          };
        } catch (err) {
          return { ok: false, action: nativeAction, error: String(err.message || err) };
        }
      }

      return { ok: false, action: nativeAction, error: 'control-unsupported' };
    },

    /**
     * Probe native Win32/DWM window occlusion for Antigravity (or custom `processName`).
     */
    async getOcclusion(opts = {}) {
      if (stopped) {
        return { ok: true, occluded: false, reason: 'stopped' };
      }
      if (bootPromise) {
        try { await bootPromise; } catch { /* ignore */ }
      }
      if (backend !== 'native-win-media' || !childReady || !child) {
        return { ok: true, occluded: false, reason: 'unavailable' };
      }

      const targetProc = String((opts && opts.processName) || processName || 'Antigravity').trim() || 'Antigravity';
      if (inFlightOcclusion && inFlightOcclusion.proc === targetProc) {
        return inFlightOcclusion.promise;
      }

      const promise = (async () => {
        try {
          const res = await sendRpc({ cmd: 'occlusion', processName: targetProc }, OCCLUSION_TIMEOUT_MS);
          if (res && res.ok) {
            occlusionStatus = { supported: true, status: 'ready' };
            return {
              ok: true,
              occluded: Boolean(res.occluded),
              reason: String(res.reason || 'visible'),
              windowCount: Number(res.windowCount) || 0,
              coverage: Number(res.coverage) || 0,
              occluder: String(res.occluder || ''),
            };
          }
          return { ok: true, occluded: false, reason: String((res && res.error) || 'error') };
        } catch {
          return { ok: true, occluded: false, reason: 'timeout' };
        }
      })().finally(() => {
        if (inFlightOcclusion && inFlightOcclusion.promise === promise) {
          inFlightOcclusion = null;
        }
      });

      inFlightOcclusion = { proc: targetProc, promise };
      return promise;
    },

    /**
     * Structured backend status summary (for `/api/health` & System tab).
     */
    getStatus() {
      const audio = audioEnabled
        ? { status: audioStatus.status, hint: audioStatus.hint }
        : { status: 'off', hint: AUDIO_OFF_HINT };
      return {
        backend,
        audio,
        nowPlaying: { status: nowPlayingStatus.status, hint: nowPlayingStatus.hint },
        occlusion: { supported: Boolean(occlusionStatus.supported), status: occlusionStatus.status },
        features: features.slice(),
        fallback: fallbackReason || undefined,
      };
    },
  };
}
