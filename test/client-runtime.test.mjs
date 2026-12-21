import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundleClient, transformEsmModule, resolveRelativeModuleId } from '../scripts/build-client.mjs';
import { createApiClient } from '../src/client/api-client.js';
import { evaluatePauseReason, createOcclusionController } from '../src/client/occlusion.js';
import { resolveRotationPool, buildShuffledDeck, createRotationController } from '../src/client/rotation.js';
import {
  LIVE_FIRST_FRAME_BASE_MS,
  LIVE_FIRST_FRAME_MAX_MS,
  computeFirstFrameBudgetMs,
  evaluatePayloadProgress,
  checkFramePixelsUsable,
  resolveLiveFallbackStep,
  buildLiveIframeUrl,
  mapMediaControlAction,
  createLiveLayer,
} from '../src/client/live-layer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

// ── 1. ESM Bundler & Transformer Tests ───────────────────────────────────────

test('transformEsmModule handles multiline imports/exports, destructuring, ASI, and ignores strings/templates/comments', () => {
  const sample = `
// export const IGNORED_COMMENT = 1;
/* import { fake } from './fake.js'; */
import {
  alpha,
  beta as renamedBeta,
} from './dep-a.js';
import defExport, * as nsAll from '../shared/dep-b.js';

export const FOO = 10
export const BAR = 20
export const { destructA, nested: destructB = 3 } = { destructA: 1, nested: 2 };
export let mutableCount = 1;
export function incCount() { mutableCount += 1; return mutableCount; }
export async function asyncOp() { return alpha + renamedBeta + destructA + destructB; }
export class Box { constructor(v) { this.v = v; } }

const internalStr = "export const NOT_EXPORTED = 99; import x from './nope.js';";
const cssTemplate = \`
  /* export function insideTemplate() {} */
  .box { content: "\${FOO + BAR}"; }
  import foo from 'bar';
\`;
const regexLiteral = /export\\s+const/g;

function helperFn() { return internalStr.length + cssTemplate.length + (regexLiteral.test('export const') ? 1 : 0); }
export { helperFn as runHelper };
export default defExport;
`;

  const res = transformEsmModule(sample, 'src/client/sample.js', resolveRelativeModuleId);
  assert.deepEqual(res.dependencies, ['src/client/dep-a.js', 'src/shared/dep-b.js']);
  assert.ok(res.exports.includes('FOO'));
  assert.ok(res.exports.includes('BAR'));
  assert.ok(res.exports.includes('destructA'));
  assert.ok(res.exports.includes('destructB'));
  assert.ok(res.exports.includes('mutableCount'));
  assert.ok(res.exports.includes('incCount'));
  assert.ok(res.exports.includes('asyncOp'));
  assert.ok(res.exports.includes('Box'));
  assert.ok(res.exports.includes('runHelper'));
  assert.ok(!res.exports.includes('IGNORED_COMMENT'));
  assert.ok(!res.exports.includes('NOT_EXPORTED'));

  // Execute transformed module in VM to verify runtime semantics & live bindings
  const factory = new vm.Script(`(function(__require, __exports, __module) {\n${res.code}\n})`).runInNewContext({});
  const exportsObj = {};
  const fakeRequire = (id) => {
    if (id === 'src/client/dep-a.js') return { alpha: 5, beta: 7 };
    if (id === 'src/shared/dep-b.js') return { __esModule: true, default: 'DEF_VAL', extra: 1 };
    throw new Error('Unexpected require: ' + id);
  };
  factory(fakeRequire, exportsObj, { exports: exportsObj });

  assert.equal(exportsObj.FOO, 10);
  assert.equal(exportsObj.BAR, 20);
  assert.equal(exportsObj.destructA, 1);
  assert.equal(exportsObj.destructB, 2);
  assert.equal(exportsObj.mutableCount, 1);
  assert.equal(exportsObj.incCount(), 2);
  assert.equal(exportsObj.mutableCount, 2); // live binding!
  assert.equal(new exportsObj.Box(42).v, 42);
  assert.equal(exportsObj.default, 'DEF_VAL');
  assert.ok(exportsObj.runHelper() > 10);
});

