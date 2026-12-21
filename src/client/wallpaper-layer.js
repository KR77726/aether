/**
 * Wallpaper Layer Manager (#ag-we-wallpaper-root & #ag-we-layer-css).
 *
 * Supports:
 * - Video wallpapers with FPS-cap transcode polling, seamless swap, and stall watchdog
 * - Image & multi-slide Slideshow wallpapers
 * - Scene & Web live wallpapers delegated to live-layer with zero-black-flash poster underlay
 *   and full automatic failure fallback chain (Live -> Embedded MP4 -> GPU Frame -> Preview -> Notice)
 * - Smooth switch transitions (cut, fade, zoom, wipe, random), filters, fit modes, scrim overlay
 * - Antigravity `[data-has-browser-hole="true"]` detection & clean hiding
 */

import { API_ROUTES, DOM_IDS, STYLE_IDS } from '../shared/contracts.js';
import { createLiveLayer, resolveLiveFallbackStep } from './live-layer.js';

export const FILTER_CSS_MAP = Object.freeze({
  none: 'none',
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
});

const VIDEO_STALL_TICK_MS = 1000;
const VIDEO_STALL_AFTER_MS = 3000;
const VIDEO_STALL_BACKOFF_MS = [5000, 15000];
const VIDEO_STALL_STABLE_MS = 15000;
const VIDEO_STALL_MAX_ATTEMPTS = 3;

const TRANSCODE_POLL_MS = 750;
const DEFAULT_SLIDE_INTERVAL_MS = 8000;

function buildLayerCss() {
  return `
#${DOM_IDS.WALLPAPER_ROOT} {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  contain: layout style paint;
  background: transparent;
  transition: opacity 220ms ease;
}
html[data-has-browser-hole="true"] #${DOM_IDS.WALLPAPER_ROOT},
body[data-has-browser-hole="true"] #${DOM_IDS.WALLPAPER_ROOT},
#${DOM_IDS.WALLPAPER_ROOT}.ag-we-browser-hole-hidden {
  visibility: hidden !important;
  opacity: 0 !important;
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-stage {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  opacity: 1;
  transform: translate3d(0, 0, 0);
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  pointer-events: none;
  user-select: none;
  background-position: center;
  background-repeat: no-repeat;
}
#${DOM_IDS.WALLPAPER_ROOT}[data-fit="cover"] .ag-we-media {
  object-fit: cover;
  background-size: cover;
}
#${DOM_IDS.WALLPAPER_ROOT}[data-fit="contain"] .ag-we-media {
  object-fit: contain;
  background-size: contain;
}
#${DOM_IDS.WALLPAPER_ROOT}[data-fit="center"] .ag-we-media {
  object-fit: none;
  object-position: center;
  background-size: auto;
}
#${DOM_IDS.WALLPAPER_ROOT}[data-fit="fill"] .ag-we-media {
  object-fit: fill;
  background-size: 100% 100%;
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-live-poster {
  z-index: 1;
  transition: opacity 420ms ease;
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-live-iframe {
  z-index: 2;
  opacity: 0;
  transition: opacity 720ms cubic-bezier(0.22, 1, 0.36, 1);
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-live-iframe.ag-we-live-ready {
  opacity: 1;
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-slide-img {
  transition: opacity 600ms ease;
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-scrim {
  position: absolute;
  inset: 0;
  z-index: 4;
  pointer-events: none;
  background: rgba(8, 12, 20, var(--ag-we-layer-scrim, 0));
  transition: background-color 240ms ease;
}
html[data-ag-we-theme="light"] #${DOM_IDS.WALLPAPER_ROOT} .ag-we-scrim {
  background: rgba(246, 249, 255, var(--ag-we-light-scrim, 0.56));
}
#${DOM_IDS.WALLPAPER_ROOT} .ag-we-fallback-notice {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: rgba(255, 255, 255, 0.78);
  font: 500 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  text-align: center;
  padding: 24px;
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.45);
}
@keyframes agWeEnterFade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes agWeEnterZoom {
  from { opacity: 0; transform: scale(1.06); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes agWeEnterWipe {
  from { clip-path: inset(0 100% 0 0); }
  to { clip-path: inset(0 0 0 0); }
}
`;
}

function disposeVideoElement(video) {
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch { /* ignore */ }
}

function disposeStageNode(stage) {
  if (!stage) return;
  try {
    for (const v of stage.querySelectorAll('video, audio')) {
      disposeVideoElement(v);
    }
    for (const f of stage.querySelectorAll('iframe')) {
      try { f.src = 'about:blank'; } catch { /* ignore */ }
    }
    stage.remove();
  } catch { /* ignore */ }
}

function resolveTransitionName(name) {
  if (name === 'random') {
    const choices = ['fade', 'zoom', 'wipe'];
    return choices[Math.floor(Math.random() * choices.length)];
  }
  return ['cut', 'fade', 'zoom', 'wipe'].includes(name) ? name : 'fade';
}

