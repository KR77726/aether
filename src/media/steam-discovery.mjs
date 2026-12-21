/**
 * Steam & Wallpaper Engine installation discovery (Windows-first, zero-block async).
 *
 * Discovery order:
 *   1. AG_WE_STEAM_ROOT env override (comma/semicolon separated)
 *   2. Windows Registry HKCU\Software\Valve\Steam -> SteamPath (async reg.exe, 5s timeout)
 *   3. Common Steam/SteamLibrary locations + caller-provided customDirs
 *
 * Parses libraryfolders.vdf (Valve KeyValues) to discover all Steam libraries owning
 * Wallpaper Engine (appid 431960), locates the wallpaper_engine installation root
 * (supporting both classic root executables and newer distribution/ layout), and caches
 * results for 60s with inflight deduplication and manual invalidation.
 */

import { execFile } from 'node:child_process';
import { access, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, normalize, resolve } from 'node:path';

export const WE_APPID = '431960';

const STEAM_PROBE_TTL_MS = 60 * 1000;

function getCommonSteamDirs() {
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files (x86)\\Steam',
      'C:\\Program Files\\Steam',
      'D:\\Steam',
      'D:\\SteamLibrary',
      'D:\\Program Files (x86)\\Steam',
      'E:\\Steam',
      'E:\\SteamLibrary',
      'F:\\SteamLibrary',
      'G:\\SteamLibrary',
    ];
  }
  const home = homedir();
  if (process.platform === 'darwin') {
    return [
      join(home, 'Library', 'Application Support', 'Steam'),
    ];
  }
  return [
    join(home, '.local', 'share', 'Steam'),
    join(home, '.steam', 'steam'),
    join(home, '.steam', 'root'),
    join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
  ];
}

const COMMON_STEAM_DIRS = getCommonSteamDirs();

const WE_INSTALL_MARKERS = [
  'wallpaper32.exe',
  'wallpaper64.exe',
  join('distribution', 'wallpaper32.exe'),
  join('distribution', 'wallpaper64.exe'),
  join('distribution', 'version.json'),
  join('projects', 'defaultprojects'),
  join('projects', 'myprojects'),
];

async function dirContainsProjectSubdirs(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    let checked = 0;
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      checked += 1;
      if (await pathExists(join(dir, ent.name, 'project.json'))) return true;
      if (checked >= 60) break;
    }
  } catch { /* ignore */ }
  return false;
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

function dedupePaths(paths) {
  const seen = new Set();
  const out = [];
  for (const raw of paths) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().replace(/^["']|["']$/g, '');
    if (!trimmed) continue;
    const norm = normalize(trimmed).replace(/[\\/]+$/, '');
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

function querySteamRegistry() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const regExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  return new Promise((done) => {
    try {
      execFile(
        regExe,
        ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 },
        (err, stdout) => {
          if (err || !stdout) {
            done(null);
            return;
          }
          const match = /SteamPath\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(stdout);
          done(match ? normalize(match[1].trim()) : null);
        },
      );
    } catch {
      done(null);
    }
  });
}

function readEnvSteamRoots() {
  const raw = (process.env.AG_WE_STEAM_ROOT || '').trim();
  if (!raw) return [];
  return raw
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parse Valve KeyValues libraryfolders.vdf to extract library paths that own `appid`.
 * Also returns all declared library paths as a fallback for WE install detection.
 */
export function parseLibraryFoldersVdf(text, appid = WE_APPID) {
  const owning = [];
  const all = [];
  if (typeof text !== 'string' || !text) return { owning, all };

  let depth = 0;
  let inLibraryEntry = false;
  let inAppsBlock = false;
  let currentPath = null;
  let currentOwnsApp = false;
  let pendingKey = null;

  const commitLibrary = () => {
    if (currentPath) {
      all.push(currentPath);
      if (currentOwnsApp) owning.push(currentPath);
    }
    currentPath = null;
    currentOwnsApp = false;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;

    if (line === '{') {
      depth += 1;
      if (depth === 2) {
        inLibraryEntry = true;
        currentPath = null;
        currentOwnsApp = false;
      } else if (depth === 3 && inLibraryEntry && pendingKey === 'apps') {
        inAppsBlock = true;
      }
      pendingKey = null;
      continue;
    }

    if (line === '}') {
      if (depth === 3 && inAppsBlock) {
        inAppsBlock = false;
      } else if (depth === 2 && inLibraryEntry) {
        commitLibrary();
        inLibraryEntry = false;
      }
      depth = Math.max(0, depth - 1);
      pendingKey = null;
      continue;
    }

    // Key-value pair: "key" "value"
    const kv = /^"([^"]+)"\s+"([^"]*)"/.exec(line);
    if (kv) {
      const key = kv[1];
      const val = kv[2].replace(/\\\\/g, '\\');
      if (inLibraryEntry && depth === 2 && key.toLowerCase() === 'path') {
        currentPath = normalize(val);
      } else if (inAppsBlock && key === appid) {
        currentOwnsApp = true;
      }
      pendingKey = null;
      continue;
    }

    // Section header key: "0" or "apps"
    const sec = /^"([^"]+)"$/.exec(line);
    if (sec) {
      pendingKey = sec[1].toLowerCase();
    }
  }

  return {
    owning: dedupePaths(owning),
    all: dedupePaths(all),
  };
}