test('bundleClient produces syntax-valid IIFE exposing __agWallpaperEngineBoot and all client/ui/shared modules', () => {
  const result = bundleClient({ rootDir: PROJECT_ROOT, writeOutput: true });
  assert.ok(result.bytes > 20_000, 'bundle should contain full runtime + UI');
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.equal(result.shortHash.length, 16);

  // Required core modules present
  for (const requiredId of [
    'src/client/bootstrap.js',
    'src/client/api-client.js',
    'src/client/wallpaper-layer.js',
    'src/client/live-layer.js',
    'src/client/occlusion.js',
    'src/client/rotation.js',
    'src/shared/contracts.js',
    'src/shared/settings-schema.js',
    'src/ui/glass-styles.js',
    'src/ui/trigger.js',
    'src/ui/panel.js',
  ]) {
    assert.ok(result.moduleIds.includes(requiredId), `bundle missing ${requiredId}`);
  }

  // Evaluate IIFE inside isolated browser-like VM context
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    Float32Array,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const script = new vm.Script(result.code, { filename: 'dist/client-bundle.js' });
  script.runInContext(sandbox);

  assert.equal(typeof sandbox.__agWallpaperEngineBoot, 'function');
  assert.equal(sandbox.__agWallpaperEngineBundleHash, result.shortHash);
});

// ── 2. API Client Tests ──────────────────────────────────────────────────────

test('createApiClient attaches auth tokens safely, avoids media-origin leaks, and handles SSE reconnect', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/api/scene-frame/')) {
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => ({ 'x-we-gpu': '1', 'x-we-gpu-w': '1280', 'x-we-gpu-h': '720' }[k.toLowerCase()] || null) },
        text: async () => '',
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ ok: true, echoUrl: url }),
    };
  };

  const api = createApiClient({
    apiBase: 'http://127.0.0.1:41000',
    mediaOriginBase: 'http://127.0.0.1:41001',
    token: 'secret-tok',
    fetchImpl: fakeFetch,
  });

  // Token attached to apiBase paths
  assert.equal(
    api.authUrl('/api/preview/abc123', { v: 2 }),
    'http://127.0.0.1:41000/api/preview/abc123?token=secret-tok&v=2',
  );
  // Media origin URL does NOT receive sidecar auth token
  assert.equal(
    api.resolveUrl('http://127.0.0.1:41001/scene-files/abc/index.html'),
    'http://127.0.0.1:41001/scene-files/abc/index.html',
  );

  // Scene payload progress passes mediaToken separately from session token
  await api.getScenePayloadProgress('wpTok99');
  const progUrl = new URL(calls[0].url);
  assert.equal(progUrl.searchParams.get('token'), 'secret-tok');
  assert.equal(progUrl.searchParams.get('mediaToken'), 'wpTok99');
  assert.equal(calls[0].init.headers['x-agwe-token'], 'secret-tok');

  // HEAD scene frame parses GPU headers
  const head = await api.headSceneFrame('wpTok99');
  assert.equal(head.exists, true);
  assert.equal(head.isGpu, true);
  assert.equal(head.width, 1280);
  assert.equal(head.height, 720);

  // SSE subscription dispatches events and cleans up
  let createdEs = null;
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      createdEs = this;
    }
    addEventListener(name, fn) {
      this.listeners.set(name, fn);
    }
    close() {
      this.closed = true;
    }
  }

  const sseApi = createApiClient({
    apiBase: 'http://127.0.0.1:41000',
    token: 'secret-tok',
    EventSourceImpl: FakeEventSource,
  });

  const received = [];
  const sub = sseApi.subscribeEvents((ev) => received.push(ev));
  assert.ok(createdEs.url.includes('/api/events?token=secret-tok'));
  createdEs.onmessage({ data: JSON.stringify({ type: 'settings', settings: { enabled: true } }) });
  assert.equal(received.length, 1);
  assert.equal(received[0].type, 'settings');
  sub.close();
  assert.equal(createdEs.closed, true);
});

// ── 3. Occlusion & Power-Saving State Machine Tests ──────────────────────────

