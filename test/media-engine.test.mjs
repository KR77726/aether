import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createSteamDiscovery, parseLibraryFoldersVdf, WE_APPID } from '../src/media/steam-discovery.mjs';
import {
  extractEmbeddedMp4FromPkg,
  findEmbeddedMp4InPkg,
  probeImageSize,
  probeMp4,
} from '../src/media/mp4-probe.mjs';
import { createWallpaperScanner } from '../src/media/wallpaper-scan.mjs';
import { createInventoryService, parseUserPropDefs } from '../src/media/inventory.mjs';
import { createTranscodeService } from '../src/media/transcode.mjs';
import { createFrameStore, GPU_FRAME_MAX_BYTES } from '../src/media/frame-store.mjs';
import { createMediaOrigin, withMediaCrossOrigin } from '../src/media/media-origin.mjs';

// Minimal valid 1x1 PNG (67 bytes, valid signature + IHDR(1x1) + IDAT + IEND)
const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
  + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Build a synthetic minimal PKGV0001 container with one raw entry
function buildSyntheticPkg(entries) {
  const magic = Buffer.from('PKGV0001', 'utf8');
  const headerParts = [];
  const pushI32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n, 0);
    headerParts.push(b);
  };
  const pushU32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n, 0);
    headerParts.push(b);
  };
  pushI32(magic.length);
  headerParts.push(magic);
  pushI32(entries.length);

  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.path, 'utf8');
    pushI32(nameBuf.length);
    headerParts.push(nameBuf);
    pushU32(offset);
    pushU32(e.bytes.length);
    offset += e.bytes.length;
  }
  return Buffer.concat([...headerParts, ...entries.map((e) => e.bytes)]);
}

function makeTempDir(prefix = 'agwe-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function execAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 30000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}\n${stderr}`));
      else resolve({ stdout, stderr });
    });
  });
}

// ── 1. Steam Discovery ──────────────────────────────────────────────────────

