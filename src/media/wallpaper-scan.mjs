/**
 * Wallpaper Engine library scanner & WE config.json playlist reader.
 *
 * Scans:
 *   - <weRoot>/projects/defaultprojects/*  (source: 'default', id: 'def:<dir>')
 *   - <weRoot>/projects/myprojects/*       (source: 'myprojects', id: 'my:<dir>')
 *   - <workshopDir>/*                      (source: 'workshop', id: 'ws:<id>')
 *   - <uploadDir>/*                        (source: 'upload', id: 'up:<file>' / 'up-dir:<dir>')
 *
 * Security invariants:
 *   - Rejects `type: "application"` completely.
 *   - Enforces ENTRY_EXT_BY_KIND on declared types (prevents disguised executables/scripts).
 *   - Enforces two-layer lexical + realpathSync.native containment (blocks `..`, symlinks, Windows junctions).
 *   - Never writes to Wallpaper Engine's config.json.
 */

import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mkv|avi|mov|m4v)$/i;
const KINDS = ['scene', 'video', 'web', 'image'];
const ENTRY_EXT_BY_KIND = {
  scene: new Set(['pkg', 'json']),
  web: new Set(['html', 'htm', 'js']),
  video: new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v']),
  image: new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif']),
};

const SLIDE_SWITCH_MS = { 1: 60000, 2: 300000, 3: 600000, 4: 1800000, 5: 3600000 };
const SLIDE_MAX = 2000;
const SLIDE_MAX_DEPTH = 3;
const SCAN_CHUNK = 24;

export function extOf(p) {
  const s = String(p || '');
  const dot = s.lastIndexOf('.');
  const sepAt = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return dot > sepAt + 1 ? s.slice(dot + 1).toLowerCase() : '';
}

export function isContainedLexical(baseDir, targetAbs) {
  if (typeof baseDir !== 'string' || typeof targetAbs !== 'string') return false;
  if (!baseDir || !targetAbs) return false;
  const rel = relative(resolve(baseDir), resolve(targetAbs));
  if (!rel) return false;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

export function isContainedRealSync(baseDir, targetAbs) {
  if (!isContainedLexical(baseDir, targetAbs)) return false;
  try {
    const root = resolve(baseDir);
    const target = resolve(targetAbs);
    if (lstatSync(target).isSymbolicLink()) return false;
    const rel = relative(realpathSync.native(root), realpathSync.native(target));
    if (!rel) return false;
    if (isAbsolute(rel)) return false;
    return rel !== '..' && !rel.startsWith(`..${sep}`);
  } catch {
    return false;
  }
}

export function schemeToCss(val) {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  if (!s) return null;
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  const parts = s.split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
    const [r, g, b] = parts.slice(0, 3).map((n) => {
      const scaled = n <= 1 ? Math.round(n * 255) : Math.round(n);
      return Math.max(0, Math.min(255, scaled));
    });
    return `rgb(${r}, ${g}, ${b})`;
  }
  return null;
}

export function normalizeContentRating(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return 'unrated';
  const v = raw.trim().toLowerCase();
  if (v === 'everyone' || v === 'g') return 'everyone';
  if (v === 'questionable' || v === 'pg13' || v === 'pg-13' || v === 'teen') return 'pg13';
  if (v === 'mature' || v === 'r' || v === 'adult') return 'mature';
  return 'unrated';
}

function inferType(file) {
  if (VIDEO_EXT_RE.test(file)) return 'video';
  if (/\.(html?|js)$/i.test(file)) return 'web';
  if (IMAGE_EXT_RE.test(file)) return 'image';
  return 'scene';
}

function entryExtAllowed(kind, fileRel) {
  const allow = ENTRY_EXT_BY_KIND[kind];
  if (!allow || typeof fileRel !== 'string' || !fileRel) return false;
  return allow.has(extOf(fileRel));
}

function toPosixRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

