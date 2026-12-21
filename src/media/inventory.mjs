/**
 * Wallpaper Inventory Service & WE Property Schema Parser.
 *
 * Responsibilities:
 *   - Discovers Steam WE + Workshop 431960 + user uploads and builds WallpaperItem[]
 *     matching src/shared/contracts.js verbatim.
 *   - Assigns stable opaque HMAC-SHA256 tokens per wallpaper so raw disk paths never
 *     appear in URLs.
 *   - Parses project.json `general.properties` into editable UI schema (color, slider,
 *     bool, combo, text, textinput, file, directory, group) preserving WE order/types/i18n.
 *   - Probes & extracts embedded MP4 inside Scene `.pkg` / loose dirs (lazy, bounded).
 *   - Manages user uploads (up to 512MB, atomic write, deletable only for `own: true`).
 *   - Provides fail-closed two-layer path containment (`resolveSafeFile`, `resolveSlideFile`).
 */

import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { createSteamDiscovery } from './steam-discovery.mjs';
import {
  extractEmbeddedMp4FromDir,
  extractEmbeddedMp4FromPkg,
  findEmbeddedMp4InDir,
  findEmbeddedMp4InPkg,
  probeImageSize,
  probeMp4,
} from './mp4-probe.mjs';
import {
  createWallpaperScanner,
  extOf,
  isContainedLexical,
  isContainedRealSync,
  pathKey,
} from './wallpaper-scan.mjs';

// ── WE User Property Schema Parser (project.json general.properties) ────────

const LANG_ORDER = ['zh-chs', 'zh-cht', 'en-us'];
const KNOWN_PROP_TYPES = new Set([
  'color', 'bool', 'slider', 'combo', 'text', 'textinput',
  'file', 'directory', 'group', 'other',
]);
const PROP_FILE_EXTS = {
  image: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.apng', '.svg'],
  video: ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v'],
  audio: ['.mp3', '.ogg', '.oga', '.wav', '.m4a', '.flac', '.aac'],
};

function propOrderOf(def) {
  const n = Number(def && def.order);
  return Number.isFinite(n) ? n : 0;
}

function strField(v, key) {
  const s = v && v[key];
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  return t === '' ? undefined : t;
}

