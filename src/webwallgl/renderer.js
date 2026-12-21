/**
 * Antigravity WebWallGL Live Renderer (adapted from MIT-licensed WebWallGL / dsh-wallpaper-engine).
 *
 * Mounts both Wallpaper Engine `scene` (WebGL2 via WebWallGL) and `web` (strictly sandboxed
 * iframe with host-injected WE shim, storage bridge, focus guard & rAF FPS cap) wallpapers,
 * exposes the full `window.__wp` control surface and `window.__wpStats` telemetry,
 * enforces a `LOAD_HANG_MS` watchdog, and gracefully falls back to `./default-wallpaper.html`.
 */

if (!globalThis.WebWallGL) {
  throw new Error('WebWallGL engine failed to load (./engine/webwallgl.global.min.js)');
}

const { createScene, httpSource, fileSource, createMediaSource } = globalThis.WebWallGL;

const params = new URLSearchParams(location.search);
const pageType = (params.get('type') || 'scene').toLowerCase();

function pageOrigin() {
  try {
    return location.origin || new URL(location.href).origin;
  } catch {
    return '';
  }
}

function isTrustedMediaUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl, location.href);
    if (pageOrigin() && u.origin === pageOrigin()) return true;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === '::1' || host === 'localhost';
  } catch {
    return false;
  }
}

const pageSrc = isTrustedMediaUrl(params.get('src') || '') ? params.get('src') : '';
const pageMediaBase = isTrustedMediaUrl(params.get('mediaBase') || '') ? params.get('mediaBase') : '';
const pageToken = params.get('token') || '';

// Map both settings-schema values ('cover'|'contain'|'center'|'fill') and WebWallGL values ('stretch')
const FIT_MAP = {
  cover: 'cover',
  contain: 'contain',
  center: 'contain',
  fill: 'stretch',
  stretch: 'stretch',
};
const fitOf = (v) => FIT_MAP[String(v || '').toLowerCase()] || 'cover';

const ANTI_ALIASING_MODES = new Set(['off', 'fxaa', 'msaa2', 'msaa4']);
const antiAliasingOf = (v) => (ANTI_ALIASING_MODES.has(v) ? v : 'off');
const MSAA_MODES = new Set(['msaa2', 'msaa4']);
const pageAntiAliasing = antiAliasingOf(params.get('aa'));

let antiAliasingRequested = pageAntiAliasing;
let antiAliasingEffective = pageAntiAliasing;
let antiAliasingFallback = '';
let hdrSceneActive = false;
let msaaDriverBlocked = false;
let antiAliasingFallbackPending = false;

const WALLPAPER_FILTERS = {
  none: '',
  blur: 'blur(14px)',
  grayscale: 'grayscale(1)',
  sepia: 'sepia(0.75)',
  vivid: 'saturate(1.6)',
  warm: 'sepia(0.35) saturate(1.35) brightness(1.05)',
  cool: 'sepia(0.25) hue-rotate(175deg) saturate(1.3) brightness(1.03)',
  invert: 'invert(1)',
  brighten: 'brightness(1.3)',
  darken: 'brightness(0.72)',
  contrast: 'contrast(1.35)',
};

const host = document.getElementById('wp');
let current = { type: pageType, src: pageSrc, mediaBase: pageMediaBase };
let targetFps = Number(params.get('sceneFps') || params.get('fps')) || 30;
let volume = params.get('muted') === 'false' ? 1 : 0;

function resolveDiagEndpoint() {
  if (pageMediaBase) {
    try {
      return `${new URL(pageMediaBase, location.href).origin}/diag`;
    } catch { /* fall through */ }
  }
  return '';
}