export function pathKey(file) {
  return normalize(String(file || '').replace(/\//g, '\\')).toLowerCase();
}

async function pathExists(p) {
  if (!p) return false;
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function statOrNull(p) {
  if (!p) return null;
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

async function isFileP(p) {
  const st = await statOrNull(p);
  return Boolean(st && st.isFile());
}

async function isDirectoryP(p) {
  const st = await statOrNull(p);
  return Boolean(st && st.isDirectory());
}

function hasEditableProps(projectJson) {
  const props = projectJson?.general?.properties;
  if (!props || typeof props !== 'object') return false;
  for (const def of Object.values(props)) {
    if (def && typeof def === 'object' && typeof def.type === 'string' && def.editable !== false) {
      return true;
    }
  }
  return false;
}

async function hiddenEntryNames(root) {
  try {
    const raw = await readFile(join(root, 'visibility.json'), 'utf8');
    const obj = JSON.parse(raw);
    const out = new Set();
    const walk = (node) => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      for (const [k, v] of Object.entries(node)) {
        if (v === false) {
          out.add(String(k));
          out.add(String(k).replace(/\\/g, '/'));
          out.add(String(k).split(/[\\/]/).pop());
        } else if (v && typeof v === 'object') {
          walk(v);
        }
      }
    };
    walk(obj);
    return out;
  } catch {
    return new Set();
  }
}

export async function listSlideImages(dir) {
  const out = [];
  async function walk(current, prefix, depth) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= SLIDE_MAX) return;
      const name = entry.name;
      if (name.startsWith('.') || entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.isDirectory()) {
        if (depth >= SLIDE_MAX_DEPTH) continue;
        await walk(join(current, name), rel, depth + 1);
      } else if (IMAGE_EXT_RE.test(name)) {
        out.push(rel);
      }
    }
  }
  await walk(dir, '', 0);
  out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return out;
}

async function readPictureProject(dir, projectJson) {
  const preset = projectJson?.preset;
  if (!preset || typeof preset !== 'object') return null;
  const mode = Number(preset.wallpapermode);
  const custom = typeof preset.customdirectory === 'string' ? preset.customdirectory.trim() : '';
  const single = typeof preset.image === 'string' ? preset.image.trim() : '';
  const slides = [];

  if (custom && (mode === 1 || mode === 2)) {
    const prefix = custom.replace(/\\/g, '/').replace(/\/+$/, '');
    const customAbs = resolve(dir, custom);
    if (!isContainedLexical(dir, customAbs)) return null;
    for (const name of await listSlideImages(customAbs)) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const abs = resolve(dir, rel);
      if (!isContainedLexical(dir, abs)) continue;
      if (!isContainedRealSync(dir, abs)) continue;
      slides.push(rel);
    }
  } else if (single && IMAGE_EXT_RE.test(single)) {
    const singleAbs = resolve(dir, single);
    if (isContainedLexical(dir, singleAbs) && (await isFileP(singleAbs)) && isContainedRealSync(dir, singleAbs)) {
      slides.push(toPosixRel(single));
    }
  }

  if (!slides.length) return null;
  const switchTimes = Number(preset.imageswitchtimes);
  return {
    file: slides[0],
    slides,
    slideIntervalMs: SLIDE_SWITCH_MS[switchTimes] || null,
  };
}

export async function resolveSceneMainFile(dir, declared) {
  for (const candidate of [declared, 'scene.pkg', 'scene.json']) {
    if (!candidate) continue;
    const abs = resolve(dir, candidate);
    if (!isContainedLexical(dir, abs)) continue;
    if (await isFileP(abs)) return toPosixRel(candidate);
  }
  try {
    const pkgs = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.pkg'));
    return pkgs.length === 1 ? pkgs[0] : null;
  } catch {
    return null;
  }
}