test('evaluatePauseReason follows strict priority: hidden > blur > battery > occluded', () => {
  const allOn = { pauseOnHidden: true, pauseOnBlur: true, pauseOnBattery: true, pauseOnOccluded: true };

  assert.equal(evaluatePauseReason({ settings: allOn, hidden: true, focused: false, onBattery: true, hostOccluded: true }), 'hidden');
  assert.equal(evaluatePauseReason({ settings: allOn, hidden: false, focused: false, onBattery: true, hostOccluded: true }), 'blur');
  assert.equal(evaluatePauseReason({ settings: allOn, hidden: false, focused: true, onBattery: true, hostOccluded: true }), 'battery');
  assert.equal(evaluatePauseReason({ settings: allOn, hidden: false, focused: true, onBattery: false, hostOccluded: true }), 'occluded');
  assert.equal(evaluatePauseReason({ settings: allOn, hidden: false, focused: true, onBattery: false, hostOccluded: false }), '');

  // Disabling individual flags falls through cleanly
  assert.equal(
    evaluatePauseReason({
      settings: { pauseOnHidden: false, pauseOnBlur: false, pauseOnBattery: false, pauseOnOccluded: true },
      hidden: true,
      focused: false,
      onBattery: true,
      hostOccluded: true,
    }),
    'occluded',
  );
});

test('createOcclusionController handles events, Win32 occlusion probe gating, and clean teardown', async () => {
  const docListeners = new Map();
  const winListeners = new Map();
  const fakeDoc = {
    visibilityState: 'visible',
    hasFocus: () => true,
    addEventListener: (k, fn) => docListeners.set(k, fn),
    removeEventListener: (k) => docListeners.delete(k),
  };
  const fakeWin = {
    addEventListener: (k, fn) => winListeners.set(k, fn),
    removeEventListener: (k) => winListeners.delete(k),
  };

  let batteryCharging = true;
  let batteryChangeFn = null;
  const fakeNav = {
    getBattery: async () => ({
      get charging() { return batteryCharging; },
      addEventListener: (_k, fn) => { batteryChangeFn = fn; },
      removeEventListener: () => { batteryChangeFn = null; },
    }),
  };

  let hostOccludedResponse = false;
  let occlusionCalls = 0;
  const fakeApi = {
    getOcclusion: async () => {
      occlusionCalls += 1;
      return { ok: true, occluded: hostOccludedResponse, reason: hostOccludedResponse ? 'covered' : '' };
    },
  };

  let settings = { enabled: true, pauseOnHidden: true, pauseOnBlur: true, pauseOnBattery: true, pauseOnOccluded: true };
  const transitions = [];
  const ctrl = createOcclusionController({
    api: fakeApi,
    getSettings: () => settings,
    onChange: (st) => transitions.push(st.reason),
    doc: fakeDoc,
    win: fakeWin,
    nav: fakeNav,
  });

  ctrl.start();
  try {
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrl.getState().reason, '');
    assert.equal(occlusionCalls, 1);

    // Blur -> 'blur'
    fakeDoc.hasFocus = () => false;
    winListeners.get('blur')();
    assert.equal(ctrl.getState().reason, 'blur');

    // Focus restores
    fakeDoc.hasFocus = () => true;
    winListeners.get('focus')();
    assert.equal(ctrl.getState().reason, '');

    // Battery discharging -> 'battery'
    batteryCharging = false;
    batteryChangeFn();
    assert.equal(ctrl.getState().reason, 'battery');

    // Charging restored -> ''
    batteryCharging = true;
    batteryChangeFn();
    assert.equal(ctrl.getState().reason, '');

    // Win32 host occlusion -> 'occluded'
    hostOccludedResponse = true;
    ctrl.refresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrl.getState().reason, 'occluded');

    // Hidden overrides occluded AND skips further occlusion polling while hidden
    const callsBeforeHide = occlusionCalls;
    fakeDoc.visibilityState = 'hidden';
    docListeners.get('visibilitychange')();
    assert.equal(ctrl.getState().reason, 'hidden');
    ctrl.refresh();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(occlusionCalls, callsBeforeHide, 'should not poll Win32 occlusion while hidden');
  } finally {
    // Destroy detaches everything
    ctrl.destroy();
  }
  assert.equal(docListeners.size, 0);
  assert.equal(winListeners.size, 0);
  assert.equal(batteryChangeFn, null);
});

// ── 4. Auto-Rotation Pool & Controller Tests ─────────────────────────────────