test('parseLibraryFoldersVdf matches exact appid 431960 without false positives', () => {
  const sampleVdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "228980"    "1431960999"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
    "apps"
    {
      "431960"    "852341234"
    }
  }
}
`;
  const parsed = parseLibraryFoldersVdf(sampleVdf, WE_APPID);
  assert.deepEqual(parsed.owning, ['D:\\SteamLibrary']);
  assert.equal(parsed.all.length, 2);
});

test('createSteamDiscovery locates real local Wallpaper Engine and Workshop 431960', async () => {
  const discovery = createSteamDiscovery();
  const roots = await discovery.discoverRoots();
  assert.ok(roots.weRoot, 'Expected real local wallpaper_engine root to be found');
  assert.ok(
    roots.weRoot.toLowerCase().includes('wallpaper_engine'),
    `Unexpected weRoot: ${roots.weRoot}`,
  );
  assert.ok(roots.workshopDirs.length >= 1, 'Expected at least one Workshop 431960 dir');
  assert.ok(
    roots.workshopDirs.some((d) => d.toLowerCase().includes('431960')),
    `Expected workshop dir containing 431960, got ${JSON.stringify(roots.workshopDirs)}`,
  );

  // Cache hit returns identical object reference within TTL; invalidate refreshes
  const cached = await discovery.discoverRoots();
  assert.strictEqual(cached, roots);
  discovery.invalidate();
  const refreshed = await discovery.discoverRoots();
  assert.notStrictEqual(refreshed, roots);
  assert.equal(refreshed.weRoot, roots.weRoot);
});

// ── 2. Wallpaper Scanner Security & Real Library Scan ───────────────────────

test('wallpaper scanner rejects application type, unsafe extensions, and path traversal', async () => {
  const root = makeTempDir('agwe-scan-sec-');
  try {
    const wsDir = join(root, 'workshop');
    mkdirSync(join(wsDir, 'bad-app'), { recursive: true });
    writeFileSync(join(wsDir, 'bad-app', 'evil.exe'), 'MZ');
    writeFileSync(join(wsDir, 'bad-app', 'project.json'), JSON.stringify({
      title: 'Evil App',
      type: 'application',
      file: 'evil.exe',
    }));

    mkdirSync(join(wsDir, 'disguised-web'), { recursive: true });
    writeFileSync(join(wsDir, 'disguised-web', 'payload.ps1'), 'echo hi');
    writeFileSync(join(wsDir, 'disguised-web', 'project.json'), JSON.stringify({
      title: 'Disguised Web',
      type: 'web',
      file: 'payload.ps1',
    }));

    mkdirSync(join(wsDir, 'traversal'), { recursive: true });
    writeFileSync(join(wsDir, 'secret.html'), '<h1>secret</h1>');
    writeFileSync(join(wsDir, 'traversal', 'project.json'), JSON.stringify({
      title: 'Traversal',
      type: 'web',
      file: '../secret.html',
    }));

    mkdirSync(join(wsDir, 'good-image'), { recursive: true });
    writeFileSync(join(wsDir, 'good-image', 'pic.png'), VALID_1X1_PNG);
    writeFileSync(join(wsDir, 'good-image', 'project.json'), JSON.stringify({
      title: 'Safe Image',
      type: 'image',
      file: 'pic.png',
      contentrating: 'Everyone',
      general: { properties: { schemecolor: { type: 'color', value: '0.2 0.4 0.8' } } },
    }));

    const scanner = createWallpaperScanner({ workshopDirs: [wsDir] });
    const res = await scanner.scan();
    assert.equal(res.entries.length, 1);
    assert.equal(res.entries[0].id, 'ws:good-image');
    assert.equal(res.entries[0].schemeColor, 'rgb(51, 102, 204)');
    assert.equal(res.entries[0].contentRating, 'everyone');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('inventory service scans real local library (116+ items across video, scene, web) with opaque tokens', async () => {
  const tempData = makeTempDir('agwe-inv-real-');
  try {
    const inventory = createInventoryService({
      dataDir: tempData,
      getMediaOriginBase: () => 'http://127.0.0.1:49999',
    });

    const inv = await inventory.getInventory({ forceRescan: true });
    assert.ok(inv.items.length >= 116, `Expected >= 116 real wallpapers, got ${inv.items.length}`);
    assert.ok(inv.stats.byType.scene >= 50, `Expected >= 50 scenes, got ${inv.stats.byType.scene}`);
    assert.ok(inv.stats.byType.video >= 10, `Expected >= 10 videos, got ${inv.stats.byType.video}`);
    assert.ok(inv.stats.byType.web >= 1, `Expected >= 1 web wallpaper, got ${inv.stats.byType.web}`);

    // Validate WallpaperItem contract fields and opaque tokens
    const sampleVideo = inv.items.find((i) => i.type === 'video' && i.mainFile.toLowerCase().endsWith('.mp4'));
    assert.ok(sampleVideo, 'Expected a real local MP4 video wallpaper');
    assert.ok(sampleVideo.token && !sampleVideo.token.includes('\\') && !sampleVideo.token.includes(':'));
    assert.equal(sampleVideo.mediaUrl, `/api/media/${sampleVideo.token}`);
    assert.equal(sampleVideo.previewUrl, `/api/preview/${sampleVideo.token}`);
    assert.ok(sampleVideo.width > 0 && sampleVideo.height > 0, `Expected probed video dimensions, got ${sampleVideo.width}x${sampleVideo.height}`);
    assert.ok(sampleVideo.fps > 0, `Expected probed video fps, got ${sampleVideo.fps}`);
    assert.ok(sampleVideo.duration > 0, `Expected probed video duration, got ${sampleVideo.duration}`);

    const sampleScene = inv.items.find((i) => i.type === 'scene');
    assert.ok(sampleScene, 'Expected a real local scene wallpaper');
    assert.equal(sampleScene.sceneSrc, sampleScene.token);
    assert.ok(sampleScene.fileSize > 0);

    const sampleWeb = inv.items.find((i) => i.type === 'web');
    assert.ok(sampleWeb, 'Expected a real local web wallpaper');
    assert.ok(sampleWeb.sceneSrc.startsWith(`http://127.0.0.1:49999/scene-files/${sampleWeb.token}/`));

    // Verify getPropsSchema on a wallpaper with properties
    const withProps = inv.items.find((i) => i.hasProperties);
    assert.ok(withProps, 'Expected at least one real wallpaper with general.properties');
    const propsRes = inventory.getPropsSchema(withProps.id, {});
    assert.ok(propsRes && propsRes.schema.length > 0);

    // Verify resolveSafeFile blocks traversal
    assert.equal(inventory.resolveSafeFile(sampleScene.token, '../project.json'), null);
    assert.equal(inventory.resolveSafeFile(sampleScene.token, '..\\..\\Windows\\win.ini'), null);
    const validPj = inventory.resolveSafeFile(sampleScene.token, 'project.json');
    assert.ok(validPj && validPj.exists);

    // Verify cannot delete non-upload wallpaper
    const delNonUpload = await inventory.deleteUpload(sampleScene.id);
    assert.equal(delNonUpload.ok, false);

    // Verify upload & delete lifecycle (Buffer + Readable stream)
    const uploaded = await inventory.uploadFile({
      streamOrBuffer: VALID_1X1_PNG,
      filename: 'test-pic.png',
      title: 'My Custom Upload',
    });
    assert.equal(uploaded.own, true);
    assert.equal(uploaded.type, 'image');
    assert.equal(uploaded.title, 'My Custom Upload');
    assert.equal(uploaded.width, 1);
    assert.equal(uploaded.height, 1);

    const streamUpload = await inventory.uploadFile({
      streamOrBuffer: Readable.from([VALID_1X1_PNG]),
      filename: 'test-pic.png',
      title: 'Stream Upload',
    });
    assert.equal(streamUpload.own, true);
    assert.notEqual(streamUpload.id, uploaded.id);

    const del1 = await inventory.deleteUpload(uploaded.id);
    assert.equal(del1.ok, true);
    assert.equal(inventory.getItemById(uploaded.id), null);

    const del2 = await inventory.deleteUpload(streamUpload.token);
    assert.equal(del2.ok, true);
  } finally {
    rmSync(tempData, { recursive: true, force: true });
  }
});