export async function readProject(dir) {
  const pjPath = join(dir, 'project.json');
  if (!(await pathExists(pjPath))) return null;
  try {
    const raw = await readFile(pjPath, 'utf8');
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;

    const declared = typeof obj.type === 'string' ? obj.type.trim().toLowerCase() : '';
    let file = typeof obj.file === 'string' && obj.file.trim() !== '' ? obj.file.trim() : null;
    let type;
    let slides = [];
    let slideIntervalMs = null;

    if (file) {
      if (declared === 'application') return null;
      const declaredKnown = declared !== '' && KINDS.includes(declared);
      type = declared ? (declaredKnown ? declared : 'scene') : inferType(file);
      if (declaredKnown && !entryExtAllowed(type, file)) return null;
      if (type === 'image') slides = [toPosixRel(file)];
    } else {
      const pic = await readPictureProject(dir, obj);
      if (!pic || !entryExtAllowed('image', pic.file)) return null;
      file = pic.file;
      slides = pic.slides;
      slideIntervalMs = pic.slideIntervalMs;
      type = 'image';
    }

    const declaredSafe = typeof file === 'string' && isContainedLexical(dir, resolve(dir, file));
    const mainFile = type === 'scene'
      ? await resolveSceneMainFile(dir, declaredSafe ? file : null)
      : (declaredSafe ? toPosixRel(file) : null);
    if (!mainFile) return null;

    const fileAbs = resolve(dir, mainFile);
    if (!isContainedLexical(dir, fileAbs)) return null;
    const fileStat = await statOrNull(fileAbs);
    if (!fileStat || !fileStat.isFile()) return null;
    if (!isContainedRealSync(dir, fileAbs)) return null;

    const safeSlides = [];
    if (Array.isArray(slides) && slides.length) {
      for (const s of slides) {
        if (typeof s !== 'string') continue;
        const abs = resolve(dir, s);
        if (!isContainedLexical(dir, abs)) continue;
        if (!(await isFileP(abs))) continue;
        if (!isContainedRealSync(dir, abs)) continue;
        safeSlides.push(toPosixRel(s));
      }
    }

    const previewRel = (typeof obj.preview === 'string' && obj.preview.trim() ? obj.preview.trim() : null)
      || (type === 'image' ? mainFile : null);
    let previewAbs = null;
    if (previewRel) {
      const candidate = resolve(dir, previewRel);
      if (isContainedLexical(dir, candidate) && (await isFileP(candidate)) && isContainedRealSync(dir, candidate)) {
        previewAbs = candidate;
      }
    }

    return {
      rawId: basename(dir),
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : basename(dir),
      type,
      dirAbs: dir,
      mainFile,
      fileAbs,
      fileSize: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
      previewAbs,
      slides: safeSlides,
      slideIntervalMs,
      hasProperties: hasEditableProps(obj),
      contentRating: normalizeContentRating(obj.contentrating),
      schemeColor: schemeToCss(obj?.general?.properties?.schemecolor?.value),
      own: false,
    };
  } catch {
    return null;
  }
}

