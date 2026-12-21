/**
 * WebWallGL Scene & Sandboxed Web Live Layer Controller.
 *
 * Features:
 * - Dynamic first-frame timeout budget (15s base + fileSize scaling, capped at 60s)
 * - Payload byte-progress polling (/api/scene-payload-progress) resetting wait clock while transferring
 * - 1s heartbeat watchdog with one-shot wp.resume() stall self-heal
 * - Automatic failure reporting for fallback chain & failedLiveIds persistence
 * - Post-first-frame GPU capture (1280px max) with 64x64 non-black/contrast gate -> PUT /api/scene-frame/:token
 * - Interactive mode passive window pointer/wheel forwarding, audio spectrum pull bridge,
 *   Now Playing metadata + media controls bridge, and hot wallpaper properties push
 */

import { API_ROUTES } from '../shared/contracts.js';

export const LIVE_FIRST_FRAME_BASE_MS = 15000;
export const LIVE_FIRST_FRAME_MAX_MS = 60000;
export const LIVE_FIRST_FRAME_HARD_CEILING_MS = 90000;
export const LIVE_PAYLOAD_FLOOR_BPS = 8_000_000; // 8 MB/s conservative floor
export const LIVE_PAYLOAD_STALL_MS = 10000;
export const LIVE_HEARTBEAT_INTERVAL_MS = 1000;
export const LIVE_STALL_RESCUE_TICKS = 8;
export const LIVE_STALL_FAIL_TICKS = 16;
export const LIVE_CAPTURE_DELAY_MS = 2000;
export const LIVE_CAPTURE_MAX_WIDTH = 1280;
export const LIVE_FRAME_MIN_LIT_RATIO = 0.02;
export const LIVE_FRAME_MIN_VARIANCE = 4;
export const LIVE_FRAME_AREA_TOL = 0.05;
export const LIVE_TELEMETRY_STALE_MS = 4000;
export const LIVE_RPC_TIMEOUT_MS = 4000;
export const LIVE_BRIDGE_MARKER = '__agWeLive';

const FIT_MAP = Object.freeze({
  cover: 'cover',
  contain: 'contain',
  center: 'contain',
  fill: 'stretch',
});

const MEDIA_CONTROL_MAP = Object.freeze({
  play: 'play',
  pause: 'pause',
  playPause: 'toggle',
  toggle: 'toggle',
  skipNext: 'next',
  next: 'next',
  skipPrevious: 'previous',
  previous: 'previous',
});

/**
 * Computes the dynamic first-frame timeout budget (ms) from package size.
 * Base 15s + fileSize / 8MB/s, capped at 60s.
 *
 * @param {number} fileSizeBytes
 * @returns {number}
 */
