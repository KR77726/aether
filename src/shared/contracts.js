/**
 * Shared API & Runtime Contracts between Host Sidecar, Media Engine, Win Media Bridge,
 * Client Runtime, and iOS Liquid Glass UI.
 */

export const PLUGIN_ID = 'antigravity-wallpaper-engine';
export const GLOBAL_KEY = '__agWallpaperEngine';
export const STYLE_IDS = Object.freeze({
  GLASS: 'ag-we-glass-css',
  LAYER: 'ag-we-layer-css',
  PANEL: 'ag-we-panel-css',
});
export const DOM_IDS = Object.freeze({
  WALLPAPER_ROOT: 'ag-we-wallpaper-root',
  TRIGGER: 'ag-we-trigger',
  PANEL_HOST: 'ag-we-panel-host',
});
export const HTML_ATTRS = Object.freeze({
  ACTIVE: 'data-ag-we-active',
  GLASS: 'data-ag-we-glass',
  SIDEBAR_MODE: 'data-ag-we-sidebar',
  THEME: 'data-ag-we-theme',
  PAUSED: 'data-ag-we-paused',
  PEEK: 'data-ag-we-peek',
});

export const TOKEN_HEADER = 'x-agwe-token';

/**
 * HTTP Routes exposed by the Sidecar API Server (http://127.0.0.1:<apiPort>):
 *
 * All `/api/*` routes accept either `X-AgWe-Token: <token>` header or `?token=<token>`.
 * `/scene-live/*` routes serve the WebWallGL renderer page & engine (token-less or token-verified).
 *
 * 1. Health & Diagnostics:
 *    GET  /api/health
 *      -> { ok, version, pid, apiBase, mediaOriginBase, cdpPort, targets, uptimeMs,
 *           steam: { weRoot, workshopDirs, counts }, ffmpeg: { available, path },
 *           mediaBridge: { backend, audio, nowPlaying, occlusion } }
 *    GET  /api/diag -> { ok, lines: [{ ts, level, tag, msg }] }
 *    POST /api/diag -> body { tag, msg, level } -> { ok }
 *
 * 2. Settings (Host-persisted, zero agent token cost):
 *    GET  /api/settings -> { ok, settings }
 *    POST /api/settings -> body { patch: Partial<Settings> } -> { ok, settings }
 *    POST /api/settings/reset -> body { scope?: 'all'|'glass'|'failedLive' } -> { ok, settings }
 *
 * 3. Wallpaper Inventory (Steam WE + Workshop 431960 + Uploads):
 *    GET  /api/inventory -> { ok, items: WallpaperItem[], playlists: Playlist[], stats,
 *                             weRoot, workshopDirs, mediaOriginBase, scannedAt }
 *    POST /api/inventory/rescan -> { ok, count, scannedAt }
 *
 *    WallpaperItem shape:
 *      {
 *        id: string,                // stable id e.g. 'ws:123456', 'def:foo', 'my:bar', 'up:abc'
 *        token: string,             // opaque URL-safe media token
 *        title: string,
 *        type: 'video'|'scene'|'web'|'image',
 *        source: 'workshop'|'default'|'myprojects'|'upload',
 *        dir: string,               // display/debug only (not trusted from client)
 *        mainFile: string,          // relative entry filename
 *        fileSize: number,          // bytes (used for dynamic scene first-frame timeout budget)
 *        previewUrl: string,        // /api/preview/<token>?token=...
 *        mediaUrl: string,          // /api/media/<token>?token=... (for video/image)
 *        sceneSrc: string,          // for scene: '<token>/<mainFile>' (under mediaOrigin/scene-files/)
 *                                   // for web: '<mediaOriginBase>/scene-files/<token>/<mainFile>'
 *        sceneEmbeddedVideoUrl: string|null, // /api/scene-video/<token>?token=... if scene has embedded mp4
 *        hasProperties: boolean,
 *        contentRating: 'everyone'|'pg13'|'mature'|'unrated',
 *        schemeColor: string|null,  // CSS rgb(...) or hex
 *        slides: string[],          // relative image paths if slideshow
 *        slideIntervalMs: number|null,
 *        width: number|null,
 *        height: number|null,
 *        fps: number|null,
 *        duration: number|null,
 *        own: boolean,              // true for user uploads (deletable)
 *      }
 *
 * 4. Media Streaming, Previews & Transcoding:
 *    GET  /api/preview/:token         -> preview image (author preview or ffmpeg extracted thumb)
 *    GET  /api/media/:token           -> HTTP 206 Range video/image (supports ?fpsCap=30|60)
 *    GET  /api/transcode-status/:token?fpsCap=30 -> { ok, state: 'idle'|'running'|'ready'|'error', progress, error }
 *    GET  /api/scene-video/:token     -> Range stream of embedded MP4 inside scene dir/pkg
 *    GET  /api/slide/:token/:index    -> individual slide image
 *
 * 5. Scene Live Renderer & GPU Frame Fallback:
 *    GET  /scene-live/index.html
 *    GET  /scene-live/renderer.js
 *    GET  /scene-live/default-wallpaper.html
 *    GET  /scene-live/engine/webwallgl.global.min.js
 *    GET  /api/scene-payload-progress?token=<tok> -> { ok, bytesServed, totalBytes, active, lastChunkAt }
 *    HEAD/GET/PUT/DELETE /api/scene-frame/:token  -> GPU captured live frame PNG cache (with X-WE-GPU-W/H)
 *
 * 6. Wallpaper Properties (WE project.json general.properties):
 *    GET  /api/props/:id -> { ok, schema: PropDef[], values: Record<string, any> }
 *    POST /api/props/:id -> body { values: Record<string, any> } -> { ok, values }
 *    DELETE /api/props/:id -> { ok, values } (reset to defaults)
 *
 * 7. Custom Uploads:
 *    POST /api/uploads (raw binary with headers X-AgWe-Filename & X-AgWe-Title, or multipart/JSON)
 *      -> { ok, item }
 *    DELETE /api/uploads/:id -> { ok }
 *
 * 8. Glass Presets:
 *    GET  /api/presets -> { ok, presets: Preset[] }
 *    POST /api/presets -> body { id?, name, values } -> { ok, preset }
 *    DELETE /api/presets/:id -> { ok }
 *
 * 9. Windows Audio Spectrum, Now Playing & Native Occlusion:
 *    GET  /api/audio-spectrum -> { ok, running, status, hint, bands: number[64] }
 *    GET  /api/now-playing    -> { ok, status, hint, media: NowPlaying|null }
 *    GET  /api/now-playing/artwork -> image bytes
 *    POST /api/now-playing/control -> body { action: 'play'|'pause'|'toggle'|'next'|'previous' } -> { ok }
 *    GET  /api/occlusion      -> { ok, occluded: boolean, reason: string }
 *
 * 10. Independent Loopback Media Origin (http://127.0.0.1:<mediaPort>):
 *    GET  /scene-files/:token/*       -> scene.pkg / loose scene files / web wallpaper HTML+assets
 *                                        (with ACAO: *, Range, ETag, crossorigin="anonymous" & WE shim+seed)
 *    GET/POST /scene-files/:token/__we-storage -> persistent localStorage JSON per web wallpaper token
 *    GET  /diag                       -> lightweight diag beacon
 */