test('resolveRotationPool resolves all, favorites, custom group, and WE playlist pools accurately', () => {
  const inventory = {
    items: [
      { id: 'ws:101', type: 'video', source: 'workshop', contentRating: 'everyone', dir: 'D:/Steam/431960/101' },
      { id: 'ws:102', type: 'scene', source: 'workshop', contentRating: 'mature', dir: 'D:/Steam/431960/102' },
      { id: 'ws:103', type: 'web', source: 'workshop', contentRating: 'pg13', dir: 'D:/Steam/431960/103' },
      { id: 'up:201', type: 'image', source: 'upload', contentRating: 'unrated', dir: 'uploads/201' },
    ],
    playlists: [
      { name: 'Chill Mix', items: ['D:\\Steam\\431960\\101\\project.json', '103'] },
    ],
  };

  // 'all' with rating filter excluding mature
  const allFiltered = resolveRotationPool({
    rotationSource: 'all',
    filterTypes: ['video', 'scene', 'web', 'upload'],
    filterRatings: ['everyone', 'pg13', 'unrated'],
  }, inventory);
  assert.deepEqual(allFiltered.map((x) => x.id), ['ws:101', 'ws:103', 'up:201']);

  // 'favorites'
  const favPool = resolveRotationPool({
    rotationSource: 'favorites',
    favorites: ['ws:103', 'ws:999', 'ws:101'],
  }, inventory);
  assert.deepEqual(favPool.map((x) => x.id), ['ws:103', 'ws:101']);

  // Custom 'group'
  const grpPool = resolveRotationPool({
    rotationSource: 'group',
    rotationGroupId: 'grp-night',
    rotationGroups: [{ id: 'grp-night', name: 'Night', items: ['ws:102', 'up:201'] }],
  }, inventory);
  assert.deepEqual(grpPool.map((x) => x.id), ['ws:102', 'up:201']);

  // Steam WE 'playlist' (matches both path + numeric workshop id)
  const plPool = resolveRotationPool({
    rotationSource: 'playlist',
    rotationPlaylistName: 'Chill Mix',
  }, inventory);
  assert.deepEqual(plPool.map((x) => x.id), ['ws:101', 'ws:103']);
});

test('createRotationController supports sequential wrapping, non-repeating random deck, and prev history', () => {
  const items = [
    { id: 'a', type: 'video', contentRating: 'everyone' },
    { id: 'b', type: 'scene', contentRating: 'everyone' },
    { id: 'c', type: 'web', contentRating: 'everyone' },
    { id: 'd', type: 'image', contentRating: 'everyone' },
  ];
  let settings = {
    enabled: true,
    wallpaperId: 'a',
    rotationEnabled: false,
    rotationOrder: 'sequential',
    rotationSource: 'all',
    rotationIntervalSec: 60,
    filterTypes: ['video', 'scene', 'web', 'image', 'upload'],
    filterRatings: ['everyone', 'pg13', 'mature', 'unrated'],
  };

  const picked = [];
  const rot = createRotationController({
    getSettings: () => settings,
    getInventory: () => ({ items, playlists: [] }),
    onSelectWallpaper: (item) => {
      picked.push(item.id);
      settings = { ...settings, wallpaperId: item.id };
    },
    rng: () => 0.37,
  });

  // Sequential next & wrap
  assert.equal(rot.next().id, 'b');
  assert.equal(rot.next().id, 'c');
  assert.equal(rot.next().id, 'd');
  assert.equal(rot.next().id, 'a');
  assert.equal(rot.prev().id, 'd');

  // Switch to random non-repeating deck
  settings = { ...settings, rotationOrder: 'random', wallpaperId: 'a' };
  const cycle = [];
  for (let i = 0; i < 4; i++) {
    const chosen = rot.next();
    assert.notEqual(chosen.id, i === 0 ? 'a' : cycle[i - 1], 'random next must never repeat immediately');
    cycle.push(chosen.id);
  }
  // Should cover all 4 unique items within one shuffle cycle (skipping current 'a' on first draw)
  assert.equal(new Set(cycle.slice(0, 3)).size, 3);

  // Prev walks back through history
  const prevItem = rot.prev();
  assert.equal(prevItem.id, cycle[2]);

  // Deck builder avoids placing current item first
  const deck = buildShuffledDeck(['x', 'y', 'z'], 'x', () => 0.99);
  assert.notEqual(deck[0], 'x');

  rot.destroy();
});

// ── 5. Live Layer Budget, Progress, Non-Black Gate & Fallback Chain Tests ────