export function computeFirstFrameBudgetMs(fileSizeBytes) {
  const bytes = Number(fileSizeBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return LIVE_FIRST_FRAME_BASE_MS;
  const extraMs = Math.ceil(bytes / (LIVE_PAYLOAD_FLOOR_BPS / 1000));
  return Math.max(LIVE_FIRST_FRAME_BASE_MS, Math.min(LIVE_FIRST_FRAME_MAX_MS, LIVE_FIRST_FRAME_BASE_MS + extraMs));
}

/**
 * Evaluates `/api/scene-payload-progress` response to determine whether bytes are actively flowing.
 *
 * @param {number} prevServed
 * @param {object|null} payload
 * @param {number} [now]
 */
export function evaluatePayloadProgress(prevServed, payload, now = Date.now()) {
  if (!payload || typeof payload !== 'object' || payload.ok === false) {
    return { flowing: false, bytesServed: prevServed || 0, totalBytes: 0, progress: null, active: false };
  }
  const bytesServed = Number(payload.bytesServed ?? payload.served) || 0;
  const totalBytes = Number(payload.totalBytes ?? payload.size) || 0;
  const active = payload.active === true || Number(payload.active) > 0;
  const lastChunkAt = Number(payload.lastChunkAt ?? payload.lastByteAt) || 0;

  const grew = bytesServed > (Number(prevServed) || 0);
  const recentlyActive = active && lastChunkAt > 0 && (now - lastChunkAt) < LIVE_PAYLOAD_STALL_MS;
  const flowing = grew || recentlyActive;
  const progress = totalBytes > 0 ? Math.max(0, Math.min(1, bytesServed / totalBytes)) : null;

  return { flowing, bytesServed, totalBytes, progress, active };
}

/**
 * Pure non-black & contrast check on RGBA pixel buffer (e.g. 64x64 downsample).
 * Rejects all-black, transparent, or flat single-color unrendered frames.
 *
 * @param {Uint8ClampedArray|Uint8Array|number[]} rgba
 * @returns {{ usable: boolean, litRatio: number, variance: number, mean: number }}
 */
export function checkFramePixelsUsable(rgba) {
  if (!rgba || rgba.length < 4) {
    return { usable: false, litRatio: 0, variance: 0, mean: 0 };
  }
  let lit = 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const alpha = rgba[i + 3] / 255;
    const lum = ((rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000) * alpha;
    sum += lum;
    sumSq += lum * lum;
    n += 1;
    if (lum > 12) lit += 1;
  }
  if (!n) return { usable: false, litRatio: 0, variance: 0, mean: 0 };
  const mean = sum / n;
  const variance = Math.max(0, sumSq / n - mean * mean);
  const litRatio = lit / n;
  return {
    usable: litRatio >= LIVE_FRAME_MIN_LIT_RATIO && variance >= LIVE_FRAME_MIN_VARIANCE,
    litRatio,
    variance,
    mean,
  };
}

/**
 * Resolves the fallback strategy for a scene/web wallpaper when live rendering is disabled or fails.
 * Order: embedded MP4 -> GPU captured frame -> author preview -> graceful notice.
 *
 * @param {object} item
 * @param {object} [opts]
 * @param {boolean} [opts.hasGpuFrame]
 * @param {boolean} [opts.videoFailed]
 * @param {boolean} [opts.gpuFrameFailed]
 * @param {boolean} [opts.previewFailed]
 * @returns {'video'|'gpu-frame'|'preview'|'notice'}
 */
export function resolveLiveFallbackStep(item, opts = {}) {
  if (!item) return 'notice';
  if (item.sceneEmbeddedVideoUrl && !opts.videoFailed) return 'video';
  if (opts.hasGpuFrame && !opts.gpuFrameFailed) return 'gpu-frame';
  if (item.previewUrl && !opts.previewFailed) return 'preview';
  return 'notice';
}

/**
 * Maps WebWallGL MediaControl action names to sidecar `/api/now-playing/control` action names.
 */
export function mapMediaControlAction(action) {
  return MEDIA_CONTROL_MAP[String(action || '')] || '';
}

/**
 * Constructs the `/scene-live/index.html?...` iframe URL for scene and web wallpapers.
 */
export function buildLiveIframeUrl({ api, item, settings, devicePixelRatio }) {
  const isWeb = item && item.type === 'web';
  const apiBase = api && typeof api.getApiBase === 'function' ? api.getApiBase() : '';
  const mediaOriginBase = api && typeof api.getMediaOriginBase === 'function' ? api.getMediaOriginBase() : '';
  const mediaBase = (mediaOriginBase || apiBase).replace(/\/+$/, '') + '/scene-files';

  let src = String((item && item.sceneSrc) || '');
  if (isWeb) {
    if (src && !/^https?:\/\//i.test(src)) {
      src = `${mediaBase}/${src.replace(/^\/+/, '')}`;
    }
  } else {
    if (!src && item && item.token) src = item.token;
  }

  const fit = FIT_MAP[settings && settings.objectFit] || 'cover';
  const fps = [15, 30, 60].includes(Number(settings && settings.sceneFps))
    ? Number(settings.sceneFps)
    : 30;
  const muted = !settings || settings.muted !== false || Number(settings.volume) <= 0;

  const params = {
    type: isWeb ? 'web' : 'scene',
    fit,
    sceneFps: String(fps),
    muted: muted ? 'true' : 'false',
    src,
    mediaBase,
  };

  if (isWeb) {
    params.webSandbox = 'strict';
  } else {
    if (settings && settings.sceneQuality === 'native') {
      const dprCap = Number(settings.sceneRenderDpr) || 1;
      const devDpr = Number(devicePixelRatio || (typeof window !== 'undefined' ? window.devicePixelRatio : 1)) || 1;
      params.resources = 'native';
      params.renderDpr = String(Math.min(devDpr, dprCap));
      params.autoq = '0';
    }
    if (settings && settings.sceneAntiAliasing && settings.sceneAntiAliasing !== 'off') {
      params.aa = settings.sceneAntiAliasing;
    }
  }

  const basePath = `${API_ROUTES.SCENE_LIVE}/index.html`;
  const qs = new URLSearchParams(params).toString();
  return `${apiBase}${basePath}?${qs}`;
}

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve) => {
    if (typeof Image !== 'function') { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') { resolve(null); return; }
    try {
      canvas.toBlob((blob) => resolve(blob || null), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

/**
 * Creates a live WebWallGL / Web renderer controller instance for one mounted stage.
 *
 * @param {object} opts
 * @param {object} opts.api
 * @param {(tag: string, msg: string, level?: string) => void} [opts.onDiag]
 * @param {(item: object, reason: string, meta: { persist: boolean }) => void} [opts.onLiveFailed]
 * @param {(item: object) => void} [opts.onFrameCaptured]
 * @param {(state: object) => void} [opts.onStateChange]
 */
export function createLiveLayer(opts = {}) {
  const api = opts.api || null;
  const onDiag = typeof opts.onDiag === 'function' ? opts.onDiag : () => {};
  const onLiveFailed = typeof opts.onLiveFailed === 'function' ? opts.onLiveFailed : () => {};
  const onFrameCaptured = typeof opts.onFrameCaptured === 'function' ? opts.onFrameCaptured : () => {};
  const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : () => {};

  let destroyed = false;
  let iframe = null;
  let currentItem = null;
  let currentSettings = {};
  let isPaused = false;
  let playbackMode = 'background';

  let heartbeatTimer = 0;
  let captureTimer = 0;
  let payloadPollBusy = false;

  // Cross-origin postMessage bridge state (when Antigravity host origin != Sidecar API origin)
  let messageUninstall = null;
  let remoteTelemetryReady = false;
  let remoteTelemetryAt = 0;
  let remoteStats = null;
  let remoteState = null;
  let remoteMediaControlInstalled = false;
  let remoteAudioActive = false;
  let rpcSeq = 0;
  const pendingReplies = new Map();

  let watch = null;
  let pendingProps = null;
  let appliedState = {
    wp: null,
    remote: false,
    paused: null,
    volume: null,
    fit: null,
    fps: null,
    aa: null,
    filter: null,
    mediaControlWin: null,
  };

  // Interactive bridges state
  let pointerUninstall = null;
  let pointerPending = null;
  let pointerRaf = 0;
  let pointerDownAt = 0;
  let pointerUpTimer = 0;

  let audioSpectrumBuf = null;
  let audioRunning = false;
  let audioBridgeInstalled = false;

  let lastMediaSnapshot = null;
  let lastArtworkDataUrl = '';

  let status = {
    active: false,
    loading: false,
    fallbackMode: '',
    failReason: '',
    fps: null,
    progress: null,
  };

  function emitStatus(patch) {
    status = { ...status, ...patch };
    try {
      onStateChange({ ...status });
    } catch { /* ignore */ }
  }

  function resolveTargetOrigin() {
    const base = api && typeof api.getApiBase === 'function' ? api.getApiBase() : '';
    if (!base) return '*';
    try {
      return new URL(base).origin;
    } catch {
      return '*';
    }
  }

  function getWp() {
    if (!iframe || !iframe.isConnected) return null;
    try {
      return (iframe.contentWindow && iframe.contentWindow.__wp) || null;
    } catch {
      return null;
    }
  }

  function canPostRemote() {
    if (!iframe || !iframe.isConnected) return false;
    try {
      return Boolean(iframe.contentWindow && typeof iframe.contentWindow.postMessage === 'function');
    } catch {
      return false;
    }
  }

  function postToIframe(payload) {
    if (!canPostRemote()) return false;
    try {
      iframe.contentWindow.postMessage({ [LIVE_BRIDGE_MARKER]: 1, ...payload }, resolveTargetOrigin());
      return true;
    } catch {
      return false;
    }
  }

  function invokeWpMethod(method, ...args) {
    const wp = getWp();
    if (wp && typeof wp[method] === 'function') {
      try {
        wp[method](...args);
        return true;
      } catch {
        return false;
      }
    }
    if (remoteTelemetryReady && canPostRemote()) {
      return postToIframe({ type: 'cmd', method, args });
    }
    return false;
  }

  function invokeCaptureRpc(maxWidth) {
    const wp = getWp();
    if (wp && typeof wp.capture === 'function') {
      try {
        return Promise.resolve(wp.capture(maxWidth)).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    }
    if (!remoteTelemetryReady || !canPostRemote()) {
      return Promise.resolve(null);
    }
    const id = ++rpcSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingReplies.delete(id);
        resolve(null);
      }, LIVE_RPC_TIMEOUT_MS);
      pendingReplies.set(id, { resolve, timer });
      const sent = postToIframe({ type: 'cmd', id, method: 'capture', args: [maxWidth] });
      if (!sent) {
        clearTimeout(timer);
        pendingReplies.delete(id);
        resolve(null);
      }
    });
  }

  function clearPendingReplies() {
    for (const entry of pendingReplies.values()) {
      clearTimeout(entry.timer);
      try { entry.resolve(null); } catch { /* ignore */ }
    }
    pendingReplies.clear();
  }

  function attachMessageBridge() {
    detachMessageBridge();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const expectedOrigin = resolveTargetOrigin();

    const onMessage = (ev) => {
      if (destroyed || !iframe || !ev) return;
      let targetWin = null;
      try { targetWin = iframe.contentWindow; } catch { return; }
      if (!targetWin || ev.source !== targetWin) return;
      if (expectedOrigin !== '*' && ev.origin && ev.origin !== 'null' && ev.origin !== expectedOrigin) return;
      const data = ev.data;
      if (!data || typeof data !== 'object' || data[LIVE_BRIDGE_MARKER] !== 1) return;

      if (data.type === 'telemetry') {
        const wasReady = remoteTelemetryReady;
        remoteTelemetryReady = true;
        remoteTelemetryAt = Date.now();
        remoteStats = data.stats && typeof data.stats === 'object' ? data.stats : null;
        remoteState = data.state && typeof data.state === 'object' ? data.state : null;
        if (!wasReady) {
          syncControlsToWp();
          syncAudioBridge();
          if (currentSettings.nowPlayingEnabled !== false) pushNowPlayingToWp();
        }
        return;
      }

      if (data.type === 'reply' && data.id !== undefined) {
        const pending = pendingReplies.get(data.id);
        if (pending) {
          pendingReplies.delete(data.id);
          clearTimeout(pending.timer);
          pending.resolve(data.ok ? (data.result ?? null) : null);
        }
        return;
      }

      if (data.type === 'mediaControl' && data.action) {
        const apiAction = mapMediaControlAction(data.action);
        if (api && typeof api.controlMedia === 'function' && apiAction) {
          api.controlMedia(apiAction).catch(() => null);
        }
      }
    };

    window.addEventListener('message', onMessage);
    messageUninstall = () => {
      window.removeEventListener('message', onMessage);
    };
  }

  function detachMessageBridge() {
    if (typeof messageUninstall === 'function') {
      try { messageUninstall(); } catch { /* ignore */ }
      messageUninstall = null;
    }
    clearPendingReplies();
    remoteTelemetryReady = false;
    remoteTelemetryAt = 0;
    remoteStats = null;
    remoteState = null;
    remoteMediaControlInstalled = false;
    remoteAudioActive = false;
  }

  function getStats() {
    if (!iframe || !iframe.isConnected) return null;
    try {
      const st = iframe.contentWindow && iframe.contentWindow.__wpStats;
      if (st && typeof st.frame === 'function') return st.frame();
    } catch { /* cross-origin: fall back to postMessage telemetry */ }
    if (remoteTelemetryReady && remoteStats && (Date.now() - remoteTelemetryAt) <= LIVE_TELEMETRY_STALE_MS) {
      return remoteStats;
    }
    return null;
  }

  function getWpState() {
    const wp = getWp();
    if (wp && typeof wp.getState === 'function') {
      try {
        return wp.getState();
      } catch { /* ignore */ }
    }
    if (remoteTelemetryReady && remoteState && (Date.now() - remoteTelemetryAt) <= LIVE_TELEMETRY_STALE_MS) {
      return remoteState;
    }
    return null;
  }

  function resetAppliedCache(wp, isRemote = false) {
    appliedState = {
      wp: wp || null,
      remote: Boolean(isRemote),
      paused: null,
      volume: null,
      fit: null,
      fps: null,
      aa: null,
      filter: null,
      mediaControlWin: null,
    };
    audioBridgeInstalled = false;
  }

  function syncControlsToWp() {
    const wp = getWp();
    const useRemote = !wp && remoteTelemetryReady && canPostRemote();
    if (!wp && !useRemote) return false;
    if (wp && appliedState.wp !== wp) resetAppliedCache(wp, false);
    else if (useRemote && !appliedState.remote) resetAppliedCache(null, true);

    try {
      if (appliedState.paused !== isPaused) {
        invokeWpMethod(isPaused ? 'pause' : 'resume');
        appliedState.paused = isPaused;
      }

      const wantVol = currentSettings.muted !== false ? 0 : Math.max(0, Math.min(1, Number(currentSettings.volume) || 0));
      if (appliedState.volume !== wantVol) {
        invokeWpMethod('setVolume', wantVol);
        appliedState.volume = wantVol;
      }

      const wantFit = FIT_MAP[currentSettings.objectFit] || 'cover';
      if (appliedState.fit !== wantFit) {
        invokeWpMethod('setFit', wantFit);
        appliedState.fit = wantFit;
      }

      const wantFilter = String(currentSettings.wallpaperFilter || 'none');
      if (appliedState.filter !== wantFilter) {
        invokeWpMethod('setFilter', wantFilter);
        appliedState.filter = wantFilter;
      }

      const wantFps = Number(currentSettings.sceneFps) || 30;
      if (appliedState.fps !== null && appliedState.fps !== wantFps) {
        invokeWpMethod('setSceneFps', wantFps);
        appliedState.fps = wantFps;
      } else if (appliedState.fps === null) {
        appliedState.fps = wantFps;
      }

      if (currentItem && currentItem.type === 'scene') {
        const wantAa = String(currentSettings.sceneAntiAliasing || 'off');
        if (appliedState.aa !== null && appliedState.aa !== wantAa) {
          invokeWpMethod('setAntiAliasing', wantAa);
          appliedState.aa = wantAa;
        } else if (appliedState.aa === null) {
          appliedState.aa = wantAa;
        }
      }

      if (pendingProps) {
        if (invokeWpMethod('updateWebProps', pendingProps)) {
          pendingProps = null;
        }
      }
    } catch { /* retry next tick */ }
    return true;
  }

  // ── Pointer & Wheel Forwarding (Interactive Mode) ──────────────────────────

  function flushPointer() {
    pointerRaf = 0;
    if (destroyed || playbackMode !== 'interactive' || isPaused || !status.active) return;
    const p = pointerPending;
    if (!p) return;
    invokeWpMethod('pushPointer', p.u, p.v, p.buttons);
  }

  function samplePointer(e, buttons) {
    if (destroyed || playbackMode !== 'interactive' || isPaused || !status.active) return;
    const iw = (typeof window !== 'undefined' && window.innerWidth) || 1;
    const ih = (typeof window !== 'undefined' && window.innerHeight) || 1;
    pointerPending = {
      u: clamp01(e.clientX / iw),
      v: clamp01(e.clientY / ih),
      buttons,
    };
    if (!pointerRaf && typeof requestAnimationFrame === 'function') {
      pointerRaf = requestAnimationFrame(flushPointer);
    } else if (typeof requestAnimationFrame !== 'function') {
      flushPointer();
    }
  }

  function detachPointerListeners() {
    if (typeof pointerUninstall === 'function') {
      try { pointerUninstall(); } catch { /* ignore */ }
      pointerUninstall = null;
    }
    if (pointerRaf && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(pointerRaf); } catch { /* ignore */ }
    }
    pointerRaf = 0;
    if (pointerUpTimer) {
      clearTimeout(pointerUpTimer);
      pointerUpTimer = 0;
    }
    pointerPending = null;
  }

  function syncPointerListeners() {
    const shouldAttach = !destroyed && playbackMode === 'interactive' && !isPaused && status.active && Boolean(iframe && iframe.isConnected);
    if (!shouldAttach) {
      detachPointerListeners();
      return;
    }
    if (pointerUninstall) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const listenerOpts = { capture: true, passive: true };
    const onMove = (e) => samplePointer(e, (e.buttons || 0) & 1);
    const onDown = (e) => {
      pointerDownAt = Date.now();
      samplePointer(e, 1);
    };
    const onUp = (e) => {
      const dt = Date.now() - pointerDownAt;
      if (dt < 16) {
        if (pointerUpTimer) clearTimeout(pointerUpTimer);
        pointerUpTimer = setTimeout(() => {
          pointerUpTimer = 0;
          samplePointer(e, 0);
        }, 20);
      } else {
        samplePointer(e, 0);
      }
    };
    const onWheel = (e) => {
      if (destroyed || playbackMode !== 'interactive' || isPaused || !status.active) return;
      invokeWpMethod('pushWheel', Number(e.deltaX) || 0, Number(e.deltaY) || 0, Number(e.deltaMode) || 0);
    };
    const onBlur = () => {
      invokeWpMethod('pointerLeave');
    };

    window.addEventListener('mousemove', onMove, listenerOpts);
    window.addEventListener('mousedown', onDown, listenerOpts);
    window.addEventListener('mouseup', onUp, listenerOpts);
    window.addEventListener('wheel', onWheel, listenerOpts);
    window.addEventListener('blur', onBlur, listenerOpts);

    pointerUninstall = () => {
      window.removeEventListener('mousemove', onMove, listenerOpts);
      window.removeEventListener('mousedown', onDown, listenerOpts);
      window.removeEventListener('mouseup', onUp, listenerOpts);
      window.removeEventListener('wheel', onWheel, listenerOpts);
      window.removeEventListener('blur', onBlur, listenerOpts);
    };
  }

  // ── Audio & Now Playing Bridges ────────────────────────────────────────────

  function syncAudioBridge() {
    const wantBridge = audioRunning && playbackMode === 'interactive' && !isPaused;
    const wp = getWp();
    if (wp && typeof wp.setAudioBridge === 'function') {
      try {
        if (wantBridge && !audioBridgeInstalled) {
          wp.setAudioBridge(() => (audioSpectrumBuf ? { left: audioSpectrumBuf, right: audioSpectrumBuf } : null));
          audioBridgeInstalled = true;
        } else if (!wantBridge && audioBridgeInstalled) {
          wp.setAudioBridge(null);
          audioBridgeInstalled = false;
        }
      } catch { /* ignore */ }
      return;
    }
    if (!remoteTelemetryReady || !canPostRemote()) return;
    if (wantBridge && audioSpectrumBuf) {
      postToIframe({ type: 'audioBands', bands: Array.from(audioSpectrumBuf) });
      remoteAudioActive = true;
    } else if (!wantBridge && remoteAudioActive) {
      postToIframe({ type: 'audioBands', bands: null });
      remoteAudioActive = false;
    }
  }

  function syncMediaControlBridge() {
    if (!iframe || !iframe.isConnected) return;
    const wp = getWp();
    if (wp && typeof wp.setMediaControl === 'function') {
      let win = null;
      try { win = iframe.contentWindow; } catch { return; }
      if (!win || appliedState.mediaControlWin === win) return;
      try {
        const controls = {};
        for (const wpAction of ['play', 'pause', 'playPause', 'skipNext', 'skipPrevious']) {
          const apiAction = mapMediaControlAction(wpAction);
          controls[wpAction] = () => {
            if (api && typeof api.controlMedia === 'function' && apiAction) {
              return api.controlMedia(apiAction).catch(() => null);
            }
            return Promise.resolve(null);
          };
        }
        wp.setMediaControl(controls);
        appliedState.mediaControlWin = win;
      } catch { /* ignore */ }
      return;
    }
    if (remoteTelemetryReady && !remoteMediaControlInstalled && canPostRemote()) {
      if (postToIframe({ type: 'cmd', method: 'enableMediaControl', args: [] })) {
        remoteMediaControlInstalled = true;
      }
    }
  }

  function pushNowPlayingToWp() {
    const wp = getWp();
    const useRemote = !wp && remoteTelemetryReady && canPostRemote();
    if (!wp && !useRemote) return;
    syncMediaControlBridge();
    if (!lastMediaSnapshot) {
      invokeWpMethod('setMedia', null);
      return;
    }
    const m = lastMediaSnapshot;
    invokeWpMethod('setMedia', {
      hasMedia: true,
      title: m.title || '',
      artist: m.artist || '',
      album: m.album || '',
      albumArtist: m.albumArtist || '',
      playing: Boolean(m.playing),
      state: Number.isFinite(Number(m.state)) ? Number(m.state) : (m.playing ? 1 : 2),
      position: Number(m.position) || 0,
      duration: Number(m.duration) || 0,
      thumbnail: lastArtworkDataUrl || undefined,
    });
  }

  // ── GPU Frame Capture + Non-Black Gate ─────────────────────────────────────

  async function captureFrameAndUpload(force = false) {
    if (destroyed || !currentItem || !currentItem.token || !iframe || !iframe.isConnected) return false;
    if (isPaused && !force) return false;
    if (!api || typeof api.putSceneFrame !== 'function') return false;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false;

    const targetItem = currentItem;
    const token = targetItem.token;

    try {
      // Check existing GPU frame area to avoid redundant captures (unless force=true)
      if (!force && typeof api.headSceneFrame === 'function') {
        const head = await api.headSceneFrame(token);
        if (destroyed || currentItem !== targetItem) return false;
        if (head && head.isGpu && head.width > 0 && head.height > 0) {
          const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
          const vh = (typeof window !== 'undefined' && window.innerHeight) || 720;
          const targetArea = Math.min(vw, LIVE_CAPTURE_MAX_WIDTH) * Math.min(vh, LIVE_CAPTURE_MAX_WIDTH);
          if (head.width * head.height >= targetArea * (1 - LIVE_FRAME_AREA_TOL)) {
            return true;
          }
        }
      }

      // 1. Acquire source frame (via same-origin wp.capture or cross-origin postMessage RPC)
      let sourceCanvas = null;
      const dataUrl = await invokeCaptureRpc(LIVE_CAPTURE_MAX_WIDTH);
      if (destroyed || currentItem !== targetItem) return false;
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        const img = await loadImageFromDataUrl(dataUrl);
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const scale = Math.min(1, LIVE_CAPTURE_MAX_WIDTH / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            sourceCanvas = c;
          }
        }
      }

      if (!sourceCanvas && targetItem.type === 'scene') {
        try {
          const subDoc = iframe.contentWindow && iframe.contentWindow.document;
          const glCanvas = subDoc && subDoc.querySelector('canvas[data-webwallgl-gl], canvas');
          if (glCanvas && glCanvas.width > 0 && glCanvas.height > 0) {
            const scale = Math.min(1, LIVE_CAPTURE_MAX_WIDTH / Math.max(glCanvas.width, glCanvas.height));
            const w = Math.max(1, Math.round(glCanvas.width * scale));
            const h = Math.max(1, Math.round(glCanvas.height * scale));
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(glCanvas, 0, 0, w, h);
              sourceCanvas = c;
            }
          }
        } catch { /* ignore cross-origin or missing canvas */ }
      }

      if (!sourceCanvas || destroyed || currentItem !== targetItem) return false;

      // 2. Non-Black & Contrast Gate via 64x64 offscreen downsample
      const probe = document.createElement('canvas');
      probe.width = 64;
      probe.height = 64;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      if (pctx) {
        pctx.drawImage(sourceCanvas, 0, 0, 64, 64);
        const imgData = pctx.getImageData(0, 0, 64, 64);
        const check = checkFramePixelsUsable(imgData.data);
        if (!check.usable) {
          onDiag('live-capture-skip', `Rejected dark/flat frame for ${targetItem.id} (lit=${check.litRatio.toFixed(3)}, var=${check.variance.toFixed(1)})`, 'info');
          return false;
        }
      }

      // 3. Re-encode as valid PNG blob for frame-store magic & IHDR check
      const pngBlob = await canvasToPngBlob(sourceCanvas);
      if (!pngBlob || pngBlob.size < 1024 || destroyed || currentItem !== targetItem) return false;

      const putRes = await api.putSceneFrame(token, pngBlob);
      if (destroyed || currentItem !== targetItem) return false;
      if (putRes && (putRes.ok || putRes.status === 409)) {
        onDiag('live-capture-ok', `Captured ${sourceCanvas.width}x${sourceCanvas.height} frame for ${targetItem.id}`, 'info');
        try { onFrameCaptured(targetItem); } catch { /* ignore */ }
        return true;
      }
      return false;
    } catch (err) {
      onDiag('live-capture-err', String((err && err.message) || err), 'warn');
      return false;
    }
  }

  function scheduleCapture() {
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      captureTimer = 0;
      captureFrameAndUpload(false);
    }, LIVE_CAPTURE_DELAY_MS);
  }

  // ── Heartbeat Watchdog ─────────────────────────────────────────────────────

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = 0;
    }
    if (captureTimer) {
      clearTimeout(captureTimer);
      captureTimer = 0;
    }
    watch = null;
  }

  function triggerFailure(reason, persist) {
    const failedItem = currentItem;
    const elapsed = watch ? Date.now() - watch.hardStartedAt : 0;
    onDiag('live-fail', `wid=${failedItem ? failedItem.id : '?'} reason=${reason} persist=${persist} elapsed=${elapsed}ms`, 'warn');
    stopHeartbeat();
    detachPointerListeners();
    detachMessageBridge();
    emitStatus({
      active: false,
      loading: false,
      failReason: reason,
      fps: null,
      progress: null,
    });
    if (failedItem) {
      try { onLiveFailed(failedItem, reason, { persist }); } catch { /* ignore */ }
    }
  }

  function pollPayloadProgress(w) {
    if (payloadPollBusy || !api || typeof api.getScenePayloadProgress !== 'function') return;
    if (!currentItem || currentItem.type !== 'scene' || !currentItem.token) return;
    payloadPollBusy = true;
    api.getScenePayloadProgress(currentItem.token)
      .then((res) => {
        if (!watch || watch !== w || destroyed) return;
        const evalRes = evaluatePayloadProgress(w.prevBytesServed, res, Date.now());
        w.prevBytesServed = evalRes.bytesServed;
        w.payloadFlowing = evalRes.flowing;
        w.payloadActive = evalRes.active;
        if (evalRes.progress !== null && evalRes.progress !== status.progress) {
          emitStatus({ progress: evalRes.progress });
        }
      })
      .catch(() => { /* ignore transient poll failure */ })
      .finally(() => { payloadPollBusy = false; });
  }

  function startHeartbeat(item) {
    stopHeartbeat();
    const now = Date.now();
    const w = {
      itemId: item.id,
      budgetMs: computeFirstFrameBudgetMs(item.fileSize),
      waitStartedAt: now,
      hardStartedAt: now,
      firstFrame: false,
      stallTicks: 0,
      selfHealed: false,
      prevBytesServed: 0,
      payloadFlowing: false,
      payloadActive: false,
    };
    watch = w;
    onDiag('live-watch-start', `wid=${item.id} type=${item.type} budget=${w.budgetMs}ms size=${item.fileSize || 0}`, 'info');

    heartbeatTimer = setInterval(() => {
      if (destroyed || !watch || watch !== w) return;
      if (!iframe || !iframe.isConnected) {
        stopHeartbeat();
        return;
      }

      const tickNow = Date.now();
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const held = isPaused || hidden;

      const stats = getStats();
      syncControlsToWp();

      const isWeb = item.type === 'web';
      const wstate = getWpState();
      const alive = isWeb
        ? (wstate ? (wstate.iframeLoaded === true && !wstate.webError && !wstate.fallbackActive) : Boolean(stats))
        : Boolean(stats && stats.running && Number(stats.fps) > 0 && !(wstate && wstate.fallbackActive));

      if (wstate && (wstate.webError || wstate.fallbackActive === true)) {
        triggerFailure('load', true);
        return;
      }

      if (!w.firstFrame) {
        if (alive) {
          w.firstFrame = true;
          w.stallTicks = 0;
          try { iframe.classList.add('ag-we-live-ready'); } catch { /* ignore */ }
          onDiag('live-first-frame', `wid=${item.id} ready in ${tickNow - w.hardStartedAt}ms`, 'info');
          emitStatus({
            active: true,
            loading: false,
            failReason: '',
            fps: stats && Number.isFinite(Number(stats.fps)) ? Math.round(Number(stats.fps)) : null,
            progress: 1,
          });
          syncPointerListeners();
          syncAudioBridge();
          if (currentSettings.nowPlayingEnabled !== false) pushNowPlayingToWp();
          scheduleCapture();
          return;
        }

        if (held) {
          // Do not penalize while hidden or paused
          w.waitStartedAt = tickNow;
          return;
        }

        if (!isWeb) pollPayloadProgress(w);
        if (w.payloadFlowing) {
          w.waitStartedAt = tickNow;
        }

        const waitedMs = tickNow - w.waitStartedAt;
        const hardMs = tickNow - w.hardStartedAt;
        if (hardMs > LIVE_FIRST_FRAME_HARD_CEILING_MS || (!w.payloadFlowing && waitedMs > w.budgetMs)) {
          // If transfer was still active or stalled mid-transfer, treat as non-persistent soft timeout
          const persist = !w.payloadActive && !w.payloadFlowing;
          triggerFailure('timeout', persist);
        }
        return;
      }

      // Post-first-frame runtime monitoring
      const responsive = isWeb ? Boolean(wstate || stats) : alive;
      if (responsive) {
        w.stallTicks = 0;
        w.selfHealed = false;
        const nextFps = stats && Number.isFinite(Number(stats.fps)) ? Math.round(Number(stats.fps)) : status.fps;
        if (nextFps !== status.fps) emitStatus({ fps: nextFps });
        return;
      }

      if (held) {
        w.stallTicks = 0;
        w.selfHealed = false;
        return;
      }

      w.stallTicks += 1;
      if (w.stallTicks === LIVE_STALL_RESCUE_TICKS && !w.selfHealed) {
        w.selfHealed = true;
        onDiag('live-stall-rescue', `wid=${item.id} stalled ${w.stallTicks}s -> calling wp.resume()`, 'warn');
        invokeWpMethod('resume');
        return;
      }

      if (w.stallTicks >= LIVE_STALL_FAIL_TICKS) {
        // Runtime stall triggers fallback + records failure
        triggerFailure('stall', true);
      }
    }, LIVE_HEARTBEAT_INTERVAL_MS);
  }

  // ── Public Lifecycle & Controls ────────────────────────────────────────────

  function mount(container, item, settings = {}, initialPaused = false) {
    if (destroyed || !container || !item) return null;
    unmount();

    currentItem = item;
    currentSettings = { ...settings };
    isPaused = Boolean(initialPaused);
    playbackMode = settings.playbackMode === 'interactive' ? 'interactive' : 'background';

    const el = document.createElement('iframe');
    el.className = 'ag-we-media ag-we-live-iframe';
    el.setAttribute('frameborder', '0');
    el.setAttribute('scrolling', 'no');
    el.setAttribute('allow', 'autoplay');
    el.setAttribute('aria-hidden', 'true');
    el.style.pointerEvents = 'none';
    el.src = buildLiveIframeUrl({ api, item, settings: currentSettings });

    iframe = el;
    resetAppliedCache(null, false);
    attachMessageBridge();
    emitStatus({
      active: false,
      loading: true,
      fallbackMode: '',
      failReason: '',
      fps: null,
      progress: 0,
    });

    el.addEventListener('error', () => {
      if (iframe === el && !destroyed) {
        triggerFailure('load', true);
      }
    });

    container.appendChild(el);
    startHeartbeat(item);
    return el;
  }

  function unmount() {
    stopHeartbeat();
    detachPointerListeners();
    const wp = getWp();
    if (wp) {
      try { if (typeof wp.setAudioBridge === 'function') wp.setAudioBridge(null); } catch { /* ignore */ }
      try { if (typeof wp.setMedia === 'function') wp.setMedia(null); } catch { /* ignore */ }
      try { if (typeof wp.setMediaControl === 'function') wp.setMediaControl(null); } catch { /* ignore */ }
      try { if (typeof wp.release === 'function') wp.release(); } catch { /* ignore */ }
    } else if (remoteTelemetryReady && canPostRemote()) {
      if (remoteAudioActive) postToIframe({ type: 'audioBands', bands: null });
      postToIframe({ type: 'cmd', method: 'setMedia', args: [null] });
      postToIframe({ type: 'cmd', method: 'release', args: [] });
    }
    detachMessageBridge();
    if (iframe) {
      try { iframe.src = 'about:blank'; } catch { /* ignore */ }
      try { iframe.remove(); } catch { /* ignore */ }
      iframe = null;
    }
    currentItem = null;
    pendingProps = null;
    resetAppliedCache(null, false);
    emitStatus({
      active: false,
      loading: false,
      fallbackMode: '',
      failReason: '',
      fps: null,
      progress: null,
    });
  }

  function setPaused(paused) {
    const next = Boolean(paused);
    if (isPaused === next) return;
    isPaused = next;
    syncControlsToWp();
    syncPointerListeners();
    syncAudioBridge();
  }

  function setPlaybackMode(mode) {
    const next = mode === 'interactive' ? 'interactive' : 'background';
    if (playbackMode === next) return;
    playbackMode = next;
    currentSettings = { ...currentSettings, playbackMode: next };
    syncPointerListeners();
    syncAudioBridge();
  }

  function setFit(fit) {
    currentSettings = { ...currentSettings, objectFit: fit };
    syncControlsToWp();
  }

  function setVolume(volume, muted) {
    currentSettings = { ...currentSettings, volume, muted };
    syncControlsToWp();
  }

  function setSceneFps(fps) {
    currentSettings = { ...currentSettings, sceneFps: Number(fps) || 30 };
    syncControlsToWp();
  }

  function setRenderDpr(dpr) {
    currentSettings = { ...currentSettings, sceneRenderDpr: Number(dpr) || 1 };
    invokeWpMethod('setRenderDpr', Number(dpr) || 1);
  }

  function setAntiAliasing(aa) {
    currentSettings = { ...currentSettings, sceneAntiAliasing: String(aa || 'off') };
    syncControlsToWp();
  }

  function setFilter(filter) {
    currentSettings = { ...currentSettings, wallpaperFilter: String(filter || 'none') };
    syncControlsToWp();
  }

  function pushProperties(values) {
    if (!values || typeof values !== 'object') return;
    if (invokeWpMethod('updateWebProps', values)) {
      pendingProps = null;
      return;
    }
    pendingProps = { ...(pendingProps || {}), ...values };
  }

  function setAudioBands(bands, running = true) {
    audioRunning = Boolean(running);
    if (Array.isArray(bands) && bands.length > 0) {
      if (!audioSpectrumBuf || audioSpectrumBuf.length !== bands.length) {
        audioSpectrumBuf = new Float32Array(bands.length);
      }
      for (let i = 0; i < bands.length; i++) {
        const v = Number(bands[i]) || 0;
        audioSpectrumBuf[i] = v > 1 ? Math.min(1, v / 255) : Math.max(0, v);
      }
    } else if (!audioRunning) {
      audioSpectrumBuf = null;
    }
    syncAudioBridge();
  }

  function setNowPlaying(media, artworkDataUrl = '') {
    lastMediaSnapshot = media && typeof media === 'object' ? media : null;
    lastArtworkDataUrl = String(artworkDataUrl || '');
    pushNowPlayingToWp();
  }

  function captureNow() {
    return captureFrameAndUpload(true);
  }

  function getState() {
    return { ...status };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unmount();
  }

  return {
    mount,
    unmount,
    setPaused,
    setPlaybackMode,
    setFit,
    setVolume,
    setSceneFps,
    setRenderDpr,
    setAntiAliasing,
    setFilter,
    pushProperties,
    setAudioBands,
    setNowPlaying,
    captureNow,
    getState,
    destroy,
  };
}
