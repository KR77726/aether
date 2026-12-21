/**
 * Browser-side API client for Antigravity Wallpaper Engine Sidecar.
 * Handles loopback auth token injection, typed API calls, XHR upload progress,
 * and reconnecting SSE event subscription.
 */

import { API_ROUTES, TOKEN_HEADER } from '../shared/contracts.js';

function stripTrailingSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

function isSameOrigin(urlObj, baseObj) {
  return Boolean(urlObj && baseObj && urlObj.origin === baseObj.origin);
}

/**
 * Creates a typed client bound to the sidecar API server and independent media origin.
 *
 * @param {object} config
 * @param {string} config.apiBase
 * @param {string} [config.mediaOriginBase]
 * @param {string} [config.token]
 * @param {typeof fetch} [config.fetchImpl]
 * @param {typeof EventSource} [config.EventSourceImpl]
 */
export function createApiClient(config = {}) {
  const apiBase = stripTrailingSlash(config.apiBase || '');
  let mediaOriginBase = stripTrailingSlash(config.mediaOriginBase || '');
  const token = String(config.token || '');
  const fetchFn = config.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const EventSourceCtor = config.EventSourceImpl || (typeof EventSource === 'function' ? EventSource : null);

  let apiBaseUrl = null;
  try {
    if (apiBase) apiBaseUrl = new URL(apiBase);
  } catch {
    apiBaseUrl = null;
  }

  /**
   * Builds a full URL against apiBase with `?token=...` and optional extra query parameters.
   */
  function authUrl(path, extraParams) {
    const raw = String(path || '');
    let urlObj;
    try {
      if (/^https?:\/\//i.test(raw)) {
        urlObj = new URL(raw);
      } else {
        const normalizedPath = raw.startsWith('/') ? raw : '/' + raw;
        urlObj = new URL(apiBase + normalizedPath);
      }
    } catch {
      const sep = raw.includes('?') ? '&' : '?';
      const parts = [];
      if (token && !/[?&]token=/.test(raw)) parts.push('token=' + encodeURIComponent(token));
      if (extraParams && typeof extraParams === 'object') {
        for (const [k, v] of Object.entries(extraParams)) {
          if (v !== undefined && v !== null && v !== '') {
            parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
          }
        }
      }
      return parts.length ? raw + sep + parts.join('&') : raw;
    }

    if (token && !urlObj.searchParams.has('token')) {
      if (!apiBaseUrl || isSameOrigin(urlObj, apiBaseUrl)) {
        urlObj.searchParams.set('token', token);
      }
    }

    if (extraParams && typeof extraParams === 'object') {
      for (const [k, v] of Object.entries(extraParams)) {
        if (v !== undefined && v !== null && v !== '') {
          urlObj.searchParams.set(k, String(v));
        }
      }
    }
    return urlObj.toString();
  }

  /**
   * Resolves an item media/preview/scene URL safely, attaching auth token only when targeting apiBase.
   */
  function resolveUrl(urlOrPath, extraParams) {
    const raw = String(urlOrPath || '');
    if (!raw) return '';
    if (/^(data:|blob:)/i.test(raw)) return raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        const u = new URL(raw);
        if (apiBaseUrl && isSameOrigin(u, apiBaseUrl)) {
          return authUrl(raw, extraParams);
        }
        if (extraParams && typeof extraParams === 'object') {
          for (const [k, v] of Object.entries(extraParams)) {
            if (v !== undefined && v !== null && v !== '') {
              u.searchParams.set(k, String(v));
            }
          }
        }
        return u.toString();
      } catch {
        return raw;
      }
    }
    return authUrl(raw, extraParams);
  }

  function buildHeaders(extraHeaders) {
    const headers = {};
    if (token) headers[TOKEN_HEADER] = token;
    if (extraHeaders && typeof extraHeaders === 'object') {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) headers[k] = String(v);
      }
    }
    return headers;
  }

  async function requestRaw(path, opts = {}) {
    if (!fetchFn) {
      return { ok: false, status: 0, error: 'fetch unavailable', response: null };
    }
    const url = authUrl(path, opts.extraParams);
    const method = opts.method || 'GET';
    const headers = buildHeaders(opts.headers);

    let ctrl = null;
    let timer = 0;
    let signal = opts.signal;

    if (opts.timeoutMs && opts.timeoutMs > 0 && !signal && typeof AbortController === 'function') {
      ctrl = new AbortController();
      signal = ctrl.signal;
      timer = setTimeout(() => {
        try { ctrl.abort(); } catch { /* ignore */ }
      }, opts.timeoutMs);
    }

    try {
      const response = await fetchFn(url, {
        method,
        headers,
        body: opts.body,
        cache: 'no-store',
        signal,
      });
      return { ok: response.ok, status: response.status, response, error: response.ok ? '' : (response.statusText || `HTTP ${response.status}`) };
    } catch (err) {
      return { ok: false, status: 0, response: null, error: String((err && err.message) || err || 'Network error') };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function requestJson(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    let body = opts.body;
    if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await requestRaw(path, { ...opts, headers, body });
    if (!res.response) {
      return { ok: false, status: res.status, error: res.error };
    }
    let data = null;
    try {
      const text = await res.response.text();
      if (text) data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return {
        ...data,
        ok: res.ok && data.ok !== false,
        status: res.status,
        error: data.error || (res.ok ? '' : res.error),
      };
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      error: res.ok ? '' : res.error,
    };
  }

  // ── Typed Route Methods ────────────────────────────────────────────────────

  function getHealth() {
    return requestJson(API_ROUTES.HEALTH, { timeoutMs: 4000 });
  }

  function getSettings() {
    return requestJson(API_ROUTES.SETTINGS, { timeoutMs: 5000 });
  }

  function updateSettings(patch) {
    return requestJson(API_ROUTES.SETTINGS, {
      method: 'POST',
      body: { patch: patch && typeof patch === 'object' ? patch : {} },
      timeoutMs: 6000,
    });
  }

  function resetSettings(scope = 'all') {
    return requestJson(API_ROUTES.SETTINGS_RESET, {
      method: 'POST',
      body: { scope },
      timeoutMs: 6000,
    });
  }

  function getInventory() {
    return requestJson(API_ROUTES.INVENTORY, { timeoutMs: 15000 });
  }

  function rescanInventory() {
    return requestJson(API_ROUTES.INVENTORY_RESCAN, {
      method: 'POST',
      timeoutMs: 30000,
    });
  }

  function getTranscodeStatus(mediaToken, fpsCap) {
    const tok = encodeURIComponent(String(mediaToken || ''));
    return requestJson(`${API_ROUTES.TRANSCODE_STATUS}/${tok}`, {
      extraParams: fpsCap ? { fpsCap } : undefined,
      timeoutMs: 4000,
    });
  }

  function getScenePayloadProgress(mediaToken) {
    const mt = String(mediaToken || '');
    return requestJson(API_ROUTES.SCENE_PROGRESS, {
      extraParams: token ? { mediaToken: mt } : { token: mt, mediaToken: mt },
      timeoutMs: 3000,
    });
  }

  async function headSceneFrame(mediaToken) {
    const tok = encodeURIComponent(String(mediaToken || ''));
    const res = await requestRaw(`${API_ROUTES.SCENE_FRAME}/${tok}`, {
      method: 'HEAD',
      timeoutMs: 4000,
    });
    const headers = res.response && res.response.headers;
    const readHeader = (name) => (headers && typeof headers.get === 'function' ? headers.get(name) : null);
    const width = Number(readHeader('x-we-gpu-w')) || 0;
    const height = Number(readHeader('x-we-gpu-h')) || 0;
    const gpuFlag = readHeader('x-we-gpu');
    const exists = res.ok && res.status !== 204 && (gpuFlag !== '0');
    return {
      ok: res.ok,
      status: res.status,
      exists,
      isGpu: exists && (gpuFlag === '1' || width > 0),
      width,
      height,
      headers: headers || null,
    };
  }

  async function putSceneFrame(mediaToken, blob) {
    const tok = encodeURIComponent(String(mediaToken || ''));
    const contentType = (blob && blob.type) || 'image/png';
    return requestJson(`${API_ROUTES.SCENE_FRAME}/${tok}`, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: blob,
      timeoutMs: 15000,
    });
  }

  function deleteSceneFrame(mediaToken) {
    const tok = encodeURIComponent(String(mediaToken || ''));
    return requestJson(`${API_ROUTES.SCENE_FRAME}/${tok}`, {
      method: 'DELETE',
      timeoutMs: 5000,
    });
  }

  function getProps(id) {
    return requestJson(`${API_ROUTES.PROPS}/${encodeURIComponent(String(id || ''))}`, { timeoutMs: 5000 });
  }

  function setProps(id, values) {
    return requestJson(`${API_ROUTES.PROPS}/${encodeURIComponent(String(id || ''))}`, {
      method: 'POST',
      body: { values: values && typeof values === 'object' ? values : {} },
      timeoutMs: 5000,
    });
  }

  function resetProps(id) {
    return requestJson(`${API_ROUTES.PROPS}/${encodeURIComponent(String(id || ''))}`, {
      method: 'DELETE',
      timeoutMs: 5000,
    });
  }

  function uploadFile(file, title, onProgress) {
    if (!file) return Promise.resolve({ ok: false, status: 0, error: 'No file selected' });
    const filename = String(file.name || 'wallpaper');
    const cleanTitle = String(title || filename.replace(/\.[^.]+$/, '') || 'Custom Wallpaper');
    const url = authUrl(API_ROUTES.UPLOADS);

    if (typeof XMLHttpRequest === 'function') {
      return new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url, true);
        if (token) xhr.setRequestHeader(TOKEN_HEADER, token);
        xhr.setRequestHeader('X-AgWe-Filename', encodeURIComponent(filename));
        xhr.setRequestHeader('X-AgWe-Title', encodeURIComponent(cleanTitle));
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

        if (xhr.upload && typeof onProgress === 'function') {
          xhr.upload.onprogress = (ev) => {
            if (ev && ev.lengthComputable && ev.total > 0) {
              try { onProgress(Math.max(0, Math.min(1, ev.loaded / ev.total))); } catch { /* ignore */ }
            }
          };
        }

        xhr.onload = () => {
          let data = null;
          try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
          const ok = xhr.status >= 200 && xhr.status < 300 && (!data || data.ok !== false);
          if (ok && typeof onProgress === 'function') {
            try { onProgress(1); } catch { /* ignore */ }
          }
          resolve({
            ...(data && typeof data === 'object' ? data : {}),
            ok,
            status: xhr.status,
            error: (data && data.error) || (ok ? '' : `Upload failed (${xhr.status})`),
          });
        };

        xhr.onerror = () => resolve({ ok: false, status: 0, error: 'Upload network error' });
        xhr.onabort = () => resolve({ ok: false, status: 0, error: 'Upload aborted' });
        xhr.send(file);
      });
    }

    return requestJson(API_ROUTES.UPLOADS, {
      method: 'POST',
      headers: {
        'X-AgWe-Filename': encodeURIComponent(filename),
        'X-AgWe-Title': encodeURIComponent(cleanTitle),
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: file,
      timeoutMs: 120000,
    });
  }

  function deleteUpload(id) {
    return requestJson(`${API_ROUTES.UPLOADS}/${encodeURIComponent(String(id || ''))}`, {
      method: 'DELETE',
      timeoutMs: 8000,
    });
  }

  function getPresets() {
    return requestJson(API_ROUTES.PRESETS, { timeoutMs: 5000 });
  }

  function savePreset(preset) {
    return requestJson(API_ROUTES.PRESETS, {
      method: 'POST',
      body: preset && typeof preset === 'object' ? preset : {},
      timeoutMs: 5000,
    });
  }

  function deletePreset(id) {
    return requestJson(`${API_ROUTES.PRESETS}/${encodeURIComponent(String(id || ''))}`, {
      method: 'DELETE',
      timeoutMs: 5000,
    });
  }

  function getAudioSpectrum(opts = {}) {
    return requestJson(API_ROUTES.AUDIO_SPECTRUM, {
      timeoutMs: opts.timeoutMs || 2000,
      signal: opts.signal,
    });
  }

  function getNowPlaying() {
    return requestJson(API_ROUTES.NOW_PLAYING, { timeoutMs: 3000 });
  }

  function getNowPlayingArtworkUrl(cacheBust) {
    return authUrl(API_ROUTES.NOW_PLAYING_ARTWORK, cacheBust ? { t: cacheBust } : undefined);
  }

  async function fetchNowPlayingArtworkBlob(cacheBust) {
    const res = await requestRaw(API_ROUTES.NOW_PLAYING_ARTWORK, {
      extraParams: cacheBust ? { t: cacheBust } : undefined,
      timeoutMs: 4000,
    });
    if (!res.ok || !res.response || typeof res.response.blob !== 'function') return null;
    try {
      const blob = await res.response.blob();
      if (!blob || !blob.size) return null;
      return blob;
    } catch {
      return null;
    }
  }

  function controlMedia(action) {
    return requestJson(API_ROUTES.NOW_PLAYING_CONTROL, {
      method: 'POST',
      body: { action: String(action || '') },
      timeoutMs: 3000,
    });
  }

  function getOcclusion() {
    return requestJson(API_ROUTES.OCCLUSION, { timeoutMs: 2500 });
  }

  function getUpdateStatus() {
    return requestJson(API_ROUTES.UPDATE_STATUS, { timeoutMs: 4000 });
  }

  function checkUpdate() {
    return requestJson(API_ROUTES.UPDATE_CHECK, { method: 'POST', timeoutMs: 9000 });
  }

  function applyUpdate() {
    return requestJson(API_ROUTES.UPDATE_APPLY, { method: 'POST', timeoutMs: 60000 });
  }

  function getDiag() {
    return requestJson(API_ROUTES.DIAG, { timeoutMs: 4000 });
  }

  function postDiag(tag, msg, level = 'info') {
    return requestJson(API_ROUTES.DIAG, {
      method: 'POST',
      body: {
        tag: String(tag || 'client'),
        msg: String(msg || '').slice(0, 600),
        level: level === 'error' || level === 'warn' ? level : 'info',
      },
      timeoutMs: 3000,
    });
  }

  /**
   * Subscribes to Sidecar SSE stream (`/api/events`) with exponential backoff reconnect.
   */
  function subscribeEvents(onEvent) {
    let closed = false;
    let es = null;
    let reconnectTimer = 0;
    let backoffMs = 1000;
    const MAX_BACKOFF_MS = 15000;

    function dispatch(typeHint, rawData) {
      if (closed || typeof onEvent !== 'function') return;
      let payload = null;
      try {
        payload = rawData ? JSON.parse(rawData) : null;
      } catch {
        payload = { raw: rawData };
      }
      if (!payload || typeof payload !== 'object') return;
      if (typeHint && !payload.type) payload.type = typeHint;
      try {
        onEvent(payload);
      } catch { /* ignore subscriber errors */ }
    }

    function cleanupSource() {
      if (!es) return;
      try { es.close(); } catch { /* ignore */ }
      es = null;
    }

    function scheduleReconnect() {
      if (closed || reconnectTimer) return;
      const delay = backoffMs;
      backoffMs = Math.min(MAX_BACKOFF_MS, Math.round(backoffMs * 1.8));
      reconnectTimer = setTimeout(() => {
        reconnectTimer = 0;
        if (!closed) connect();
      }, delay);
    }

    function connect() {
      if (closed || !EventSourceCtor) return;
      cleanupSource();
      try {
        const url = authUrl('/api/events');
        es = new EventSourceCtor(url);
      } catch {
        scheduleReconnect();
        return;
      }

      es.onopen = () => {
        backoffMs = 1000;
      };

      es.onmessage = (ev) => {
        dispatch('', ev && ev.data);
      };

      const namedEvents = ['settings', 'inventory', 'props', 'presets', 'health', 'diag'];
      for (const evtName of namedEvents) {
        if (typeof es.addEventListener === 'function') {
          es.addEventListener(evtName, (ev) => dispatch(evtName, ev && ev.data));
        }
      }

      es.onerror = () => {
        cleanupSource();
        scheduleReconnect();
      };
    }

    connect();

    return {
      close() {
        closed = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = 0;
        }
        cleanupSource();
      },
    };
  }

  return {
    authUrl,
    resolveUrl,
    getApiBase: () => apiBase,
    getMediaOriginBase: () => mediaOriginBase,
    setMediaOriginBase(next) {
      const clean = stripTrailingSlash(next || '');
      if (clean) mediaOriginBase = clean;
    },
    getToken: () => token,
    getHealth,
    getSettings,
    updateSettings,
    resetSettings,
    getInventory,
    rescanInventory,
    getTranscodeStatus,
    getScenePayloadProgress,
    headSceneFrame,
    putSceneFrame,
    deleteSceneFrame,
    getProps,
    setProps,
    resetProps,
    uploadFile,
    deleteUpload,
    getPresets,
    savePreset,
    deletePreset,
    getAudioSpectrum,
    getNowPlaying,
    getNowPlayingArtworkUrl,
    fetchNowPlayingArtworkBlob,
    controlMedia,
    getOcclusion,
    getUpdateStatus,
    checkUpdate,
    applyUpdate,
    getDiag,
    postDiag,
    subscribeEvents,
  };
}