test('computeFirstFrameBudgetMs scales with fileSize and respects [15s, 60s] bounds', () => {
  assert.equal(computeFirstFrameBudgetMs(0), LIVE_FIRST_FRAME_BASE_MS);
  assert.equal(computeFirstFrameBudgetMs(null), LIVE_FIRST_FRAME_BASE_MS);
  // 80 MB at 8 MB/s floor -> +10s => 25s
  assert.equal(computeFirstFrameBudgetMs(80_000_000), 25000);
  // 240 MB -> +30s => 45s
  assert.equal(computeFirstFrameBudgetMs(240_000_000), 45000);
  // Huge 1 GB pkg capped cleanly at 60s
  assert.equal(computeFirstFrameBudgetMs(1_000_000_000), LIVE_FIRST_FRAME_MAX_MS);
});

test('evaluatePayloadProgress detects active transfer growth and stalled downloads', () => {
  const now = 100_000;
  const growing = evaluatePayloadProgress(1024, {
    ok: true, bytesServed: 4096, totalBytes: 8192, active: true, lastChunkAt: now - 500,
  }, now);
  assert.equal(growing.flowing, true);
  assert.equal(growing.progress, 0.5);

  const stalled = evaluatePayloadProgress(4096, {
    ok: true, bytesServed: 4096, totalBytes: 8192, active: true, lastChunkAt: now - 15000,
  }, now);
  assert.equal(stalled.flowing, false);

  const unseen = evaluatePayloadProgress(0, { ok: false }, now);
  assert.equal(unseen.flowing, false);
});

test('checkFramePixelsUsable rejects all-black, transparent, and uniform gray frames while accepting real scenes', () => {
  // All-black 64x64 frame
  const black = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  assert.equal(checkFramePixelsUsable(black).usable, false);

  // All-transparent frame
  const transparent = new Uint8ClampedArray(64 * 64 * 4);
  assert.equal(checkFramePixelsUsable(transparent).usable, false);

  // Uniform mid-gray frame (lit, but zero variance -> flat/unrendered)
  const flatGray = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < flatGray.length; i += 4) {
    flatGray[i] = 120; flatGray[i + 1] = 120; flatGray[i + 2] = 120; flatGray[i + 3] = 255;
  }
  assert.equal(checkFramePixelsUsable(flatGray).usable, false);

  // High-contrast gradient scene frame -> usable
  const gradient = new Uint8ClampedArray(64 * 64 * 4);
  for (let p = 0; p < 64 * 64; p++) {
    const v = (p % 64) * 4;
    gradient[p * 4] = v;
    gradient[p * 4 + 1] = Math.min(255, v + 30);
    gradient[p * 4 + 2] = 255 - v;
    gradient[p * 4 + 3] = 255;
  }
  const res = checkFramePixelsUsable(gradient);
  assert.equal(res.usable, true);
  assert.ok(res.litRatio > 0.5);
  assert.ok(res.variance > 100);
});

test('resolveLiveFallbackStep follows exact order: video -> gpu-frame -> preview -> notice', () => {
  const fullItem = {
    id: 'ws:1',
    token: 'tok1',
    sceneEmbeddedVideoUrl: '/api/scene-video/tok1',
    previewUrl: '/api/preview/tok1',
  };

  assert.equal(resolveLiveFallbackStep(fullItem, { hasGpuFrame: true }), 'video');
  assert.equal(resolveLiveFallbackStep(fullItem, { hasGpuFrame: true, videoFailed: true }), 'gpu-frame');
  assert.equal(resolveLiveFallbackStep(fullItem, { hasGpuFrame: true, videoFailed: true, gpuFrameFailed: true }), 'preview');
  assert.equal(resolveLiveFallbackStep(fullItem, { hasGpuFrame: true, videoFailed: true, gpuFrameFailed: true, previewFailed: true }), 'notice');
  assert.equal(resolveLiveFallbackStep({ id: 'ws:2', previewUrl: '/api/preview/tok2' }, { hasGpuFrame: false }), 'preview');
  assert.equal(resolveLiveFallbackStep({ id: 'ws:3' }, { hasGpuFrame: false }), 'notice');
});