async function readUploadMeta(uploadDir) {
  try {
    const raw = await readFile(join(uploadDir, '.meta.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function scanUploads(uploadDir) {
  if (!uploadDir || !(await isDirectoryP(uploadDir))) return [];
  const meta = await readUploadMeta(uploadDir);
  let dirents;
  try {
    dirents = await readdir(uploadDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const dirent of dirents) {
    const name = dirent.name;
    if (!name || name.startsWith('.') || name.endsWith('.tmp') || dirent.isSymbolicLink()) continue;
    const abs = join(uploadDir, name);
    if (dirent.isDirectory()) {
      const proj = await readProject(abs);
      if (proj) {
        results.push({
          ...proj,
          id: `up-dir:${name}`,
          source: 'upload',
          own: true,
        });
      }
    } else if (dirent.isFile()) {
      const ext = extOf(name);
      const isVideo = ENTRY_EXT_BY_KIND.video.has(ext);
      const isImage = ENTRY_EXT_BY_KIND.image.has(ext);
      if (!isVideo && !isImage) continue;
      if (!isContainedRealSync(uploadDir, abs)) continue;
      const st = await statOrNull(abs);
      if (!st || !st.isFile()) continue;
      const id = `up:${name}`;
      const m = meta[id] || meta[name] || {};
      const defaultTitle = name.replace(/\.[^.]+$/, '');
      results.push({
        id,
        rawId: name,
        title: typeof m.title === 'string' && m.title.trim() ? m.title.trim() : defaultTitle,
        type: isVideo ? 'video' : 'image',
        source: 'upload',
        dirAbs: uploadDir,
        mainFile: name,
        fileAbs: abs,
        fileSize: st.size,
        mtimeMs: st.mtimeMs,
        previewAbs: isImage ? abs : null,
        slides: isImage ? [name] : [],
        slideIntervalMs: null,
        hasProperties: false,
        contentRating: normalizeContentRating(m.contentRating || m.contentrating),
        schemeColor: null,
        own: true,
        isSingleFileUpload: true,
      });
    }
  }
  return results;
}

// ── WE config.json Playlists & Folders (strictly read-only) ─────────────────

let weConfigCache = null;

async function readWeConfig(weRoot) {
  if (!weRoot) return null;
  const configPath = join(weRoot, 'config.json');
  const st = await statOrNull(configPath);
  if (!st || !st.isFile()) return null;
  const stamp = `${Math.round(st.mtimeMs)}:${st.size}`;
  if (weConfigCache && weConfigCache.path === configPath && weConfigCache.stamp === stamp) {
    return weConfigCache.value;
  }
  try {
    const value = JSON.parse(await readFile(configPath, 'utf8'));
    weConfigCache = { path: configPath, stamp, value };
    return value;
  } catch {
    return null;
  }
}

function playlistRows(profile) {
  const general = profile?.general;
  if (!general || typeof general !== 'object') return [];
  if (Array.isArray(general.playlists) && general.playlists.length) return general.playlists;
  const selected = general.wallpaperconfig?.selectedwallpapers;
  if (!selected || typeof selected !== 'object') return [];
  return Object.values(selected)
    .map((monitor) => monitor?.playlist)
    .filter((pl) => pl && typeof pl === 'object');
}

export async function readPlaylists(weRoot) {
  const config = await readWeConfig(weRoot);
  if (!config || typeof config !== 'object') return [];
  const result = [];
  const seen = new Set();
  for (const [profileName, profile] of Object.entries(config)) {
    for (const [index, row] of playlistRows(profile).entries()) {
      const items = Array.isArray(row.items)
        ? row.items.filter((item) => typeof item === 'string' && item.trim())
        : [];
      if (!items.length) continue;
      const name = typeof row.name === 'string' && row.name.trim()
        ? row.name.trim()
        : `Playlist ${index + 1}`;
      const sig = `${name}\0${items.join('\0')}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const settings = row.settings && typeof row.settings === 'object' ? row.settings : {};
      result.push({
        id: Buffer.from(`${profileName}\0${index}\0${name}`, 'utf8').toString('base64url'),
        name,
        rawItems: items,
        order: settings.order === 'random' ? 'random' : 'sequential',
        delay: typeof settings.delay === 'number' ? settings.delay : null,
      });
    }
  }
  return result;
}

export function resolvePlaylistEntryId(rawPath, byPath, byRawId) {
  const exact = byPath.get(pathKey(rawPath));
  if (exact) return exact;
  const wsMatch = /[\\/]431960[\\/]([^\\/]+)(?:[\\/]|$)/i.exec(rawPath);
  if (wsMatch && byRawId.has(wsMatch[1])) return byRawId.get(wsMatch[1]);
  const folderMatch = /[\\/]([^\\/]+)[\\/][^\\/]+$/i.exec(rawPath);
  if (folderMatch && byRawId.has(folderMatch[1])) return byRawId.get(folderMatch[1]);
  return null;
}

/**
 * Create a wallpaper scanner for Steam WE directories + user uploads.
 * @param {object} [defaults]
 * @param {string|null} [defaults.weRoot]
 * @param {string[]} [defaults.workshopDirs]
 * @param {string|null} [defaults.uploadDir]
 */
export function createWallpaperScanner(defaults = {}) {
  async function collectScanRoots(opts = {}) {
    const weRoot = opts.weRoot !== undefined ? opts.weRoot : defaults.weRoot;
    const workshopDirs = opts.workshopDirs !== undefined ? opts.workshopDirs : (defaults.workshopDirs || []);
    const roots = [];
    if (weRoot) {
      const defDir = join(weRoot, 'projects', 'defaultprojects');
      if (await isDirectoryP(defDir)) roots.push({ dir: defDir, source: 'default', prefix: 'def' });
      const myDir = join(weRoot, 'projects', 'myprojects');
      if (await isDirectoryP(myDir)) roots.push({ dir: myDir, source: 'myprojects', prefix: 'my' });
    }
    for (const ws of workshopDirs || []) {
      if (ws && (await isDirectoryP(ws))) {
        roots.push({ dir: ws, source: 'workshop', prefix: 'ws' });
      }
    }
    return roots;
  }

  async function scanSignature(opts = {}) {
    const weRoot = opts.weRoot !== undefined ? opts.weRoot : defaults.weRoot;
    const uploadDir = opts.uploadDir !== undefined ? opts.uploadDir : defaults.uploadDir;
    const roots = await collectScanRoots(opts);
    const h = createHash('sha1');
    h.update('agwe-scan-v1\0');
    h.update(String(weRoot || ''));
    h.update('\0');
    for (const r of roots) {
      const st = await statOrNull(r.dir);
      const visSt = await statOrNull(join(r.dir, 'visibility.json'));
      h.update(`${r.dir}\0${st ? `${Math.round(st.mtimeMs)}:${st.size}` : 'missing'}\0${visSt ? `${Math.round(visSt.mtimeMs)}:${visSt.size}` : 'none'}\0`);
    }
    if (uploadDir) {
      const st = await statOrNull(uploadDir);
      const metaSt = await statOrNull(join(uploadDir, '.meta.json'));
      h.update(`up:${uploadDir}\0${st ? `${Math.round(st.mtimeMs)}:${st.size}` : 'missing'}\0${metaSt ? `${Math.round(metaSt.mtimeMs)}:${metaSt.size}` : 'none'}\0`);
    }
    return h.digest('hex');
  }

  async function scan(opts = {}) {
    const weRoot = opts.weRoot !== undefined ? opts.weRoot : defaults.weRoot;
    const uploadDir = opts.uploadDir !== undefined ? opts.uploadDir : defaults.uploadDir;
    const roots = await collectScanRoots(opts);

    const candidateDirs = [];
    for (const root of roots) {
      // Support custom directory pointing directly at a single wallpaper folder containing project.json
      if (await pathExists(join(root.dir, 'project.json'))) {
        candidateDirs.push({ dir: root.dir, source: root.source, prefix: root.prefix });
        continue;
      }
      let names;
      try {
        names = await readdir(root.dir);
      } catch {
        continue;
      }
      const hidden = await hiddenEntryNames(root.dir);
      for (const name of names) {
        if (!name || name.startsWith('.') || hidden.has(name) || hidden.has(name.replace(/\\/g, '/'))) continue;
        const dir = join(root.dir, name);
        if (await isDirectoryP(dir)) {
          candidateDirs.push({ dir, source: root.source, prefix: root.prefix });
        }
      }
    }

    const foundById = new Map();
    for (let i = 0; i < candidateDirs.length; i += SCAN_CHUNK) {
      const chunk = candidateDirs.slice(i, i + SCAN_CHUNK);
      const batch = await Promise.all(
        chunk.map(async (c) => {
          const proj = await readProject(c.dir);
          if (!proj) return null;
          return {
            ...proj,
            id: `${c.prefix}:${proj.rawId}`,
            source: c.source,
            own: false,
          };
        }),
      );
      for (const item of batch) {
        if (item && !foundById.has(item.id)) {
          foundById.set(item.id, item);
        }
      }
    }

    const uploads = await scanUploads(uploadDir);
    for (const up of uploads) {
      if (!foundById.has(up.id)) foundById.set(up.id, up);
    }

    const entries = [...foundById.values()].sort((a, b) =>
      (a.title || '').localeCompare(b.title || ''));

    // Resolve playlists against scanned items
    const byPath = new Map();
    const byRawId = new Map();
    for (const entry of entries) {
      byPath.set(pathKey(entry.fileAbs), entry.id);
      byPath.set(pathKey(join(entry.dirAbs, 'project.json')), entry.id);
      if (!byRawId.has(entry.rawId)) byRawId.set(entry.rawId, entry.id);
    }

    const rawPlaylists = await readPlaylists(weRoot);
    const playlists = rawPlaylists.map((pl) => {
      const itemIds = [];
      const seen = new Set();
      for (const rawPath of pl.rawItems) {
        const id = resolvePlaylistEntryId(rawPath, byPath, byRawId);
        if (id && !seen.has(id)) {
          seen.add(id);
          itemIds.push(id);
        }
      }
      return {
        id: pl.id,
        name: pl.name,
        order: pl.order,
        delay: pl.delay,
        items: itemIds,
        wallpaperIds: itemIds,
        total: itemIds.length,
        unresolvedCount: Math.max(0, pl.rawItems.length - itemIds.length),
      };
    });

    const byType = { video: 0, scene: 0, web: 0, image: 0 };
    const bySource = { workshop: 0, default: 0, myprojects: 0, upload: 0 };
    for (const e of entries) {
      if (e.type in byType) byType[e.type] += 1;
      if (e.source in bySource) bySource[e.source] += 1;
    }

    return {
      entries,
      playlists,
      stats: {
        total: entries.length,
        byType,
        bySource,
      },
    };
  }

  return {
    scan,
    readProject,
    readPlaylists,
    resolveSceneMainFile,
    listSlideImages,
    scanSignature,
  };
}