function reportDiag(msg, level = 'info') {
  const lvl = level === 'error' || level === 'warn' ? level : 'info';
  const text = `scene ${current.src || '?'}: ${String(msg ?? '').slice(0, 500)}`;
  const endpoint = resolveDiagEndpoint();
  if (endpoint) {
    try {
      new Image().src = `${endpoint}?tag=scene-live&msg=${encodeURIComponent(text)}&lvl=${lvl}`;
      return;
    } catch { /* ignore */ }
  }
  if (pageToken) {
    try {
      fetch(`/api/diag?token=${encodeURIComponent(pageToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: 'scene-live', msg: text, level: lvl }),
      }).catch(() => {});
    } catch { /* ignore */ }
  }
}

function effectiveAntiAliasingFor(mode) {
  if (MSAA_MODES.has(mode) && hdrSceneActive) return { effective: 'fxaa', fallback: 'hdr' };
  if (MSAA_MODES.has(mode) && msaaDriverBlocked) return { effective: 'fxaa', fallback: 'driver' };
  return { effective: mode, fallback: '' };
}

function pushAntiAliasingToEngine() {
  try {
    const prev = inst && typeof inst.getQuality === 'function' ? inst.getQuality() : null;
    inst.setQuality({ ...(prev && typeof prev === 'object' ? prev : {}), antiAliasing: antiAliasingEffective });
  } catch (err) {
    reportDiag(`antiAliasing hot update failed: ${String(err?.message || err)}`, 'warn');
  }
}

function applyAntiAliasingHot(mode) {
  antiAliasingRequested = antiAliasingOf(mode);
  const resolved = effectiveAntiAliasingFor(antiAliasingRequested);
  antiAliasingEffective = resolved.effective;
  antiAliasingFallback = resolved.fallback;
  pushAntiAliasingToEngine();
  return antiAliasingStatus();
}

function antiAliasingStatus() {
  return {
    requested: antiAliasingRequested,
    effective: antiAliasingEffective,
    fallback: antiAliasingFallback,
  };
}

function onEngineDiagnostic(message, level) {
  let reason = '';
  if (typeof message === 'string') {
    if (message.startsWith('hdr scene target:')) {
      hdrSceneActive = true;
      reason = 'hdr';
    } else if (/^msaa: .*回退 off/.test(message) || /msaa.*fallback/i.test(message)) {
      msaaDriverBlocked = true;
      reason = 'driver';
    }
  }
  reportDiag(message, level);
  if (!reason || !MSAA_MODES.has(antiAliasingRequested) || antiAliasingFallback === reason) return;
  antiAliasingFallback = reason;
  antiAliasingEffective = 'fxaa';
  if (antiAliasingFallbackPending) return;
  antiAliasingFallbackPending = true;
  Promise.resolve().then(() => {
    antiAliasingFallbackPending = false;
    if (!MSAA_MODES.has(antiAliasingRequested) || antiAliasingEffective !== 'fxaa') return;
    pushAntiAliasingToEngine();
    reportDiag(`antiAliasing: ${antiAliasingRequested} -> fxaa (${antiAliasingFallback})`, 'warn');
  });
}

function webSource(entryUrl) {
  const dir = entryUrl.replace(/[?#].*$/, '').replace(/\/[^/]*$/, '');
  let project = null;
  return {
    key: dir,
    project() {
      project ??= fetch(`${dir}/project.json`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((p) => ({ ...(p && typeof p === 'object' ? p : {}), type: 'web' }));
      return project;
    },
    async webEntry() {
      return { url: entryUrl };
    },
    scenePkg() {
      return Promise.reject(new Error('Web wallpaper does not use scene.pkg'));
    },
  };
}

function normalizeSceneDirSrc(rawSrc) {
  const trimmed = String(rawSrc || '').replace(/^\/+/, '').replace(/\/+$/, '');
  // Strip trailing filename if caller passed `<token>/scene.pkg` or `<token>/scene.json`
  return trimmed.replace(/\/[^/]+\.(?:pkg|json)$/i, '');
}

function sourceOf(cfg) {
  if (cfg.type === 'web') return cfg.src ? webSource(cfg.src) : null;
  if (!cfg.src) return null;
  if (/^https?:\/\//i.test(cfg.src)) {
    return httpSource(cfg.src.replace(/\/[^/]+\.(?:pkg|json)$/i, ''));
  }
  if (!cfg.mediaBase) return null;
  const cleanSrc = normalizeSceneDirSrc(cfg.src);
  return httpSource(`${cfg.mediaBase.replace(/\/+$/, '')}/${cleanSrc}`);
}

const inst = createScene(host, {
  fit: fitOf(params.get('fit')),
  fps: targetFps,
  volume,
  renderDpr: Number(params.get('renderDpr') || params.get('dpr')) || 0,
  videoTexScale: Number(params.get('vidscale')) || 0,
  ...(pageAntiAliasing === 'off' ? {} : { quality: { antiAliasing: pageAntiAliasing } }),
  ...(params.get('autoq') === '0' ? { autoQuality: false } : {}),
  ...(params.get('bake') === '0' ? { bake: false } : {}),
  onDiagnostic: onEngineDiagnostic,
});

if (params.get('filter')) {
  host.style.filter = WALLPAPER_FILTERS[params.get('filter')] ?? '';
}

function pushFpsToWebFrames(fps) {
  for (const frame of host.querySelectorAll('iframe:not(.we-fallback)')) {
    try {
      frame.contentWindow?.postMessage({ type: 'we:setFps', fps }, '*');
    } catch { /* ignore */ }
  }
}

const webState = { loaded: false, error: null };
function watchWebFrame(frame) {
  if (frame.dataset.weWatched) return;
  frame.dataset.weWatched = '1';
  frame.addEventListener('load', () => {
    webState.loaded = true;
    pushFpsToWebFrames(targetFps);
    emitTelemetry();
  });
  frame.addEventListener('error', () => {
    webState.error = 'iframe error';
    emitTelemetry();
  });
}

new MutationObserver(() => {
  for (const f of host.querySelectorAll('iframe:not(.we-fallback)')) watchWebFrame(f);
}).observe(host, { childList: true, subtree: true });

// ── Watchdog & Fallback Page ───────────────────────────────────────────────

const LOAD_HANG_MS = 30000;
let fallbackFrame = null;
let loadGeneration = 0;
let loadSettled = false;
let loadWatchdog = null;

function disarmLoadWatchdog() {
  if (loadWatchdog !== null) {
    clearTimeout(loadWatchdog);
    loadWatchdog = null;
  }
}

function clearFallback() {
  fallbackFrame?.remove();
  fallbackFrame = null;
  window.frameElement?.classList.remove('we-live-fallback-ready');
}

function showFallback() {
  if (fallbackFrame) return;
  loadSettled = false;
  disarmLoadWatchdog();
  try { inst.release(); } catch { /* already released */ }

  const f = document.createElement('iframe');
  f.className = 'we-fallback';
  f.setAttribute('sandbox', 'allow-scripts');
  f.src = new URL('./default-wallpaper.html', import.meta.url).href;
  fallbackFrame = f;
  const generation = loadGeneration;
  f.addEventListener(
    'load',
    () => {
      if (generation === loadGeneration && fallbackFrame === f && current.type === 'scene') {
        window.frameElement?.classList.add('we-live-fallback-ready');
      }
    },
    { once: true },
  );
  host.appendChild(f);
  emitTelemetry();
}

function handleLoadError(err) {
  if (current.type === 'web') webState.error = String(err?.message ?? err);
  reportDiag(`load failed: ${err?.message ?? err}`, 'error');
  showFallback();
  emitTelemetry();
}

inst.on('error', (err) => {
  if (loadSettled) handleLoadError(err);
});

function loadCurrent(overrideSource) {
  const generation = ++loadGeneration;
  loadSettled = false;
  disarmLoadWatchdog();
  clearFallback();
  webState.loaded = false;
  webState.error = null;

  const src = overrideSource ?? sourceOf(current);
  if (!src) {
    reportDiag(current.type === 'web' ? 'web wallpaper missing src' : 'scene wallpaper missing mediaBase/src', 'error');
    showFallback();
    return;
  }

  loadWatchdog = setTimeout(() => {
    loadWatchdog = null;
    if (generation !== loadGeneration || loadSettled) return;
    handleLoadError(new Error(`load() hung after ${LOAD_HANG_MS}ms`));
  }, LOAD_HANG_MS);

  inst
    .load(src)
    .then(() => {
      if (generation !== loadGeneration) return;
      disarmLoadWatchdog();
      loadSettled = true;
      inst.setVolume(volume);
      if (current.type === 'web') pushFpsToWebFrames(targetFps);
      emitTelemetry();
    })
    .catch((err) => {
      if (generation !== loadGeneration) return;
      disarmLoadWatchdog();
      if (!fallbackFrame) handleLoadError(err);
    });
}

// ── Media Integration (Now Playing) ────────────────────────────────────────

let mediaInit = null;
let mediaControls = null;
let mediaSrc = null;

function applyMedia(rebuild) {
  if (!mediaInit && !mediaControls) {
    mediaSrc = null;
    inst.setMedia(null);
    return;
  }
  const init = mediaInit ?? { hasMedia: false };
  if (mediaSrc && !rebuild) {
    mediaSrc.set(init);
    return;
  }
  mediaSrc = createMediaSource(init, mediaControls ?? undefined);
  inst.setMedia(mediaSrc);
}

function applyFilter(id) {
  host.style.filter = WALLPAPER_FILTERS[id] ?? '';
}

// ── Telemetry & Host Control Surface ───────────────────────────────────────

window.__wpStats = {
  frame: () => inst.stats,
};

{
  let lastFrameAt = 0;
  let frameGapLoggedAt = 0;
  const watchFrameGap = (ts) => {
    requestAnimationFrame(watchFrameGap);
    const gap = lastFrameAt ? ts - lastFrameAt : 0;
    lastFrameAt = ts;
    if (!gap || gap < 800 || document.visibilityState === 'hidden') return;
    const at = Date.now();
    if (at - frameGapLoggedAt < 3000) return;
    frameGapLoggedAt = at;
    reportDiag(`framegap=${Math.round(gap)}ms`, 'warn');
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(watchFrameGap);
}

window.__wp = {
  setWallpaper(cfg) {
    const nextSrc = cfg?.src || '';
    const nextMediaBase = cfg?.mediaBase ?? current.mediaBase;
    current = {
      type: String(cfg?.type || 'scene').toLowerCase(),
      src: isTrustedMediaUrl(nextSrc) ? nextSrc : '',
      mediaBase: isTrustedMediaUrl(nextMediaBase) ? nextMediaBase : '',
    };
    if (cfg?.fit) inst.setFit(fitOf(cfg.fit));
    if (cfg?.sceneFps) {
      targetFps = Number(cfg.sceneFps) || 30;
      inst.setFps(targetFps);
    }
    if ('filter' in (cfg ?? {})) applyFilter(cfg.filter);
    loadCurrent();
  },
  pause() {
    inst.pause();
  },
  resume() {
    inst.resume();
  },
  setFit(fit) {
    inst.setFit(fitOf(fit));
  },
  setVolume(v) {
    volume = Math.max(0, Math.min(1, Number(v) || 0));
    inst.setVolume(volume);
  },
  setSceneFps(fps) {
    targetFps = Number(fps) || 30;
    inst.setFps(targetFps);
    pushFpsToWebFrames(targetFps);
  },
  setRenderDpr(dpr) {
    inst.setRenderDpr(Number(dpr) || 0);
  },
  setAntiAliasing(mode) {
    return applyAntiAliasingHot(mode);
  },
  getAntiAliasingStatus() {
    return antiAliasingStatus();
  },
  setQuality(patch) {
    inst.setQuality(patch ?? {});
  },
  getQuality() {
    return inst.getQuality();
  },
  setFilter(id) {
    applyFilter(id);
  },
  updateWebProps(wire) {
    const flat = {};
    for (const [k, w] of Object.entries(wire ?? {})) {
      flat[k] = w && typeof w === 'object' && 'value' in w ? w.value : w;
    }
    inst.setProperties(flat);
  },
  getProperties() {
    return inst.getProperties() ?? null;
  },
  pushPointer(u, v, buttons, mods) {
    inst.pushPointer(u, v, buttons, mods);
  },
  pointerLeave() {
    inst.pointerLeave();
  },
  pushWheel(dx, dy, mode, mods) {
    inst.pushWheel(dx, dy, mode, mods);
  },
  setAudioBridge(fn) {
    inst.setAudio(typeof fn === 'function' ? { snapshot: () => fn() } : null);
  },
  setMedia(init) {
    mediaInit = init && typeof init === 'object' ? init : null;
    applyMedia(false);
  },
  setMediaControl(controls) {
    mediaControls = controls && typeof controls === 'object' ? controls : null;
    applyMedia(true);
  },
  setOcclusion(payload) {
    inst.setOcclusion(payload ?? null);
  },
  getOcclusion() {
    return null;
  },
  capture(maxWidth) {
    const limit = maxWidth && maxWidth > 0 ? maxWidth : 0;
    if (inst && typeof inst.captureAsync === 'function') {
      try {
        return Promise.resolve(inst.captureAsync(limit)).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    }
    try {
      const src = inst.canvas instanceof HTMLCanvasElement ? inst.canvas : host.querySelector('canvas');
      if (!src || !src.width || !src.height) return Promise.resolve(null);
      if (!limit || src.width <= limit) return Promise.resolve(src.toDataURL('image/png'));
      const off = document.createElement('canvas');
      off.width = limit;
      off.height = Math.max(1, Math.round(src.height * (limit / src.width)));
      const ctx = off.getContext('2d');
      if (!ctx) return Promise.resolve(src.toDataURL('image/png'));
      ctx.drawImage(src, 0, 0, off.width, off.height);
      return Promise.resolve(off.toDataURL('image/png'));
    } catch {
      return Promise.resolve(null);
    }
  },
  getState() {
    const isWeb = current.type === 'web';
    return {
      type: current.type || null,
      iframeLoaded: isWeb ? webState.loaded : null,
      webError: isWeb ? webState.error : null,
      paused: inst.paused === true,
      webFps: isWeb ? Math.round(inst.stats.fps || 0) : null,
      loadSettled,
      fallbackActive: Boolean(fallbackFrame),
    };
  },
  release() {
    loadGeneration++;
    loadSettled = false;
    disarmLoadWatchdog();
    inst.release();
  },
  restore() {
    if (fallbackFrame) loadCurrent();
    else {
      loadSettled = true;
      inst.restore();
    }
  },
  loadSceneFile(file, project) {
    current = { ...current, type: 'scene' };
    loadCurrent(fileSource(file, project));
  },
};

// ── Cross-Origin Parent postMessage Bridge (__agWeLive: 1) ──────────────────

const ALLOWED_BRIDGE_CMDS = new Set([
  'pause',
  'resume',
  'setFit',
  'setVolume',
  'setSceneFps',
  'setRenderDpr',
  'setAntiAliasing',
  'setFilter',
  'updateWebProps',
  'pushPointer',
  'pointerLeave',
  'pushWheel',
  'setMedia',
  'release',
  'restore',
  'capture',
  'enableMediaControl',
]);

let telemetryTimer = null;
let remoteAudioBands = null;
let remoteAudioBridgeActive = false;

function postToParent(payload) {
  if (!window.parent || window.parent === window) return;
  try {
    window.parent.postMessage({ __agWeLive: 1, ...payload }, '*');
  } catch { /* ignore */ }
}

function emitTelemetry() {
  if (!window.parent || window.parent === window || !window.__wp) return;
  try {
    const rawStats = inst && inst.stats ? inst.stats : null;
    const stats = rawStats
      ? {
          fps: Number(rawStats.fps) || 0,
          running: Boolean(rawStats.running),
          occluded: Boolean(rawStats.occluded),
          throttled: Boolean(rawStats.throttled),
        }
      : { fps: 0, running: false };
    postToParent({
      type: 'telemetry',
      stats,
      state: window.__wp.getState(),
    });
  } catch { /* ignore */ }
}

function updateRemoteAudioBands(rawBands) {
  if (!rawBands || (!Array.isArray(rawBands) && !ArrayBuffer.isView(rawBands)) || rawBands.length === 0) {
    remoteAudioBands = null;
    if (remoteAudioBridgeActive) {
      remoteAudioBridgeActive = false;
      window.__wp.setAudioBridge(null);
    }
    return;
  }
  const len = Math.min(64, rawBands.length);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const v = Number(rawBands[i]) || 0;
    if (v > peak) peak = v;
  }
  const scale = peak > 1.001 ? 1 / 255 : 1;
  if (!remoteAudioBands || remoteAudioBands.length !== 64) {
    remoteAudioBands = new Float32Array(64);
  }
  for (let i = 0; i < 64; i++) {
    const v = i < len ? (Number(rawBands[i]) || 0) * scale : 0;
    remoteAudioBands[i] = v < 0 ? 0 : (v > 1 ? 1 : v);
  }
  if (!remoteAudioBridgeActive) {
    remoteAudioBridgeActive = true;
    window.__wp.setAudioBridge(() => (
      remoteAudioBands ? { left: remoteAudioBands, right: remoteAudioBands } : null
    ));
  }
}

function onParentMessage(ev) {
  if (!window.parent || window.parent === window || !ev || ev.source !== window.parent) return;
  const msg = ev.data;
  if (!msg || typeof msg !== 'object' || msg.__agWeLive !== 1) return;

  if (msg.type === 'audioBands') {
    updateRemoteAudioBands(msg.running === false ? null : msg.bands);
    return;
  }

  if (msg.type === 'cmd') {
    const method = typeof msg.method === 'string' ? msg.method : '';
    const args = Array.isArray(msg.args) ? msg.args : [];
    const hasId = msg.id !== undefined && msg.id !== null;

    if (!ALLOWED_BRIDGE_CMDS.has(method)) {
      if (hasId) postToParent({ type: 'reply', id: msg.id, ok: false, error: `unsupported_method:${method}` });
      return;
    }

    if (method === 'enableMediaControl') {
      try {
        window.__wp.setMediaControl({
          play: () => postToParent({ type: 'mediaControl', action: 'play' }),
          pause: () => postToParent({ type: 'mediaControl', action: 'pause' }),
          playPause: () => postToParent({ type: 'mediaControl', action: 'playPause' }),
          skipNext: () => postToParent({ type: 'mediaControl', action: 'skipNext' }),
          skipPrevious: () => postToParent({ type: 'mediaControl', action: 'skipPrevious' }),
        });
        if (hasId) postToParent({ type: 'reply', id: msg.id, ok: true, result: true });
      } catch (err) {
        if (hasId) postToParent({ type: 'reply', id: msg.id, ok: false, error: String(err?.message || err) });
      }
      return;
    }

    if (method === 'capture') {
      Promise.resolve()
        .then(() => window.__wp.capture(args[0]))
        .then((dataUrl) => {
          if (hasId) postToParent({ type: 'reply', id: msg.id, ok: true, result: dataUrl });
        })
        .catch((err) => {
          if (hasId) postToParent({ type: 'reply', id: msg.id, ok: false, error: String(err?.message || err) });
        });
      return;
    }

    try {
      const fn = window.__wp[method];
      const result = typeof fn === 'function' ? fn.apply(window.__wp, args) : undefined;
      if (method === 'pause' || method === 'resume' || method === 'release' || method === 'restore') {
        emitTelemetry();
      }
      if (hasId) postToParent({ type: 'reply', id: msg.id, ok: true, result: result ?? null });
    } catch (err) {
      if (hasId) postToParent({ type: 'reply', id: msg.id, ok: false, error: String(err?.message || err) });
    }
  }
}

if (window.parent && window.parent !== window) {
  window.addEventListener('message', onParentMessage);
  telemetryTimer = setInterval(emitTelemetry, 500);
}

document.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('pagehide', () => {
  if (telemetryTimer !== null) {
    clearInterval(telemetryTimer);
    telemetryTimer = null;
  }
  window.removeEventListener('message', onParentMessage);
  loadGeneration++;
  loadSettled = false;
  disarmLoadWatchdog();
  clearFallback();
  inst.destroy();
});

loadCurrent();
emitTelemetry();