test('buildLiveIframeUrl & mapMediaControlAction align with WebWallGL renderer and sidecar API', () => {
  const fakeApi = {
    getApiBase: () => 'http://127.0.0.1:41000',
    getMediaOriginBase: () => 'http://127.0.0.1:41001',
  };

  // Scene URL
  const sceneUrl = new URL(buildLiveIframeUrl({
    api: fakeApi,
    item: { type: 'scene', token: 'scTok', sceneSrc: 'scTok' },
    settings: {
      objectFit: 'fill',
      sceneFps: 60,
      muted: false,
      volume: 0.5,
      sceneQuality: 'native',
      sceneRenderDpr: 1.5,
      sceneAntiAliasing: 'fxaa',
    },
    devicePixelRatio: 2,
  }));
  assert.equal(sceneUrl.pathname, '/scene-live/index.html');
  assert.equal(sceneUrl.searchParams.get('type'), 'scene');
  assert.equal(sceneUrl.searchParams.get('src'), 'scTok');
  assert.equal(sceneUrl.searchParams.get('mediaBase'), 'http://127.0.0.1:41001/scene-files');
  assert.equal(sceneUrl.searchParams.get('fit'), 'stretch');
  assert.equal(sceneUrl.searchParams.get('sceneFps'), '60');
  assert.equal(sceneUrl.searchParams.get('muted'), 'false');
  assert.equal(sceneUrl.searchParams.get('resources'), 'native');
  assert.equal(sceneUrl.searchParams.get('renderDpr'), '1.5');
  assert.equal(sceneUrl.searchParams.get('aa'), 'fxaa');
  assert.equal(sceneUrl.searchParams.get('token'), null, 'must not leak API session token into iframe URL');

  // Web URL
  const webUrl = new URL(buildLiveIframeUrl({
    api: fakeApi,
    item: { type: 'web', token: 'webTok', sceneSrc: 'http://127.0.0.1:41001/scene-files/webTok/index.html' },
    settings: { objectFit: 'cover', sceneFps: 30, muted: true, volume: 0, sceneQuality: 'auto' },
  }));
  assert.equal(webUrl.searchParams.get('type'), 'web');
  assert.equal(webUrl.searchParams.get('webSandbox'), 'strict');
  assert.equal(webUrl.searchParams.get('src'), 'http://127.0.0.1:41001/scene-files/webTok/index.html');

  // Media control action mapping
  assert.equal(mapMediaControlAction('playPause'), 'toggle');
  assert.equal(mapMediaControlAction('skipNext'), 'next');
  assert.equal(mapMediaControlAction('skipPrevious'), 'previous');
  assert.equal(mapMediaControlAction('play'), 'play');
  assert.equal(mapMediaControlAction('pause'), 'pause');
});