async function readVdfLibraries(vdfPath) {
  try {
    const text = await readFile(vdfPath, 'utf8');
    return parseLibraryFoldersVdf(text, WE_APPID);
  } catch {
    return { owning: [], all: [] };
  }
}

export async function isWallpaperEngineRoot(dir) {
  if (!dir) return false;
  for (const marker of WE_INSTALL_MARKERS) {
    if (await pathExists(join(dir, marker))) return true;
  }
  return false;
}

/**
 * Create a cached Steam & Wallpaper Engine discovery service.
 * @param {object} [opts]
 * @param {string[] | (() => string[])} [opts.customDirs] Extra user-configured Steam or library roots
 */
export function createSteamDiscovery({ customDirs = [] } = {}) {
  let cache = null; // { at, key, result }
  let inflight = null;

  function resolveCustomDirs() {
    try {
      const list = typeof customDirs === 'function' ? customDirs() : customDirs;
      return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()) : [];
    } catch {
      return [];
    }
  }

  function cacheKeyFor() {
    const envKey = (process.env.AG_WE_STEAM_ROOT || '').trim();
    const custom = resolveCustomDirs().join('|');
    return `${envKey}\0${custom}`;
  }

  async function discoverRoots() {
    const key = cacheKeyFor();
    if (cache && cache.key === key && Date.now() - cache.at < STEAM_PROBE_TTL_MS) {
      return cache.result;
    }
    if (inflight && inflight.key === key) {
      return inflight.promise;
    }

    const promise = (async () => {
      const envRoots = readEnvSteamRoots();
      const customList = resolveCustomDirs();
      const regRoot = await querySteamRegistry();

      const probeDirs = dedupePaths([
        ...envRoots,
        ...customList,
        ...(regRoot ? [regRoot] : []),
        ...COMMON_STEAM_DIRS,
      ]);

      const vdfOwning = [];
      const vdfAll = [];
      for (const probe of probeDirs) {
        const vdfPath = join(probe, 'steamapps', 'libraryfolders.vdf');
        if (await pathExists(vdfPath)) {
          const parsed = await readVdfLibraries(vdfPath);
          vdfOwning.push(...parsed.owning);
          vdfAll.push(...parsed.all);
        }
      }

      // Build owning libraries list (confirmed by VDF or existing workshop content dir)
      const owningCandidates = dedupePaths([...vdfOwning, ...probeDirs, ...vdfAll]);
      const libraries = [];
      const workshopDirs = [];
      for (const lib of owningCandidates) {
        const wsDir = join(lib, 'steamapps', 'workshop', 'content', WE_APPID);
        if (await pathExists(wsDir)) {
          libraries.push(lib);
          workshopDirs.push(wsDir);
        } else if (vdfOwning.some((o) => o.toLowerCase() === lib.toLowerCase())) {
          libraries.push(lib);
        }
      }

      // Support customDirs pointing directly at:
      //  - a workshop 431960 content directory
      //  - a single Wallpaper Engine project directory (contains project.json directly)
      //  - ANY arbitrary folder containing Wallpaper Engine project subdirectories (e.g. portable/copied folders)
      //  - a secondary portable WE install directory (projects/defaultprojects or projects/myprojects)
      for (const dir of dedupePaths([...envRoots, ...customList])) {
        const abs = resolve(dir);
        if (!(await pathExists(abs))) continue;
        const low = abs.toLowerCase();
        if (
          low.endsWith(`\\${WE_APPID}`)
          || low.endsWith(`/${WE_APPID}`)
          || (await pathExists(join(abs, 'project.json')))
          || (await dirContainsProjectSubdirs(abs))
        ) {
          workshopDirs.push(abs);
        }
        for (const sub of [join(abs, 'projects', 'defaultprojects'), join(abs, 'projects', 'myprojects')]) {
          if (await pathExists(sub)) workshopDirs.push(sub);
        }
      }

      // Locate wallpaper_engine install root
      const weCandidates = [];
      for (const direct of dedupePaths([...envRoots, ...customList])) {
        weCandidates.push(direct);
      }
      for (const root of dedupePaths([...probeDirs, ...vdfOwning, ...vdfAll])) {
        weCandidates.push(join(root, 'steamapps', 'common', 'wallpaper_engine'));
      }
      weCandidates.push('C:\\Program Files (x86)\\Wallpaper Engine');

      let weRoot = null;
      for (const cand of dedupePaths(weCandidates)) {
        if (await isWallpaperEngineRoot(cand)) {
          weRoot = cand;
          break;
        }
      }

      const result = {
        weRoot,
        libraries: dedupePaths(libraries),
        workshopDirs: dedupePaths(workshopDirs),
        probeDirs,
      };
      cache = { at: Date.now(), key, result };
      return result;
    })();

    const entry = { key, promise };
    inflight = entry;
    try {
      return await promise;
    } finally {
      if (inflight === entry) inflight = null;
    }
  }

  async function locateWallpaperEngine() {
    const info = await discoverRoots();
    return info.weRoot;
  }

  async function owningLibraries() {
    const info = await discoverRoots();
    return [...info.libraries];
  }

  async function workshopDirs() {
    const info = await discoverRoots();
    return [...info.workshopDirs];
  }

  function invalidate() {
    cache = null;
    inflight = null;
  }

  return {
    locateWallpaperEngine,
    owningLibraries,
    workshopDirs,
    discoverRoots,
    invalidate,
  };
}