function stripHtml(raw) {
  if (typeof raw !== 'string' || raw === '') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function lookupLocalization(project, key) {
  const table = project?.general?.localization;
  if (!table || typeof table !== 'object') return undefined;
  const byLang = {};
  for (const k of Object.keys(table)) byLang[k.toLowerCase()] = table[k];
  for (const lang of LANG_ORDER) {
    const entry = byLang[lang];
    if (entry && typeof entry === 'object' && typeof entry[key] === 'string') return entry[key];
  }
  return undefined;
}

function resolvePropText(project, raw, key, fallback) {
  const loc = lookupLocalization(project, key);
  const src = typeof loc === 'string' && loc.trim() !== '' ? loc : raw;
  const clean = stripHtml(src);
  return clean !== '' ? clean : fallback;
}

function wirePropValue(ptype, def) {
  if (!def || !('value' in def)) return undefined;
  const raw = def.value;
  if (raw === null || raw === undefined) return undefined;
  switch (ptype) {
    case 'color':
      return typeof raw === 'string' ? raw : undefined;
    case 'bool':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'slider': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    case 'combo':
      return raw;
    default:
      return typeof raw === 'string' ? raw : JSON.stringify(raw);
  }
}

function rawProjectProps(project) {
  const props = project?.general?.properties;
  if (!props || typeof props !== 'object') return [];
  const out = Object.entries(props).filter(([, v]) => v && typeof v === 'object' && typeof v.type === 'string');
  out.sort((a, b) => propOrderOf(a[1]) - propOrderOf(b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return out;
}

export function entryDirPrefix(entryRel) {
  if (typeof entryRel !== 'string') return '';
  const rel = entryRel.trim().replace(/\\/g, '/');
  if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) return '';
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i + 1);
}

export function parseUserPropDefs(project, overrides = {}, opts = {}) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const filePrefix = typeof opts.filePrefix === 'string' ? opts.filePrefix : '';
  const out = [];
  for (const [name, def] of rawProjectProps(project)) {
    const hidden = def.editable === false;
    const rawType = String(def.type || 'other').toLowerCase();
    const kind = KNOWN_PROP_TYPES.has(rawType) ? rawType : 'other';
    const dflt = wirePropValue(kind, def);
    const overridden = Object.prototype.hasOwnProperty.call(ov, name);
    let value = overridden ? ov[name] : dflt;
    if (kind === 'file' && typeof value === 'string' && value !== '' && filePrefix) {
      value = `${filePrefix}${value}`;
    }
    const entry = {
      name,
      type: kind,
      ptype: kind,
      text: resolvePropText(project, typeof def.text === 'string' ? def.text : '', name, name),
      label: resolvePropText(project, typeof def.text === 'string' ? def.text : '', name, name),
      order: propOrderOf(def),
      value: value === undefined ? null : value,
      default: dflt === undefined ? null : dflt,
      overridden,
    };
    const cond = strField(def, 'condition');
    if (cond) entry.condition = cond;
    if (hidden) entry.hidden = true;
    if (Array.isArray(def.options)) {
      const options = def.options
        .filter((o) => o && typeof o.label === 'string' && 'value' in o)
        .map((o) => {
          const opt = {
            label: resolvePropText(
              project,
              o.label,
              o.label,
              typeof o.value === 'string' ? o.value : JSON.stringify(o.value),
            ),
            value: o.value,
          };
          const oc = strField(o, 'condition');
          if (oc) opt.condition = oc;
          return opt;
        });
      if (options.length) entry.options = options;
    }
    if (Number.isFinite(Number(def.min))) entry.min = Number(def.min);
    if (Number.isFinite(Number(def.max))) entry.max = Number(def.max);
    if (Number.isFinite(Number(def.step))) entry.step = Number(def.step);
    if (Number.isFinite(Number(def.precision))) entry.precision = Number(def.precision);
    const ft = strField(def, 'fileType');
    if (ft) entry.fileType = ft;
    if ((kind === 'file' || kind === 'directory') && Array.isArray(opts.listFiles)) {
      const exts = PROP_FILE_EXTS[ft] || null;
      const files = opts.listFiles.filter((f) => {
        if (exts === null) return true;
        const lower = f.toLowerCase();
        return exts.some((e) => lower.endsWith(e));
      });
      if (files.length) entry.files = files.slice(0, 200);
    }
    out.push(entry);
  }
  return out;
}

export function filterKnownOverrides(project, overrides) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const declared = new Set(rawProjectProps(project).map(([name]) => name));
  const out = {};
  for (const [name, v] of Object.entries(ov)) {
    if (declared.has(name)) out[name] = v;
  }
  return out;
}

// ── Upload constants ────────────────────────────────────────────────────────

const UPLOAD_ALLOWED_EXTS = new Set([
  'mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v',
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif',
]);
const UPLOAD_MAX_BYTES = 512 * 1024 * 1024;
const INVENTORY_TTL_MS = 30000;
const DISK_CACHE_VERSION = 1;

