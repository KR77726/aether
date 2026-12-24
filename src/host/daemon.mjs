import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GLOBAL_KEY, PLUGIN_ID } from '../shared/contracts.js';
import { createConfigStore } from './config-store.mjs';
import {
  discoverActivePort,
  listEligiblePages,
  CdpSession,
  redactSensitiveUrl,
} from './cdp-transport.mjs';
import { PidLockManager } from './pid-lock.mjs';
import { createApiServer } from './api-server.mjs';
import { createUpdaterService } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const HEAL_INTERVAL_MS = 2500;
const LIVENESS_PROBE_INTERVAL_MS = 15000;
const FAST_BOOT_RETRY_MS = 900;

function readPackageVersion(pluginRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {}
  return '1.0.0';
}

function serializeForEval(val) {
  return JSON.stringify(val === undefined ? null : val).replace(/[<>/\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

async function tryImport(relativeUrl, onLog, label) {
  try {
    return await import(new URL(relativeUrl, import.meta.url).href);
  } catch (err) {
    onLog(`[warn] optional module ${label} unavailable: ${err?.message || err}`);
    return null;
  }
}

export function buildInjectionExpression(bundleCode, bootConfig) {
  const cfgJson = serializeForEval(bootConfig);
  const keyJson = serializeForEval(GLOBAL_KEY);
  return `(() => {
  try {
    const cfg = ${cfgJson};
    const key = ${keyJson};
    const existing = window[key];
    if (
      existing &&
      existing.codeHash === cfg.codeHash &&
      existing.token === cfg.token &&
      existing.apiBase === cfg.apiBase
    ) {
      return { ok: true, status: 'already_mounted', codeHash: cfg.codeHash };
    }
    if (existing && typeof existing.destroy === 'function') {
      try { existing.destroy(); } catch {}
    }
    ${bundleCode}
    const boot = globalThis.__agWallpaperEngineBoot || window.__agWallpaperEngineBoot;
    if (typeof boot !== 'function') {
      return { ok: false, error: 'boot_function_missing' };
    }
    boot(cfg);
    return { ok: true, status: existing ? 'reloaded' : 'mounted', codeHash: cfg.codeHash };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).slice(0, 300) };
  }
})()`;
}

export function buildTeardownExpression() {
  const keyJson = serializeForEval(GLOBAL_KEY);
  return `(() => {
  try {
    const key = ${keyJson};
    const inst = window[key];
    if (inst && typeof inst.destroy === 'function') {
      inst.destroy();
      return { ok: true, destroyed: true };
    }
    return { ok: true, destroyed: false };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).slice(0, 200) };
  }
})()`;
}

export class WallpaperEngineDaemon {
  constructor(options = {}) {
    this.pluginRoot = path.resolve(options.pluginRoot || DEFAULT_PLUGIN_ROOT);
    this.version = options.version || readPackageVersion(this.pluginRoot);
    this.dataDir = options.dataDir || undefined;
    this.apiPort = options.apiPort ?? undefined;
    this.apiToken = options.apiToken ?? undefined;
    this.cdpPortOverride = options.cdpPort ?? undefined;
    this.enableCdp = options.enableCdp !== false;
    this.usePidLock = options.usePidLock !== false;
    this.bundlePath = options.bundlePath || path.join(this.pluginRoot, 'dist', 'client-bundle.js');
    this.healIntervalMs = Math.max(500, Number(options.healIntervalMs) || HEAL_INTERVAL_MS);

    this._customLogger = typeof options.onLog === 'function' ? options.onLog : null;
    this._injectedServices = {
      configStore: options.configStore || null,
      transcodeService: options.transcodeService || null,
      frameStore: options.frameStore || null,
      inventoryService: options.inventoryService || null,
      mediaOrigin: options.mediaOrigin || null,
      winMediaBridge: options.winMediaBridge || null,
      pidLock: options.pidLock || null,
    };

    this._cdpDeps = {
      discoverActivePort: options.discoverActivePort || discoverActivePort,
      listEligiblePages: options.listEligiblePages || listEligiblePages,
      connectCdp: options.connectCdp || ((wsUrl) => CdpSession.connect(wsUrl, 3000)),
    };

    this.configStore = null;
    this.transcodeService = null;
    this.frameStore = null;
    this.inventoryService = null;
    this.mediaOrigin = null;
    this.winMediaBridge = null;
    this.updaterService = null;
    this.apiServer = null;
    this.pidLock = null;

    this.started = false;
    this.stopping = false;
    this.cdpPort = null;
    this._targets = new Map(); // targetId -> { id, url, title, wsUrl, session, mountedHash, mountedToken, navTimer }
    this._healTimer = null;
    this._healInFlight = false;
    this._bundleCache = { mtimeMs: -1, size: -1, code: '', codeHash: '' };
  }

  log(message, level = 'info', tag = 'daemon') {
    const text = String(message ?? '');
    try {
      this.configStore?.appendDiag?.(tag, text, level);
    } catch {}
    if (this._customLogger) {
      try {
        this._customLogger(text, level, tag);
      } catch {}
    } else {
      const prefix = `[${PLUGIN_ID}]`;
      if (level === 'error') console.error(`${prefix} ${text}`);
      else console.log(`${prefix} ${text}`);
    }
  }

  getClientBundle() {
    try {
      const st = fs.statSync(this.bundlePath);
      if (!st.isFile()) return null;
      if (this._bundleCache.mtimeMs === st.mtimeMs && this._bundleCache.size === st.size && this._bundleCache.code) {
        return { code: this._bundleCache.code, codeHash: this._bundleCache.codeHash };
      }
      const code = fs.readFileSync(this.bundlePath, 'utf8');
      const codeHash = crypto.createHash('sha256').update(code, 'utf8').digest('hex').slice(0, 16);
      this._bundleCache = { mtimeMs: st.mtimeMs, size: st.size, code, codeHash };
      return { code, codeHash };
    } catch {
      return null;
    }
  }

  _syncAudioGating(settings) {
    if (!this.winMediaBridge || typeof this.winMediaBridge.setAudioEnabled !== 'function') return;
    const enabled = Boolean(
      settings &&
      settings.enabled !== false &&
      settings.playbackMode === 'interactive' &&
      settings.audioSpectrumEnabled === true
    );
    try {
      const res = this.winMediaBridge.setAudioEnabled(enabled);
      if (res && typeof res.catch === 'function') {
        res.catch((err) => this.log(`setAudioEnabled failed: ${err?.message || err}`, 'warn', 'win-media'));
      }
    } catch (err) {
      this.log(`setAudioEnabled error: ${err?.message || err}`, 'warn', 'win-media');
    }
  }

  getDaemonStatus() {
    const targets = [];
    for (const entry of this._targets.values()) {
      targets.push({
        id: entry.id,
        title: entry.title,
        url: redactSensitiveUrl(entry.url),
        connected: Boolean(entry.session && !entry.session.closed),
        mountedHash: entry.mountedHash || null,
      });
    }
    return {
      version: this.version,
      pid: process.pid,
      cdpPort: this.cdpPort,
      targets,
    };
  }

  async _initServices() {
    this.configStore = this._injectedServices.configStore || createConfigStore({ dataDir: this.dataDir });

    if (this.usePidLock) {
      this.pidLock = this._injectedServices.pidLock || new PidLockManager({
        dataDir: this.configStore.dataDir,
        script: process.argv[1] || path.join(this.pluginRoot, 'sidecars', 'daemon', 'main.mjs'),
      });
      const lockRes = this.pidLock.acquire();
      if (!lockRes.acquired) {
        return { ok: false, reason: 'already_running', existing: lockRes.existing };
      }
      if (lockRes.tookOverStale) {
        this.log(`Took over stale PID lock (${lockRes.staleReason})`, 'info', 'pid-lock');
      }
    }

    const serviceLog = (msg) => this.log(msg, 'info', 'service');
    const makeSubLog = (tag) => (a, b) => {
      const levels = ['debug', 'info', 'warn', 'error'];
      if (typeof b === 'string') {
        const aLow = String(a).toLowerCase();
        const bLow = b.toLowerCase();
        if (levels.includes(aLow)) {
          this.log(b, aLow, tag);
        } else if (levels.includes(bLow)) {
          this.log(String(a ?? ''), bLow, tag);
        } else {
          this.log(`${a}: ${b}`, 'info', tag);
        }
      } else {
        this.log(String(a ?? ''), 'info', tag);
      }
    };

    // Parallelize optional ESM subsystem imports to minimize sidecar cold-start latency
    const [transcodeMod, frameStoreMod, mediaOriginMod, inventoryMod, winMediaMod] = await Promise.all([
      this._injectedServices.transcodeService ? null : tryImport('../media/transcode.mjs', serviceLog, 'transcode'),
      this._injectedServices.frameStore ? null : tryImport('../media/frame-store.mjs', serviceLog, 'frame-store'),
      this._injectedServices.mediaOrigin ? null : tryImport('../media/media-origin.mjs', serviceLog, 'media-origin'),
      this._injectedServices.inventoryService ? null : tryImport('../media/inventory.mjs', serviceLog, 'inventory'),
      this._injectedServices.winMediaBridge ? null : tryImport('../win-media/media-bridge.mjs', serviceLog, 'win-media'),
    ]);

    // Transcode service
    if (this._injectedServices.transcodeService) {
      this.transcodeService = this._injectedServices.transcodeService;
    } else if (typeof transcodeMod?.createTranscodeService === 'function') {
      this.transcodeService = transcodeMod.createTranscodeService({
        cacheDir: this.configStore.cacheDir,
        dataDir: this.configStore.dataDir,
        pluginRoot: this.pluginRoot,
        onLog: makeSubLog('transcode'),
      });
    }
    // Sweep orphan transcode artifacts asynchronously in background
    Promise.resolve(this.transcodeService?.sweepOrphans?.()).catch(() => {});

    // Frame store
    if (this._injectedServices.frameStore) {
      this.frameStore = this._injectedServices.frameStore;
    } else if (typeof frameStoreMod?.createFrameStore === 'function') {
      this.frameStore = frameStoreMod.createFrameStore({
        liveFramesDir: this.configStore.liveFramesDir,
        overridesDir: this.configStore.overridesDir,
      });
    }

    // Media origin (independent loopback origin for WebWallGL & sandboxed web wallpapers)
    if (this._injectedServices.mediaOrigin) {
      this.mediaOrigin = this._injectedServices.mediaOrigin;
    } else if (typeof mediaOriginMod?.createMediaOrigin === 'function') {
      this.mediaOrigin = mediaOriginMod.createMediaOrigin({
        getInventoryService: () => this.inventoryService,
        getConfigStore: () => this.configStore,
        getWebWallGlDir: () => path.join(this.pluginRoot, 'src', 'webwallgl'),
        getEngineDir: () => path.join(this.pluginRoot, 'node_modules', 'webwallgl'),
        onDiag: (tag, msg, level) => this.configStore.appendDiag(tag, msg, level),
        onLog: makeSubLog('media-origin'),
      });
    }
    if (typeof this.mediaOrigin?.start === 'function') {
      await this.mediaOrigin.start();
    }

    const getMediaBase = () => {
      if (!this.mediaOrigin) return '';
      if (typeof this.mediaOrigin.getBase === 'function') return this.mediaOrigin.getBase() || '';
      if (typeof this.mediaOrigin.getBaseUrl === 'function') return this.mediaOrigin.getBaseUrl() || '';
      return '';
    };

    // Inventory service
    if (this._injectedServices.inventoryService) {
      this.inventoryService = this._injectedServices.inventoryService;
    } else if (typeof inventoryMod?.createInventoryService === 'function') {
      this.inventoryService = inventoryMod.createInventoryService({
        dataDir: this.configStore.dataDir,
        uploadsDir: this.configStore.uploadsDir,
        cacheDir: this.configStore.cacheDir,
        getSettings: () => this.configStore.getSettings(),
        getMediaOriginBase: getMediaBase,
        onLog: makeSubLog('inventory'),
      });
    }

    // Windows media bridge (WASAPI spectrum, SMTC Now Playing, Win32 occlusion)
    if (this._injectedServices.winMediaBridge) {
      this.winMediaBridge = this._injectedServices.winMediaBridge;
    } else if (typeof winMediaMod?.createWinMediaBridge === 'function') {
      this.winMediaBridge = winMediaMod.createWinMediaBridge({
        dataDir: this.configStore.dataDir,
        cacheDir: this.configStore.cacheDir,
        onLog: makeSubLog('win-media'),
      });
    }

    const initialSettings = this.configStore.getSettings();
    const initialAudio = Boolean(
      initialSettings.enabled !== false &&
      initialSettings.playbackMode === 'interactive' &&
      initialSettings.audioSpectrumEnabled === true
    );
    // Start native Windows media bridge asynchronously so .NET CLR boot never delays API/CDP injection
    if (typeof this.winMediaBridge?.start === 'function') {
      Promise.resolve()
        .then(() => this.winMediaBridge.start({ audioEnabled: initialAudio }))
        .catch((err) => {
          this.log(`winMediaBridge start warning: ${err?.message || err}`, 'warn', 'win-media');
        });
    } else {
      this._syncAudioGating(initialSettings);
    }

    // Pre-warm cached inventory in background without blocking API startup
    Promise.resolve(this.inventoryService?.getInventory?.({ forceRescan: false })).catch(() => {});

    // Safe online updater service (GitHub Releases + verified in-place hot-reload)
    this.updaterService = createUpdaterService({
      pluginRoot: this.pluginRoot,
      currentVersion: this.version,
      onUpdated: (nextVer) => {
        if (nextVer) this.version = nextVer;
        this._bundleCache = { mtimeMs: -1, size: -1, code: '', codeHash: '' };
        void this.healCdpOnce().catch(() => {});
      },
      onLog: makeSubLog('updater'),
    });

    let lastCustomDirsKey = JSON.stringify(initialSettings.steamCustomDirs || []);

    // Loopback API server
    this.apiServer = createApiServer({
      configStore: this.configStore,
      inventoryService: this.inventoryService,
      transcodeService: this.transcodeService,
      mediaOrigin: this.mediaOrigin,
      frameStore: this.frameStore,
      winMediaBridge: this.winMediaBridge,
      updaterService: this.updaterService,
      getClientBundle: () => this.getClientBundle(),
      getDaemonStatus: () => this.getDaemonStatus(),
      onSettingsChanged: async (settings) => {
        this._syncAudioGating(settings);
        const nextCustomKey = JSON.stringify(settings?.steamCustomDirs || []);
        if (nextCustomKey !== lastCustomDirsKey) {
          lastCustomDirsKey = nextCustomKey;
          Promise.resolve(this.inventoryService?.getInventory?.({ forceRescan: true }))
            .then((inv) => {
              this.apiServer?.broadcastEvent?.('inventory', { count: inv?.items?.length || 0 });
            })
            .catch(() => {});
        }
      },
      onLog: (m) => this.log(m, 'info', 'api'),
      port: this.apiPort,
      token: this.apiToken,
    });
    await this.apiServer.start();

    return { ok: true };
  }

  async _injectIntoTarget(entry) {
    if (!entry || !entry.session || entry.session.closed) return { ok: false, reason: 'closed' };
    const bundle = this.getClientBundle();
    if (!bundle || !bundle.code) {
      return { ok: false, reason: 'bundle_missing' };
    }
    const apiBase = this.apiServer?.getBaseUrl?.() || '';
    const token = this.apiServer?.getToken?.() || '';
    const mediaOriginBase =
      this.mediaOrigin?.getBase?.() || this.mediaOrigin?.getBaseUrl?.() || '';

    const bootConfig = {
      apiBase,
      mediaOriginBase,
      token,
      version: this.version,
      codeHash: bundle.codeHash,
    };

    const expr = buildInjectionExpression(bundle.code, bootConfig);
    try {
      const res = await entry.session.evaluate(expr, { awaitPromise: false, timeoutMs: 8000 });
      if (res && res.ok) {
        entry.mountedHash = bundle.codeHash;
        entry.mountedToken = token;
        entry.lastLivenessAt = Date.now();
        if (res.status !== 'already_mounted') {
          this.log(`Injected client (${res.status}) into target ${entry.id} (${entry.title || redactSensitiveUrl(entry.url)})`, 'info', 'cdp');
        }
        return res;
      }
      this.log(`Injection failed on target ${entry.id}: ${res?.error || 'unknown'}`, 'warn', 'cdp');
      return res || { ok: false, error: 'eval_empty' };
    } catch (err) {
      this.log(`Injection eval error on target ${entry.id}: ${err?.message || err}`, 'warn', 'cdp');
      return { ok: false, error: err?.message || String(err) };
    }
  }

  _scheduleReinject(entry, delayMs = 250) {
    if (!entry || entry.session?.closed) return;
    if (entry.navTimer) clearTimeout(entry.navTimer);
    entry.navTimer = setTimeout(() => {
      entry.navTimer = null;
      if (!this.stopping && !entry.session?.closed) {
        void this._injectIntoTarget(entry);
      }
    }, delayMs);
    entry.navTimer.unref?.();
  }

  async _attachTarget(target) {
    const id = String(target.id || target.webSocketDebuggerUrl);
    if (this._targets.has(id)) return this._targets.get(id);

    let session;
    try {
      session = await this._cdpDeps.connectCdp(target.webSocketDebuggerUrl);
    } catch (err) {
      this.log(`Failed connecting CDP target ${id}: ${err?.message || err}`, 'warn', 'cdp');
      return null;
    }

    const entry = {
      id,
      url: String(target.url || ''),
      title: String(target.title || ''),
      wsUrl: String(target.webSocketDebuggerUrl),
      session,
      mountedHash: '',
      mountedToken: '',
      lastLivenessAt: 0,
      navTimer: null,
    };

    session.onClose = () => {
      if (entry.navTimer) {
        clearTimeout(entry.navTimer);
        entry.navTimer = null;
      }
      this._targets.delete(id);
    };

    this._targets.set(id, entry);

    try {
      await session.send('Page.enable', {}, 3000);
      session.on('Page.loadEventFired', () => {
        entry.mountedHash = '';
        this._scheduleReinject(entry, 200);
      });
      session.on('Page.frameNavigated', (params) => {
        if (!params?.frame?.parentId) {
          if (params?.frame?.url) entry.url = String(params.frame.url);
          entry.mountedHash = '';
          this._scheduleReinject(entry, 300);
        }
      });
    } catch (err) {
      this.log(`Page.enable warning on target ${id}: ${err?.message || err}`, 'warn', 'cdp');
    }

    await this._injectIntoTarget(entry);
    return entry;
  }

  async healCdpOnce() {
    if (!this.enableCdp || this.stopping || this._healInFlight) return;
    this._healInFlight = true;
    try {
      const env = this.cdpPortOverride
        ? { ...process.env, AG_WE_CDP_PORT: String(this.cdpPortOverride) }
        : process.env;
      // Reuse active verified CDP port when already attached to avoid redundant /json/version HTTP traffic
      let port = this.cdpPort;
      let pages = null;
      if (port && this._targets.size > 0) {
        try {
          pages = await this._cdpDeps.listEligiblePages(port);
        } catch {
          port = null;
          pages = null;
        }
      }
      if (!port) {
        port = await this._cdpDeps.discoverActivePort({ env });
        this.cdpPort = port;
        if (!port) {
          return;
        }
      }

      if (!pages) {
        try {
          pages = await this._cdpDeps.listEligiblePages(port);
        } catch {
          this.cdpPort = null;
          return;
        }
      }

      const now = Date.now();
      const activeIds = new Set();
      for (const page of pages) {
        const id = String(page.id || page.webSocketDebuggerUrl);
        activeIds.add(id);
        const existing = this._targets.get(id);
        if (!existing || existing.session?.closed) {
          this._targets.delete(id);
          await this._attachTarget(page);
        } else {
          existing.url = String(page.url || existing.url);
          existing.title = String(page.title || existing.title);
          const bundle = this.getClientBundle();
          const curToken = this.apiServer?.getToken?.() || '';
          const needsCheck = !bundle || existing.mountedHash !== bundle.codeHash || existing.mountedToken !== curToken;
          if (needsCheck) {
            await this._injectIntoTarget(existing);
          } else if (now - (existing.lastLivenessAt || 0) >= LIVENESS_PROBE_INTERVAL_MS) {
            // Low-frequency liveness probe (every 15s) to avoid periodic V8 main-thread interrupts
            existing.lastLivenessAt = now;
            try {
              const alive = await existing.session.evaluate(
                `Boolean(window[${serializeForEval(GLOBAL_KEY)}] && window[${serializeForEval(GLOBAL_KEY)}].codeHash === ${serializeForEval(bundle.codeHash)} && window[${serializeForEval(GLOBAL_KEY)}].token === ${serializeForEval(curToken)})`,
                { timeoutMs: 2000 }
              );
              if (!alive) {
                existing.mountedHash = '';
                await this._injectIntoTarget(existing);
              }
            } catch {
              existing.mountedHash = '';
            }
          }
        }
      }

      for (const [id, entry] of [...this._targets.entries()]) {
        if (!activeIds.has(id)) {
          if (entry.navTimer) clearTimeout(entry.navTimer);
          try { entry.session?.close(); } catch {}
          this._targets.delete(id);
        }
      }
    } finally {
      this._healInFlight = false;
    }
  }

  async start() {
    if (this.started) {
      return {
        ok: true,
        apiBase: this.apiServer?.getBaseUrl?.() || '',
        mediaOriginBase: this.mediaOrigin?.getBase?.() || this.mediaOrigin?.getBaseUrl?.() || '',
        token: this.apiServer?.getToken?.() || '',
      };
    }
    this.stopping = false;
    const init = await this._initServices();
    if (!init.ok) {
      return init;
    }

    this.started = true;
    if (this.enableCdp) {
      await this.healCdpOnce().catch(() => {});
      this._healTimer = setInterval(() => {
        void this.healCdpOnce().catch(() => {});
      }, this.healIntervalMs);
      this._healTimer.unref?.();
    }

    return {
      ok: true,
      pid: process.pid,
      apiBase: this.apiServer?.getBaseUrl?.() || '',
      mediaOriginBase: this.mediaOrigin?.getBase?.() || this.mediaOrigin?.getBaseUrl?.() || '',
      token: this.apiServer?.getToken?.() || '',
      cdpPort: this.cdpPort,
    };
  }

  async teardownConnectedPages() {
    const expr = buildTeardownExpression();
    const entries = [...this._targets.values()];
    let count = 0;
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.navTimer) {
          clearTimeout(entry.navTimer);
          entry.navTimer = null;
        }
        if (entry.session && !entry.session.closed) {
          try {
            const res = await entry.session.evaluate(expr, { timeoutMs: 1500 });
            if (res?.destroyed) count += 1;
          } catch {}
          try {
            entry.session.close();
          } catch {}
        }
      })
    );
    this._targets.clear();
    return count;
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;

    if (this._healTimer) {
      clearInterval(this._healTimer);
      this._healTimer = null;
    }

    try {
      await this.teardownConnectedPages();
    } catch {}

    await Promise.allSettled([
      Promise.resolve(this.winMediaBridge?.stop?.()),
      Promise.resolve(this.transcodeService?.dispose?.()),
      Promise.resolve(this.mediaOrigin?.stop?.()),
      Promise.resolve(this.apiServer?.stop?.()),
    ]);

    try {
      this.pidLock?.release?.();
    } catch {}

    this.started = false;
  }

  static async runCheck({ pluginRoot = DEFAULT_PLUGIN_ROOT, dataDir, cdpPort } = {}) {
    const resolvedRoot = path.resolve(pluginRoot);
    const store = createConfigStore({ dataDir });
    const pidLock = new PidLockManager({ dataDir: store.dataDir });
    const existing = pidLock.inspectExisting();
    const env = cdpPort ? { ...process.env, AG_WE_CDP_PORT: String(cdpPort) } : process.env;
    const activePort = await discoverActivePort({ env });
    let targets = [];
    if (activePort) {
      try {
        const pages = await listEligiblePages(activePort);
        targets = pages.map((t) => ({
          id: t.id,
          title: t.title || '',
          url: redactSensitiveUrl(t.url || ''),
        }));
      } catch {}
    }

    const bundlePath = path.join(resolvedRoot, 'dist', 'client-bundle.js');
    let bundle = { exists: false, bytes: 0, codeHash: null };
    try {
      const code = fs.readFileSync(bundlePath, 'utf8');
      bundle = {
        exists: true,
        bytes: Buffer.byteLength(code, 'utf8'),
        codeHash: crypto.createHash('sha256').update(code, 'utf8').digest('hex').slice(0, 16),
      };
    } catch {}

    let ffmpeg = { available: false, path: null };
    try {
      const mod = await import(new URL('../media/transcode.mjs', import.meta.url).href);
      if (typeof mod?.createTranscodeService === 'function') {
        const ts = mod.createTranscodeService({ cacheDir: store.cacheDir, dataDir: store.dataDir, pluginRoot: resolvedRoot });
        ffmpeg = await ts.getFfmpegInfo();
        ts.dispose?.();
      }
    } catch {}

    let steam = { weRoot: null, workshopDirs: [] };
    try {
      const mod = await import(new URL('../media/steam-discovery.mjs', import.meta.url).href);
      if (typeof mod?.createSteamDiscovery === 'function') {
        const sd = mod.createSteamDiscovery({ customDirs: store.getSettings().steamCustomDirs });
        steam = {
          weRoot: await sd.locateWallpaperEngine?.(),
          workshopDirs: (await sd.owningLibraries?.()) || [],
        };
      }
    } catch {}

    return {
      ok: true,
      version: readPackageVersion(resolvedRoot),
      dataDir: store.dataDir,
      daemonLock: {
        active: existing.active,
        reason: existing.reason,
        pid: existing.lock?.pid || null,
      },
      cdp: {
        port: activePort,
        targetCount: targets.length,
        targets,
      },
      bundle,
      ffmpeg,
      steam,
    };
  }

  static async runTeardown({ cdpPort } = {}) {
    const env = cdpPort ? { ...process.env, AG_WE_CDP_PORT: String(cdpPort) } : process.env;
    const activePort = await discoverActivePort({ env });
    if (!activePort) {
      return { ok: true, port: null, pagesChecked: 0, tornDown: 0 };
    }
    const pages = await listEligiblePages(activePort);
    const expr = buildTeardownExpression();
    let tornDown = 0;
    for (const page of pages) {
      let session = null;
      try {
        session = await CdpSession.connect(page.webSocketDebuggerUrl, 3000);
        const res = await session.evaluate(expr, { timeoutMs: 2500 });
        if (res?.destroyed) tornDown += 1;
      } catch {} finally {
        try { session?.close(); } catch {}
      }
    }
    return {
      ok: true,
      port: activePort,
      pagesChecked: pages.length,
      tornDown,
    };
  }
}