function hasBrowserHoleInDom() {
  if (typeof document === 'undefined') return false;
  try {
    if (document.documentElement && document.documentElement.getAttribute('data-has-browser-hole') === 'true') return true;
    if (document.body && document.body.getAttribute('data-has-browser-hole') === 'true') return true;
    return Boolean(document.querySelector('[data-has-browser-hole="true"], [data-browser-hole="true"]'));
  } catch {
    return false;
  }
}

/**
 * Creates the wallpaper layer controller.
 *
 * @param {object} opts
 * @param {object} opts.api
 * @param {(liveOpts: object) => object} [opts.liveLayerFactory]
 * @param {(tag: string, msg: string, level?: string) => void} [opts.onDiag]
 * @param {(state: object) => void} [opts.onStateChange]
 * @param {(item: object, reason: string, meta: { persist: boolean }) => void} [opts.onLiveFailed]
 * @param {(item: object) => void} [opts.onFrameCaptured]
 */
export function createWallpaperLayer(opts = {}) {
  const api = opts.api || null;
  const liveLayerFactory = typeof opts.liveLayerFactory === 'function' ? opts.liveLayerFactory : createLiveLayer;
  const onDiag = typeof opts.onDiag === 'function' ? opts.onDiag : () => {};
  const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : () => {};
  const onLiveFailed = typeof opts.onLiveFailed === 'function' ? opts.onLiveFailed : () => {};
  const onFrameCaptured = typeof opts.onFrameCaptured === 'function' ? opts.onFrameCaptured : () => {};

  let destroyed = false;
  let rootEl = null;
  let scrimEl = null;
  let styleEl = null;
  let browserHoleObserver = null;
  let browserHoleHidden = false;

  let activeStage = null;
  let outgoingStages = [];
  let activeVideo = null;
  let liveController = null;

  let currentItem = null;
  let currentSettings = {};
  let currentRenderKey = '';
  let effectivePaused = false;
  let pendingProps = null;
  let lastAudioBands = null;
  let lastAudioRunning = false;
  let lastNowPlaying = null;
  let lastArtworkDataUrl = '';

  // Session-only soft failures (e.g., transfer timeout) cleared on Retry or sceneLive toggle
  const sessionFailedLiveIds = new Set();

  // Timers
  let transcodePollTimer = 0;
  let transcodePollGen = 0;
  let videoWatchdogTimer = 0;
  let videoWatchdogState = null;
  let slideTimer = 0;
  let slideIndex = 0;
  let transitionTimers = new Set();

  let state = {
    liveStatus: {
      active: false,
      loading: false,
      fallbackMode: '',
      failReason: '',
      fps: null,
      progress: null,
    },
    transcodeStatus: {
      state: 'idle',
      progress: 0,
      error: '',
    },
    browserHoleHidden: false,
  };

  function emitState() {
    try {
      onStateChange({
        liveStatus: { ...state.liveStatus },
        transcodeStatus: { ...state.transcodeStatus },
        browserHoleHidden: state.browserHoleHidden,
      });
    } catch { /* ignore */ }
  }

  function ensureStyleAndRoot() {
    if (typeof document === 'undefined') return null;

    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.getElementById(STYLE_IDS.LAYER);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_IDS.LAYER;
        styleEl.textContent = buildLayerCss();
        (document.head || document.documentElement).appendChild(styleEl);
      }
    }

    if (!rootEl || !rootEl.isConnected) {
      rootEl = document.getElementById(DOM_IDS.WALLPAPER_ROOT);
      if (!rootEl) {
        rootEl = document.createElement('div');
        rootEl.id = DOM_IDS.WALLPAPER_ROOT;
        rootEl.setAttribute('aria-hidden', 'true');
        rootEl.setAttribute('data-ag-we-ui', '1');
        const body = document.body || document.documentElement;
        if (body.firstChild) body.insertBefore(rootEl, body.firstChild);
        else body.appendChild(rootEl);
      }
      scrimEl = rootEl.querySelector('.ag-we-scrim');
      if (!scrimEl) {
        scrimEl = document.createElement('div');
        scrimEl.className = 'ag-we-scrim';
        scrimEl.setAttribute('data-ag-we-scrim', '1');
        rootEl.appendChild(scrimEl);
      }
    }

    installBrowserHoleObserver();
    return rootEl;
  }

  function updateBrowserHoleState() {
    const nextHidden = hasBrowserHoleInDom();
    if (nextHidden === browserHoleHidden) return;
    browserHoleHidden = nextHidden;
    state.browserHoleHidden = nextHidden;
    if (rootEl) {
      rootEl.classList.toggle('ag-we-browser-hole-hidden', nextHidden);
    }
    applyPlaybackPause();
    emitState();
  }

  function installBrowserHoleObserver() {
    if (browserHoleObserver || typeof MutationObserver !== 'function' || typeof document === 'undefined') return;
    updateBrowserHoleState();
    try {
      browserHoleObserver = new MutationObserver(() => updateBrowserHoleState());
      browserHoleObserver.observe(document.documentElement, {
        attributes: true,
        subtree: true,
        attributeFilter: ['data-has-browser-hole', 'data-browser-hole'],
      });
    } catch {
      browserHoleObserver = null;
    }
  }

  function isLayerPaused() {
    return effectivePaused || browserHoleHidden || currentSettings.enabled === false;
  }

  function applyRootVisuals() {
    if (!rootEl) return;
    const fit = currentSettings.objectFit || 'cover';
    const opacity = currentSettings.enabled === false ? 0 : Math.max(0.05, Math.min(1, Number(currentSettings.wallpaperOpacity) || 1));
    const filterKey = currentSettings.wallpaperFilter || 'none';
    const filterCss = FILTER_CSS_MAP[filterKey] || 'none';
    const scrimVal = currentSettings.glassEnabled === false
      ? 0
      : Math.max(0, Math.min(0.85, Number(currentSettings.glassScrim) || 0));

    rootEl.setAttribute('data-fit', fit);
    rootEl.style.opacity = String(opacity);
    rootEl.style.display = currentSettings.enabled === false ? 'none' : '';
    rootEl.style.setProperty('--ag-we-layer-scrim', String(scrimVal));

    if (activeStage) {
      const isLiveActive = Boolean(liveController && state.liveStatus.active);
      // When live WebWallGL is active, let liveController apply filter inside renderer to avoid double-filtering
      activeStage.style.filter = isLiveActive ? '' : (filterCss === 'none' ? '' : filterCss);
    }
  }

  // ── Video Stall Watchdog ───────────────────────────────────────────────────

  function stopVideoWatchdog() {
    if (videoWatchdogTimer) {
      clearInterval(videoWatchdogTimer);
      videoWatchdogTimer = 0;
    }
    videoWatchdogState = null;
  }

  function videoHasBufferedAhead(video) {
    try {
      const b = video.buffered;
      if (!b || !b.length) return false;
      const t = Number(video.currentTime) || 0;
      for (let i = 0; i < b.length; i++) {
        if (Number(b.end(i)) > t + 0.1) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function startVideoWatchdog(video) {
    stopVideoWatchdog();
    if (!video) return;
    const st = {
      video,
      lastTime: null,
      lastFrames: -1,
      lastProgressAt: 0,
      healthySince: 0,
      attempts: 0,
      nextRetryAt: 0,
    };
    videoWatchdogState = st;

    videoWatchdogTimer = setInterval(() => {
      if (destroyed || activeVideo !== video || !video.isConnected) {
        stopVideoWatchdog();
        return;
      }
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (isLayerPaused() || hidden || video.paused || video.ended || video.error || video.seeking || Number(video.readyState) < 2 || !videoHasBufferedAhead(video)) {
        st.lastTime = null;
        st.lastFrames = -1;
        st.lastProgressAt = 0;
        st.healthySince = 0;
        return;
      }

      const now = Date.now();
      const ct = Number(video.currentTime) || 0;
      let frames = -1;
      try {
        if (typeof video.getVideoPlaybackQuality === 'function') {
          const q = video.getVideoPlaybackQuality();
          if (q && Number.isFinite(q.totalVideoFrames)) frames = q.totalVideoFrames;
        }
      } catch { /* ignore */ }

      if (st.healthySince > 0 && now - st.healthySince >= VIDEO_STALL_STABLE_MS) {
        st.attempts = 0;
        st.nextRetryAt = 0;
      }

      if (st.lastTime === null) {
        st.lastTime = ct;
        st.lastFrames = frames;
        st.lastProgressAt = now;
        return;
      }

      const moved = Math.abs(ct - st.lastTime) > 0.001 || (frames >= 0 && st.lastFrames >= 0 && frames !== st.lastFrames);
      if (moved) {
        st.lastTime = ct;
        st.lastFrames = frames;
        st.lastProgressAt = now;
        if (st.healthySince === 0) st.healthySince = now;
        return;
      }

      st.healthySince = 0;
      if (st.lastProgressAt > 0 && now - st.lastProgressAt >= VIDEO_STALL_AFTER_MS) {
        if (st.attempts >= VIDEO_STALL_MAX_ATTEMPTS || now < st.nextRetryAt) return;
        const attempt = st.attempts + 1;
        st.attempts = attempt;
        const backoff = VIDEO_STALL_BACKOFF_MS[Math.min(attempt - 1, VIDEO_STALL_BACKOFF_MS.length - 1)];
        st.nextRetryAt = now + backoff;
        st.lastTime = null;
        st.lastFrames = -1;
        st.lastProgressAt = now;
        onDiag('video-stall-recover', `Video stalled at ct=${ct.toFixed(2)}s -> reload attempt ${attempt}/${VIDEO_STALL_MAX_ATTEMPTS}`, 'warn');
        try {
          const resumeAt = ct;
          video.load();
          video.addEventListener('loadedmetadata', () => {
            if (resumeAt > 0 && Number.isFinite(video.duration) && resumeAt < video.duration) {
              try { video.currentTime = resumeAt; } catch { /* ignore */ }
            }
          }, { once: true });
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch { /* ignore */ }
      }
    }, VIDEO_STALL_TICK_MS);
  }

  // ── Transcode FPS-Cap Polling & Swap ───────────────────────────────────────

  function stopTranscodePolling() {
    transcodePollGen += 1;
    if (transcodePollTimer) {
      clearTimeout(transcodePollTimer);
      transcodePollTimer = 0;
    }
  }

  function startTranscodeUpgrade(video, item, fpsCap) {
    stopTranscodePolling();
    const cap = Number(fpsCap) || 0;
    if (!video || !item || !item.token || cap <= 0 || !api) {
      state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
      emitState();
      return;
    }
    // Skip transcode if source FPS is known and already <= cap + 1
    if (item.fps && Number(item.fps) > 0 && Number(item.fps) <= cap + 1) {
      state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
      emitState();
      return;
    }

    const gen = ++transcodePollGen;
    const token = item.token;
    const transcodedUrl = api.resolveUrl(item.mediaUrl || `${API_ROUTES.MEDIA}/${encodeURIComponent(token)}`, { fpsCap: cap });
    let triggeredRequest = false;

    const swapToTranscoded = () => {
      if (destroyed || gen !== transcodePollGen || activeVideo !== video || !video.isConnected) return;
      if (video.dataset.agWeFpsCap === String(cap)) return;
      const resumeAt = Number(video.currentTime) || 0;
      const wasPaused = isLayerPaused();
      video.dataset.agWeFpsCap = String(cap);
      video.src = transcodedUrl;
      video.addEventListener('loadedmetadata', () => {
        if (resumeAt > 0 && Number.isFinite(video.duration) && resumeAt < video.duration) {
          try { video.currentTime = resumeAt; } catch { /* ignore */ }
        }
        if (!wasPaused) {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      }, { once: true });
      try { video.load(); } catch { /* ignore */ }
      onDiag('video-transcode-swap', `Swapped ${item.id} to ${cap}fps transcoded stream`, 'info');
    };

    const poll = async () => {
      if (destroyed || gen !== transcodePollGen) return;
      const res = await api.getTranscodeStatus(token, cap);
      if (destroyed || gen !== transcodePollGen) return;
      if (!res || !res.ok) {
        state.transcodeStatus = { state: 'error', progress: 0, error: (res && res.error) || 'Transcode status unavailable' };
        emitState();
        return;
      }
      const st = String(res.state || 'idle');
      const prog = Number(res.progress) || 0;
      const err = String(res.error || '');

      if (st === 'ready') {
        state.transcodeStatus = { state: 'ready', progress: 1, error: '' };
        emitState();
        swapToTranscoded();
        return;
      }

      if (st === 'error') {
        state.transcodeStatus = { state: 'error', progress: 0, error: err };
        emitState();
        return;
      }

      // If host hasn't started transcoding yet, poke HEAD/Range on the capped media URL once to trigger background job
      if (st === 'idle' && !triggeredRequest) {
        triggeredRequest = true;
        if (typeof fetch === 'function') {
          fetch(transcodedUrl, { method: 'HEAD', cache: 'no-store' }).catch(() => {});
        }
      }

      state.transcodeStatus = { state: st === 'idle' ? 'running' : st, progress: prog, error: '' };
      emitState();
      transcodePollTimer = setTimeout(poll, TRANSCODE_POLL_MS);
    };

    poll();
  }

  // ── Slideshow Timer ────────────────────────────────────────────────────────

  function stopSlideshow() {
    if (slideTimer) {
      clearInterval(slideTimer);
      slideTimer = 0;
    }
  }

  function startSlideshow(stage, item) {
    stopSlideshow();
    if (!item || !Array.isArray(item.slides) || item.slides.length <= 1 || !api) return;
    slideIndex = 0;
    const intervalMs = Math.max(2000, Number(item.slideIntervalMs) || DEFAULT_SLIDE_INTERVAL_MS);

    slideTimer = setInterval(() => {
      if (destroyed || activeStage !== stage || isLayerPaused()) return;
      const nextIdx = (slideIndex + 1) % item.slides.length;
      const nextUrl = api.authUrl(`${API_ROUTES.SLIDE}/${encodeURIComponent(item.token)}/${nextIdx}`);

      const nextImg = document.createElement('img');
      nextImg.className = 'ag-we-media ag-we-slide-img';
      nextImg.alt = '';
      nextImg.decoding = 'async';
      nextImg.style.opacity = '0';
      nextImg.onload = () => {
        if (destroyed || activeStage !== stage) { nextImg.remove(); return; }
        slideIndex = nextIdx;
        stage.appendChild(nextImg);
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => { nextImg.style.opacity = '1'; });
        } else {
          nextImg.style.opacity = '1';
        }
        const imgs = stage.querySelectorAll('img.ag-we-slide-img');
        if (imgs.length > 2) {
          for (let i = 0; i < imgs.length - 2; i++) imgs[i].remove();
        }
      };
      nextImg.onerror = () => { nextImg.remove(); };
      nextImg.src = nextUrl;
    }, intervalMs);
  }

  // ── Video Helpers ──────────────────────────────────────────────────────────

  function applyVideoProperties(video) {
    if (!video) return;
    const muted = currentSettings.muted !== false || Number(currentSettings.volume) <= 0;
    const vol = muted ? 0 : Math.max(0, Math.min(1, Number(currentSettings.volume) || 0));
    const rate = Math.max(0.25, Math.min(2.0, Number(currentSettings.playbackRate) || 1.0));
    try {
      video.volume = vol;
      video.muted = muted;
      video.playbackRate = rate;
    } catch { /* ignore */ }
  }

  function applyPlaybackPause() {
    const paused = isLayerPaused();
    if (activeVideo) {
      applyVideoProperties(activeVideo);
      if (paused) {
        try { activeVideo.pause(); } catch { /* ignore */ }
      } else if (activeVideo.paused) {
        const p = activeVideo.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    }
    if (liveController) {
      liveController.setPaused(paused);
    }
  }

  function createVideoElement(srcUrl, posterUrl) {
    const video = document.createElement('video');
    video.className = 'ag-we-media';
    video.autoplay = true;
    video.loop = true;
    video.preload = 'auto';
    video.setAttribute('playsinline', '');
    video.setAttribute('disablepictureinpicture', '');
    video.addEventListener('contextmenu', (e) => e.preventDefault());
    if (posterUrl) video.poster = posterUrl;
    applyVideoProperties(video);
    video.src = srcUrl;
    return video;
  }

  // ── Poster Underlay (Zero Black Flash for Live Scene/Web) ──────────────────

  function buildPosterUnderlay(item) {
    const poster = document.createElement('div');
    poster.className = 'ag-we-media ag-we-live-poster';
    poster.style.backgroundColor = item.schemeColor || '#0d1117';

    const gpuUrl = item.token && api ? api.authUrl(`${API_ROUTES.SCENE_FRAME}/${encodeURIComponent(item.token)}`) : '';
    const previewUrl = item.previewUrl && api ? api.resolveUrl(item.previewUrl) : '';

    // Try GPU frame first, fall back cleanly to author preview while keeping schemeColor base
    if (typeof Image === 'function' && (gpuUrl || previewUrl)) {
      const tryPreview = () => {
        if (!previewUrl) return;
        const pImg = new Image();
        pImg.onload = () => {
          if (poster.isConnected && !poster.dataset.agWeGpuApplied) {
            poster.style.backgroundImage = `url("${previewUrl}")`;
          }
        };
        pImg.src = previewUrl;
      };

      if (gpuUrl) {
        const gImg = new Image();
        gImg.onload = () => {
          if (poster.isConnected) {
            poster.dataset.agWeGpuApplied = '1';
            poster.style.backgroundImage = `url("${gpuUrl}")`;
          }
        };
        gImg.onerror = tryPreview;
        gImg.src = gpuUrl;
      } else {
        tryPreview();
      }
    } else if (previewUrl) {
      poster.style.backgroundImage = `url("${previewUrl}")`;
    }

    return poster;
  }

  // ── Fallback Stage Mounting (Scene / Web) ──────────────────────────────────

  async function mountFallbackInStage(stage, item, reason = '') {
    if (destroyed || activeStage !== stage) return;

    // Clear previous live iframe if any
    if (liveController) {
      liveController.destroy();
      liveController = null;
    }

    let hasGpuFrame = false;
    if (item.token && api && typeof api.headSceneFrame === 'function') {
      const head = await api.headSceneFrame(item.token).catch(() => null);
      if (destroyed || activeStage !== stage) return;
      hasGpuFrame = Boolean(head && head.exists);
    }

    const mountStep = (optsState) => {
      if (destroyed || activeStage !== stage) return;
      const step = resolveLiveFallbackStep(item, optsState);
      state.liveStatus = {
        active: false,
        loading: false,
        fallbackMode: step,
        failReason: reason || state.liveStatus.failReason,
        fps: null,
        progress: null,
      };
      emitState();

      // Remove old fallback content (keep base poster until replacement ready)
      for (const old of stage.querySelectorAll('.ag-we-fallback-el')) old.remove();

      if (step === 'video' && item.sceneEmbeddedVideoUrl && api) {
        const videoUrl = api.resolveUrl(item.sceneEmbeddedVideoUrl);
        const posterUrl = item.previewUrl ? api.resolveUrl(item.previewUrl) : '';
        const video = createVideoElement(videoUrl, posterUrl);
        video.classList.add('ag-we-fallback-el');
        video.style.zIndex = '2';
        video.addEventListener('error', () => {
          disposeVideoElement(video);
          video.remove();
          if (activeVideo === video) activeVideo = null;
          stopVideoWatchdog();
          mountStep({ ...optsState, videoFailed: true });
        }, { once: true });
        activeVideo = video;
        stage.appendChild(video);
        applyPlaybackPause();
        startVideoWatchdog(video);
        return;
      }

      if (step === 'gpu-frame' && item.token && api) {
        const img = document.createElement('img');
        img.className = 'ag-we-media ag-we-fallback-el';
        img.alt = '';
        img.style.zIndex = '2';
        img.onerror = () => {
          img.remove();
          mountStep({ ...optsState, gpuFrameFailed: true });
        };
        img.src = api.authUrl(`${API_ROUTES.SCENE_FRAME}/${encodeURIComponent(item.token)}`, { t: Date.now() });
        stage.appendChild(img);
        return;
      }

      if (step === 'preview' && item.previewUrl && api) {
        const img = document.createElement('img');
        img.className = 'ag-we-media ag-we-fallback-el';
        img.alt = '';
        img.style.zIndex = '2';
        img.onerror = () => {
          img.remove();
          mountStep({ ...optsState, previewFailed: true });
        };
        img.src = api.resolveUrl(item.previewUrl);
        stage.appendChild(img);
        return;
      }

      // Final step: graceful notice over schemeColor
      const notice = document.createElement('div');
      notice.className = 'ag-we-fallback-notice ag-we-fallback-el';
      notice.textContent = `${item.title || '动态壁纸'} — 当前以静态背景展示${reason ? ` (${reason})` : ''}`;
      stage.appendChild(notice);
    };

    mountStep({ hasGpuFrame });
  }

  // ── Stage Transitions & Cleanup ────────────────────────────────────────────

  function clearTransitionTimers() {
    for (const id of transitionTimers) clearTimeout(id);
    transitionTimers.clear();
  }

  function retireOutgoingStages() {
    for (const st of outgoingStages.splice(0)) {
      disposeStageNode(st);
    }
  }

  function computeRenderKey(item, settings) {
    if (!item || settings.enabled === false) return 'empty';
    const isLiveEligible = (item.type === 'scene' || item.type === 'web')
      && settings.sceneLive !== false
      && !(Array.isArray(settings.failedLiveIds) && settings.failedLiveIds.includes(item.id))
      && !sessionFailedLiveIds.has(item.id);
    const liveKey = isLiveEligible
      ? `live:${item.sceneSrc || ''}:${settings.sceneQuality || 'auto'}:${settings.sceneRenderDpr || 1}:${api ? api.getMediaOriginBase() : ''}`
      : 'fallback';
    return `${item.id}|${item.type}|${liveKey}`;
  }

  function mountStageForItem(item, settings, itemChanged) {
    const root = ensureStyleAndRoot();
    if (!root) return;

    stopTranscodePolling();
    stopVideoWatchdog();
    stopSlideshow();
    if (liveController) {
      liveController.destroy();
      liveController = null;
    }
    activeVideo = null;

    const prevStage = activeStage;
    const stage = document.createElement('div');
    stage.className = 'ag-we-stage';
    stage.dataset.wid = item ? String(item.id || '') : '';
    stage.style.backgroundColor = (item && item.type === 'video') ? '#090b12' : ((item && item.schemeColor) || '#090b12');

    // Insert stage below scrim
    if (scrimEl && scrimEl.parentNode === root) {
      root.insertBefore(stage, scrimEl);
    } else {
      root.appendChild(stage);
    }
    activeStage = stage;

    // Transition animation when switching wallpapers
    const transitionName = itemChanged && prevStage
      ? resolveTransitionName(settings.switchTransition || 'fade')
      : 'cut';
    const durationMs = transitionName === 'cut'
      ? 0
      : Math.max(0, Math.min(2000, Number(settings.transitionDurationMs) || 420));

    if (prevStage) {
      if (durationMs > 0) {
        outgoingStages.push(prevStage);
        stage.style.zIndex = '2';
        prevStage.style.zIndex = '1';
        const animMap = { fade: 'agWeEnterFade', zoom: 'agWeEnterZoom', wipe: 'agWeEnterWipe' };
        stage.style.animation = `${animMap[transitionName] || 'agWeEnterFade'} ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1) forwards`;
        const tid = setTimeout(() => {
          transitionTimers.delete(tid);
          if (stage.isConnected) {
            stage.style.animation = '';
            stage.style.zIndex = '';
          }
          const idx = outgoingStages.indexOf(prevStage);
          if (idx >= 0) outgoingStages.splice(idx, 1);
          disposeStageNode(prevStage);
        }, durationMs + 40);
        transitionTimers.add(tid);
      } else {
        disposeStageNode(prevStage);
      }
    }

    if (!item || settings.enabled === false) {
      state.liveStatus = { active: false, loading: false, fallbackMode: '', failReason: '', fps: null, progress: null };
      state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
      stage.remove();
      activeStage = null;
      emitState();
      return;
    }

    // 1. Video Wallpaper
    if (item.type === 'video') {
      state.liveStatus = { active: false, loading: false, fallbackMode: '', failReason: '', fps: null, progress: null };
      const videoUrl = api ? api.resolveUrl(item.mediaUrl || `${API_ROUTES.MEDIA}/${encodeURIComponent(item.token)}`) : (item.mediaUrl || '');
      const posterUrl = item.previewUrl && api ? api.resolveUrl(item.previewUrl) : '';
      const video = createVideoElement(videoUrl, posterUrl);
      activeVideo = video;
      stage.appendChild(video);
      applyRootVisuals();
      applyPlaybackPause();
      startVideoWatchdog(video);
      startTranscodeUpgrade(video, item, settings.fpsCap);
      emitState();
      return;
    }

    // 2. Image / Slideshow Wallpaper
    if (item.type === 'image') {
      state.liveStatus = { active: false, loading: false, fallbackMode: '', failReason: '', fps: null, progress: null };
      state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
      const imgUrl = api
        ? api.resolveUrl(
            (Array.isArray(item.slides) && item.slides.length > 0)
              ? `${API_ROUTES.SLIDE}/${encodeURIComponent(item.token)}/0`
              : (item.mediaUrl || item.previewUrl || `${API_ROUTES.MEDIA}/${encodeURIComponent(item.token)}`),
          )
        : (item.mediaUrl || item.previewUrl || '');
      const img = document.createElement('img');
      img.className = 'ag-we-media ag-we-slide-img';
      img.alt = '';
      img.decoding = 'async';
      img.src = imgUrl;
      stage.appendChild(img);
      applyRootVisuals();
      if (Array.isArray(item.slides) && item.slides.length > 1) {
        startSlideshow(stage, item);
      }
      emitState();
      return;
    }

    // 3. Scene & Web Live Wallpaper (+ Fallback Chain)
    state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
    const poster = buildPosterUnderlay(item);
    stage.appendChild(poster);
    applyRootVisuals();

    const failedPersistently = Array.isArray(settings.failedLiveIds) && settings.failedLiveIds.includes(item.id);
    const failedSession = sessionFailedLiveIds.has(item.id);
    const shouldRunLive = settings.sceneLive !== false && !failedPersistently && !failedSession;

    if (!shouldRunLive) {
      const reason = settings.sceneLive === false ? '' : (failedPersistently || failedSession ? 'live-failed' : '');
      mountFallbackInStage(stage, item, reason);
      return;
    }

    liveController = liveLayerFactory({
      api,
      onDiag,
      onFrameCaptured: (capturedItem) => {
        if (poster.isConnected && api && capturedItem && capturedItem.token) {
          poster.dataset.agWeGpuApplied = '1';
          poster.style.backgroundImage = `url("${api.authUrl(`${API_ROUTES.SCENE_FRAME}/${encodeURIComponent(capturedItem.token)}`, { t: Date.now() })}")`;
        }
        onFrameCaptured(capturedItem);
      },
      onLiveFailed: (failedItem, reason, meta) => {
        if (destroyed) return;
        if (!meta || !meta.persist) {
          sessionFailedLiveIds.add(failedItem.id);
        }
        try { onLiveFailed(failedItem, reason, meta || { persist: true }); } catch { /* ignore */ }
        if (activeStage === stage && currentItem && currentItem.id === failedItem.id) {
          mountFallbackInStage(stage, failedItem, reason);
        }
      },
      onStateChange: (liveState) => {
        state.liveStatus = { ...state.liveStatus, ...liveState };
        applyRootVisuals();
        emitState();
      },
    });

    liveController.mount(stage, item, settings, isLayerPaused());
    if (pendingProps) liveController.pushProperties(pendingProps);
    if (lastAudioBands) liveController.setAudioBands(lastAudioBands, lastAudioRunning);
    if (lastNowPlaying) liveController.setNowPlaying(lastNowPlaying, lastArtworkDataUrl);
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  function render(item, settings = {}, paused = false) {
    if (destroyed) return;
    const prevItem = currentItem;
    const prevSettings = currentSettings;
    currentItem = item || null;
    currentSettings = { ...settings };
    effectivePaused = Boolean(paused);

    // Clear session soft failures if user re-toggles sceneLive on
    if (prevSettings.sceneLive === false && currentSettings.sceneLive === true) {
      sessionFailedLiveIds.clear();
    }

    ensureStyleAndRoot();

    const nextKey = computeRenderKey(currentItem, currentSettings);
    const itemChanged = Boolean(prevItem && currentItem && prevItem.id !== currentItem.id);

    if (nextKey !== currentRenderKey) {
      currentRenderKey = nextKey;
      pendingProps = null;
      mountStageForItem(currentItem, currentSettings, itemChanged);
      return;
    }

    // Same stage: apply hot updates without tearing down media/WebGL
    applyRootVisuals();
    applyPlaybackPause();

    if (activeVideo && currentItem && currentItem.type === 'video') {
      applyVideoProperties(activeVideo);
      if (Number(prevSettings.fpsCap) !== Number(currentSettings.fpsCap)) {
        if (Number(currentSettings.fpsCap) === 0 && activeVideo.dataset.agWeFpsCap) {
          delete activeVideo.dataset.agWeFpsCap;
          stopTranscodePolling();
          const origUrl = api ? api.resolveUrl(currentItem.mediaUrl || `${API_ROUTES.MEDIA}/${encodeURIComponent(currentItem.token)}`) : currentItem.mediaUrl;
          const resumeAt = Number(activeVideo.currentTime) || 0;
          activeVideo.src = origUrl;
          activeVideo.addEventListener('loadedmetadata', () => {
            if (resumeAt > 0 && Number.isFinite(activeVideo.duration) && resumeAt < activeVideo.duration) {
              try { activeVideo.currentTime = resumeAt; } catch { /* ignore */ }
            }
            applyPlaybackPause();
          }, { once: true });
          try { activeVideo.load(); } catch { /* ignore */ }
          state.transcodeStatus = { state: 'idle', progress: 0, error: '' };
          emitState();
        } else {
          startTranscodeUpgrade(activeVideo, currentItem, currentSettings.fpsCap);
        }
      }
    }

    if (liveController) {
      liveController.setFit(currentSettings.objectFit);
      liveController.setVolume(currentSettings.volume, currentSettings.muted);
      liveController.setSceneFps(currentSettings.sceneFps);
      liveController.setAntiAliasing(currentSettings.sceneAntiAliasing);
      liveController.setFilter(currentSettings.wallpaperFilter);
      liveController.setPlaybackMode(currentSettings.playbackMode);
      liveController.setPaused(isLayerPaused());
    }
  }

  function setPaused(paused) {
    if (destroyed) return;
    effectivePaused = Boolean(paused);
    applyPlaybackPause();
  }

  function pushProperties(values) {
    pendingProps = values && typeof values === 'object' ? { ...values } : null;
    if (liveController && pendingProps) {
      liveController.pushProperties(pendingProps);
    }
  }

  function setAudioBands(bands, running) {
    lastAudioBands = bands;
    lastAudioRunning = Boolean(running);
    if (liveController) {
      liveController.setAudioBands(bands, running);
    }
  }

  function setNowPlaying(media, artworkDataUrl) {
    lastNowPlaying = media;
    lastArtworkDataUrl = artworkDataUrl || '';
    if (liveController) {
      liveController.setNowPlaying(media, lastArtworkDataUrl);
    }
  }

  function clearSessionFailures(id) {
    if (id) sessionFailedLiveIds.delete(id);
    else sessionFailedLiveIds.clear();
    currentRenderKey = '';
  }

  function captureLiveFrameNow() {
    return liveController ? liveController.captureNow() : Promise.resolve(false);
  }

  function getState() {
    return {
      liveStatus: { ...state.liveStatus },
      transcodeStatus: { ...state.transcodeStatus },
      browserHoleHidden: state.browserHoleHidden,
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTransitionTimers();
    stopTranscodePolling();
    stopVideoWatchdog();
    stopSlideshow();
    if (browserHoleObserver) {
      try { browserHoleObserver.disconnect(); } catch { /* ignore */ }
      browserHoleObserver = null;
    }
    if (liveController) {
      liveController.destroy();
      liveController = null;
    }
    retireOutgoingStages();
    if (activeStage) {
      disposeStageNode(activeStage);
      activeStage = null;
    }
    activeVideo = null;
    if (rootEl) {
      try { rootEl.remove(); } catch { /* ignore */ }
      rootEl = null;
      scrimEl = null;
    }
    if (styleEl) {
      try { styleEl.remove(); } catch { /* ignore */ }
      styleEl = null;
    }
  }

  return {
    render,
    setPaused,
    pushProperties,
    setAudioBands,
    setNowPlaying,
    clearSessionFailures,
    captureLiveFrameNow,
    getState,
    destroy,
  };
}
