/**
 * Auto-Rotation Controller & Pool Resolution.
 * Supports `all`, `favorites`, custom `group`, and Steam WE `playlist` pools,
 * `sequential` and non-repeating shuffled `random` orders, countdown, and prev/next navigation.
 */

function itemMatchesFilters(item, settings) {
  if (!item || !item.id) return false;
  const filterTypes = Array.isArray(settings.filterTypes) && settings.filterTypes.length
    ? settings.filterTypes
    : null;
  if (filterTypes) {
    const isUpload = item.source === 'upload';
    const typeOk = filterTypes.includes(item.type) || (isUpload && filterTypes.includes('upload'));
    if (!typeOk) return false;
  }
  const filterRatings = Array.isArray(settings.filterRatings) && settings.filterRatings.length
    ? settings.filterRatings
    : null;
  if (filterRatings) {
    const rating = item.contentRating || 'unrated';
    if (!filterRatings.includes(rating)) return false;
  }
  return true;
}

function normalizePathKey(str) {
  return String(str || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function matchPlaylistEntry(entry, byId, items) {
  if (!entry) return null;
  const raw = String(entry).trim();
  if (!raw) return null;
  if (byId.has(raw)) return byId.get(raw);
  if (byId.has('ws:' + raw)) return byId.get('ws:' + raw);

  const norm = normalizePathKey(raw);
  const normNoProject = norm.replace(/\/project\.json$/i, '');
  for (const item of items) {
    if (!item) continue;
    const itemDir = normalizePathKey(item.dir);
    if (itemDir && (itemDir === norm || itemDir === normNoProject || normNoProject.endsWith('/' + itemDir))) {
      return item;
    }
    // Match numeric workshop ID inside path
    const m = /\/431960\/(\d+)(?:\/|$)/.exec(norm);
    if (m && item.id === `ws:${m[1]}`) return item;
  }
  return null;
}

/**
 * Pure function resolving the ordered list of WallpaperItem entries in the active rotation pool.
 *
 * @param {object} settings
 * @param {object} inventory
 * @returns {Array<object>}
 */
export function resolveRotationPool(settings = {}, inventory = {}) {
  const allItems = Array.isArray(inventory && inventory.items) ? inventory.items.filter((x) => x && x.id) : [];
  if (!allItems.length) return [];

  const byId = new Map();
  for (const item of allItems) byId.set(String(item.id), item);

  const source = settings.rotationSource || 'all';

  if (source === 'favorites') {
    const favIds = Array.isArray(settings.favorites) ? settings.favorites : [];
    const seen = new Set();
    const out = [];
    for (const id of favIds) {
      const key = String(id || '');
      const hit = byId.get(key);
      if (hit && !seen.has(key)) {
        seen.add(key);
        out.push(hit);
      }
    }
    return out;
  }

  if (source === 'group') {
    const groups = Array.isArray(settings.rotationGroups) ? settings.rotationGroups : [];
    const target = groups.find((g) => g && g.id === settings.rotationGroupId) || null;
    if (!target || !Array.isArray(target.items)) return [];
    const seen = new Set();
    const out = [];
    for (const id of target.items) {
      const key = String(id || '');
      const hit = byId.get(key);
      if (hit && !seen.has(key)) {
        seen.add(key);
        out.push(hit);
      }
    }
    return out;
  }

  if (source === 'playlist') {
    const playlists = Array.isArray(inventory && inventory.playlists) ? inventory.playlists : [];
    const targetName = String(settings.rotationPlaylistName || '');
    const pl = playlists.find((p) => p && String(p.name || '') === targetName) || null;
    if (!pl || !Array.isArray(pl.items)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of pl.items) {
      const hit = matchPlaylistEntry(entry, byId, allItems);
      if (hit && !seen.has(hit.id)) {
        seen.add(hit.id);
        out.push(hit);
      }
    }
    return out;
  }

  // Default: 'all' (respects library filters; falls back to all items only if filters excluded everything)
  const filtered = allItems.filter((item) => itemMatchesFilters(item, settings));
  return filtered.length ? filtered : allItems;
}

/**
 * Fisher-Yates shuffle returning a new array, placing `avoidFirstId` away from index 0 when possible.
 */
export function buildShuffledDeck(ids, avoidFirstId = '', rng = Math.random) {
  const arr = ids.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  if (arr.length > 1 && avoidFirstId && arr[0] === avoidFirstId) {
    const swapIdx = arr.length - 1;
    const tmp = arr[0];
    arr[0] = arr[swapIdx];
    arr[swapIdx] = tmp;
  }
  return arr;
}

/**
 * Creates the auto-rotation controller.
 *
 * @param {object} opts
 * @param {() => object} opts.getSettings
 * @param {() => object} opts.getInventory
 * @param {(item: object, meta: { direction: 'next'|'prev'|'auto' }) => void} opts.onSelectWallpaper
 * @param {(state: object) => void} [opts.onStateChange]
 * @param {() => number} [opts.rng]
 * @param {() => number} [opts.now]
 */
export function createRotationController(opts = {}) {
  const getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({});
  const getInventory = typeof opts.getInventory === 'function' ? opts.getInventory : () => ({ items: [] });
  const onSelectWallpaper = typeof opts.onSelectWallpaper === 'function' ? opts.onSelectWallpaper : () => {};
  const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : () => {};
  const rng = typeof opts.rng === 'function' ? opts.rng : Math.random;
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;

  let destroyed = false;
  let externallyPaused = false;
  let tickTimer = 0;

  let deck = [];
  let deckSignature = '';
  const history = [];
  const HISTORY_MAX = 60;

  let lastIntervalSec = 0;
  let remainingMs = 0;
  let lastTickAt = 0;

  function currentPool(fallbackToAll = false) {
    const settings = getSettings() || {};
    const inventory = getInventory() || {};
    const pool = resolveRotationPool(settings, inventory);
    if (pool.length > 0 || !fallbackToAll) return pool;
    const all = Array.isArray(inventory.items) ? inventory.items.filter((x) => x && x.id) : [];
    return all;
  }

  function ensureDeck(pool, currentId) {
    const ids = pool.map((x) => String(x.id));
    const sig = ids.join('\u0000');
    if (sig !== deckSignature) {
      deckSignature = sig;
      deck = buildShuffledDeck(ids, currentId, rng);
    } else if (deck.length === 0 && ids.length > 0) {
      deck = buildShuffledDeck(ids, currentId, rng);
    }
  }

  function pushHistory(id) {
    if (!id) return;
    if (history.length && history[history.length - 1] === id) return;
    history.push(id);
    if (history.length > HISTORY_MAX) history.shift();
  }

  function resetCountdown() {
    const settings = getSettings() || {};
    const sec = Math.max(10, Number(settings.rotationIntervalSec) || 300);
    lastIntervalSec = sec;
    remainingMs = sec * 1000;
    lastTickAt = nowFn();
  }

  function isTimerActive() {
    const settings = getSettings() || {};
    if (settings.enabled === false || settings.rotationEnabled !== true) return false;
    if (externallyPaused) return false;
    const pool = currentPool(false);
    return pool.length > 1;
  }

  function getState() {
    const pool = currentPool(false);
    const active = isTimerActive();
    return {
      active,
      paused: externallyPaused,
      poolSize: pool.length,
      nextInSec: active ? Math.max(0, Math.ceil(remainingMs / 1000)) : null,
    };
  }

  function emitState() {
    try { onStateChange(getState()); } catch { /* ignore */ }
  }

  function pickNextItem(pool, currentId, order) {
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];

    if (order === 'random') {
      ensureDeck(pool, currentId);
      const byId = new Map(pool.map((item) => [String(item.id), item]));
      let safety = pool.length + 2;
      while (safety-- > 0) {
        if (!deck.length) {
          deck = buildShuffledDeck(pool.map((x) => String(x.id)), currentId, rng);
        }
        const nextId = deck.shift();
        if (!nextId) continue;
        if (nextId === currentId && pool.length > 1) continue;
        const hit = byId.get(nextId);
        if (hit) return hit;
      }
      // Fallback: pick first item != currentId
      return pool.find((x) => String(x.id) !== currentId) || pool[0];
    }

    // Sequential order
    const idx = pool.findIndex((x) => String(x.id) === currentId);
    const nextIdx = idx >= 0 ? (idx + 1) % pool.length : 0;
    return pool[nextIdx];
  }

  function pickPrevItem(pool, currentId, order) {
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];

    if (order === 'random') {
      const byId = new Map(pool.map((item) => [String(item.id), item]));
      while (history.length > 0) {
        const prevId = history.pop();
        if (prevId && prevId !== currentId && byId.has(prevId)) {
          return byId.get(prevId);
        }
      }
    }

    const idx = pool.findIndex((x) => String(x.id) === currentId);
    const prevIdx = idx >= 0 ? (idx - 1 + pool.length) % pool.length : pool.length - 1;
    return pool[prevIdx];
  }

  function advance(direction) {
    if (destroyed) return null;
    const settings = getSettings() || {};
    const currentId = String(settings.wallpaperId || '');
    const order = settings.rotationOrder === 'sequential' ? 'sequential' : 'random';
    const isAuto = direction === 'auto';
    const pool = currentPool(!isAuto);
    if (!pool.length) return null;
    if (isAuto && pool.length < 2) return null;

    let chosen = null;
    if (direction === 'prev') {
      chosen = pickPrevItem(pool, currentId, order);
    } else {
      if (currentId) pushHistory(currentId);
      chosen = pickNextItem(pool, currentId, order);
    }

    resetCountdown();
    if (chosen) {
      try {
        onSelectWallpaper(chosen, { direction });
      } catch { /* ignore */ }
    }
    emitState();
    return chosen;
  }

  function onTick() {
    if (destroyed) return;
    const now = nowFn();
    const elapsed = lastTickAt > 0 ? Math.max(0, now - lastTickAt) : 1000;
    lastTickAt = now;

    if (!isTimerActive()) {
      stopTicker();
      emitState();
      return;
    }

    remainingMs = Math.max(0, remainingMs - elapsed);
    if (remainingMs <= 0) {
      advance('auto');
      return;
    }
    emitState();
  }

  function startTicker() {
    if (tickTimer || destroyed) return;
    lastTickAt = nowFn();
    tickTimer = setInterval(onTick, 1000);
  }

  function stopTicker() {
    if (!tickTimer) return;
    clearInterval(tickTimer);
    tickTimer = 0;
  }

  function sync() {
    if (destroyed) return getState();
    const settings = getSettings() || {};
    const sec = Math.max(10, Number(settings.rotationIntervalSec) || 300);
    if (sec !== lastIntervalSec || remainingMs <= 0) {
      lastIntervalSec = sec;
      remainingMs = sec * 1000;
      lastTickAt = nowFn();
    }
    if (isTimerActive()) {
      startTicker();
    } else {
      stopTicker();
    }
    emitState();
    return getState();
  }

  function pauseRotation(paused = true) {
    const next = Boolean(paused);
    if (externallyPaused === next) return getState();
    externallyPaused = next;
    if (externallyPaused) {
      stopTicker();
    } else if (isTimerActive()) {
      lastTickAt = nowFn();
      startTicker();
    }
    emitState();
    return getState();
  }

  function next() {
    return advance('next');
  }

  function prev() {
    return advance('prev');
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopTicker();
    deck = [];
    history.length = 0;
  }

  return {
    sync,
    next,
    prev,
    pauseRotation,
    resetCountdown,
    getState,
    destroy,
  };
}