export const API_ROUTES = Object.freeze({
  HEALTH: '/api/health',
  DIAG: '/api/diag',
  SETTINGS: '/api/settings',
  SETTINGS_RESET: '/api/settings/reset',
  INVENTORY: '/api/inventory',
  INVENTORY_RESCAN: '/api/inventory/rescan',
  PREVIEW: '/api/preview',
  MEDIA: '/api/media',
  TRANSCODE_STATUS: '/api/transcode-status',
  SCENE_VIDEO: '/api/scene-video',
  SLIDE: '/api/slide',
  SCENE_PROGRESS: '/api/scene-payload-progress',
  SCENE_FRAME: '/api/scene-frame',
  PROPS: '/api/props',
  UPLOADS: '/api/uploads',
  PRESETS: '/api/presets',
  AUDIO_SPECTRUM: '/api/audio-spectrum',
  NOW_PLAYING: '/api/now-playing',
  NOW_PLAYING_ARTWORK: '/api/now-playing/artwork',
  NOW_PLAYING_CONTROL: '/api/now-playing/control',
  OCCLUSION: '/api/occlusion',
  SCENE_LIVE: '/scene-live',
  UPDATE_STATUS: '/api/update/status',
  UPDATE_CHECK: '/api/update/check',
  UPDATE_APPLY: '/api/update/apply',
});
