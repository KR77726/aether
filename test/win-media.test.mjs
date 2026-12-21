import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { after, before, describe, test } from 'node:test';

import {
  DEFAULT_HELPER_SOURCE,
  ensureWinMediaHelper,
  findCscCompiler,
  findWinMetadata,
} from '../src/win-media/helper-compiler.mjs';
import { createWinMediaBridge } from '../src/win-media/media-bridge.mjs';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

describe('win-media native Windows helper & bridge', () => {
  let tempRoot = '';
  let compiledExe = '';

  before(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ag-we-win-media-test-'));
  });

  after(() => {
    if (tempRoot && existsSync(tempRoot)) {
      try {
        rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows file lock during cleanup
      }
    }
  });

  test('compiler discovery finds stock .NET csc.exe and WinMetadata', () => {
    assert.equal(process.platform, 'win32');
    const csc = findCscCompiler();
    assert.ok(csc && existsSync(csc.cscPath), 'csc.exe should be found');
    const meta = findWinMetadata();
    assert.equal(meta.available, true, 'WinMetadata winmd files should be available');
    assert.equal(meta.winmdPaths.length, 3);
    assert.ok(existsSync(DEFAULT_HELPER_SOURCE), 'win-media-helper.cs should exist');
  });

  test('ensureWinMediaHelper compiles once and hits SHA-256 cache on subsequent calls', async () => {
    const dataDir = join(tempRoot, 'compile-data');
    const first = await ensureWinMediaHelper({ dataDir });
    assert.equal(first.ok, true, `compile failed: ${first.error || ''} ${first.stdout || ''}`);
    assert.equal(first.cached, false);
    assert.equal(first.hasWinRt, true);
    assert.ok(first.exePath && existsSync(first.exePath));
    compiledExe = first.exePath;

    const t0 = Date.now();
    const second = await ensureWinMediaHelper({ dataDir });
    const elapsed = Date.now() - t0;
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(second.exePath, first.exePath);
    assert.equal(second.hash, first.hash);
    assert.ok(elapsed < 100, `expected cached lookup <100ms, got ${elapsed}ms`);

    // Concurrent single-flight force rebuild should both succeed cleanly
    const [r1, r2] = await Promise.all([
      ensureWinMediaHelper({ dataDir, forceRebuild: true }),
      ensureWinMediaHelper({ dataDir, forceRebuild: true }),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.hash, r2.hash);
  });

  test('native helper stdio NDJSON handshake, WASAPI gating, SMTC, occlusion, and clean EOF exit', async () => {
    assert.ok(compiledExe && existsSync(compiledExe), 'helper must be compiled first');
    const cacheDir = join(tempRoot, 'direct-cache');
    const proc = spawn(compiledExe, ['--cache-dir', cacheDir, '--no-audio', '--process', 'Antigravity'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const events = [];
    const responses = new Map();
    const waiters = new Map();
    let buf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.event) {
          events.push(msg);
        } else if (msg.id !== undefined) {
          responses.set(msg.id, msg);
          const w = waiters.get(msg.id);
          if (w) {
            waiters.delete(msg.id);
            w(msg);
          }
        }
      }
    });

    function rpc(id, payload, timeoutMs = 5000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`RPC ${id} (${payload.cmd}) timed out`));
        }, timeoutMs);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        proc.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
      });
    }

    try {
      // 1. hello
      const hello = await rpc(1, { cmd: 'hello' });
      assert.equal(hello.ok, true);
      assert.equal(hello.protocol, 1);
      assert.ok(Array.isArray(hello.features));
      assert.ok(hello.features.includes('wasapi'));
      assert.ok(hello.features.includes('smtc'));
      assert.ok(hello.features.includes('occlusion'));

      // 2. Verify zero spectrum events while audio is disabled
      await sleep(180);
      const specWhileOff = events.filter((e) => e.event === 'spectrum');
      assert.equal(specWhileOff.length, 0, 'no spectrum events should emit while audio is disabled');

      // 3. Enable WASAPI loopback audio capture
      const audioOn = await rpc(2, { cmd: 'set_audio', enabled: true });
      assert.equal(audioOn.ok, true);
      assert.equal(audioOn.enabled, true);

      // Wait briefly for WASAPI capture thread to initialize and emit spectrum frames
      const waitStart = Date.now();
      let audioStatusEv = null;
      while (Date.now() - waitStart < 2500) {
        audioStatusEv = events.find(
          (e) => e.event === 'audio_status' && (e.status === 'running' || e.status === 'unavailable'),
        );
        const specCount = events.filter((e) => e.event === 'spectrum').length;
        if (audioStatusEv && (audioStatusEv.status === 'unavailable' || specCount >= 2)) break;
        await sleep(50);
      }
      assert.ok(audioStatusEv, 'should emit audio_status after enabling WASAPI');
      if (audioStatusEv.status === 'running') {
        const specs = events.filter((e) => e.event === 'spectrum');
        assert.ok(specs.length >= 1, 'should emit spectrum frames when WASAPI is running');
        const last = specs[specs.length - 1];
        assert.equal(last.bands.length, 64);
        for (const v of last.bands) {
          assert.equal(typeof v, 'number');
          assert.ok(Number.isInteger(v) && v >= 0 && v <= 255);
        }
      }

      // 4. Disable WASAPI and ensure spectrum stops
      const audioOff = await rpc(3, { cmd: 'set_audio', enabled: false });
      assert.equal(audioOff.ok, true);
      assert.equal(audioOff.enabled, false);
      assert.equal(audioOff.status, 'off');
      await sleep(120);
      const countAfterOff = events.filter((e) => e.event === 'spectrum').length;
      await sleep(220);
      assert.equal(
        events.filter((e) => e.event === 'spectrum').length,
        countAfterOff,
        'spectrum events must stop after set_audio(false)',
      );

      // 5. Query SMTC Now Playing
      const np = await rpc(4, { cmd: 'now_playing' });
      assert.equal(np.ok, true);
      assert.ok(['running', 'idle', 'unavailable'].includes(np.status));
      assert.ok(np.media === null || typeof np.media === 'object');

      // 6. Control validation (unknown action rejected gracefully without crashing)
      const badCtrl = await rpc(5, { cmd: 'control', action: 'self-destruct' });
      assert.equal(badCtrl.ok, false);
      assert.equal(badCtrl.error, 'unknown-action');

      // 7. Win32 Occlusion Probe (real Antigravity + nonexistent process)
      const occAg = await rpc(6, { cmd: 'occlusion', processName: 'Antigravity' });
      assert.equal(occAg.ok, true);
      assert.equal(typeof occAg.occluded, 'boolean');
      assert.equal(typeof occAg.reason, 'string');

      const occNone = await rpc(7, { cmd: 'occlusion', processName: 'DefinitelyNotRunningProcessXYZ999' });
      assert.equal(occNone.ok, true);
      assert.equal(occNone.occluded, false);
      assert.equal(occNone.reason, 'window_not_found');

      // 8. Clean exit when stdin closes (EOF)
      const exitPromise = new Promise((resolve) => {
        proc.once('exit', (code, signal) => resolve({ code, signal }));
      });
      proc.stdin.end();
      const exitResult = await Promise.race([
        exitPromise,
        sleep(3000).then(() => ({ timeout: true })),
      ]);
      assert.notEqual(exitResult.timeout, true, 'helper must exit cleanly on stdin EOF');
      assert.equal(exitResult.code, 0);
    } finally {
      if (proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }
  });

  test('createWinMediaBridge full lifecycle, strict audio gating, SMTC, occlusion, and status', async () => {
    const dataDir = join(tempRoot, 'bridge-data');
    const cacheDir = join(tempRoot, 'bridge-cache');
    const logs = [];
    const bridge = createWinMediaBridge({
      dataDir,
      cacheDir,
      onLog: (msg, lvl) => logs.push({ msg, lvl }),
      env: {}, // ensure AG_WE_MEDIA_BRIDGE is unset so native tier runs
    });

    try {
      const startRes = await bridge.start({ audioEnabled: false });
      assert.equal(startRes.ok, true);
      assert.equal(startRes.backend, 'native-win-media');

      // Audio strictly gated OFF on boot
      const specOff = bridge.getSpectrum();
      assert.equal(specOff.ok, true);
      assert.equal(specOff.running, false);
      assert.equal(specOff.status, 'off');
      assert.equal(Array.isArray(specOff.bands), true);
      assert.equal(specOff.bands.length, 64);
      assert.ok(specOff.bands.every((v) => v === 0));

      // Toggle audio ON -> WASAPI activates and settles status immediately
      const enableRes = await bridge.setAudioEnabled(true);
      assert.equal(enableRes.ok, true);
      assert.equal(enableRes.enabled, true);
      assert.ok(
        ['running', 'unavailable'].includes(enableRes.status),
        `expected settled WASAPI status after setAudioEnabled(true), got: ${enableRes.status}`,
      );

      await sleep(120);
      const specOn = bridge.getSpectrum();
      assert.equal(specOn.ok, true);
      assert.ok(['running', 'unavailable'].includes(specOn.status), `unexpected status: ${specOn.status}`);
      assert.equal(specOn.bands.length, 64);
      assert.equal(specOn.running, specOn.status === 'running');
      for (const b of specOn.bands) {
        assert.ok(Number.isInteger(b) && b >= 0 && b <= 255);
      }

      // Toggle audio OFF -> stops immediately and resets bands to zeros
      const disableRes = await bridge.setAudioEnabled(false);
      assert.equal(disableRes.ok, true);
      assert.equal(disableRes.enabled, false);
      const specAfterOff = bridge.getSpectrum();
      assert.equal(specAfterOff.running, false);
      assert.equal(specAfterOff.status, 'off');
      assert.ok(specAfterOff.bands.every((v) => v === 0));

      // Now Playing & Artwork
      const np = bridge.getNowPlaying();
      assert.equal(np.ok, true);
      assert.ok(['running', 'idle', 'unavailable'].includes(np.status));
      assert.ok(np.media === null || typeof np.media === 'object');
      const art = bridge.getArtwork();
      assert.ok(art === null || (Buffer.isBuffer(art.buffer) && typeof art.mime === 'string'));

      // Occlusion
      const occ = await bridge.getOcclusion();
      assert.equal(occ.ok, true);
      assert.equal(typeof occ.occluded, 'boolean');
      assert.equal(typeof occ.reason, 'string');

      // Control invalid action returns structured error
      const ctrlErr = await bridge.control('invalid-cmd');
      assert.equal(ctrlErr.ok, false);
      assert.equal(ctrlErr.error, 'unknown-action');

      // Status contract shape
      const status = bridge.getStatus();
      assert.equal(status.backend, 'native-win-media');
      assert.equal(status.audio.status, 'off');
      assert.ok(typeof status.nowPlaying.status === 'string');
      assert.equal(status.occlusion.supported, true);
      assert.equal(status.occlusion.status, 'ready');
    } finally {
      bridge.stop();
    }
  });

  test('createWinMediaBridge gracefully falls back when compilation fails (never throws)', async () => {
    const dataDir = join(tempRoot, 'fallback-data');
    const bridge = createWinMediaBridge({
      dataDir,
      env: {},
      compileImpl: async () => ({ ok: false, error: 'simulated csc missing' }),
    });

    try {
      const startRes = await bridge.start({ audioEnabled: false });
      assert.equal(startRes.backend, 'ffmpeg-fallback');

      const spec = bridge.getSpectrum();
      assert.equal(spec.ok, true);
      assert.equal(spec.running, false);
      assert.equal(spec.status, 'off');
      assert.equal(spec.bands.length, 64);

      const np = bridge.getNowPlaying();
      assert.equal(np.ok, true);
      assert.equal(np.status, 'unavailable');
      assert.equal(np.media, null);

      const occ = await bridge.getOcclusion();
      assert.equal(occ.ok, true);
      assert.equal(occ.occluded, false);
      assert.equal(occ.reason, 'unavailable');

      const ctrl = await bridge.control('toggle');
      assert.equal(ctrl.ok, false);
      assert.equal(ctrl.error, 'control-unsupported');

      const st = bridge.getStatus();
      assert.equal(st.backend, 'ffmpeg-fallback');
      assert.equal(st.occlusion.supported, false);
    } finally {
      bridge.stop();
    }
  });

  test('createWinMediaBridge supports Tier 1 upstream AG_WE_MEDIA_BRIDGE NDJSON protocol', async () => {
    const fakeBin = join(tempRoot, 'fake-upstream-bridge.exe');
    writeFileSync(fakeBin, 'placeholder');

    const bridge = createWinMediaBridge({
      dataDir: join(tempRoot, 'upstream-data'),
      cacheDir: join(tempRoot, 'upstream-cache'),
      env: { AG_WE_MEDIA_BRIDGE: fakeBin },
      spawnImpl: () => {
        const proc = new EventEmitter();
        proc.pid = 42424;
        proc.exitCode = null;
        proc.killed = false;
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.kill = () => {
          proc.killed = true;
          proc.exitCode = 0;
          proc.emit('exit', 0, null);
        };

        let inBuf = '';
        proc.stdin.setEncoding('utf8');
        proc.stdin.on('data', (chunk) => {
          inBuf += chunk;
          let idx;
          while ((idx = inBuf.indexOf('\n')) >= 0) {
            const line = inBuf.slice(0, idx).trim();
            inBuf = inBuf.slice(idx + 1);
            if (!line) continue;
            const req = JSON.parse(line);
            if (req.method === 'hello') {
              proc.stdout.write(JSON.stringify({
                id: req.id,
                ok: true,
                result: { protocol: 1, provider: 'mock-upstream', features: ['audio', 'metadata'] },
              }) + '\n');
            } else if (req.method === 'subscribe') {
              proc.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { ok: true } }) + '\n');
            } else if (req.method === 'now') {
              proc.stdout.write(JSON.stringify({
                id: req.id,
                ok: true,
                result: {
                  hasMedia: true,
                  track: { title: 'Test Song', artist: 'Test Artist', album: 'Test Album', source: { appName: 'MockPlayer' } },
                  playback: { state: 'playing', positionMs: 12000, durationMs: 180000, rate: 1, updatedAtMs: Date.now() },
                },
              }) + '\n');
            } else if (req.method === 'control') {
              proc.stdout.write(JSON.stringify({
                id: req.id,
                ok: true,
                result: { outcome: 'ok' },
              }) + '\n');
            }
          }
        });

        queueMicrotask(() => proc.emit('spawn'));
        return proc;
      },
    });

    try {
      const res = await bridge.start({ audioEnabled: false });
      assert.equal(res.ok, true);
      assert.equal(res.backend, 'upstream-bridge');

      const np = bridge.getNowPlaying();
      assert.equal(np.ok, true);
      assert.equal(np.media.title, 'Test Song');
      assert.equal(np.media.artist, 'Test Artist');
      assert.equal(np.media.playing, true);
      assert.equal(np.media.appName, 'MockPlayer');

      const ctrl = await bridge.control('toggle');
      assert.equal(ctrl.ok, true);
      assert.equal(ctrl.action, 'toggle');
    } finally {
      bridge.stop();
    }
  });
});
