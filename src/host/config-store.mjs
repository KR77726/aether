import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_SETTINGS,
  BUILTIN_GLASS_PRESETS,
  sanitizeSettings,
} from '../shared/settings-schema.js';

const GLASS_SETTING_KEYS = Object.freeze([
  'glassPresetId',
  'glassEnabled',
  'glassBlur',
  'glassOpacity',
  'glassSaturation',
  'glassBorderOpacity',
  'glassSpecular',
  'glassScrim',
  'glassTintDark',
  'glassTintLight',
  'readabilityFloor',
  'sidebarGlassMode',
  'composerGlassOpacity',
  'cardGlassOpacity',
  'panelAccentColor',
]);

const PRESET_VALUE_KEYS = Object.freeze([
  'glassEnabled',
  'glassBlur',
  'glassOpacity',
  'glassSaturation',
  'glassBorderOpacity',
  'glassSpecular',
  'glassScrim',
  'glassTintDark',
  'glassTintLight',
  'readabilityFloor',
  'sidebarGlassMode',
  'composerGlassOpacity',
  'cardGlassOpacity',
]);

const BUILTIN_PRESET_IDS = new Set(BUILTIN_GLASS_PRESETS.map((p) => p.id));
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_WEB_STORAGE_BYTES = 256 * 1024;
const WEB_STORAGE_MAX_WRITES_PER_SEC = 20;
const MAX_PROPS_BYTES = 128 * 1024;
const MAX_DIAG_LINES = 500;
const WIN_RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EEXIST']);

export function resolveDefaultDataDir(env = process.env, homeDir = os.homedir()) {
  const fromEnv = typeof env?.AG_WE_DATA_DIR === 'string' ? env.AG_WE_DATA_DIR.trim() : '';
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(homeDir, '.antigravity-wallpaper-engine');
}

