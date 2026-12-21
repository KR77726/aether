/**
 * Single Source of Truth for Antigravity Wallpaper Engine settings.
 * Browser-safe (zero Node imports/require/side effects) so scripts/build-client.mjs
 * can inline it directly into the browser bundle while the host sidecar imports it natively.
 */

export const SETTINGS_VERSION = 1;

export const PLAYBACK_MODES = ['background', 'interactive'];
export const OBJECT_FITS = ['cover', 'contain', 'center', 'fill'];
export const FPS_CAPS = [0, 60, 30];
export const SCENE_FPS_VALUES = [15, 30, 60];
export const SCENE_QUALITY_VALUES = ['auto', 'native'];
export const SCENE_DPR_VALUES = [0.75, 1, 1.5, 2];
export const SCENE_AA_VALUES = ['off', 'fxaa', 'msaa2', 'msaa4'];
export const FILTER_VALUES = [
  'none', 'blur', 'grayscale', 'sepia', 'vivid',
  'warm', 'cool', 'invert', 'brighten', 'darken', 'contrast',
];
export const TRANSITION_VALUES = ['cut', 'fade', 'zoom', 'wipe', 'random'];
export const TYPE_TIERS = ['video', 'scene', 'web', 'image', 'upload'];
export const RATING_TIERS = ['everyone', 'pg13', 'mature', 'unrated'];
export const ROTATION_ORDERS = ['sequential', 'random'];
export const ROTATION_SOURCES = ['all', 'favorites', 'group', 'playlist'];
export const SIDEBAR_GLASS_MODES = ['glass', 'transparent', 'native'];