test('createLiveLayer cross-origin postMessage bridge (__agWeLive: 1) syncs telemetry, commands, audioBands, mediaControl, and clean teardown', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const winListeners = new Map();
  const posted = [];
  const controlCalls = [];

  // Simulated cross-origin contentWindow: reading __wp / __wpStats throws SecurityError!
  const crossOriginWin = {
    get __wp() { throw new Error('SecurityError: Blocked a frame with origin'); },
    get __wpStats() { throw new Error('SecurityError: Blocked a frame with origin'); },
    postMessage(msg, origin) { posted.push({ msg, origin }); },
  };

  let createdIframe = null;
  const fakeContainer = {
    appendChild(el) {
      el.isConnected = true;
      createdIframe = el;
    },
  };

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };
  globalThis.document = {
    visibilityState: 'visible',
    createElement(tag) {
      const cls = new Set();
      return {
        tagName: tag.toUpperCase(),
        isConnected: false,
        style: {},
        contentWindow: crossOriginWin,
        classList: { add: (c) => cls.add(c), contains: (c) => cls.has(c) },
        setAttribute() {},
        addEventListener() {},
        remove() { this.isConnected = false; },
      };
    },
  };

  const fakeApi = {
    getApiBase: () => 'http://127.0.0.1:41000',
    getMediaOriginBase: () => 'http://127.0.0.1:41001',
    controlMedia: async (action) => { controlCalls.push(action); return { ok: true }; },
    headSceneFrame: async () => ({ ok: false, exists: false }),
    putSceneFrame: async () => ({ ok: true }),
  };

  const layer = createLiveLayer({ api: fakeApi });
  try {
    layer.mount(
      fakeContainer,
      { id: 'ws:42', token: 'tok42', type: 'scene', sceneSrc: 'tok42', fileSize: 1000 },
      { objectFit: 'cover', sceneFps: 30, muted: true, volume: 0, playbackMode: 'interactive', nowPlayingEnabled: true },
      false,
    );

    const msgListeners = [...(winListeners.get('message') || [])];
    assert.equal(msgListeners.length, 1, 'message listener attached');

    // Simulate telemetry arriving from cross-origin WebWallGL iframe
    msgListeners[0]({
      source: crossOriginWin,
      origin: 'http://127.0.0.1:41000',
      data: {
        __agWeLive: 1,
        type: 'telemetry',
        stats: { running: true, fps: 30 },
        state: { type: 'scene', paused: false, loadSettled: true, fallbackActive: false },
      },
    });

    // Initial sync commands dispatched via postMessage with exact apiOrigin
    assert.ok(posted.some((p) => p.origin === 'http://127.0.0.1:41000' && p.msg.__agWeLive === 1 && p.msg.type === 'cmd' && p.msg.method === 'setFit'));
    assert.ok(posted.some((p) => p.msg.type === 'cmd' && p.msg.method === 'enableMediaControl'));

    // Hot commands, props, and audio bands go over postMessage
    layer.pushProperties({ speed: 2 });
    assert.ok(posted.some((p) => p.msg.type === 'cmd' && p.msg.method === 'updateWebProps' && p.msg.args[0].speed === 2));

    layer.setAudioBands([255, 128, 0], true);
    const bandMsg = posted.find((p) => p.msg.type === 'audioBands' && Array.isArray(p.msg.bands));
    assert.ok(bandMsg, 'audioBands posted across origin');
    assert.equal(bandMsg.msg.bands[0], 1);

    // Reverse mediaControl message forwarded to api.controlMedia with mapped action
    msgListeners[0]({
      source: crossOriginWin,
      origin: 'http://127.0.0.1:41000',
      data: { __agWeLive: 1, type: 'mediaControl', action: 'skipNext' },
    });
    assert.deepEqual(controlCalls, ['next']);

    // Wait for one heartbeat tick (1s) to confirm cross-origin telemetry activates live layer
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(layer.getState().active, true);
    assert.equal(layer.getState().fps, 30);
    assert.equal(createdIframe.classList.contains('ag-we-live-ready'), true);
  } finally {
    layer.destroy();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }

  assert.equal(winListeners.get('message')?.size || 0, 0, 'message listener cleaned up on destroy');
  assert.ok(posted.some((p) => p.msg.type === 'cmd' && p.msg.method === 'release'), 'release command sent on unmount');
});

// ── 6. End-to-End Bundle Boot & Zero-Residue Teardown Smoke Test ─────────────