function encodeRelPath(rel) {
  return String(rel || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function sanitizeUploadFilename(rawName) {
  const base = basename(String(rawName || 'wallpaper.mp4')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim();
  const ext = extOf(base);
  if (!ext || !UPLOAD_ALLOWED_EXTS.has(ext)) return null;
  const stem = base.slice(0, -(ext.length + 1)).replace(/^\.+/, '').slice(0, 80) || 'wallpaper';
  return { stem, ext };
}

function listProjectRelativeFiles(dirAbs, maxFiles = 200) {
  const out = [];
  const walk = (sub, depth) => {
    if (depth > 3 || out.length >= maxFiles) return;
    let names;
    try {
      names = readdirSync(sub ? join(dirAbs, sub) : dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (out.length >= maxFiles) return;
      if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
      const rel = sub ? `${sub}/${d.name}` : d.name;
      if (d.isDirectory()) walk(rel, depth + 1);
      else if (d.isFile()) out.push(rel);
    }
  };
  walk('', 0);
  return out;
}

function loadOrCreateTokenSecret(dataDir) {
  if (dataDir) {
    const secretFile = join(dataDir, '.token-secret');
    try {
      if (existsSync(secretFile)) {
        const txt = readFileSync(secretFile, 'utf8').trim();
        if (txt.length >= 32) return txt;
      }
      mkdirSync(dataDir, { recursive: true });
      const fresh = randomBytes(32).toString('hex');
      const tmp = `${secretFile}.tmp${process.pid}`;
      writeFileSync(tmp, fresh, 'utf8');
      renameSync(tmp, secretFile);
      return fresh;
    } catch {
      /* fall through to ephemeral secret */
    }
  }
  return randomBytes(32).toString('hex');
}

/**
 * Create the unified Wallpaper Inventory Service.
 *
 * @param {object} opts
 * @param {string} [opts.dataDir]
 * @param {string} [opts.uploadsDir]
 * @param {string} [opts.cacheDir]
 * @param {() => object} [opts.getSettings]
 * @param {() => string} [opts.getMediaOriginBase]
 * @param {ReturnType<typeof createSteamDiscovery>} [opts.steamDiscovery]
 * @param {(level: string, msg: string) => void} [opts.onLog]
 */
export function createInventoryService({
  dataDir,
  uploadsDir,
  cacheDir,
  getSettings,
  getMediaOriginBase,
  steamDiscovery: externalSteamDiscovery,
  onLog,
} = {}) {
  const log = (level, msg) => {
    try {
      if (typeof onLog === 'function') onLog(level, msg);
    } catch { /* ignore */ }
  };

  const resolvedUploadsDir = uploadsDir || (dataDir ? join(dataDir, 'uploads') : '');
  const resolvedCacheDir = cacheDir || (dataDir ? join(dataDir, 'cache') : '');
  const tokenSecret = loadOrCreateTokenSecret(dataDir);

  const steamDiscovery = externalSteamDiscovery || createSteamDiscovery({
    customDirs: () => {
      try {
        const s = typeof getSettings === 'function' ? getSettings() : null;
        return Array.isArray(s?.steamCustomDirs) ? s.steamCustomDirs : [];
      } catch {
        return [];
      }
    },
  });

  const scanner = createWallpaperScanner({ uploadDir: resolvedUploadsDir });

  // Maps keyed by opaque token & stable id
  const byToken = new Map(); // token -> { item, paths }
  const byId = new Map(); // id -> { item, paths }

  // Embedded MP4 probe cache & bounded background queue
  const embeddedProbeCache = new Map(); // `${fileAbs}|${Math.round(mtimeMs)}` -> boolean
  const embeddedProbeQueue = [];
  let embeddedProbeActive = 0;
  const EMBEDDED_PROBE_CONCURRENCY = 2;

  let cachedSnapshot = null; // { at, sig, payload }
  let scanInflight = null;
  let lastSteamInfo = { weRoot: null, workshopDirs: [], counts: { total: 0, video: 0, scene: 0, web: 0, image: 0 } };
  let tmpSeq = 0;

  const diskCacheFile = resolvedCacheDir ? join(resolvedCacheDir, 'inventory-cache.json') : '';

  function readDiskCache(expectedSig) {
    if (!diskCacheFile || !existsSync(diskCacheFile)) return null;
    try {
      const raw = JSON.parse(readFileSync(diskCacheFile, 'utf8'));
      if (!raw || raw.version !== DISK_CACHE_VERSION || raw.sig !== expectedSig || !Array.isArray(raw.records)) {
        return null;
      }
      return raw;
    } catch {
      return null;
    }
  }

  function writeDiskCacheAsync(sig, payload, records) {
    if (!diskCacheFile) return;
    const serialized = JSON.stringify({
      version: DISK_CACHE_VERSION,
      sig,
      weRoot: payload.weRoot,
      workshopDirs: payload.workshopDirs,
      playlists: payload.playlists,
      stats: payload.stats,
      scannedAt: payload.scannedAt,
      records,
    });
    const tmp = `${diskCacheFile}.tmp${process.pid}_${++tmpSeq}`;
    mkdir(resolvedCacheDir, { recursive: true })
      .then(() => writeFile(tmp, serialized, 'utf8'))
      .then(() => rename(tmp, diskCacheFile))
      .catch(() => {
        unlink(tmp).catch(() => {});
      });
  }

  function tokenFor(fileAbs) {
    return createHmac('sha256', tokenSecret)
      .update(pathKey(fileAbs))
      .digest('base64url')
      .slice(0, 22);
  }

  function currentMediaOriginBase() {
    try {
      const base = typeof getMediaOriginBase === 'function' ? getMediaOriginBase() : '';
      return typeof base === 'string' ? base.replace(/\/+$/, '') : '';
    } catch {
      return '';
    }
  }

  function embeddedProbeKey(fileAbs, mtimeMs) {
    return `${pathKey(fileAbs)}|${Math.round(Number(mtimeMs) || 0)}`;
  }

  function drainEmbeddedProbeQueue() {
    while (embeddedProbeActive < EMBEDDED_PROBE_CONCURRENCY && embeddedProbeQueue.length > 0) {
      const job = embeddedProbeQueue.shift();
      if (embeddedProbeCache.has(job.key)) continue;
      embeddedProbeActive += 1;
      (async () => {
        await new Promise((r) => setTimeout(r, 0));
        try {
          const res = job.fileAbs.toLowerCase().endsWith('.json')
            ? findEmbeddedMp4InDir(job.dirAbs)
            : await findEmbeddedMp4InPkg(job.fileAbs);
          embeddedProbeCache.set(job.key, Boolean(res && res.found));
          if (res && res.found) {
            const rec = byToken.get(job.token);
            if (rec && rec.item && !rec.item.sceneEmbeddedVideoUrl) {
              rec.item.sceneEmbeddedVideoUrl = `/api/scene-video/${job.token}`;
            }
          }
        } catch {
          /* transient failure: leave uncached so later probes can retry */
        } finally {
          if (embeddedProbeCache.size > 1000) {
            const oldest = embeddedProbeCache.keys().next().value;
            if (oldest !== undefined) embeddedProbeCache.delete(oldest);
          }
          embeddedProbeActive -= 1;
          drainEmbeddedProbeQueue();
        }
      })();
    }
  }

  function scheduleEmbeddedProbe(entry, token) {
    const key = embeddedProbeKey(entry.fileAbs, entry.mtimeMs);
    if (embeddedProbeCache.has(key)) return embeddedProbeCache.get(key);
    if (!embeddedProbeQueue.some((j) => j.key === key)) {
      embeddedProbeQueue.push({ key, fileAbs: entry.fileAbs, dirAbs: entry.dirAbs, token });
      drainEmbeddedProbeQueue();
    }
    return undefined;
  }

  function buildItem(entry, mediaOriginBase) {
    const token = tokenFor(entry.fileAbs);
    let width = null;
    let height = null;
    let fps = null;
    let duration = null;

    if (entry.type === 'video') {
      const ext = extOf(entry.fileAbs);
      if (ext === 'mp4' || ext === 'mov' || ext === 'm4v') {
        const info = probeMp4(entry.fileAbs);
        if (info) {
          width = info.width || null;
          height = info.height || null;
          fps = info.fps || null;
          duration = info.duration || null;
        }
      }
    } else if (entry.type === 'image') {
      const dims = probeImageSize(entry.fileAbs);
      if (dims) {
        width = dims.width;
        height = dims.height;
      }
    }

    let sceneSrc = null;
    let sceneEmbeddedVideoUrl = null;
    if (entry.type === 'scene') {
      sceneSrc = token;
      // Check cached probe result only — avoid hammering disk across 100+ scene.pkg files at startup!
      // Actual extraction/probing happens lazily on demand via getEmbeddedVideo(token).
      const hasEmbedded = embeddedProbeCache.get(embeddedProbeKey(entry.fileAbs, entry.mtimeMs));
      if (hasEmbedded === true) {
        sceneEmbeddedVideoUrl = `/api/scene-video/${token}`;
      }
    } else if (entry.type === 'web') {
      sceneSrc = `${mediaOriginBase}/scene-files/${token}/${encodeRelPath(entry.mainFile)}`;
    }

    const previewUrl = (entry.previewAbs || entry.type === 'video') ? `/api/preview/${token}` : null;
    const mediaUrl = (entry.type === 'video' || entry.type === 'image') ? `/api/media/${token}` : null;

    const item = {
      id: entry.id,
      token,
      title: entry.title,
      type: entry.type,
      source: entry.source,
      dir: entry.dirAbs,
      mainFile: entry.mainFile,
      fileSize: entry.fileSize,
      previewUrl,
      mediaUrl,
      sceneSrc,
      sceneEmbeddedVideoUrl,
      hasProperties: Boolean(entry.hasProperties),
      contentRating: entry.contentRating || 'unrated',
      schemeColor: entry.schemeColor || null,
      slides: Array.isArray(entry.slides) ? entry.slides : [],
      slideIntervalMs: entry.slideIntervalMs ?? null,
      width,
      height,
      fps,
      duration,
      own: Boolean(entry.own),
    };

    const paths = {
      dirAbs: entry.dirAbs,
      mainAbs: entry.fileAbs,
      previewAbs: entry.previewAbs || null,
      isSingleFileUpload: Boolean(entry.isSingleFileUpload),
      mtimeMs: entry.mtimeMs || 0,
    };

    return { item, paths };
  }

  function refreshWebSceneSrcs(items, mediaOriginBase) {
    if (!mediaOriginBase) return;
    for (const item of items) {
      if (item.type === 'web') {
        item.sceneSrc = `${mediaOriginBase}/scene-files/${item.token}/${encodeRelPath(item.mainFile)}`;
      }
    }
  }

  async function getInventory({ forceRescan = false } = {}) {
    if (forceRescan) {
      steamDiscovery.invalidate();
      cachedSnapshot = null;
    }

    const mediaOriginBase = currentMediaOriginBase();

    if (!forceRescan && cachedSnapshot && Date.now() - cachedSnapshot.at < INVENTORY_TTL_MS) {
      refreshWebSceneSrcs(cachedSnapshot.payload.items, mediaOriginBase);
      cachedSnapshot.payload.mediaOriginBase = mediaOriginBase;
      return cachedSnapshot.payload;
    }

    if (scanInflight && !forceRescan) {
      return scanInflight;
    }

    const task = (async () => {
      const roots = await steamDiscovery.discoverRoots();
      const sig = await scanner.scanSignature({
        weRoot: roots.weRoot,
        workshopDirs: roots.workshopDirs,
        uploadDir: resolvedUploadsDir,
      });

      if (!forceRescan && cachedSnapshot && cachedSnapshot.sig === sig) {
        cachedSnapshot.at = Date.now();
        refreshWebSceneSrcs(cachedSnapshot.payload.items, mediaOriginBase);
        cachedSnapshot.payload.mediaOriginBase = mediaOriginBase;
        return cachedSnapshot.payload;
      }

      // Fast-path: hydrate from persistent disk cache when library signature matches (<2ms cold boot)
      if (!forceRescan) {
        const diskHit = readDiskCache(sig);
        if (diskHit) {
          const nextByToken = new Map();
          const nextById = new Map();
          const items = [];
          for (const rec of diskHit.records) {
            if (!rec || !rec.item || !rec.paths || !rec.item.token || !rec.item.id) continue;
            nextByToken.set(rec.item.token, rec);
            nextById.set(rec.item.id, rec);
            items.push(rec.item);
          }
          refreshWebSceneSrcs(items, mediaOriginBase);
          byToken.clear();
          byId.clear();
          for (const [k, v] of nextByToken) byToken.set(k, v);
          for (const [k, v] of nextById) byId.set(k, v);
          const payload = {
            items,
            playlists: Array.isArray(diskHit.playlists) ? diskHit.playlists : [],
            stats: diskHit.stats || { total: items.length, byType: {} },
            weRoot: roots.weRoot,
            workshopDirs: roots.workshopDirs,
            mediaOriginBase,
            scannedAt: diskHit.scannedAt || new Date().toISOString(),
          };
          lastSteamInfo = {
            weRoot: roots.weRoot,
            workshopDirs: roots.workshopDirs,
            counts: { total: payload.stats.total || items.length, ...(payload.stats.byType || {}) },
          };
          cachedSnapshot = { at: Date.now(), sig, payload };
          log('info', `Inventory hydrated from cache: ${items.length} wallpapers`);
          return payload;
        }
      }

      const scanned = await scanner.scan({
        weRoot: roots.weRoot,
        workshopDirs: roots.workshopDirs,
        uploadDir: resolvedUploadsDir,
      });

      const nextByToken = new Map();
      const nextById = new Map();
      const items = [];
      const diskRecords = [];

      for (const entry of scanned.entries) {
        const record = buildItem(entry, mediaOriginBase);
        nextByToken.set(record.item.token, record);
        nextById.set(record.item.id, record);
        items.push(record.item);
        diskRecords.push(record);
      }

      byToken.clear();
      byId.clear();
      for (const [k, v] of nextByToken) byToken.set(k, v);
      for (const [k, v] of nextById) byId.set(k, v);

      const scannedAt = new Date().toISOString();
      const payload = {
        items,
        playlists: scanned.playlists,
        stats: scanned.stats,
        weRoot: roots.weRoot,
        workshopDirs: roots.workshopDirs,
        mediaOriginBase,
        scannedAt,
      };

      lastSteamInfo = {
        weRoot: roots.weRoot,
        workshopDirs: roots.workshopDirs,
        counts: {
          total: scanned.stats.total,
          ...scanned.stats.byType,
        },
      };

      cachedSnapshot = { at: Date.now(), sig, payload };
      writeDiskCacheAsync(sig, payload, diskRecords);
      log('info', `Inventory scanned: ${items.length} wallpapers (video=${scanned.stats.byType.video}, scene=${scanned.stats.byType.scene}, web=${scanned.stats.byType.web}, image=${scanned.stats.byType.image})`);
      return payload;
    })();

    scanInflight = task;
    try {
      return await task;
    } finally {
      if (scanInflight === task) scanInflight = null;
    }
  }

  function findRecord(idOrToken) {
    if (!idOrToken || typeof idOrToken !== 'string') return null;
    return byToken.get(idOrToken) || byId.get(idOrToken) || null;
  }

  function getItemById(id) {
    const rec = byId.get(String(id || ''));
    return rec ? rec.item : null;
  }

  function getItemByToken(token) {
    const rec = byToken.get(String(token || ''));
    return rec ? rec.item : null;
  }

  function getItemPaths(tokenOrId) {
    const rec = findRecord(tokenOrId);
    return rec ? rec.paths : null;
  }

  function getPropsSchema(idOrToken, userOverrides = {}) {
    const rec = findRecord(idOrToken);
    if (!rec || rec.paths.isSingleFileUpload) return null;
    const pjPath = join(rec.paths.dirAbs, 'project.json');
    if (!existsSync(pjPath)) return { schema: [], values: {}, defaults: {} };
    let projectJson;
    try {
      projectJson = JSON.parse(readFileSync(pjPath, 'utf8'));
    } catch {
      return { schema: [], values: {}, defaults: {} };
    }
    const cleanOverrides = filterKnownOverrides(projectJson, userOverrides);
    const listFiles = listProjectRelativeFiles(rec.paths.dirAbs, 200);
    const filePrefix = rec.item.type === 'web' ? entryDirPrefix(rec.item.mainFile) : '';
    const schema = parseUserPropDefs(projectJson, cleanOverrides, { filePrefix, listFiles });
    const values = {};
    const defaults = {};
    for (const def of schema) {
      if (def.value !== null) values[def.name] = def.value;
      if (def.default !== null) defaults[def.name] = def.default;
    }
    return { schema, values, defaults };
  }

  async function getEmbeddedVideo(token) {
    const rec = findRecord(token);
    if (!rec || rec.item.type !== 'scene') return null;
    const { mainAbs, dirAbs, mtimeMs } = rec.paths;
    const cacheRoot = resolvedCacheDir ? join(resolvedCacheDir, 'scene-videos') : '';
    const hash = createHash('sha256')
      .update(`${pathKey(mainAbs)}|${Math.round(mtimeMs)}`)
      .digest('hex')
      .slice(0, 20);
    const cachedFile = cacheRoot ? join(cacheRoot, `sv_${hash}.mp4`) : '';

    if (cachedFile && existsSync(cachedFile)) {
      try {
        const st = statSync(cachedFile);
        if (st.isFile() && st.size > 0) {
          embeddedProbeCache.set(embeddedProbeKey(mainAbs, mtimeMs), true);
          rec.item.sceneEmbeddedVideoUrl = `/api/scene-video/${rec.item.token}`;
          return { filePath: cachedFile, size: st.size };
        }
      } catch { /* fall through */ }
    }

    const bytes = mainAbs.toLowerCase().endsWith('.json')
      ? extractEmbeddedMp4FromDir(dirAbs)
      : await extractEmbeddedMp4FromPkg(mainAbs);

    const key = embeddedProbeKey(mainAbs, mtimeMs);
    if (!bytes || bytes.byteLength === 0) {
      embeddedProbeCache.set(key, false);
      rec.item.sceneEmbeddedVideoUrl = null;
      return null;
    }

    embeddedProbeCache.set(key, true);
    rec.item.sceneEmbeddedVideoUrl = `/api/scene-video/${rec.item.token}`;

    if (cachedFile) {
      await mkdir(cacheRoot, { recursive: true });
      const tmp = `${cachedFile}.tmp${process.pid}_${++tmpSeq}`;
      await writeFile(tmp, bytes);
      await rename(tmp, cachedFile);
      return { filePath: cachedFile, size: bytes.byteLength };
    }
    return { buffer: Buffer.from(bytes), size: bytes.byteLength };
  }

  function resolveSafeFile(token, relPath) {
    const rec = byToken.get(String(token || ''));
    if (!rec) return null;
    const cleanRel = String(relPath || '').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('\0')) return null;

    if (rec.paths.isSingleFileUpload) {
      if (cleanRel !== rec.item.mainFile) return null;
      return {
        absPath: rec.paths.mainAbs,
        rootDir: rec.paths.dirAbs,
        exists: existsSync(rec.paths.mainAbs),
      };
    }

    const rootDir = resolve(rec.paths.dirAbs);
    const target = resolve(rootDir, cleanRel);
    if (!isContainedLexical(rootDir, target)) return null;
    const exists = existsSync(target);
    if (exists && !isContainedRealSync(rootDir, target)) return null;
    return { absPath: target, rootDir, exists };
  }

  function resolveSlideFile(token, index) {
    const rec = byToken.get(String(token || ''));
    if (!rec || !Array.isArray(rec.item.slides)) return null;
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= rec.item.slides.length) return null;
    const rel = rec.item.slides[idx];
    const resolved = resolveSafeFile(token, rel);
    return resolved && resolved.exists ? resolved.absPath : null;
  }

  async function updateUploadMeta(mutator) {
    if (!resolvedUploadsDir) return;
    await mkdir(resolvedUploadsDir, { recursive: true });
    const metaPath = join(resolvedUploadsDir, '.meta.json');
    let meta = {};
    try {
      meta = JSON.parse(await readFile(metaPath, 'utf8'));
      if (!meta || typeof meta !== 'object') meta = {};
    } catch {
      meta = {};
    }
    mutator(meta);
    const tmp = `${metaPath}.tmp${process.pid}_${++tmpSeq}`;
    await writeFile(tmp, JSON.stringify(meta, null, 2), 'utf8');
    await rename(tmp, metaPath);
  }

  async function uploadFile({ streamOrBuffer, stream, buffer, filename, title } = {}) {
    if (!resolvedUploadsDir) throw new Error('uploadsDir is not configured');
    const parsedName = sanitizeUploadFilename(filename);
    if (!parsedName) {
      throw new Error(`Unsupported file extension: ${extname(String(filename || '')) || 'none'}`);
    }

    const input = streamOrBuffer ?? stream ?? buffer;
    if (!input) throw new Error('No upload payload provided');

    await mkdir(resolvedUploadsDir, { recursive: true });
    let finalName = `${parsedName.stem}.${parsedName.ext}`;
    if (existsSync(join(resolvedUploadsDir, finalName))) {
      const suffix = randomBytes(4).toString('hex');
      finalName = `${parsedName.stem}_${suffix}.${parsedName.ext}`;
    }

    const targetAbs = join(resolvedUploadsDir, finalName);
    const tmpAbs = `${targetAbs}.tmp${process.pid}_${++tmpSeq}`;

    try {
      if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
        if (input.byteLength === 0) throw new Error('Empty upload payload');
        if (input.byteLength > UPLOAD_MAX_BYTES) throw new Error('Upload exceeds 512MB limit');
        await writeFile(tmpAbs, input);
      } else if (input instanceof Readable || typeof input.pipe === 'function') {
        let written = 0;
        const ws = createWriteStream(tmpAbs);
        await pipeline(
          input,
          async function* limitGuard(source) {
            for await (const chunk of source) {
              written += chunk.length;
              if (written > UPLOAD_MAX_BYTES) throw new Error('Upload exceeds 512MB limit');
              yield chunk;
            }
          },
          ws,
        );
        if (written === 0) throw new Error('Empty upload payload');
      } else {
        throw new Error('Upload payload must be a Buffer, Uint8Array, or Readable stream');
      }

      await rename(tmpAbs, targetAbs);
    } catch (err) {
      try { await unlink(tmpAbs); } catch { /* ignore */ }
      throw err;
    }

    const itemId = `up:${finalName}`;
    const cleanTitle = typeof title === 'string' && title.trim()
      ? title.trim().slice(0, 140)
      : parsedName.stem;

    await updateUploadMeta((meta) => {
      meta[itemId] = {
        title: cleanTitle,
        contentRating: 'everyone',
        uploadedAt: new Date().toISOString(),
      };
    });

    cachedSnapshot = null;
    await getInventory({ forceRescan: true });
    const item = getItemById(itemId);
    if (!item) throw new Error('Uploaded file could not be indexed');
    return item;
  }

  async function deleteUpload(idOrToken) {
    if (!resolvedUploadsDir) return { ok: false, error: 'uploadsDir is not configured' };
    const rec = findRecord(idOrToken);
    if (!rec) return { ok: false, error: 'Wallpaper not found' };
    if (!rec.item.own) return { ok: false, error: 'Cannot delete non-upload wallpaper' };

    const target = rec.paths.isSingleFileUpload ? rec.paths.mainAbs : rec.paths.dirAbs;
    if (!isContainedLexical(resolvedUploadsDir, target)) {
      return { ok: false, error: 'Refused to delete path outside uploadsDir' };
    }
    if (existsSync(target) && !isContainedRealSync(resolvedUploadsDir, target)) {
      return { ok: false, error: 'Refused to delete symlink outside uploadsDir' };
    }

    try {
      const st = await stat(target);
      if (st.isDirectory()) {
        await rm(target, { recursive: true, force: true });
      } else {
        await unlink(target);
      }
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }

    await updateUploadMeta((meta) => {
      delete meta[rec.item.id];
      delete meta[rec.item.mainFile];
    });

    cachedSnapshot = null;
    await getInventory({ forceRescan: true });
    return { ok: true };
  }

  function getSteamSummary() {
    return {
      weRoot: lastSteamInfo.weRoot,
      workshopDirs: [...lastSteamInfo.workshopDirs],
      counts: { ...lastSteamInfo.counts },
    };
  }

  return {
    getInventory,
    rescan: () => getInventory({ forceRescan: true }),
    getItemById,
    getItemByToken,
    getItemPaths,
    getPropsSchema,
    getEmbeddedVideo,
    uploadFile,
    deleteUpload,
    resolveSafeFile,
    resolveSlideFile,
    getSteamSummary,
    tokenFor,
  };
}