export const BUILTIN_GLASS_PRESETS = Object.freeze([
  {
    id: 'liquid-obsidian',
    name: '液态黑曜 (默认)',
    builtin: true,
    values: {
      glassEnabled: true,
      glassBlur: 18,
      glassOpacity: 0.56,
      glassSaturation: 1.45,
      glassBorderOpacity: 0.16,
      glassSpecular: 0.24,
      glassScrim: 0.34,
      glassTintDark: '#101522',
      glassTintLight: '#f4f7fc',
      readabilityFloor: 0.42,
      sidebarGlassMode: 'glass',
      composerGlassOpacity: 0.66,
      cardGlassOpacity: 0.52,
    },
  },
  {
    id: 'crystal-clear',
    name: '清透冰晶',
    builtin: true,
    values: {
      glassEnabled: true,
      glassBlur: 10,
      glassOpacity: 0.32,
      glassSaturation: 1.6,
      glassBorderOpacity: 0.22,
      glassSpecular: 0.34,
      glassScrim: 0.18,
      glassTintDark: '#0c1220',
      glassTintLight: '#ffffff',
      readabilityFloor: 0.28,
      sidebarGlassMode: 'transparent',
      composerGlassOpacity: 0.48,
      cardGlassOpacity: 0.36,
    },
  },
  {
    id: 'frosted-studio',
    name: '磨砂工作室',
    builtin: true,
    values: {
      glassEnabled: true,
      glassBlur: 28,
      glassOpacity: 0.72,
      glassSaturation: 1.25,
      glassBorderOpacity: 0.14,
      glassSpecular: 0.18,
      glassScrim: 0.46,
      glassTintDark: '#141720',
      glassTintLight: '#eef2f8',
      readabilityFloor: 0.58,
      sidebarGlassMode: 'glass',
      composerGlassOpacity: 0.80,
      cardGlassOpacity: 0.68,
    },
  },
  {
    id: 'vivid-prism',
    name: '流光棱镜',
    builtin: true,
    values: {
      glassEnabled: true,
      glassBlur: 20,
      glassOpacity: 0.44,
      glassSaturation: 1.85,
      glassBorderOpacity: 0.28,
      glassSpecular: 0.42,
      glassScrim: 0.22,
      glassTintDark: '#12182b',
      glassTintLight: '#f8faff',
      readabilityFloor: 0.36,
      sidebarGlassMode: 'glass',
      composerGlassOpacity: 0.58,
      cardGlassOpacity: 0.44,
    },
  },
  {
    id: 'night-focus',
    name: '深空专注',
    builtin: true,
    values: {
      glassEnabled: true,
      glassBlur: 24,
      glassOpacity: 0.80,
      glassSaturation: 1.15,
      glassBorderOpacity: 0.10,
      glassSpecular: 0.12,
      glassScrim: 0.60,
      glassTintDark: '#090b10',
      glassTintLight: '#e8ecf4',
      readabilityFloor: 0.68,
      sidebarGlassMode: 'glass',
      composerGlassOpacity: 0.86,
      cardGlassOpacity: 0.76,
    },
  },
  {
    id: 'native-off',
    name: '关闭玻璃 (原生面板)',
    builtin: true,
    values: {
      glassEnabled: false,
      glassBlur: 0,
      glassOpacity: 0.86,
      glassSaturation: 1.0,
      glassBorderOpacity: 0.08,
      glassSpecular: 0,
      glassScrim: 0.25,
      glassTintDark: '#141926',
      glassTintLight: '#ffffff',
      readabilityFloor: 0.75,
      sidebarGlassMode: 'native',
      composerGlassOpacity: 0.92,
      cardGlassOpacity: 0.88,
    },
  },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,

  // Master & Selection
  enabled: true,
  wallpaperId: '',
  favorites: [],
  failedLiveIds: [],

  // Display & Media
  objectFit: 'cover',
  wallpaperOpacity: 1.0,
  wallpaperFilter: 'none',
  volume: 0,
  muted: true,
  playbackRate: 1.0,
  fpsCap: 0,
  switchTransition: 'fade',
  transitionDurationMs: 420,

  // WebWallGL Scene & Web Live Renderer
  sceneLive: true,
  sceneFps: 30,
  sceneQuality: 'auto',
  sceneRenderDpr: 1,
  sceneAntiAliasing: 'off',
  playbackMode: 'background',
  audioSpectrumEnabled: false,
  nowPlayingEnabled: true,

  // Power Saving & Occlusion
  pauseOnHidden: true,
  pauseOnBlur: false,
  pauseOnBattery: true,
  pauseOnOccluded: true,

  // Auto-Rotation
  rotationEnabled: false,
  rotationIntervalSec: 300,
  rotationOrder: 'random',
  rotationSource: 'all',
  rotationGroupId: '',
  rotationPlaylistName: '',
  rotationGroups: [],

  // iOS Liquid Glass UI
  glassPresetId: 'liquid-obsidian',
  glassEnabled: true,
  glassBlur: 18,
  glassOpacity: 0.56,
  glassSaturation: 1.45,
  glassBorderOpacity: 0.16,
  glassSpecular: 0.24,
  glassScrim: 0.34,
  glassTintDark: '#101522',
  glassTintLight: '#f4f7fc',
  readabilityFloor: 0.42,
  sidebarGlassMode: 'glass',
  composerGlassOpacity: 0.66,
  cardGlassOpacity: 0.52,
  panelAccentColor: '',

  // Library Filters (persisted)
  filterTypes: ['video', 'scene', 'web', 'image', 'upload'],
  filterRatings: ['everyone', 'pg13', 'mature', 'unrated'],
  steamCustomDirs: [],
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickEnum(val, list, fallback) {
  return list.includes(val) ? val : fallback;
}

function pickStringArray(val, maxItems = 500, maxLen = 200) {
  if (!Array.isArray(val)) return [];
  const out = [];
  const seen = new Set();
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const s = item.trim().slice(0, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeRotationGroups(val) {
  if (!Array.isArray(val)) return [];
  const out = [];
  const seen = new Set();
  for (const g of val) {
    if (!g || typeof g !== 'object') continue;
    const id = typeof g.id === 'string' ? g.id.trim().slice(0, 64) : '';
    const name = typeof g.name === 'string' ? g.name.trim().slice(0, 64) : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      items: pickStringArray(g.items, 1000, 160),
    });
    if (out.length >= 64) break;
  }
  return out;
}

function sanitizeColor(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const s = val.trim();
  return HEX_COLOR_RE.test(s) ? s.toLowerCase() : fallback;
}

export function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
  const d = { ...DEFAULT_SETTINGS, ...(base && typeof base === 'object' ? base : {}) };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...d,
      favorites: [...(d.favorites || [])],
      failedLiveIds: [...(d.failedLiveIds || [])],
      rotationGroups: sanitizeRotationGroups(d.rotationGroups),
      filterTypes: [...(d.filterTypes || TYPE_TIERS)],
      filterRatings: [...(d.filterRatings || RATING_TIERS)],
      steamCustomDirs: [...(d.steamCustomDirs || [])],
    };
  }
  const src = { ...d, ...raw };
  const filterTypes = Array.isArray(src.filterTypes)
    ? src.filterTypes.filter((t) => TYPE_TIERS.includes(t))
    : [...TYPE_TIERS];
  const filterRatings = Array.isArray(src.filterRatings)
    ? src.filterRatings.filter((r) => RATING_TIERS.includes(r))
    : [...RATING_TIERS];

  return {
    version: SETTINGS_VERSION,
    enabled: src.enabled !== false,
    wallpaperId: typeof src.wallpaperId === 'string' ? src.wallpaperId.trim().slice(0, 200) : '',
    favorites: pickStringArray(src.favorites, 2000, 200),
    failedLiveIds: pickStringArray(src.failedLiveIds, 500, 200),

    objectFit: pickEnum(src.objectFit, OBJECT_FITS, DEFAULT_SETTINGS.objectFit),
    wallpaperOpacity: clampNum(src.wallpaperOpacity, 0.05, 1, DEFAULT_SETTINGS.wallpaperOpacity),
    wallpaperFilter: pickEnum(src.wallpaperFilter, FILTER_VALUES, DEFAULT_SETTINGS.wallpaperFilter),
    volume: clampNum(src.volume, 0, 1, DEFAULT_SETTINGS.volume),
    muted: src.muted !== false,
    playbackRate: clampNum(src.playbackRate, 0.25, 2.0, DEFAULT_SETTINGS.playbackRate),
    fpsCap: pickEnum(Number(src.fpsCap), FPS_CAPS, DEFAULT_SETTINGS.fpsCap),
    switchTransition: pickEnum(src.switchTransition, TRANSITION_VALUES, DEFAULT_SETTINGS.switchTransition),
    transitionDurationMs: Math.round(clampNum(src.transitionDurationMs, 0, 2000, DEFAULT_SETTINGS.transitionDurationMs)),

    sceneLive: src.sceneLive !== false,
    sceneFps: pickEnum(Number(src.sceneFps), SCENE_FPS_VALUES, DEFAULT_SETTINGS.sceneFps),
    sceneQuality: pickEnum(src.sceneQuality, SCENE_QUALITY_VALUES, DEFAULT_SETTINGS.sceneQuality),
    sceneRenderDpr: pickEnum(Number(src.sceneRenderDpr), SCENE_DPR_VALUES, DEFAULT_SETTINGS.sceneRenderDpr),
    sceneAntiAliasing: pickEnum(src.sceneAntiAliasing, SCENE_AA_VALUES, DEFAULT_SETTINGS.sceneAntiAliasing),
    playbackMode: pickEnum(src.playbackMode, PLAYBACK_MODES, DEFAULT_SETTINGS.playbackMode),
    audioSpectrumEnabled: src.audioSpectrumEnabled === true,
    nowPlayingEnabled: src.nowPlayingEnabled !== false,

    pauseOnHidden: src.pauseOnHidden !== false,
    pauseOnBlur: src.pauseOnBlur === true,
    pauseOnBattery: src.pauseOnBattery !== false,
    pauseOnOccluded: src.pauseOnOccluded !== false,

    rotationEnabled: src.rotationEnabled === true,
    rotationIntervalSec: Math.round(clampNum(src.rotationIntervalSec, 10, 86400, DEFAULT_SETTINGS.rotationIntervalSec)),
    rotationOrder: pickEnum(src.rotationOrder, ROTATION_ORDERS, DEFAULT_SETTINGS.rotationOrder),
    rotationSource: pickEnum(src.rotationSource, ROTATION_SOURCES, DEFAULT_SETTINGS.rotationSource),
    rotationGroupId: typeof src.rotationGroupId === 'string' ? src.rotationGroupId.trim().slice(0, 64) : '',
    rotationPlaylistName: typeof src.rotationPlaylistName === 'string' ? src.rotationPlaylistName.trim().slice(0, 128) : '',
    rotationGroups: sanitizeRotationGroups(src.rotationGroups),

    glassPresetId: typeof src.glassPresetId === 'string' ? src.glassPresetId.trim().slice(0, 64) : DEFAULT_SETTINGS.glassPresetId,
    glassEnabled: src.glassEnabled !== false,
    glassBlur: Math.round(clampNum(src.glassBlur, 0, 40, DEFAULT_SETTINGS.glassBlur)),
    glassOpacity: clampNum(src.glassOpacity, 0.05, 0.98, DEFAULT_SETTINGS.glassOpacity),
    glassSaturation: clampNum(src.glassSaturation, 0.8, 2.5, DEFAULT_SETTINGS.glassSaturation),
    glassBorderOpacity: clampNum(src.glassBorderOpacity, 0, 0.6, DEFAULT_SETTINGS.glassBorderOpacity),
    glassSpecular: clampNum(src.glassSpecular, 0, 0.8, DEFAULT_SETTINGS.glassSpecular),
    glassScrim: clampNum(src.glassScrim, 0, 0.85, DEFAULT_SETTINGS.glassScrim),
    glassTintDark: sanitizeColor(src.glassTintDark, DEFAULT_SETTINGS.glassTintDark),
    glassTintLight: sanitizeColor(src.glassTintLight, DEFAULT_SETTINGS.glassTintLight),
    readabilityFloor: clampNum(src.readabilityFloor, 0.1, 0.9, DEFAULT_SETTINGS.readabilityFloor),
    sidebarGlassMode: pickEnum(src.sidebarGlassMode, SIDEBAR_GLASS_MODES, DEFAULT_SETTINGS.sidebarGlassMode),
    composerGlassOpacity: clampNum(src.composerGlassOpacity, 0.1, 0.98, DEFAULT_SETTINGS.composerGlassOpacity),
    cardGlassOpacity: clampNum(src.cardGlassOpacity, 0.1, 0.98, DEFAULT_SETTINGS.cardGlassOpacity),
    panelAccentColor: src.panelAccentColor ? sanitizeColor(src.panelAccentColor, '') : '',

    filterTypes: filterTypes.length ? [...new Set(filterTypes)] : [...TYPE_TIERS],
    filterRatings: filterRatings.length ? [...new Set(filterRatings)] : [...RATING_TIERS],
    steamCustomDirs: pickStringArray(src.steamCustomDirs, 16, 400),
  };
}
