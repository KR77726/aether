/**
 * Antigravity Wallpaper Engine — Browser Client Runtime Bootstrap.
 *
 * Orchestrates:
 * - Sidecar API client + SSE multi-window sync
 * - Wallpaper Layer (video/image/slideshow/WebWallGL scene/sandboxed web)
 * - Smart Occlusion & Power-Saving Auto-Pause controller
 * - Auto-Rotation controller
 * - Gated ~20Hz WASAPI Audio Spectrum & 1Hz SMTC Now Playing loops
 * - iOS Liquid Glass styling, collision-aware titlebar trigger, and control panel
 * - Clean idempotent re-injection & full zero-residue `destroy()` teardown
 */

import { DOM_IDS, GLOBAL_KEY, HTML_ATTRS, STYLE_IDS } from '../shared/contracts.js';
import { BUILTIN_GLASS_PRESETS, DEFAULT_SETTINGS, sanitizeSettings } from '../shared/settings-schema.js';
import { createApiClient } from './api-client.js';
import { createWallpaperLayer } from './wallpaper-layer.js';
import { createOcclusionController } from './occlusion.js';
import { createRotationController } from './rotation.js';
import { applyGlassStyles, removeGlassStyles } from '../ui/glass-styles.js';
import { createCompatGuard } from '../ui/compat-guard.js';
import { createTriggerController } from '../ui/trigger.js';
import { createControlPanel } from '../ui/panel.js';

const AUDIO_ACTIVE_INTERVAL_MS = 50;
const AUDIO_IDLE_BACKOFF_MS = 1000;
const NOW_PLAYING_INTERVAL_MS = 1000;
const HEALTH_REFRESH_INTERVAL_MS = 15000;
const SETTINGS_DEBOUNCE_MS = 80;
const ARTWORK_THUMB_MAX = 512;

function isAudioPropsTab(tabId) {
  return /audio|props|media/i.test(String(tabId || ''));
}

async function blobToDownsampledDataUrl(blob) {
  if (!blob || typeof document === 'undefined' || typeof document.createElement !== 'function') return '';
  if (typeof createImageBitmap === 'function') {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, ARTWORK_THUMB_MAX / Math.max(bitmap.width || 1, bitmap.height || 1));
      const w = Math.max(1, Math.round((bitmap.width || 1) * scale));
      const h = Math.max(1, Math.round((bitmap.height || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(bitmap, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.86);
    } catch {
      return '';
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch { /* ignore */ }
      }
    }
  }
  return '';
}

function emptyInventory(mediaOriginBase = '') {
  return {
    items: [],
    playlists: [],
    stats: {},
    weRoot: '',
    workshopDirs: [],
    mediaOriginBase: mediaOriginBase || '',
    scannedAt: 0,
  };
}

/**
 * Initializes the Antigravity Wallpaper Engine browser runtime.
 *
 * @param {object} bootConfig
 * @param {string} bootConfig.apiBase
 * @param {string} [bootConfig.mediaOriginBase]
 * @param {string} [bootConfig.token]
 * @param {string} [bootConfig.version]
 * @param {string} [bootConfig.codeHash]
 */