function makeCodedError(message, code, status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

async function assertNotSymlinkAsync(targetPath) {
  try {
    const st = await fs.promises.lstat(targetPath);
    if (st.isSymbolicLink()) {
      throw makeCodedError(`Refusing symbolic link target: ${targetPath}`, 'SYMLINK_FORBIDDEN', 400);
    }
    return st;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

export async function writeFileAtomic(targetPath, content, { mode = 0o600 } = {}) {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  await fs.promises.mkdir(dir, { recursive: true });
  await assertNotSymlinkAsync(resolved);

  const base = path.basename(resolved);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fh = null;
  try {
    fh = await fs.promises.open(tmpPath, 'wx', mode);
    await fh.writeFile(content, 'utf8');
    try {
      await fh.sync();
    } catch {
      // Some virtual filesystems ignore fsync on regular files
    }
    await fh.close();
    fh = null;
  } catch (err) {
    if (fh !== null) {
      try { await fh.close(); } catch {}
    }
    try { await fs.promises.unlink(tmpPath); } catch {}
    throw err;
  }

  try {
    await assertNotSymlinkAsync(resolved);
    let lastErr = null;
    const delays = [15, 35, 75, 140];
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        await fs.promises.rename(tmpPath, resolved);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const retryable = process.platform === 'win32' && WIN_RETRYABLE_RENAME_CODES.has(err?.code);
        if (!retryable || attempt === delays.length) {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    try { await fs.promises.unlink(tmpPath); } catch {}
    throw err;
  }
}

export async function writeJsonAtomic(targetPath, data) {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  await writeFileAtomic(targetPath, text);
}

function readJsonSyncSafe(filePath, fallback = null) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function makePropsFileName(wallpaperId) {
  const raw = String(wallpaperId || '').trim();
  if (!raw || raw.length > 256) {
    throw makeCodedError('Invalid wallpaper id', 'INVALID_WALLPAPER_ID', 400);
  }
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
  const slug = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || 'item';
  return `${slug}_${hash}.json`;
}

function validateStorageToken(token) {
  const tok = String(token || '').trim();
  if (!SAFE_TOKEN_RE.test(tok)) {
    throw makeCodedError('Invalid web storage token', 'INVALID_TOKEN', 400);
  }
  return tok;
}

function sanitizePresetValues(values) {
  const sanitized = sanitizeSettings(values && typeof values === 'object' ? values : {});
  const out = {};
  for (const key of PRESET_VALUE_KEYS) {
    out[key] = sanitized[key];
  }
  return out;
}

function sanitizeUserPresetRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 64) : '';
  if (!id || !name || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || BUILTIN_PRESET_IDS.has(id)) {
    return null;
  }
  return {
    id,
    name,
    builtin: false,
    values: sanitizePresetValues(raw.values),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
  };
}

export function createConfigStore({ dataDir } = {}) {
  const rootDir = path.resolve(dataDir || resolveDefaultDataDir());
  const cacheDir = path.join(rootDir, 'cache');
  const uploadsDir = path.join(rootDir, 'uploads');
  const liveFramesDir = path.join(rootDir, 'live-frames');
  const overridesDir = path.join(rootDir, 'overrides');
  const webStorageDir = path.join(rootDir, 'web-storage');
  const presetsDir = path.join(rootDir, 'glass-presets');
  const propsDir = path.join(rootDir, 'props');

  for (const dir of [
    rootDir,
    cacheDir,
    uploadsDir,
    liveFramesDir,
    overridesDir,
    webStorageDir,
    presetsDir,
    propsDir,
  ]) {
    ensureDirSync(dir);
  }

  const settingsFile = path.join(rootDir, 'settings.json');
  const presetsFile = path.join(presetsDir, 'presets.json');

  // Serialized per-file write queues prevent concurrent writes from clobbering each other.
  const writeQueues = new Map();
  function enqueueWrite(key, task) {
    const prev = writeQueues.get(key) || Promise.resolve();
    const next = prev.then(() => task(), () => task());
    const settled = next.catch(() => {});
    writeQueues.set(key, settled);
    settled.finally(() => {
      if (writeQueues.get(key) === settled) {
        writeQueues.delete(key);
      }
    });
    return next;
  }

  let currentSettings = sanitizeSettings(readJsonSyncSafe(settingsFile, null));

  let userPresets = (() => {
    const raw = readJsonSyncSafe(presetsFile, []);
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const clean = sanitizeUserPresetRecord(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push(clean);
    }
    return out;
  })();

  const propsCache = new Map();
  const webStorageCache = new Map();
  const webStorageWriteHistory = new Map();
  const diagLines = [];

  function getSettings() {
    return cloneJson(currentSettings);
  }

  function updateSettings(patch) {
    return enqueueWrite('settings', async () => {
      const next = sanitizeSettings(patch, currentSettings);
      await writeJsonAtomic(settingsFile, next);
      currentSettings = next;
      return cloneJson(currentSettings);
    });
  }

  function resetSettings(scope = 'all') {
    return enqueueWrite('settings', async () => {
      const normalized = String(scope || 'all').trim();
      let next;
      if (normalized === 'glass') {
        const glassPatch = {};
        for (const key of GLASS_SETTING_KEYS) {
          glassPatch[key] = DEFAULT_SETTINGS[key];
        }
        next = sanitizeSettings(glassPatch, currentSettings);
      } else if (normalized === 'failedLive') {
        next = sanitizeSettings({ failedLiveIds: [] }, currentSettings);
      } else {
        next = sanitizeSettings(null);
      }
      await writeJsonAtomic(settingsFile, next);
      currentSettings = next;
      return cloneJson(currentSettings);
    });
  }

  function getPresets() {
    const builtins = BUILTIN_GLASS_PRESETS.map((p) => cloneJson(p));
    const customs = userPresets.map((p) => cloneJson(p));
    return [...builtins, ...customs];
  }

  function savePreset({ id, name, values } = {}) {
    return enqueueWrite('presets', async () => {
      const cleanName = typeof name === 'string' ? name.trim().slice(0, 64) : '';
      if (!cleanName) {
        throw makeCodedError('Preset name is required', 'INVALID_PRESET_NAME', 400);
      }

      let cleanId = typeof id === 'string' ? id.trim().slice(0, 64) : '';
      if (cleanId) {
        if (BUILTIN_PRESET_IDS.has(cleanId)) {
          throw makeCodedError(`Cannot overwrite built-in preset: ${cleanId}`, 'BUILTIN_PRESET', 403);
        }
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(cleanId)) {
          throw makeCodedError('Invalid preset id', 'INVALID_PRESET_ID', 400);
        }
      } else {
        const slug = cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 24);
        cleanId = `user-${slug || 'glass'}-${crypto.randomBytes(4).toString('hex')}`;
      }

      const record = {
        id: cleanId,
        name: cleanName,
        builtin: false,
        values: sanitizePresetValues(values),
        updatedAt: Date.now(),
      };

      const nextList = userPresets.filter((p) => p.id !== cleanId);
      nextList.push(record);
      if (nextList.length > 100) {
        nextList.splice(0, nextList.length - 100);
      }
      await writeJsonAtomic(presetsFile, nextList);
      userPresets = nextList;
      return cloneJson(record);
    });
  }

  function deletePreset(id) {
    return enqueueWrite('presets', async () => {
      const cleanId = String(id || '').trim();
      if (!cleanId) {
        throw makeCodedError('Preset id is required', 'INVALID_PRESET_ID', 400);
      }
      if (BUILTIN_PRESET_IDS.has(cleanId)) {
        throw makeCodedError(`Cannot delete built-in preset: ${cleanId}`, 'BUILTIN_PRESET', 403);
      }
      const before = userPresets.length;
      const nextList = userPresets.filter((p) => p.id !== cleanId);
      if (nextList.length === before) {
        return { deleted: false, id: cleanId };
      }
      await writeJsonAtomic(presetsFile, nextList);
      userPresets = nextList;
      return { deleted: true, id: cleanId };
    });
  }

  function getProps(id) {
    const fileName = makePropsFileName(id);
    if (propsCache.has(fileName)) {
      return cloneJson(propsCache.get(fileName));
    }
    const filePath = path.join(propsDir, fileName);
    const parsed = readJsonSyncSafe(filePath, {});
    const safe = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    propsCache.set(fileName, safe);
    return cloneJson(safe);
  }

  function setProps(id, values) {
    const fileName = makePropsFileName(id);
    const filePath = path.join(propsDir, fileName);
    return enqueueWrite(`props:${fileName}`, async () => {
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        throw makeCodedError('Props values must be a plain object', 'INVALID_PROPS', 400);
      }
      const current = propsCache.has(fileName)
        ? propsCache.get(fileName)
        : (readJsonSyncSafe(filePath, {}) || {});
      const merged = { ...current };
      for (const [k, v] of Object.entries(values)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (v === undefined) delete merged[k];
        else merged[k] = v;
      }
      const serialized = JSON.stringify(merged, null, 2);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_PROPS_BYTES) {
        throw makeCodedError('Props payload exceeds maximum size (128KB)', 'PROPS_TOO_LARGE', 413);
      }
      await writeFileAtomic(filePath, `${serialized}\n`);
      propsCache.set(fileName, merged);
      return cloneJson(merged);
    });
  }

  function resetProps(id) {
    const fileName = makePropsFileName(id);
    const filePath = path.join(propsDir, fileName);
    return enqueueWrite(`props:${fileName}`, async () => {
      propsCache.set(fileName, {});
      try {
        await assertNotSymlinkAsync(filePath);
        await fs.promises.unlink(filePath);
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err;
      }
      return {};
    });
  }

  function getWebStorage(token) {
    const tok = validateStorageToken(token);
    if (webStorageCache.has(tok)) {
      return cloneJson(webStorageCache.get(tok));
    }
    const filePath = path.join(webStorageDir, `${tok}.json`);
    const parsed = readJsonSyncSafe(filePath, {});
    const safe = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    webStorageCache.set(tok, safe);
    return cloneJson(safe);
  }

  function saveWebStorage(token, data) {
    const tok = validateStorageToken(token);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return Promise.reject(makeCodedError('Web storage payload must be a plain object', 'INVALID_WEB_STORAGE', 400));
    }

    const now = Date.now();
    const recent = (webStorageWriteHistory.get(tok) || []).filter((ts) => now - ts < 1000);
    if (recent.length >= WEB_STORAGE_MAX_WRITES_PER_SEC) {
      webStorageWriteHistory.set(tok, recent);
      return Promise.reject(makeCodedError('Web storage rate limit exceeded (max 20/s)', 'RATE_LIMITED', 429));
    }
    recent.push(now);
    webStorageWriteHistory.set(tok, recent);

    const sanitized = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (v !== undefined) sanitized[k] = v;
    }

    const serialized = JSON.stringify(sanitized);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > MAX_WEB_STORAGE_BYTES) {
      return Promise.reject(makeCodedError('Web storage exceeds 256KB limit', 'STORAGE_TOO_LARGE', 413));
    }

    const filePath = path.join(webStorageDir, `${tok}.json`);
    return enqueueWrite(`webstorage:${tok}`, async () => {
      await writeFileAtomic(filePath, serialized);
      webStorageCache.set(tok, sanitized);
      return { ok: true, bytes };
    });
  }

  function appendDiag(tag, msg, level = 'info') {
    const cleanLevel = ['debug', 'info', 'warn', 'error'].includes(String(level || '').toLowerCase())
      ? String(level).toLowerCase()
      : 'info';
    const entry = {
      ts: Date.now(),
      level: cleanLevel,
      tag: String(tag || 'host').trim().slice(0, 64) || 'host',
      msg: String(msg ?? '').slice(0, 1000),
    };
    diagLines.push(entry);
    if (diagLines.length > MAX_DIAG_LINES) {
      diagLines.splice(0, diagLines.length - MAX_DIAG_LINES);
    }
    return entry;
  }

  function getDiagLines(limit = MAX_DIAG_LINES) {
    const n = Math.max(1, Math.min(MAX_DIAG_LINES, Number(limit) || MAX_DIAG_LINES));
    return diagLines.slice(-n).map((entry) => ({ ...entry }));
  }

  const dirs = Object.freeze({
    dataDir: rootDir,
    cacheDir,
    uploadsDir,
    liveFramesDir,
    overridesDir,
    webStorageDir,
    presetsDir,
    propsDir,
  });

  return {
    dirs,
    dataDir: rootDir,
    cacheDir,
    uploadsDir,
    liveFramesDir,
    overridesDir,
    webStorageDir,
    presetsDir,
    propsDir,

    getSettings,
    updateSettings,
    resetSettings,
    getPresets,
    savePreset,
    deletePreset,
    getProps,
    setProps,
    resetProps,
    getWebStorage,
    saveWebStorage,
    appendDiag,
    getDiagLines,
  };
}
