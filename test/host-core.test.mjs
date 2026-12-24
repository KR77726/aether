import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { BUILTIN_GLASS_PRESETS, DEFAULT_SETTINGS } from '../src/shared/settings-schema.js';
import { TOKEN_HEADER } from '../src/shared/contracts.js';
import { createConfigStore } from '../src/host/config-store.mjs';
import {
  resolvePortFile,
  discoverActivePort,
  isEligibleTarget,
  CdpSession,
} from '../src/host/cdp-transport.mjs';
import {
  PidLockManager,
  parseTasklistCsvImageName,
  isWallpaperEngineDaemonCommand,
} from '../src/host/pid-lock.mjs';
import { createApiServer } from '../src/host/api-server.mjs';
import {
  WallpaperEngineDaemon,
  buildInjectionExpression,
  buildTeardownExpression,
} from '../src/host/daemon.mjs';
import { parseCliArgs } from '../sidecars/daemon/main.mjs';

function makeTmpDir(prefix = 'ag-we-host-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakePng(width = 640, height = 360) {
  // Minimal valid PNG signature + IHDR chunk
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

// ── 1. config-store.mjs ──────────────────────────────────────────────────────

test('config-store creates subdirs, persists sanitized settings, serializes concurrent writes, and resets scopes', async () => {
  const dir = makeTmpDir();
  try {
    const store = createConfigStore({ dataDir: dir });
    for (const sub of [
      store.cacheDir,
      store.uploadsDir,
      store.liveFramesDir,
      store.overridesDir,
      store.webStorageDir,
      store.presetsDir,
      store.propsDir,
    ]) {
      assert.ok(fs.existsSync(sub) && fs.statSync(sub).isDirectory(), `subdir missing: ${sub}`);
    }

    assert.equal(store.getSettings().glassBlur, DEFAULT_SETTINGS.glassBlur);

    // Concurrent writes should serialize cleanly without losing updates
    await Promise.all([
      store.updateSettings({ glassBlur: 32, failedLiveIds: ['ws:1', 'ws:2'] }),
      store.updateSettings({ wallpaperId: 'ws:999', playbackMode: 'interactive' }),
      store.updateSettings({ audioSpectrumEnabled: true, glassOpacity: 0.77 }),
    ]);

    const merged = store.getSettings();
    assert.equal(merged.glassBlur, 32);
    assert.equal(merged.wallpaperId, 'ws:999');
    assert.equal(merged.playbackMode, 'interactive');
    assert.equal(merged.audioSpectrumEnabled, true);
    assert.equal(merged.glassOpacity, 0.77);
    assert.deepEqual(merged.failedLiveIds, ['ws:1', 'ws:2']);

    // Reloading a fresh store from disk recovers persisted settings
    const reloaded = createConfigStore({ dataDir: dir });
    assert.equal(reloaded.getSettings().wallpaperId, 'ws:999');
    assert.equal(reloaded.getSettings().glassBlur, 32);

    // Scope resets
    const afterGlass = await reloaded.resetSettings('glass');
    assert.equal(afterGlass.glassBlur, DEFAULT_SETTINGS.glassBlur);
    assert.equal(afterGlass.wallpaperId, 'ws:999');
    assert.deepEqual(afterGlass.failedLiveIds, ['ws:1', 'ws:2']);

    const afterFailed = await reloaded.resetSettings('failedLive');
    assert.deepEqual(afterFailed.failedLiveIds, []);
    assert.equal(afterFailed.wallpaperId, 'ws:999');

    const afterAll = await reloaded.resetSettings('all');
    assert.equal(afterAll.wallpaperId, '');
    assert.equal(afterAll.playbackMode, 'background');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config-store manages presets, Windows-safe props, bounded/rate-limited webStorage, and diag lines', async () => {
  const dir = makeTmpDir();
  try {
    const store = createConfigStore({ dataDir: dir });

    // Presets
    const initialPresets = store.getPresets();
    assert.equal(initialPresets.length, BUILTIN_GLASS_PRESETS.length);
    assert.ok(initialPresets.every((p) => p.builtin === true));

    const saved = await store.savePreset({
      name: 'My Custom Glass',
      values: { glassBlur: 26, glassOpacity: 0.61 },
    });
    assert.equal(saved.builtin, false);
    assert.equal(saved.values.glassBlur, 26);
    assert.equal(store.getPresets().length, BUILTIN_GLASS_PRESETS.length + 1);

    await assert.rejects(
      () => store.deletePreset('liquid-obsidian'),
      (err) => err.code === 'BUILTIN_PRESET'
    );
    await assert.rejects(
      () => store.savePreset({ id: 'liquid-obsidian', name: 'Override', values: {} }),
      (err) => err.code === 'BUILTIN_PRESET'
    );

    const del = await store.deletePreset(saved.id);
    assert.equal(del.deleted, true);
    assert.equal(store.getPresets().length, BUILTIN_GLASS_PRESETS.length);

    // Props with Windows-illegal colon in ID (`ws:123456`)
    assert.deepEqual(store.getProps('ws:123456'), {});
    const p1 = await store.setProps('ws:123456', { speed: 1.5, color: '1 0 0' });
    assert.deepEqual(p1, { speed: 1.5, color: '1 0 0' });
    const p2 = await store.setProps('ws:123456', { speed: 2.0 });
    assert.deepEqual(p2, { speed: 2.0, color: '1 0 0' });
    const store2 = createConfigStore({ dataDir: dir });
    assert.deepEqual(store2.getProps('ws:123456'), { speed: 2.0, color: '1 0 0' });
    assert.deepEqual(await store2.resetProps('ws:123456'), {});
    assert.deepEqual(store2.getProps('ws:123456'), {});

    // Web storage: roundtrip (preserving JSON types), 256KB cap, 20/s rate limit
    assert.deepEqual(store.getWebStorage('tok_web_1'), {});
    const wsRes = await store.saveWebStorage('tok_web_1', { theme: 'dark', count: 42 });
    assert.equal(wsRes.ok, true);
    assert.deepEqual(store.getWebStorage('tok_web_1'), { theme: 'dark', count: 42 });
    assert.equal(store.dirs.cacheDir, store.cacheDir);

    const oversized = { big: 'x'.repeat(260 * 1024) };
    await assert.rejects(
      () => store.saveWebStorage('tok_big', oversized),
      (err) => err.code === 'STORAGE_TOO_LARGE' && err.status === 413
    );

    // 20 writes in <1s succeed, 21st triggers RATE_LIMITED
    for (let i = 0; i < 20; i += 1) {
      await store.saveWebStorage('tok_rate', { n: String(i) });
    }
    await assert.rejects(
      () => store.saveWebStorage('tok_rate', { n: '21' }),
      (err) => err.code === 'RATE_LIMITED' && err.status === 429
    );

    // Diag ring buffer
    store.appendDiag('boot', 'started ok', 'info');
    store.appendDiag('cdp', 'target attached', 'warn');
    const lines = store.getDiagLines(10);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].tag, 'boot');
    assert.equal(lines[1].level, 'warn');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2. cdp-transport.mjs ─────────────────────────────────────────────────────

test('cdp-transport target filtering matches Antigravity renderer rules accurately', () => {
  const ws = 'ws://127.0.0.1:9222/devtools/page/1';
  const eligible = [
    { type: 'page', url: 'https://127.0.0.1:44123/', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:44123/workbench', title: 'Workspace - Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:51077/c/0d15aee8-0f63-4bac-ac93-3fad7a00a0e5', title: '我的对话 - 反重力', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:51077/', title: '反重力', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/index.html', title: '127.0.0.1:44123', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'vscode-file://vscode-app/c:/antigravity/workbench.html', title: 'Workbench', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'app://antigravity/main.html', title: 'Main', webSocketDebuggerUrl: ws },
  ];
  for (const t of eligible) {
    assert.equal(isEligibleTarget(t), true, `should accept: ${t.url} (${t.title})`);
  }

  const excluded = [
    { type: 'iframe', url: 'https://127.0.0.1:44123/', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/', title: 'Antigravity', webSocketDebuggerUrl: '' },
    { type: 'page', url: 'devtools://devtools/bundled/inspector.html', title: 'DevTools', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'data:text/html,<h1>hi</h1>', title: '', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'about:blank', title: '', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'chrome://settings', title: 'Settings', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'plugin://swarm--swarm_board-1/', title: 'Swarm', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/swarm--swarm_board-2', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'agy-mcp-app://tool/1', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/viewer/doc', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/sandbox/run', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/stream/live', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/api/health', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/launchpad.html', title: 'Antigravity', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://127.0.0.1:44123/', title: 'Launchpad', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'http://127.0.0.1:3000/', title: 'My Local Dev App', webSocketDebuggerUrl: ws },
    { type: 'page', url: 'https://example.com/', title: 'Antigravity', webSocketDebuggerUrl: ws },
  ];
  for (const t of excluded) {
    assert.equal(isEligibleTarget(t), false, `should reject: ${t.url} (${t.title})`);
  }
});

test('cdp-transport discovers active port and drives CdpSession RPC & events', async () => {
  const dir = makeTmpDir();
  try {
    const winPortFile = resolvePortFile({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' },
    });
    assert.ok(winPortFile.endsWith(path.join('Antigravity', 'DevToolsActivePort')));

    const portFile = path.join(dir, 'DevToolsActivePort');
    fs.writeFileSync(portFile, '9333\n/devtools/browser/abc\n', 'utf8');

    const mockFetch = async (url) => {
      assert.equal(url, 'http://127.0.0.1:9333/json/version');
      return { ok: true, json: async () => ({ Browser: 'Antigravity/2.42' }) };
    };
    const found = await discoverActivePort({ portFile, env: {}, fetchImpl: mockFetch });
    assert.equal(found, 9333);

    const fromEnv = await discoverActivePort({
      portFile,
      env: { AG_WE_CDP_PORT: '9444' },
      verify: false,
    });
    assert.equal(fromEnv, 9444);

    // Mock WebSocket for CdpSession
    class FakeWebSocket extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
      send(raw) {
        const req = JSON.parse(raw);
        queueMicrotask(() => {
          if (req.method === 'Runtime.evaluate') {
            this.dispatchEvent(
              new MessageEvent('message', {
                data: JSON.stringify({ id: req.id, result: { result: { value: 42 } } }),
              })
            );
          } else {
            this.dispatchEvent(
              new MessageEvent('message', {
                data: JSON.stringify({ id: req.id, result: { ok: true } }),
              })
            );
          }
        });
      }
      close() {
        this.dispatchEvent(new Event('close'));
      }
    }

    const session = await CdpSession.connect('ws://127.0.0.1:9333/page/1', { WebSocketImpl: FakeWebSocket });
    let loaded = false;
    session.on('Page.loadEventFired', () => {
      loaded = true;
    });
    session.ws.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify({ method: 'Page.loadEventFired', params: {} }) })
    );
    assert.equal(loaded, true);

    const val = await session.evaluate('21 * 2');
    assert.equal(val, 42);
    session.close();
    assert.equal(session.closed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 3. pid-lock.mjs ──────────────────────────────────────────────────────────

test('pid-lock acquires fresh lock, yields to genuine running daemon, and takes over stale/unrelated locks', () => {
  const dir = makeTmpDir();
  try {
    // Tasklist CSV parser and command line matcher
    const csv = '"node.exe","12345","Console","1","42,000 K"\r\n';
    assert.equal(parseTasklistCsvImageName(csv, 12345), 'node.exe');
    assert.equal(parseTasklistCsvImageName(csv, 99999), '');

    assert.equal(
      isWallpaperEngineDaemonCommand('D:\\node.exe C:\\plugins\\antigravity-wallpaper-engine\\sidecars\\daemon\\main.mjs'),
      true
    );
    assert.equal(
      isWallpaperEngineDaemonCommand('C:\\Antigravity\\Antigravity.exe --type=renderer'),
      false
    );
    assert.equal(
      isWallpaperEngineDaemonCommand('D:\\node.exe C:\\other-app\\server.js'),
      false
    );

    // 1) Fresh acquire + release
    const lock1 = new PidLockManager({ dataDir: dir, script: 'sidecars/daemon/main.mjs' });
    const acq1 = lock1.acquire();
    assert.equal(acq1.acquired, true);
    assert.equal(acq1.tookOverStale, false);
    assert.equal(lock1.isOwner(), true);
    const onDisk = lock1.readLock();
    assert.equal(onDisk.pid, process.pid);
    assert.equal(onDisk.token, lock1.token);

    // 2) Yields when existing PID is alive and verified as our daemon
    fs.writeFileSync(
      lock1.pidFile,
      JSON.stringify({ pid: 44444, token: 'other-tok', startedAt: Date.now(), script: 'sidecars/daemon/main.mjs' })
    );
    const yielding = new PidLockManager({
      dataDir: dir,
      isPidAliveImpl: (p) => p === 44444,
      probeProcessImpl: () => ({
        alive: true,
        imageName: 'node.exe',
        commandLine: 'D:\\node.exe C:\\antigravity-wallpaper-engine\\sidecars\\daemon\\main.mjs',
      }),
    });
    const yieldRes = yielding.acquire();
    assert.equal(yieldRes.acquired, false);
    assert.equal(yieldRes.reason, 'already_running');
    assert.equal(yieldRes.existing.pid, 44444);

    // 3) Takes over stale lock when PID is alive but unrelated process (reused PID)
    const takeoverUnrelated = new PidLockManager({
      dataDir: dir,
      isPidAliveImpl: (p) => p === 44444,
      probeProcessImpl: () => ({
        alive: true,
        imageName: 'notepad.exe',
        commandLine: 'C:\\Windows\\notepad.exe',
      }),
    });
    const take1 = takeoverUnrelated.acquire();
    assert.equal(take1.acquired, true);
    assert.equal(take1.tookOverStale, true);
    assert.equal(take1.staleReason, 'unrelated_process');
    assert.equal(takeoverUnrelated.isOwner(), true);

    // 4) Takes over stale lock when PID is dead
    fs.writeFileSync(
      lock1.pidFile,
      JSON.stringify({ pid: 55555, token: 'dead-tok', startedAt: Date.now(), script: 'sidecars/daemon/main.mjs' })
    );
    const takeoverDead = new PidLockManager({
      dataDir: dir,
      isPidAliveImpl: () => false,
    });
    const take2 = takeoverDead.acquire();
    assert.equal(take2.acquired, true);
    assert.equal(take2.tookOverStale, true);
    assert.equal(take2.staleReason, 'pid_dead');

    // Release only removes lock owned by same token
    assert.equal(lock1.release(), false);
    assert.equal(takeoverDead.release(), true);
    assert.equal(fs.existsSync(lock1.pidFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 4. api-server.mjs ────────────────────────────────────────────────────────

test('api-server enforces Host/Origin/Token security and serves every contract route + SSE + Range', async () => {
  const dir = makeTmpDir();
  const sampleVideoPath = path.join(dir, 'sample.mp4');
  const samplePreviewPath = path.join(dir, 'preview.jpg');
  const sampleSlidePath = path.join(dir, 'slide0.png');
  fs.writeFileSync(sampleVideoPath, Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'));
  fs.writeFileSync(samplePreviewPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  fs.writeFileSync(sampleSlidePath, makeFakePng(320, 180));

  const configStore = createConfigStore({ dataDir: dir });
  const frames = new Map();
  let audioEnabledObserved = null;
  let lastControlAction = null;
  const uploadedRecords = new Map();
  let lastTranscodeCapRequested = null;

  const mockInventory = {
    getSteamSummary: () => ({ weRoot: 'D:\\Steam\\we', workshopDirs: ['D:\\Steam\\431960'], counts: { total: 1 } }),
    getInventory: async ({ forceRescan } = {}) => ({
      items: [
        {
          id: 'ws:100',
          token: 'tok100',
          title: 'Neon City',
          type: 'video',
          source: 'workshop',
          dir: 'D:\\Steam\\431960\\100',
          mainFile: 'sample.mp4',
          fileSize: 36,
          previewUrl: '/api/preview/tok100',
          mediaUrl: '/api/media/tok100',
          sceneSrc: '',
          sceneEmbeddedVideoUrl: null,
          hasProperties: true,
          contentRating: 'everyone',
          schemeColor: '#112233',
          slides: ['slide0.png'],
          slideIntervalMs: null,
          width: 1920,
          height: 1080,
          fps: 60,
          duration: 10,
          own: false,
        },
      ],
      playlists: [],
      stats: { total: 1, rescan: Boolean(forceRescan) },
      weRoot: 'D:\\Steam\\we',
      workshopDirs: ['D:\\Steam\\431960'],
      scannedAt: 1700000000000,
    }),
    getItemByToken: async (tok) =>
      tok === 'tok100'
        ? { id: 'ws:100', token: 'tok100', type: 'video', mainFile: 'sample.mp4', slides: ['slide0.png'] }
        : null,
    getItemPaths: async (tok) =>
      tok === 'tok100' ? { mainAbs: sampleVideoPath, previewAbs: samplePreviewPath } : null,
    resolveSlideFile: async (tok, idx) => (tok === 'tok100' && idx === 0 ? sampleSlidePath : null),
    getPropsSchema: async () => [
      { key: 'speed', type: 'slider', value: 1.0, min: 0, max: 3 },
      { key: 'tint', type: 'color', value: '1 1 1' },
    ],
    getEmbeddedVideo: async (tok) =>
      tok === 'tok100' ? { buffer: Buffer.from('EMBEDDED-MP4-DATA-0123456789'), mime: 'video/mp4' } : null,
    uploadFile: async ({ stream, filename, title }) => {
      const chunks = [];
      for await (const c of stream) chunks.push(c);
      const data = Buffer.concat(chunks);
      const item = { id: 'up:abc', token: 'tokUp', filename, title, size: data.length, own: true };
      uploadedRecords.set(item.id, item);
      return item;
    },
    deleteUpload: async (id) => uploadedRecords.delete(id),
  };

  const mockTranscode = {
    getFfmpegInfo: () => ({ available: true, path: 'ffmpeg' }),
    resolveMediaFile: async (item, fpsCap) => {
      lastTranscodeCapRequested = fpsCap;
      return { filePath: sampleVideoPath, mime: 'video/mp4' };
    },
    getTranscodeStatus: async (tok, fpsCap) => ({ state: 'ready', progress: 1, error: null, tok, fpsCap }),
  };

  const mockFrameStore = {
    headFrame: (tok) => frames.get(tok) || { exists: false },
    getFrame: (tok) => frames.get(tok) || null,
    putFrame: (tok, buf) => {
      const fp = path.join(dir, `${tok}_gpu.png`);
      fs.writeFileSync(fp, buf);
      const rec = {
        exists: true,
        filePath: fp,
        mime: 'image/png',
        size: buf.length,
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
      frames.set(tok, rec);
      return { ok: true, ...rec };
    },
    deleteFrame: (tok) => ({ ok: true, deleted: frames.delete(tok) }),
  };

  const mockMediaOrigin = {
    getBase: () => 'http://127.0.0.1:54321',
    getPayloadProgress: (tok) => ({ bytesServed: 1024, totalBytes: 4096, active: true, lastChunkAt: 123, tok }),
    handleSceneLiveRequest: (req, res, subPath) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html>scene-live:${subPath}</html>`);
    },
  };

  const mockWinMedia = {
    getStatus: () => ({ backend: 'native-csharp', audio: { status: 'off' }, nowPlaying: { status: 'idle' }, occlusion: { supported: true, status: 'ok' } }),
    getSpectrum: () => ({ ok: true, running: false, status: 'off', hint: '', bands: new Array(64).fill(0) }),
    getNowPlaying: () => ({ ok: true, status: 'playing', hint: '', media: { title: 'Track 1', artist: 'Artist' } }),
    getArtwork: () => ({ buffer: makeFakePng(64, 64), mime: 'image/png' }),
    control: async (action) => {
      lastControlAction = action;
      return { ok: true };
    },
    getOcclusion: async () => ({ ok: true, occluded: true, reason: 'fullscreen_app' }),
  };

  const api = createApiServer({
    configStore,
    inventoryService: mockInventory,
    transcodeService: mockTranscode,
    mediaOrigin: mockMediaOrigin,
    frameStore: mockFrameStore,
    winMediaBridge: mockWinMedia,
    getDaemonStatus: () => ({ version: '1.0.0', cdpPort: 9222, targets: [{ id: 'p1', title: 'Antigravity' }] }),
    onSettingsChanged: (settings) => {
      audioEnabledObserved = settings.playbackMode === 'interactive' && settings.audioSpectrumEnabled;
    },
  });

  const { port, apiBase, token } = await api.start();
  assert.ok(port > 0);
  assert.equal(token.length, 48); // 24-byte hex

  try {
    // Security: bad Host header -> 403
    const badHost = await rawHttpRequest({
      port,
      reqPath: `/api/health?token=${token}`,
      headers: { Host: 'evil.example.com' },
    });
    assert.equal(badHost.status, 403);

    // Security: bad Origin -> 403
    const badOrigin = await rawHttpRequest({
      port,
      reqPath: `/api/health?token=${token}`,
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example.com' },
    });
    assert.equal(badOrigin.status, 403);

    // Security: missing token -> 401
    const noTok = await fetch(`${apiBase}/api/health`);
    assert.equal(noTok.status, 401);

    // Security: CORS preflight with vscode-file origin -> 204
    const preflight = await rawHttpRequest({
      port,
      method: 'OPTIONS',
      reqPath: '/api/settings',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'vscode-file://vscode-app' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'vscode-file://vscode-app');

    // /scene-live/* tokenless delegation
    const liveRes = await fetch(`${apiBase}/scene-live/index.html`);
    assert.equal(liveRes.status, 200);
    assert.equal(await liveRes.text(), '<html>scene-live:/index.html</html>');

    const authHeaders = { [TOKEN_HEADER]: token };

    // Health & Diag
    const health = await (await fetch(`${apiBase}/api/health`, { headers: authHeaders })).json();
    assert.equal(health.ok, true);
    assert.equal(health.mediaOriginBase, 'http://127.0.0.1:54321');
    assert.equal(health.ffmpeg.available, true);
    assert.equal(health.cdpPort, 9222);

    await fetch(`${apiBase}/api/diag`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag: 'client', msg: 'hello diag', level: 'info' }),
    });
    const diag = await (await fetch(`${apiBase}/api/diag`, { headers: authHeaders })).json();
    assert.ok(diag.lines.some((l) => l.msg === 'hello diag'));

    // SSE stream + settings update broadcast
    const sseReceived = [];
    const sseAbort = new AbortController();
    const ssePromise = (async () => {
      const res = await fetch(`${apiBase}/api/events?token=${token}`, { signal: sseAbort.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (frame.startsWith('data: ')) {
            sseReceived.push(JSON.parse(frame.slice(6)));
            if (sseReceived.length >= 2) {
              sseAbort.abort();
              return;
            }
          }
        }
      }
    })().catch(() => {});

    // Wait briefly for SSE connection to register
    await new Promise((r) => setTimeout(r, 80));

    // Settings update + audio gating hook
    const updRes = await (
      await fetch(`${apiBase}/api/settings`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ patch: { playbackMode: 'interactive', audioSpectrumEnabled: true, glassBlur: 24 } }),
      })
    ).json();
    assert.equal(updRes.ok, true);
    assert.equal(updRes.settings.glassBlur, 24);
    assert.equal(audioEnabledObserved, true);

    // Settings reset
    const rstRes = await (
      await fetch(`${apiBase}/api/settings/reset`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'glass' }),
      })
    ).json();
    assert.equal(rstRes.settings.glassBlur, DEFAULT_SETTINGS.glassBlur);

    await ssePromise;
    assert.ok(sseReceived.some((e) => e.type === 'settings' && e.settings?.glassBlur === 24));

    // Inventory & Rescan
    const inv = await (await fetch(`${apiBase}/api/inventory`, { headers: authHeaders })).json();
    assert.equal(inv.items.length, 1);
    const rescan = await (await fetch(`${apiBase}/api/inventory/rescan`, { method: 'POST', headers: authHeaders })).json();
    assert.equal(rescan.ok, true);
    assert.equal(rescan.count, 1);

    // Preview, Media Range + fpsCap, Transcode status, Scene video Range, Slide
    const prevRes = await fetch(`${apiBase}/api/preview/tok100?token=${token}`);
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.headers.get('cross-origin-resource-policy'), 'cross-origin');

    const mediaRange = await fetch(`${apiBase}/api/media/tok100?fpsCap=30`, {
      headers: { ...authHeaders, Range: 'bytes=0-9' },
    });
    assert.equal(mediaRange.status, 206);
    assert.equal(lastTranscodeCapRequested, 30);
    assert.equal(mediaRange.headers.get('content-range'), 'bytes 0-9/36');
    assert.equal(await mediaRange.text(), '0123456789');

    const tcStatus = await (await fetch(`${apiBase}/api/transcode-status/tok100?fpsCap=30`, { headers: authHeaders })).json();
    assert.equal(tcStatus.state, 'ready');

    const svRange = await fetch(`${apiBase}/api/scene-video/tok100`, {
      headers: { ...authHeaders, Range: 'bytes=0-7' },
    });
    assert.equal(svRange.status, 206);
    assert.equal(await svRange.text(), 'EMBEDDED');

    const slideRes = await fetch(`${apiBase}/api/slide/tok100/0`, { headers: authHeaders });
    assert.equal(slideRes.status, 200);
    assert.equal(slideRes.headers.get('content-type'), 'image/png');

    // Payload progress with X-AgWe-Token header + ?token=<mediaToken> (exact api-client.js call pattern!)
    const prog = await (
      await fetch(`${apiBase}/api/scene-payload-progress?token=tok100`, { headers: authHeaders })
    ).json();
    assert.equal(prog.ok, true);
    assert.equal(prog.bytesServed, 1024);

    // Scene frame PUT -> HEAD -> GET -> DELETE + invalid PNG rejection
    const badPng = await fetch(`${apiBase}/api/scene-frame/tok100`, {
      method: 'PUT',
      headers: authHeaders,
      body: Buffer.from('not-a-png'),
    });
    assert.equal(badPng.status, 400);

    const png = makeFakePng(1280, 720);
    const putFrame = await fetch(`${apiBase}/api/scene-frame/tok100`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'image/png' },
      body: png,
    });
    assert.equal(putFrame.status, 200);
    assert.equal(putFrame.headers.get('x-we-gpu-w'), '1280');

    const headFrame = await fetch(`${apiBase}/api/scene-frame/tok100`, { method: 'HEAD', headers: authHeaders });
    assert.equal(headFrame.status, 200);
    assert.equal(headFrame.headers.get('x-we-gpu'), '1');
    assert.equal(headFrame.headers.get('x-we-gpu-w'), '1280');
    assert.equal(headFrame.headers.get('x-we-gpu-h'), '720');

    const getFrame = await fetch(`${apiBase}/api/scene-frame/tok100`, { headers: authHeaders });
    assert.equal(getFrame.status, 200);
    assert.equal((await getFrame.arrayBuffer()).byteLength, png.length);

    const delFrame = await (await fetch(`${apiBase}/api/scene-frame/tok100`, { method: 'DELETE', headers: authHeaders })).json();
    assert.equal(delFrame.deleted, true);

    // Props GET/POST/DELETE with encoded colon
    const props1 = await (await fetch(`${apiBase}/api/props/${encodeURIComponent('ws:100')}`, { headers: authHeaders })).json();
    assert.equal(props1.values.speed, 1.0);
    await fetch(`${apiBase}/api/props/${encodeURIComponent('ws:100')}`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: { speed: 2.5 } }),
    });
    const props2 = await (await fetch(`${apiBase}/api/props/${encodeURIComponent('ws:100')}`, { headers: authHeaders })).json();
    assert.equal(props2.values.speed, 2.5);
    const props3 = await (await fetch(`${apiBase}/api/props/${encodeURIComponent('ws:100')}`, { method: 'DELETE', headers: authHeaders })).json();
    assert.equal(props3.values.speed, 1.0);

    // Uploads POST raw binary + DELETE
    const upRes = await (
      await fetch(`${apiBase}/api/uploads`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'X-AgWe-Filename': encodeURIComponent('sunset.mp4'),
          'X-AgWe-Title': encodeURIComponent('Sunset Loop'),
        },
        body: Buffer.from('RAW_VIDEO_BYTES_12345'),
      })
    ).json();
    assert.equal(upRes.ok, true);
    assert.equal(upRes.item.title, 'Sunset Loop');
    assert.equal(upRes.item.size, 21);

    const delUp = await (await fetch(`${apiBase}/api/uploads/${encodeURIComponent('up:abc')}`, { method: 'DELETE', headers: authHeaders })).json();
    assert.equal(delUp.ok, true);

    // Presets GET/POST/DELETE + builtin refusal
    const presets1 = await (await fetch(`${apiBase}/api/presets`, { headers: authHeaders })).json();
    assert.equal(presets1.presets.length, BUILTIN_GLASS_PRESETS.length);
    const createdPreset = await (
      await fetch(`${apiBase}/api/presets`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ice', values: { glassBlur: 12 } }),
      })
    ).json();
    assert.equal(createdPreset.ok, true);

    const delBuiltin = await fetch(`${apiBase}/api/presets/liquid-obsidian`, { method: 'DELETE', headers: authHeaders });
    assert.equal(delBuiltin.status, 403);

    const delCustom = await fetch(`${apiBase}/api/presets/${createdPreset.preset.id}`, { method: 'DELETE', headers: authHeaders });
    assert.equal(delCustom.status, 200);

    // Win Media routes
    const spec = await (await fetch(`${apiBase}/api/audio-spectrum`, { headers: authHeaders })).json();
    assert.equal(spec.bands.length, 64);

    const np = await (await fetch(`${apiBase}/api/now-playing`, { headers: authHeaders })).json();
    assert.equal(np.media.title, 'Track 1');

    const art = await fetch(`${apiBase}/api/now-playing/artwork`, { headers: authHeaders });
    assert.equal(art.status, 200);
    assert.equal(art.headers.get('content-type'), 'image/png');

    const badCtrl = await fetch(`${apiBase}/api/now-playing/control`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'explode' }),
    });
    assert.equal(badCtrl.status, 400);

    const okCtrl = await (
      await fetch(`${apiBase}/api/now-playing/control`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'next' }),
      })
    ).json();
    assert.equal(okCtrl.ok, true);
    assert.equal(lastControlAction, 'next');

    const occ = await (await fetch(`${apiBase}/api/occlusion`, { headers: authHeaders })).json();
    assert.equal(occ.occluded, true);
    assert.equal(occ.reason, 'fullscreen_app');
  } finally {
    await api.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 5. daemon.mjs & main.mjs CLI ─────────────────────────────────────────────

test('WallpaperEngineDaemon injects bundle idempotently, syncs audio gating, handles reload, and tears down cleanly', async () => {
  const dir = makeTmpDir();
  const bundlePath = path.join(dir, 'client-bundle.js');
  fs.writeFileSync(
    bundlePath,
    'globalThis.__agWallpaperEngineBoot = (cfg) => { window.__agWallpaperEngine = { ...cfg, destroy() { delete window.__agWallpaperEngine; } }; };\n'
  );

  const audioCalls = [];
  const evalLog = [];
  const cdpEvents = new EventEmitter();
  const fakeSession = {
    closed: false,
    onClose: null,
    async send(method) {
      evalLog.push(`send:${method}`);
      return {};
    },
    on(method, cb) {
      cdpEvents.on(method, cb);
    },
    async evaluate(expr) {
      evalLog.push(expr.slice(0, 60));
      if (expr.includes('inst.destroy()')) return { ok: true, destroyed: true };
      return { ok: true, status: 'mounted', codeHash: 'abc' };
    },
    close() {
      this.closed = true;
      this.onClose?.();
    },
  };

  const daemon = new WallpaperEngineDaemon({
    dataDir: dir,
    bundlePath,
    healIntervalMs: 60000,
    transcodeService: { getFfmpegInfo: () => ({ available: false, path: null }), dispose() {} },
    frameStore: { headFrame: () => null },
    inventoryService: { getInventory: async () => ({ items: [] }) },
    mediaOrigin: { start: async () => {}, stop: async () => {}, getBase: () => 'http://127.0.0.1:40000' },
    winMediaBridge: {
      start: async ({ audioEnabled }) => {
        audioCalls.push(audioEnabled);
      },
      setAudioEnabled: (enabled) => {
        audioCalls.push(enabled);
      },
      stop: async () => {},
      getStatus: () => ({ backend: 'mock' }),
    },
    discoverActivePort: async () => 9222,
    listEligiblePages: async () => [
      { id: 'page-1', title: 'Antigravity', url: 'https://127.0.0.1:44000/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/1' },
    ],
    connectCdp: async () => fakeSession,
    onLog: () => {},
  });

  try {
    const startRes = await daemon.start();
    assert.equal(startRes.ok, true);
    assert.equal(startRes.cdpPort, 9222);
    assert.deepEqual(audioCalls, [false]); // initial background mode -> audio off
    assert.ok(evalLog.includes('send:Page.enable'));

    // Updating settings to interactive + audioSpectrumEnabled flips audio bridge ON
    await fetch(`${startRes.apiBase}/api/settings`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: startRes.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch: { playbackMode: 'interactive', audioSpectrumEnabled: true } }),
    });
    assert.deepEqual(audioCalls, [false, true]);

    // Switching back to background mode flips audio bridge OFF
    await fetch(`${startRes.apiBase}/api/settings`, {
      method: 'POST',
      headers: { [TOKEN_HEADER]: startRes.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch: { playbackMode: 'background' } }),
    });
    assert.deepEqual(audioCalls, [false, true, false]);

    // Page reload triggers re-injection
    const beforeReloadCount = evalLog.length;
    cdpEvents.emit('Page.loadEventFired', {});
    await new Promise((r) => setTimeout(r, 320));
    assert.ok(evalLog.length > beforeReloadCount, 'Page.loadEventFired should trigger re-injection');

    // Verify helper expressions are syntactically valid
    const injExpr = buildInjectionExpression('globalThis.__agWallpaperEngineBoot = () => {};', {
      apiBase: startRes.apiBase,
      mediaOriginBase: startRes.mediaOriginBase,
      token: startRes.token,
      version: '1.0.0',
      codeHash: 'deadbeef',
    });
    assert.ok(injExpr.includes('__agWallpaperEngine'));
    assert.ok(buildTeardownExpression().includes('destroy'));

    await daemon.stop();
    assert.equal(fakeSession.closed, true);
    assert.equal(daemon.pidLock.readLock(), null);
  } finally {
    await daemon.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main.mjs parseCliArgs handles --check, --teardown, --no-cdp, and overrides', () => {
  assert.deepEqual(parseCliArgs(['--check']), {
    mode: 'check',
    noCdp: false,
    noLock: false,
    printReady: false,
    dataDir: undefined,
    apiPort: undefined,
    cdpPort: undefined,
  });
  const parsed = parseCliArgs(['--teardown', '--cdp-port', '9229', '--no-cdp', '--print-ready']);
  assert.equal(parsed.mode, 'teardown');
  assert.equal(parsed.cdpPort, 9229);
  assert.equal(parsed.noCdp, true);
  assert.equal(parsed.printReady, true);
});