// ── 3. MP4 Probe, Image Probe & Embedded MP4 in PKG ─────────────────────────

test('probeImageSize, probeMp4, and embedded MP4 PKG detection/extraction', async () => {
  const dir = makeTempDir('agwe-probe-');
  try {
    const pngPath = join(dir, 'sample.png');
    writeFileSync(pngPath, VALID_1X1_PNG);
    assert.deepEqual(probeImageSize(pngPath), { width: 1, height: 1 });

    // Synthetic TEX blob containing an ftyp header at offset 32 (ftyp tag at 36)
    const texHeader = Buffer.alloc(32, 0x41);
    const fakeMp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom', 'latin1'),
      Buffer.alloc(48, 0x00),
    ]);
    const pkgBytes = buildSyntheticPkg([
      { path: 'materials/bg_main.tex', bytes: Buffer.concat([texHeader, fakeMp4]) },
      { path: 'materials/effect_mask.tex', bytes: Buffer.from('not-a-video') },
    ]);
    const pkgPath = join(dir, 'scene.pkg');
    writeFileSync(pkgPath, pkgBytes);

    const found = await findEmbeddedMp4InPkg(pkgPath);
    assert.equal(found.found, true);
    assert.equal(found.entryPath, 'materials/bg_main.tex');
    assert.equal(found.ftypOffset, 32);

    const extracted = await extractEmbeddedMp4FromPkg(pkgPath);
    assert.ok(extracted && extracted.byteLength === fakeMp4.length);
    assert.equal(Buffer.from(extracted.subarray(4, 8)).toString('latin1'), 'ftyp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseUserPropDefs preserves float order, combo native types, localization, and hidden props', () => {
  const project = {
    general: {
      localization: {
        'zh-CHS': { ui_speed: '播放速度' },
        'en-US': { ui_speed: 'Speed', ui_mode: 'Mode' },
      },
      properties: {
        b_prop: { type: 'slider', order: 10.5, text: '<b>ui_speed</b>', value: 1.5, min: 0.5, max: 3 },
        a_prop: {
          type: 'combo',
          order: 2,
          text: 'ui_mode',
          value: 2,
          options: [
            { label: 'Low', value: 1 },
            { label: 'High', value: 2 },
          ],
        },
        secret_internal: { type: 'bool', order: 1, editable: false, value: true },
      },
    },
  };
  const defs = parseUserPropDefs(project, { a_prop: 1 });
  assert.deepEqual(defs.map((d) => d.name), ['secret_internal', 'a_prop', 'b_prop']);
  assert.equal(defs[0].hidden, true);
  assert.equal(defs[0].value, true);
  assert.equal(defs[1].value, 1);
  assert.equal(defs[1].default, 2);
  assert.equal(defs[1].overridden, true);
  assert.equal(defs[2].text, '<b>ui_speed</b>'.replace(/<[^>]*>/g, ''));
});

// ── 4. FFmpeg Availability, Range Streaming, Preview Extraction & FPS Cap ───

test('transcode service verifies ffmpeg, HTTP 206 Range, video preview, and 60->30fps transcode', async () => {
  const dir = makeTempDir('agwe-tc-');
  const tc = createTranscodeService({ cacheDir: join(dir, 'cache'), dataDir: dir });
  try {
    const ff = tc.getFfmpegInfo();
    assert.equal(ff.available, true, 'Expected system ffmpeg to be available synchronously');
    assert.ok(ff.path);

    // Generate a tiny deterministic 1-second 60fps MP4 for fast transcode + probe verification
    const srcMp4 = join(dir, 'test60.mp4');
    await execAsync(ff.path, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x180:rate=60',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      srcMp4,
    ]);

    const srcInfo = probeMp4(srcMp4);
    assert.ok(srcInfo, 'probeMp4 should parse generated MP4');
    assert.equal(srcInfo.width, 320);
    assert.equal(srcInfo.height, 180);
    assert.equal(Math.round(srcInfo.fps), 60);

    // Extract preview thumbnail
    const thumbPath = await tc.extractVideoPreview(srcMp4);
    assert.ok(thumbPath && existsSync(thumbPath), 'Expected extracted JPEG preview');

    // Source is already 60fps: fpsCap=60 skips transcode and marks status ready
    const fakeItem = { token: 'tok60test', mainAbs: srcMp4 };
    const skip60 = await tc.resolveMediaFile(fakeItem, 60);
    assert.equal(skip60.transcoded, false);
    assert.equal(skip60.state, 'ready');
    assert.equal(tc.getTranscodeStatus('tok60test', 60).state, 'ready');

    // Transcode 60fps -> 30fps with +faststart
    const resolved = await tc.resolveMediaFile(fakeItem, 30);
    assert.equal(resolved.transcoded, true);
    assert.equal(resolved.state, 'ready');
    assert.ok(existsSync(resolved.filePath));

    const outInfo = probeMp4(resolved.filePath);
    assert.ok(outInfo, 'probeMp4 should parse transcoded MP4');
    assert.equal(Math.round(outInfo.fps), 30);
    assert.equal(outInfo.moovAtStart, true);

    const status = tc.getTranscodeStatus('tok60test', 30);
    assert.equal(status.state, 'ready');
    assert.equal(status.progress, 1);

    // Verify HTTP 200, 206 Range, 416, ETag 304, and HEAD via streamFileWithRange
    const srv = createServer((req, res) => {
      tc.streamFileWithRange(req, res, resolved.filePath, 'video/mp4');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    try {
      const r206 = await fetch(`http://127.0.0.1:${port}/video`, {
        headers: { Range: 'bytes=0-1023' },
      });
      assert.equal(r206.status, 206);
      assert.ok(r206.headers.get('content-range')?.startsWith('bytes 0-1023/'));
      const chunk = Buffer.from(await r206.arrayBuffer());
      assert.equal(chunk.length, 1024);

      const etag = r206.headers.get('etag');
      assert.ok(etag);
      const r304 = await fetch(`http://127.0.0.1:${port}/video`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(r304.status, 304);

      const r416 = await fetch(`http://127.0.0.1:${port}/video`, {
        headers: { Range: 'bytes=999999999-' },
      });
      assert.equal(r416.status, 416);

      const rHead = await fetch(`http://127.0.0.1:${port}/video`, { method: 'HEAD' });
      assert.equal(rHead.status, 200);
      assert.equal(rHead.headers.get('accept-ranges'), 'bytes');
    } finally {
      srv.close();
      srv.closeAllConnections?.();
    }
  } finally {
    tc.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── 5. GPU Frame Store ──────────────────────────────────────────────────────

test('frame store validates PNG magic/size, parses IHDR dims, and serves HTTP HEAD/GET/PUT/DELETE', async () => {
  const dir = makeTempDir('agwe-frames-');
  try {
    const store = createFrameStore({ liveFramesDir: join(dir, 'live-frames') });

    // Reject invalid PNG
    const bad = await store.putFrame('abc123', Buffer.from('not-a-png-at-all'));
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 415);

    // Reject oversized (>10MB)
    const huge = Buffer.alloc(GPU_FRAME_MAX_BYTES + 16);
    const over = await store.putFrame('abc123', huge);
    assert.equal(over.ok, false);
    assert.equal(over.status, 413);

    // Accept valid PNG & inspect headers
    const ok = await store.putFrame('abc123', VALID_1X1_PNG);
    assert.equal(ok.ok, true);
    assert.equal(ok.width, 1);
    assert.equal(ok.height, 1);

    const head = store.headFrame('abc123');
    assert.equal(head.exists, true);
    assert.equal(head.headers['X-WE-GPU-W'], '1');
    assert.equal(head.headers['X-WE-GPU-H'], '1');

    // HTTP roundtrip via serveFrame
    const srv = createServer((req, res) => store.serveFrame(req, res, 'httpTok1'));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    try {
      const putRes = await fetch(`http://127.0.0.1:${port}/frame`, {
        method: 'PUT',
        body: VALID_1X1_PNG,
      });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.headers.get('x-we-gpu-w'), '1');

      const headRes = await fetch(`http://127.0.0.1:${port}/frame`, { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers.get('x-we-gpu-w'), '1');
      assert.equal(headRes.headers.get('x-we-gpu-h'), '1');

      const getRes = await fetch(`http://127.0.0.1:${port}/frame`);
      assert.equal(getRes.status, 200);
      assert.deepEqual(Buffer.from(await getRes.arrayBuffer()), VALID_1X1_PNG);

      const delRes = await fetch(`http://127.0.0.1:${port}/frame`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      const headGone = await fetch(`http://127.0.0.1:${port}/frame`, { method: 'HEAD' });
      assert.equal(headGone.status, 404);
    } finally {
      srv.close();
      srv.closeAllConnections?.();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── 6. Independent Media Origin, HTML CORS/Shim Injection, Storage & Scene-Live ──

test('withMediaCrossOrigin rewrites relative img/video tags safely and leaves external URLs intact', () => {
  const input = '<html><body><img src="bg.png"><img src="https://cdn.example.com/a.png"><video src="loop.mp4"></video><script>const s = "<img src=foo.png>";</script></body></html>';
  const out = withMediaCrossOrigin(input);
  assert.ok(out.includes('<img crossorigin="anonymous" src="bg.png">'));
  assert.ok(out.includes('<img src="https://cdn.example.com/a.png">'));
  assert.ok(out.includes('<video crossorigin="anonymous" src="loop.mp4"></video>'));
  assert.ok(out.includes('const s = "<img src=foo.png>";'));
  // Idempotent
  assert.equal(withMediaCrossOrigin(out), out);
});

test('media origin serves real scene.pkg with byte progress, injects WE shim + storage into web HTML, and serves /scene-live/*', async () => {
  const dir = makeTempDir('agwe-origin-');
  const diagEvents = [];
  const webStorageMap = new Map();
  const mockConfigStore = {
    getWebStorage: (tok) => webStorageMap.get(tok) || {},
    saveWebStorage: (tok, data) => { webStorageMap.set(tok, data); },
    getProps: () => ({ accent: '0.1 0.8 1.0' }),
  };

  let mediaOrigin;
  try {
    // Also add a synthetic web wallpaper under uploadsDir to guarantee deterministic img/video/props coverage
    const synthWebDir = join(dir, 'uploads', 'synth-web');
    mkdirSync(synthWebDir, { recursive: true });
    writeFileSync(join(synthWebDir, 'bg.png'), VALID_1X1_PNG);
    writeFileSync(join(synthWebDir, 'index.html'), '<!doctype html><html><head><title>Synth</title></head><body><img src="bg.png"><video src="clip.mp4"></video></body></html>');
    writeFileSync(join(synthWebDir, 'project.json'), JSON.stringify({
      title: 'Synth Web Test',
      type: 'web',
      file: 'index.html',
      general: {
        properties: {
          accent: { type: 'color', text: 'Accent', value: '1 1 1', order: 1 },
        },
      },
    }));

    const inventory = createInventoryService({
      dataDir: dir,
      uploadsDir: join(dir, 'uploads'),
      getMediaOriginBase: () => (mediaOrigin ? mediaOrigin.getBase() : ''),
    });

    mediaOrigin = createMediaOrigin({
      getInventoryService: () => inventory,
      getConfigStore: () => mockConfigStore,
      onDiag: (tag, msg, level) => diagEvents.push({ tag, msg, level }),
    });

    const { base, port } = await mediaOrigin.start();
    assert.ok(port > 0 && base === `http://127.0.0.1:${port}`);

    const inv = await inventory.getInventory({ forceRescan: true });

    // 1. Serve a REAL local scene.pkg from Workshop 431960 and verify byte-progress tracking
    const realScenePkg = inv.items.find(
      (i) => i.type === 'scene' && i.source === 'workshop' && i.mainFile.toLowerCase().endsWith('.pkg'),
    );
    assert.ok(realScenePkg, 'Expected a real Workshop scene.pkg');

    const pkgUrl = `${base}/scene-files/${realScenePkg.token}/${realScenePkg.mainFile}`;
    const pkgRes = await fetch(pkgUrl, { headers: { Range: 'bytes=0-4095' } });
    assert.equal(pkgRes.status, 206);
    assert.equal(pkgRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(pkgRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
    const pkgChunk = Buffer.from(await pkgRes.arrayBuffer());
    assert.equal(pkgChunk.length, 4096);

    const prog = mediaOrigin.getPayloadProgress(realScenePkg.token);
    assert.equal(prog.ok, true);
    assert.ok(prog.bytesServed >= 4096, `Expected bytesServed >= 4096, got ${prog.bytesServed}`);
    assert.ok(prog.lastChunkAt > 0);

    // 2. Path traversal attempt returns 403
    const travRes = await fetch(`${base}/scene-files/${realScenePkg.token}/..%2F..%2Fproject.json`);
    assert.equal(travRes.status, 403);

    // 3. Real local Workshop Web wallpaper HTML receives injected WE shim!
    const realWeb = inv.items.find((i) => i.type === 'web' && i.source === 'workshop');
    assert.ok(realWeb, 'Expected a real Workshop web wallpaper');
    const realWebRes = await fetch(realWeb.sceneSrc);
    assert.equal(realWebRes.status, 200);
    const realWebHtml = await realWebRes.text();
    assert.ok(realWebHtml.includes('data-we-shim="host"'), 'Expected WE shim injected into real web wallpaper');
    assert.ok(realWebHtml.includes('__weShimInstalled'), 'Expected extracted WebWallGL shim body');
    assert.ok(realWebHtml.includes('data-we-storage="host"'));
    assert.ok(realWebHtml.includes('data-we-raf-cap="host"'));
    assert.ok(realWebHtml.includes('data-we-focus-guard="host"'));

    // 4. Synthetic Web wallpaper: verify crossorigin="anonymous", user prop seed override, and __we-storage roundtrip
    const synthItem = inv.items.find((i) => i.id === 'up-dir:synth-web');
    assert.ok(synthItem, 'Expected synthetic web wallpaper to be scanned');

    const storageUrl = `${base}/scene-files/${synthItem.token}/__we-storage`;
    const postSt = await fetch(storageUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ storage: { theme: 'aurora', count: 42 } }),
    });
    assert.equal(postSt.status, 200);
    const getSt = await fetch(storageUrl);
    assert.equal(getSt.status, 200);
    const stJson = await getSt.json();
    assert.deepEqual(stJson.storage, { theme: 'aurora', count: 42 });
    assert.deepEqual(stJson.data, { theme: 'aurora', count: 42 });

    const synthRes = await fetch(synthItem.sceneSrc);
    assert.equal(synthRes.status, 200);
    const synthHtml = await synthRes.text();
    assert.ok(synthHtml.includes('<img crossorigin="anonymous" src="bg.png">'));
    assert.ok(synthHtml.includes('<video crossorigin="anonymous" src="clip.mp4"></video>'));
    assert.ok(synthHtml.includes('window.__weSeedProps({"accent":{"value":"0.1 0.8 1.0"}})'));
    assert.ok(synthHtml.includes('"theme":"aurora"'));

    // 5. /diag beacon returns 204 and invokes onDiag
    const diagRes = await fetch(`${base}/diag?tag=test&msg=hello-world&lvl=info`);
    assert.equal(diagRes.status, 204);
    assert.ok(diagEvents.some((e) => e.tag === 'test' && e.msg === 'hello-world'));

    // 6. /scene-live/* serves WebWallGL renderer assets + global engine bundle
    for (const [sub, needle] of [
      ['index.html', 'webwallgl.global.min.js'],
      ['renderer.js', '__agWeLive'],
      ['default-wallpaper.html', 'WebWallGL Ambient Fallback'],
      ['engine/webwallgl.global.min.js', 'WebWallGL'],
    ]) {
      const r = await fetch(`${base}/scene-live/${sub}`);
      assert.equal(r.status, 200, `Expected 200 for /scene-live/${sub}`);
      const txt = await r.text();
      assert.ok(txt.includes(needle), `Expected ${sub} to contain ${needle}`);
      if (sub === 'renderer.js') {
        assert.ok(txt.includes('window.__wp ='), 'renderer.js missing window.__wp');
        assert.ok(txt.includes('enableMediaControl'), 'renderer.js missing enableMediaControl bridge cmd');
        assert.ok(txt.includes('audioBands'), 'renderer.js missing audioBands bridge handler');
      }
    }
  } finally {
    if (mediaOrigin) await mediaOrigin.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('steamDiscovery & wallpaperScanner support arbitrary custom folders, portable WE dirs, and direct single-project dirs', async () => {
  const dir = makeTempDir('agwe-custom-dirs-');
  try {
    // Layout D: arbitrary folder containing wallpaper subdirectories (no "431960" suffix)
    const arbitraryRoot = join(dir, 'MyWallpapers');
    const wpA = join(arbitraryRoot, 'aurora-pack');
    mkdirSync(wpA, { recursive: true });
    writeFileSync(join(wpA, 'bg.png'), VALID_1X1_PNG);
    writeFileSync(join(wpA, 'project.json'), JSON.stringify({ title: 'Aurora Custom Pack', type: 'image', file: 'bg.png' }));

    // Layout E: direct single wallpaper directory containing project.json
    const singleWp = join(dir, 'SoloWallpaper');
    mkdirSync(singleWp, { recursive: true });
    writeFileSync(join(singleWp, 'solo.png'), VALID_1X1_PNG);
    writeFileSync(join(singleWp, 'project.json'), JSON.stringify({ title: 'Solo Direct Project', type: 'image', file: 'solo.png' }));

    // Layout B: portable Wallpaper Engine directory with projects/myprojects
    const portableWe = join(dir, 'PortableWE');
    const myProj = join(portableWe, 'projects', 'myprojects', 'custom-scene');
    mkdirSync(myProj, { recursive: true });
    writeFileSync(join(myProj, 'frame.png'), VALID_1X1_PNG);
    writeFileSync(join(myProj, 'project.json'), JSON.stringify({ title: 'Portable MyProject', type: 'image', file: 'frame.png' }));

    const discovery = createSteamDiscovery({ customDirs: [arbitraryRoot, singleWp, portableWe] });
    const roots = await discovery.discoverRoots();
    assert.ok(roots.workshopDirs.includes(arbitraryRoot), 'arbitrary folder with project.json subdirs should be discovered');
    assert.ok(roots.workshopDirs.includes(singleWp), 'direct single project.json folder should be discovered');
    assert.ok(
      roots.workshopDirs.includes(join(portableWe, 'projects', 'myprojects')) || roots.weRoot === portableWe,
      'portable WE projects/myprojects should be discovered',
    );

    const scanner = createWallpaperScanner();
    const scanned = await scanner.scan({ weRoot: null, workshopDirs: [arbitraryRoot, singleWp, join(portableWe, 'projects', 'myprojects')], uploadDir: null });
    const titles = new Set(scanned.entries.map((e) => e.title));
    assert.ok(titles.has('Aurora Custom Pack'));
    assert.ok(titles.has('Solo Direct Project'));
    assert.ok(titles.has('Portable MyProject'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