test('compiled dist/client-bundle.js boots cleanly and destroy() leaves zero DOM/attribute residue', async () => {
  const result = bundleClient({ rootDir: PROJECT_ROOT, writeOutput: false });

  class FakeElement {
    constructor(tag, ownerDoc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = ownerDoc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this._id = '';
      this._listeners = new Map();
      const props = new Map();
      this.style = {
        setProperty: (k, v) => props.set(k, String(v)),
        removeProperty: (k) => props.delete(k),
        getPropertyValue: (k) => props.get(k) || '',
        _props: props,
      };
      this.classList = {
        _set: new Set(),
        add: (...cls) => cls.forEach((c) => this.classList._set.add(c)),
        remove: (...cls) => cls.forEach((c) => this.classList._set.delete(c)),
        contains: (c) => this.classList._set.has(c),
        toggle: (c, force) => {
          const on = force !== undefined ? Boolean(force) : !this.classList._set.has(c);
          if (on) this.classList._set.add(c); else this.classList._set.delete(c);
          return on;
        },
      };
    }
    get id() { return this._id; }
    set id(val) {
      if (this._id && this.ownerDocument._byId.get(this._id) === this) this.ownerDocument._byId.delete(this._id);
      this._id = String(val || '');
      if (this._id && this.isConnected) this.ownerDocument._byId.set(this._id, this);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get firstChild() { return this.children[0] || null; }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      this.ownerDocument._indexTree(child, true);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      this.ownerDocument._indexTree(child, true);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      this.ownerDocument._indexTree(child, false);
      return child;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = v;
      if (k === 'class') {
        this.className = String(v);
        this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean));
      }
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    hasAttribute(k) { return this.attributes.has(k); }
    addEventListener(k, fn) { this._listeners.set(k, fn); }
    removeEventListener(k) { this._listeners.delete(k); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    matches() { return false; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getContext() { return null; }
  }

  const fakeDoc = {
    _byId: new Map(),
    visibilityState: 'visible',
    hasFocus: () => true,
    _listeners: new Map(),
    _indexTree(node, adding) {
      if (node && node._id) {
        if (adding) this._byId.set(node._id, node);
        else if (this._byId.get(node._id) === node) this._byId.delete(node._id);
      }
      if (node && Array.isArray(node.children)) {
        for (const c of node.children) this._indexTree(c, adding);
      }
    },
    createElement(tag) { return new FakeElement(tag, this); },
    createElementNS(_ns, tag) { return new FakeElement(tag, this); },
    createTextNode(t) { return new FakeElement('#text', this); },
    getElementById(id) { return this._byId.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(k, fn) { this._listeners.set(k, fn); },
    removeEventListener(k) { this._listeners.delete(k); },
  };
  fakeDoc.documentElement = new FakeElement('html', fakeDoc);
  fakeDoc.head = new FakeElement('head', fakeDoc);
  fakeDoc.body = new FakeElement('body', fakeDoc);
  fakeDoc.documentElement.appendChild(fakeDoc.head);
  fakeDoc.documentElement.appendChild(fakeDoc.body);

  const winListeners = new Map();
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/settings')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, settings: { enabled: true, wallpaperId: '' } }) };
    if (u.includes('/api/inventory')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, items: [], playlists: [], mediaOriginBase: 'http://127.0.0.1:41001' }) };
    if (u.includes('/api/presets')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, presets: [] }) };
    if (u.includes('/api/health')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, pid: 1234, uptimeMs: 1000 }) };
    if (u.includes('/api/occlusion')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, occluded: false, reason: '' }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    URL,
    URLSearchParams,
    Float32Array,
    Node: FakeElement,
    Element: FakeElement,
    HTMLElement: FakeElement,
    document: fakeDoc,
    navigator: {},
    fetch: fakeFetch,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ colorScheme: 'dark', display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener: (k, fn) => winListeners.set(k, fn),
    removeEventListener: (k) => winListeners.delete(k),
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  new vm.Script(result.code, { filename: 'dist/client-bundle.js' }).runInContext(sandbox);

  const handle = sandbox.__agWallpaperEngineBoot({
    apiBase: 'http://127.0.0.1:41000',
    mediaOriginBase: 'http://127.0.0.1:41001',
    token: 'tok-abc',
    version: '1.0.0',
    codeHash: result.shortHash,
  });

  try {
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(sandbox.__agWallpaperEngine, handle);
    assert.equal(handle.codeHash, result.shortHash);
    assert.equal(handle.token, 'tok-abc');
    assert.equal(handle.apiBase, 'http://127.0.0.1:41000');
    assert.ok(fakeDoc.getElementById('ag-we-trigger'), 'trigger mounted');
    assert.ok(fakeDoc.getElementById('ag-we-panel-host'), 'panel host mounted');
    assert.ok(fakeDoc.getElementById('ag-we-glass-css'), 'glass stylesheet mounted');
    assert.equal(fakeDoc.documentElement.getAttribute('data-ag-we-active'), 'on');

    handle.openPanel();
    assert.equal(handle.getDebugState().panelOpen, true);
    handle.closePanel();
    assert.equal(handle.getDebugState().panelOpen, false);
  } finally {
    handle.destroy();
  }

  // Zero-residue teardown verification
  assert.equal(sandbox.__agWallpaperEngine, undefined);
  assert.equal(fakeDoc.getElementById('ag-we-wallpaper-root'), null);
  assert.equal(fakeDoc.getElementById('ag-we-trigger'), null);
  assert.equal(fakeDoc.getElementById('ag-we-panel-host'), null);
  assert.equal(fakeDoc.getElementById('ag-we-glass-css'), null);
  assert.equal(fakeDoc.getElementById('ag-we-layer-css'), null);
  assert.equal(fakeDoc.getElementById('ag-we-panel-css'), null);
  for (const attr of [
    'data-ag-we-active',
    'data-ag-we-glass',
    'data-ag-we-sidebar',
    'data-ag-we-theme',
    'data-ag-we-paused',
    'data-ag-we-peek',
  ]) {
    assert.equal(fakeDoc.documentElement.hasAttribute(attr), false, `attribute ${attr} must be removed on destroy`);
  }
});