export function initWallpaperEngine(bootConfig = {}) {
  const globalObj = typeof window !== 'undefined' ? window : globalThis;
  const version = String(bootConfig.version || '1.0.0');
  const codeHash = String(bootConfig.codeHash || '');
  const apiBase = String(bootConfig.apiBase || '');
  const token = String(bootConfig.token || '');

  // Idempotent guard: reuse same build+session or cleanly tear down stale build
  const existing = globalObj[GLOBAL_KEY];
  if (existing && typeof existing === 'object') {
    if (
      codeHash &&
      existing.codeHash === codeHash &&
      existing.token === token &&
      existing.apiBase === apiBase &&
      typeof existing.syncSettings === 'function'
    ) {
      existing.syncSettings();
      return existing;
    }
    if (typeof existing.destroy === 'function') {
      try { existing.destroy(); } catch { /* ignore */ }
    }
  }

  let destroyed = false;

  const api = createApiClient({
    apiBase: bootConfig.apiBase || '',
    mediaOriginBase: bootConfig.mediaOriginBase || '',
    token: bootConfig.token || '',
  });

  // ── Runtime Store ──────────────────────────────────────────────────────────

  let settings = sanitizeSettings(DEFAULT_SETTINGS);
  let inventory = emptyInventory(bootConfig.mediaOriginBase || '');
  let presets = BUILTIN_GLASS_PRESETS.map((p) => ({ ...p, values: { ...p.values } }));
  let health = null;
  let loading = true;

  let manualPaused = false;
  let occlusionState = { paused: false, reason: '', hidden: false, focused: true, onBattery: false, hostOccluded: false };
  let peekMode = false;
  let panelOpen = false;
  let panelActiveTab = 'library';

  let liveStatus = {
    active: false,
    loading: false,
    fallbackMode: '',
    failReason: '',
    fps: null,
    progress: null,
  };
  let transcodeStatus = {
    state: 'idle',
    progress: 0,
    error: '',
  };
  let audioSpectrum = {
    running: false,
    status: 'off',
    hint: '',
    bands: new Array(64).fill(0),
  };
  let nowPlaying = {
    status: 'idle',
    hint: '',
    media: null,
    artworkUrl: '',
  };
  let rotationState = {
    active: false,
    paused: false,
    poolSize: 0,
    nextInSec: null,
  };

  // Debounced settings persistence queue
  let pendingSettingsPatch = null;
  let persistTimer = 0;

  // Background polling handles
  let sseSub = null;
  let audioTimer = 0;
  let audioInFlight = false;
  let audioHostRunning = null;
  let npTimer = 0;
  let npInFlight = false;
  let lastNpTrackKey = '';
  let lastNpArtDataUrl = '';
  let lastNpArtBust = 0;
  let lastLoadedPropsItemId = '';
  let healthTimer = 0;

  // Sub-controllers (assigned below)
  let wallpaperLayer = null;
  let occlusion = null;
  let rotation = null;
  let trigger = null;
  let panel = null;
  let compatGuard = null;
  let compatReport = null;

  function logDiag(tag, msg, level = 'info') {
    if (destroyed) return;
    api.postDiag(tag, msg, level).catch(() => {});
  }

  function getCurrentItem() {
    if (!settings.wallpaperId || !Array.isArray(inventory.items)) return null;
    return inventory.items.find((x) => x && x.id === settings.wallpaperId) || null;
  }

  function isCurrentItemLive() {
    const item = getCurrentItem();
    return Boolean(item && (item.type === 'scene' || item.type === 'web') && settings.sceneLive !== false);
  }

  function computeEffectivePause() {
    if (settings.enabled === false) return { paused: true, reason: 'disabled' };
    if (manualPaused) return { paused: true, reason: 'manual' };
    if (occlusionState && occlusionState.paused) {
      return { paused: true, reason: occlusionState.reason || 'occluded' };
    }
    return { paused: false, reason: '' };
  }

  function getState() {
    const { paused, reason } = computeEffectivePause();
    const currentItem = getCurrentItem();
    return {
      settings: { ...settings },
      inventory,
      currentItem,
      presets,
      health,
      loading,
      paused,
      manualPaused,
      pauseReason: reason,
      peek: peekMode,
      peekMode,
      liveState: { ...liveStatus },
      liveStatus: { ...liveStatus },
      transcode: { ...transcodeStatus },
      transcodeStatus: { ...transcodeStatus },
      audioSpectrum: { ...audioSpectrum },
      nowPlaying: { ...nowPlaying },
      rotation: { ...rotationState },
      compat: compatReport ? { ...compatReport } : (compatGuard ? compatGuard.getReport() : null),
      panelOpen,
      activeTab: panelActiveTab,
      version,
      codeHash,
    };
  }

  // ── Full UI & Layer Reconciliation ─────────────────────────────────────────

  function syncAll() {
    if (destroyed) return;
    const state = getState();

    // 1. iOS Liquid Glass & host coexistence attributes/CSS
    try {
      applyGlassStyles(state.settings, state);
    } catch { /* ignore */ }

    // 2. Wallpaper Layer
    if (wallpaperLayer) {
      wallpaperLayer.render(state.currentItem, state.settings, state.paused);
    }

    // 3. Auto-Rotation pause/schedule sync
    if (rotation) {
      rotation.pauseRotation(state.paused);
      rotation.sync();
    }

    // 4. Trigger & Panel UI sync
    if (trigger && typeof trigger.update === 'function') {
      try { trigger.update(state); } catch { /* ignore */ }
    }
    if (panel && typeof panel.sync === 'function') {
      try { panel.sync(state); } catch { /* ignore */ }
    }

    // 5. Stored wallpaper properties sync when switching to a scene/web item
    const item = state.currentItem;
    if (item && (item.type === 'scene' || item.type === 'web') && item.hasProperties && item.id !== lastLoadedPropsItemId) {
      lastLoadedPropsItemId = item.id;
      loadAndPushProps(item.id);
    } else if (!item) {
      lastLoadedPropsItemId = '';
    }

    // 6. Audio Spectrum & Now Playing polling gates
    syncAudioLoop();
    syncNowPlayingLoop();
  }

  async function loadAndPushProps(itemId) {
    if (destroyed || !itemId) return;
    const res = await api.getProps(itemId);
    if (destroyed || !res || !res.ok || !res.values) return;
    const cur = getCurrentItem();
    if (cur && cur.id === itemId && wallpaperLayer) {
      wallpaperLayer.pushProperties(res.values);
    }
  }

  // ── Gated Audio Spectrum Loop (~20Hz) ──────────────────────────────────────

  function shouldPollAudio() {
    if (destroyed) return false;
    const { paused } = computeEffectivePause();
    if (settings.enabled === false || paused) return false;
    if (settings.playbackMode !== 'interactive' || settings.audioSpectrumEnabled !== true) return false;
    return isCurrentItemLive() || (panelOpen && isAudioPropsTab(panelActiveTab));
  }

  function stopAudioLoop() {
    if (audioTimer) {
      clearTimeout(audioTimer);
      audioTimer = 0;
    }
    audioHostRunning = null;
    if (audioSpectrum.running) {
      audioSpectrum = { ...audioSpectrum, running: false, status: 'off', bands: new Array(64).fill(0) };
    }
    if (wallpaperLayer) wallpaperLayer.setAudioBands(null, false);
  }

  function syncAudioLoop() {
    if (!shouldPollAudio()) {
      stopAudioLoop();
      return;
    }
    if (audioTimer) return;
    const tick = async () => {
      audioTimer = 0;
      if (!shouldPollAudio()) {
        stopAudioLoop();
        return;
      }
      if (!audioInFlight) {
        audioInFlight = true;
        try {
          const res = await api.getAudioSpectrum({ timeoutMs: 1800 });
          if (destroyed) return;
          if (res && res.ok) {
            const running = res.running === true;
            const bands = Array.isArray(res.bands) && res.bands.length ? res.bands : new Array(64).fill(0);
            audioHostRunning = running;
            audioSpectrum = {
              running,
              status: String(res.status || (running ? 'running' : 'idle')),
              hint: String(res.hint || ''),
              bands,
            };
            if (wallpaperLayer) wallpaperLayer.setAudioBands(bands, running);
            if (panel && panelOpen && isAudioPropsTab(panelActiveTab)) {
              try { panel.sync(getState()); } catch { /* ignore */ }
            }
          }
        } catch { /* ignore transient error */ } finally {
          audioInFlight = false;
        }
      }
      if (shouldPollAudio()) {
        const delay = audioHostRunning === false ? AUDIO_IDLE_BACKOFF_MS : AUDIO_ACTIVE_INTERVAL_MS;
        audioTimer = setTimeout(tick, delay);
      } else {
        stopAudioLoop();
      }
    };
    audioTimer = setTimeout(tick, AUDIO_ACTIVE_INTERVAL_MS);
  }

  // ── Gated Now Playing Loop (1Hz) ───────────────────────────────────────────

  function shouldPollNowPlaying() {
    if (destroyed) return false;
    const { paused } = computeEffectivePause();
    if (settings.enabled === false || paused) return false;
    if (settings.nowPlayingEnabled === false) return false;
    return isCurrentItemLive() || (panelOpen && isAudioPropsTab(panelActiveTab));
  }

  function stopNowPlayingLoop() {
    if (npTimer) {
      clearTimeout(npTimer);
      npTimer = 0;
    }
  }

  async function pollNowPlayingOnce() {
    if (destroyed || npInFlight) return;
    npInFlight = true;
    try {
      const res = await api.getNowPlaying();
      if (destroyed || !res || !res.ok) return;
      const media = res.media && typeof res.media === 'object' ? res.media : null;
      const trackKey = media ? `${media.title || ''}\u0000${media.artist || ''}\u0000${media.album || ''}` : '';

      let trackChanged = false;
      if (trackKey !== lastNpTrackKey) {
        trackChanged = true;
        lastNpTrackKey = trackKey;
        lastNpArtDataUrl = '';
        lastNpArtBust = Date.now();
      }

      const artworkUrl = media ? api.getNowPlayingArtworkUrl(lastNpArtBust) : '';
      nowPlaying = {
        status: String(res.status || (media ? 'active' : 'idle')),
        hint: String(res.hint || ''),
        media,
        artworkUrl,
      };

      if (wallpaperLayer) {
        wallpaperLayer.setNowPlaying(media, lastNpArtDataUrl);
      }

      if (media && (trackChanged || !lastNpArtDataUrl)) {
        const blob = await api.fetchNowPlayingArtworkBlob(lastNpArtBust);
        if (!destroyed && blob && lastNpTrackKey === trackKey) {
          const dataUrl = await blobToDownsampledDataUrl(blob);
          if (!destroyed && dataUrl && lastNpTrackKey === trackKey) {
            lastNpArtDataUrl = dataUrl;
            if (wallpaperLayer) wallpaperLayer.setNowPlaying(media, lastNpArtDataUrl);
          }
        }
      }

      if (panel && panelOpen && isAudioPropsTab(panelActiveTab)) {
        try { panel.sync(getState()); } catch { /* ignore */ }
      }
    } catch { /* ignore */ } finally {
      npInFlight = false;
    }
  }

  function syncNowPlayingLoop() {
    if (!shouldPollNowPlaying()) {
      stopNowPlayingLoop();
      return;
    }
    if (npTimer) return;
    const tick = async () => {
      npTimer = 0;
      if (!shouldPollNowPlaying()) return;
      await pollNowPlayingOnce();
      if (shouldPollNowPlaying()) {
        npTimer = setTimeout(tick, NOW_PLAYING_INTERVAL_MS);
      }
    };
    tick();
  }

  // ── Settings Persistence (Optimistic + Coalesced) ──────────────────────────

  function flushSettingsPatch() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }
    const patch = pendingSettingsPatch;
    pendingSettingsPatch = null;
    if (!patch || destroyed) return Promise.resolve({ ok: true, settings });

    return api.updateSettings(patch).then((res) => {
      if (!destroyed && res && res.ok && res.settings) {
        // Merge host-validated settings while preserving any newer local queued edits
        settings = sanitizeSettings(
          pendingSettingsPatch ? { ...res.settings, ...pendingSettingsPatch } : res.settings,
        );
        syncAll();
      }
      return res;
    });
  }

  function updateSettings(patch, opts = {}) {
    if (destroyed || !patch || typeof patch !== 'object') return Promise.resolve({ ok: false });
    settings = sanitizeSettings({ ...settings, ...patch }, settings);
    pendingSettingsPatch = { ...(pendingSettingsPatch || {}), ...patch };

    if (occlusion) occlusion.refresh();
    syncAll();

    if (opts.immediate) {
      return flushSettingsPatch();
    }

    if (persistTimer) clearTimeout(persistTimer);
    return new Promise((resolve) => {
      persistTimer = setTimeout(() => {
        flushSettingsPatch().then(resolve);
      }, SETTINGS_DEBOUNCE_MS);
    });
  }

  async function resetSettings(scope = 'all') {
    if (destroyed) return { ok: false };
    pendingSettingsPatch = null;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; }
    const res = await api.resetSettings(scope);
    if (!destroyed && res && res.ok && res.settings) {
      settings = sanitizeSettings(res.settings);
      if (scope === 'failedLive' || scope === 'all') {
        if (wallpaperLayer) wallpaperLayer.clearSessionFailures();
      }
      if (occlusion) occlusion.refresh();
      syncAll();
    }
    return res;
  }

  // ── High-Level Actions (Exposed via ctx to Control Panel & Trigger) ────────

  function selectWallpaper(idOrItem) {
    const id = typeof idOrItem === 'string' ? idOrItem : (idOrItem && idOrItem.id ? String(idOrItem.id) : '');
    if (wallpaperLayer && id) {
      // Explicit re-selection clears session soft failure so user can retry seamlessly
      wallpaperLayer.clearSessionFailures(id);
    }
    if (rotation) rotation.resetCountdown();
    return updateSettings({ wallpaperId: id, enabled: true }, { immediate: true });
  }

  function toggleFavorite(id) {
    const targetId = String(id || settings.wallpaperId || '');
    if (!targetId) return Promise.resolve({ ok: false });
    const favs = new Set(Array.isArray(settings.favorites) ? settings.favorites : []);
    if (favs.has(targetId)) favs.delete(targetId);
    else favs.add(targetId);
    return updateSettings({ favorites: [...favs] }, { immediate: true });
  }

  function nextWallpaper() {
    return rotation ? rotation.next() : null;
  }

  function prevWallpaper() {
    return rotation ? rotation.prev() : null;
  }

  function togglePeek(force) {
    const next = typeof force === 'boolean' ? force : !peekMode;
    if (peekMode === next) return peekMode;
    peekMode = next;
    syncAll();
    return peekMode;
  }

  function toggleManualPause(force) {
    const next = typeof force === 'boolean' ? force : !manualPaused;
    if (manualPaused === next) return manualPaused;
    manualPaused = next;
    syncAll();
    return manualPaused;
  }

  async function refreshInventory() {
    const res = await api.getInventory();
    if (destroyed || !res || !res.ok) return res;
    inventory = {
      items: Array.isArray(res.items) ? res.items : [],
      playlists: Array.isArray(res.playlists) ? res.playlists : [],
      stats: res.stats || {},
      weRoot: res.weRoot || '',
      workshopDirs: Array.isArray(res.workshopDirs) ? res.workshopDirs : [],
      mediaOriginBase: res.mediaOriginBase || api.getMediaOriginBase(),
      scannedAt: res.scannedAt || Date.now(),
    };
    if (inventory.mediaOriginBase) api.setMediaOriginBase(inventory.mediaOriginBase);
    syncAll();
    return res;
  }

  async function refreshPresets() {
    const res = await api.getPresets();
    if (destroyed || !res || !res.ok) return res;
    presets = Array.isArray(res.presets) && res.presets.length
      ? res.presets
      : BUILTIN_GLASS_PRESETS.map((p) => ({ ...p, values: { ...p.values } }));
    syncAll();
    return res;
  }

  async function refreshHealth() {
    const res = await api.getHealth();
    if (destroyed || !res || !res.ok) return res;
    health = res;
    if (res.mediaOriginBase) api.setMediaOriginBase(res.mediaOriginBase);
    if (panel && panelOpen) {
      try { panel.sync(getState()); } catch { /* ignore */ }
    }
    return res;
  }

  async function uploadFile(file, title, onProgress) {
    const res = await api.uploadFile(file, title, onProgress);
    if (!destroyed && res && res.ok) {
      await refreshInventory();
      if (res.item && res.item.id) {
        await selectWallpaper(res.item.id);
      }
    }
    return res;
  }

  async function deleteUpload(id) {
    const res = await api.deleteUpload(id);
    if (!destroyed && res && res.ok) {
      if (settings.wallpaperId === id) {
        await updateSettings({ wallpaperId: '' }, { immediate: true });
      }
      await refreshInventory();
    }
    return res;
  }

  async function rescanLibrary() {
    const res = await api.rescanInventory();
    if (!destroyed) {
      await Promise.allSettled([refreshInventory(), refreshHealth()]);
    }
    return res;
  }

  async function retryFailedLive(id) {
    if (destroyed) return { ok: false };
    if (wallpaperLayer) wallpaperLayer.clearSessionFailures(id);
    if (id) {
      const nextFailed = (settings.failedLiveIds || []).filter((x) => x !== id);
      return updateSettings({ failedLiveIds: nextFailed, sceneLive: true }, { immediate: true });
    }
    return resetSettings('failedLive');
  }

  async function savePreset(preset) {
    const res = await api.savePreset(preset);
    if (!destroyed && res && res.ok) {
      await refreshPresets();
    }
    return res;
  }

  async function deletePreset(id) {
    const res = await api.deletePreset(id);
    if (!destroyed && res && res.ok) {
      await refreshPresets();
    }
    return res;
  }

  function applyPreset(presetOrId) {
    const preset = typeof presetOrId === 'string'
      ? presets.find((p) => p && p.id === presetOrId)
      : presetOrId;
    if (!preset || !preset.values) return Promise.resolve({ ok: false });
    return updateSettings({
      ...preset.values,
      glassPresetId: preset.id || settings.glassPresetId,
    }, { immediate: true });
  }

  async function updateWallpaperProps(id, values) {
    const targetId = String(id || settings.wallpaperId || '');
    if (!targetId) return { ok: false };
    const cur = getCurrentItem();
    if (cur && cur.id === targetId && wallpaperLayer) {
      wallpaperLayer.pushProperties(values);
    }
    return api.setProps(targetId, values);
  }

  async function resetWallpaperProps(id) {
    const targetId = String(id || settings.wallpaperId || '');
    if (!targetId) return { ok: false };
    const res = await api.resetProps(targetId);
    if (!destroyed && res && res.ok && res.values) {
      const cur = getCurrentItem();
      if (cur && cur.id === targetId && wallpaperLayer) {
        wallpaperLayer.pushProperties(res.values);
      }
    }
    return res;
  }

  async function controlMedia(action) {
    const res = await api.controlMedia(action);
    if (!destroyed) {
      setTimeout(() => pollNowPlayingOnce(), 250);
    }
    return res;
  }

  async function clearSceneFrame(token) {
    const tok = String(token || '');
    if (tok) {
      return api.deleteSceneFrame(tok);
    }
    const cur = getCurrentItem();
    if (cur && (cur.type === 'scene' || cur.type === 'web') && cur.token) {
      return api.deleteSceneFrame(cur.token);
    }
    const sceneTokens = (inventory.items || [])
      .filter((i) => i && (i.type === 'scene' || i.type === 'web') && i.token)
      .slice(0, 30)
      .map((i) => i.token);
    if (!sceneTokens.length) return { ok: true, cleared: 0 };
    await Promise.allSettled(sceneTokens.map((t) => api.deleteSceneFrame(t)));
    return { ok: true, cleared: sceneTokens.length };
  }

  function handlePanelStateChange(info = {}) {
    if (typeof info.open === 'boolean') panelOpen = info.open;
    if (typeof info.activeTab === 'string' && info.activeTab) panelActiveTab = info.activeTab;
    if (panelOpen && panelActiveTab === 'system') refreshHealth();
    if (trigger && typeof trigger.update === 'function') {
      try { trigger.update(getState()); } catch { /* ignore */ }
    }
    syncAudioLoop();
    syncNowPlayingLoop();
  }

  function handleTabChange(tabId) {
    if (typeof tabId === 'string' && tabId) {
      panelActiveTab = tabId;
      if (panelOpen && tabId === 'system') refreshHealth();
      syncAudioLoop();
      syncNowPlayingLoop();
    }
  }

  // ── Mount Subsystems ───────────────────────────────────────────────────────

  wallpaperLayer = createWallpaperLayer({
    api,
    onDiag: logDiag,
    onStateChange: (layerState) => {
      if (destroyed) return;
      liveStatus = layerState.liveStatus || liveStatus;
      transcodeStatus = layerState.transcodeStatus || transcodeStatus;
      if (panel && panelOpen) {
        try { panel.sync(getState()); } catch { /* ignore */ }
      }
      if (trigger && typeof trigger.update === 'function') {
        try { trigger.update(getState()); } catch { /* ignore */ }
      }
    },
    onLiveFailed: (failedItem, reason, meta) => {
      if (destroyed || !failedItem || !failedItem.id) return;
      if (meta && meta.persist) {
        const curFailed = Array.isArray(settings.failedLiveIds) ? settings.failedLiveIds : [];
        if (!curFailed.includes(failedItem.id)) {
          updateSettings({ failedLiveIds: [...curFailed, failedItem.id] }, { immediate: true });
        }
      }
    },
    onFrameCaptured: () => {
      if (panel && panelOpen) {
        try { panel.sync(getState()); } catch { /* ignore */ }
      }
    },
  });

  occlusion = createOcclusionController({
    api,
    getSettings: () => settings,
    onChange: (nextOcc) => {
      occlusionState = nextOcc;
      syncAll();
    },
  });

  rotation = createRotationController({
    getSettings: () => settings,
    getInventory: () => inventory,
    onSelectWallpaper: (item) => {
      if (item && item.id) {
        updateSettings({ wallpaperId: item.id, enabled: true }, { immediate: true });
      }
    },
    onStateChange: (nextRot) => {
      rotationState = nextRot;
      if (panel && panelOpen) {
        try { panel.sync(getState()); } catch { /* ignore */ }
      }
    },
  });

  const panelCtx = {
    getState,
    api,
    updateSettings,
    resetSettings,
    selectWallpaper,
    toggleFavorite,
    nextWallpaper,
    prevWallpaper,
    togglePeek,
    toggleManualPause,
    uploadFile,
    deleteUpload,
    rescanLibrary,
    retryFailedLive,
    savePreset,
    deletePreset,
    applyPreset,
    updateWallpaperProps,
    resetWallpaperProps,
    controlMedia,
    clearSceneFrame,
    captureSceneFrame: () => (wallpaperLayer ? wallpaperLayer.captureLiveFrameNow() : Promise.resolve(false)),
    runCompatCheck: () => (compatGuard ? compatGuard.runCheck({ heal: true }) : null),
    onTabChange: handleTabChange,
    onPanelStateChange: handlePanelStateChange,
  };

  panel = createControlPanel(panelCtx);

  function openPanel() {
    if (destroyed || !panel) return;
    panel.open();
    panelOpen = true;
    if (typeof panel.getActiveTab === 'function') {
      panelActiveTab = panel.getActiveTab() || panelActiveTab;
    }
    refreshHealth();
    syncAll();
  }

  function closePanel() {
    if (destroyed || !panel) return;
    panel.close();
    panelOpen = false;
    syncAll();
  }

  function togglePanel() {
    if (destroyed || !panel) return;
    if (panel.isOpen()) closePanel();
    else openPanel();
  }

  trigger = createTriggerController({
    onTogglePanel: togglePanel,
    onTogglePeek: () => togglePeek(),
    getState,
  });

  try { trigger.mount(); } catch { /* ignore */ }
  compatGuard = createCompatGuard({
    getEnabled: () => settings.enabled !== false,
    onReport: (rep) => {
      compatReport = rep;
      if (panel && panelOpen && panelActiveTab === 'system') {
        try { panel.sync(getState()); } catch { /* ignore */ }
      }
    },
  });
  compatGuard.start();
  occlusion.start();

  // SSE multi-window synchronization
  sseSub = api.subscribeEvents((ev) => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    if (ev.type === 'settings' && ev.settings) {
      settings = sanitizeSettings(
        pendingSettingsPatch ? { ...ev.settings, ...pendingSettingsPatch } : ev.settings,
      );
      if (occlusion) occlusion.refresh();
      syncAll();
    } else if (ev.type === 'inventory') {
      refreshInventory();
    } else if (ev.type === 'presets') {
      refreshPresets();
    } else if (ev.type === 'props' && ev.id) {
      const cur = getCurrentItem();
      if (cur && cur.id === ev.id && ev.values && wallpaperLayer) {
        wallpaperLayer.pushProperties(ev.values);
      }
    }
  });

  // Periodic lightweight health refresh when panel is open
  healthTimer = setInterval(() => {
    if (!destroyed && panelOpen) refreshHealth();
  }, HEALTH_REFRESH_INTERVAL_MS);

  async function syncSettingsFromHost() {
    if (destroyed) return getState();
    const res = await api.getSettings();
    if (!destroyed && res && res.ok && res.settings) {
      settings = sanitizeSettings(res.settings);
      if (occlusion) occlusion.refresh();
      syncAll();
    }
    return getState();
  }

  let deferredHydrateTimer = 0;

  // Two-phase non-blocking hydration:
  // Phase 1: settings (immediate glass CSS) + inventory (immediate wallpaper paint)
  // Phase 2: presets & health loaded asynchronously after paint (or on panel open)
  const settingsReq = api.getSettings().then((res) => {
    if (destroyed) return;
    if (res && res.ok && res.settings) {
      settings = sanitizeSettings(res.settings);
      try { applyGlassStyles(settings, getState()); } catch { /* ignore */ }
    }
  }).catch(() => {});

  const inventoryReq = api.getInventory().then((d) => {
    if (destroyed) return;
    if (d && d.ok) {
      inventory = {
        items: Array.isArray(d.items) ? d.items : [],
        playlists: Array.isArray(d.playlists) ? d.playlists : [],
        stats: d.stats || {},
        weRoot: d.weRoot || '',
        workshopDirs: Array.isArray(d.workshopDirs) ? d.workshopDirs : [],
        mediaOriginBase: d.mediaOriginBase || api.getMediaOriginBase(),
        scannedAt: d.scannedAt || Date.now(),
      };
      if (inventory.mediaOriginBase) api.setMediaOriginBase(inventory.mediaOriginBase);
    }
  }).catch(() => {});

  Promise.allSettled([settingsReq, inventoryReq]).then(() => {
    if (destroyed) return;
    loading = false;
    if (occlusion) occlusion.refresh();
    syncAll();
    logDiag('client-boot', `Aether v${version} (${codeHash.slice(0, 8) || 'dev'}) ready, items=${inventory.items.length}`, 'info');

    // Phase 2: fetch presets & health after initial wallpaper render settles
    deferredHydrateTimer = setTimeout(() => {
      deferredHydrateTimer = 0;
      if (destroyed) return;
      Promise.allSettled([api.getPresets(), api.getHealth()]).then(([pRes, hRes]) => {
        if (destroyed) return;
        if (pRes.status === 'fulfilled' && pRes.value && pRes.value.ok && Array.isArray(pRes.value.presets)) {
          presets = pRes.value.presets;
        }
        if (hRes.status === 'fulfilled' && hRes.value && hRes.value.ok) {
          health = hRes.value;
          if (health.mediaOriginBase) api.setMediaOriginBase(health.mediaOriginBase);
        }
        if (panel && panelOpen) {
          try { panel.sync(getState()); } catch { /* ignore */ }
        }
      });
    }, 350);
  });

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    if (deferredHydrateTimer) { clearTimeout(deferredHydrateTimer); deferredHydrateTimer = 0; }
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; }
    if (healthTimer) { clearInterval(healthTimer); healthTimer = 0; }
    stopAudioLoop();
    stopNowPlayingLoop();

    if (sseSub) { try { sseSub.close(); } catch { /* ignore */ } sseSub = null; }
    if (compatGuard) { try { compatGuard.destroy(); } catch { /* ignore */ } compatGuard = null; }
    if (panel) { try { panel.destroy(); } catch { /* ignore */ } panel = null; }
    if (trigger) { try { trigger.destroy(); } catch { /* ignore */ } trigger = null; }
    if (rotation) { try { rotation.destroy(); } catch { /* ignore */ } rotation = null; }
    if (occlusion) { try { occlusion.destroy(); } catch { /* ignore */ } occlusion = null; }
    if (wallpaperLayer) { try { wallpaperLayer.destroy(); } catch { /* ignore */ } wallpaperLayer = null; }

    try { removeGlassStyles(); } catch { /* ignore */ }

    // Belt-and-suspenders DOM & attribute cleanup (zero residue guarantee)
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      if (root && typeof root.removeAttribute === 'function') {
        for (const attr of Object.values(HTML_ATTRS)) {
          try { root.removeAttribute(attr); } catch { /* ignore */ }
        }
      }
      for (const id of [...Object.values(DOM_IDS), ...Object.values(STYLE_IDS)]) {
        try {
          const el = document.getElementById(id);
          if (el) el.remove();
        } catch { /* ignore */ }
      }
    }

    if (globalObj[GLOBAL_KEY] === handle) {
      try { delete globalObj[GLOBAL_KEY]; } catch { globalObj[GLOBAL_KEY] = undefined; }
    }
  }

  const handle = {
    version,
    codeHash,
    apiBase,
    token,
    openPanel,
    closePanel,
    togglePanel,
    getDebugState: getState,
    syncSettings: syncSettingsFromHost,
    destroy,
  };

  globalObj[GLOBAL_KEY] = handle;
  return handle;
}
