import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  installPlugin,
  verifyZeroAgentOverhead,
  verifyInstalledPayload,
  runSuiteCoexistenceCheck,
  inspectDevToolsPort,
  ensureWindowsCdpShortcuts,
  SYNC_FILES,
  SYNC_DIRS,
  FORBIDDEN_AGENT_ENTRIES,
} from '../scripts/install.mjs';

function makeFakeSourceRepo(rootDir) {
  const write = (rel, content) => {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };

  write(
    'plugin.json',
    JSON.stringify({
      name: 'antigravity-wallpaper-engine',
      displayName: 'Wallpaper Engine',
      description: 'Test manifest',
      version: '1.0.0',
      logo: 'assets/logo.png',
    }),
  );
  write(
    'package.json',
    JSON.stringify({
      name: 'antigravity-wallpaper-engine',
      version: '1.0.0',
      type: 'module',
    }),
  );
  write('README.md', '# Test README\n');
  write('LICENSE', 'MIT License\n');
  write('assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  write(
    'sidecars/daemon/sidecar.json',
    JSON.stringify({
      command: 'node',
      args: ['../daemon/main.mjs'],
      restart_policy: 'always',
    }),
  );
  write('sidecars/daemon/main.mjs', 'export const ok = true;\n');
  write(
    'dist/client-bundle.js',
    '(function(){ globalThis.__agWallpaperEngineBoot = function(){ return true; }; ' +
      '/* padding to pass minimal size sanity check for test bundle */ })();\n',
  );

  for (const dir of SYNC_DIRS) {
    if (dir === 'node_modules/webwallgl') {
      write(`${dir}/webwallgl.global.min.js`, 'window.WebWallGL = {};\n');
      write(`${dir}/package.json`, '{"name":"webwallgl","version":"3.3.0"}\n');
      write(`${dir}/LICENSE`, 'MIT\n');
    } else {
      write(`${dir}/index.mjs`, 'export const stub = 1;\n');
    }
  }
}

test('installPlugin syncs all required files, cleans stale & forbidden dirs, and verifies zero agent overhead', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-inst-test-'));
  try {
    const src = path.join(tmp, 'src-repo');
    const dst = path.join(tmp, 'installed-plugin');
    const fakeAsar = path.join(tmp, 'app.asar');
    fs.writeFileSync(fakeAsar, 'fake-asar-bytes');

    makeFakeSourceRepo(src);

    // Pre-seed stale files & forbidden agent dirs in target to verify clean purge
    fs.mkdirSync(path.join(dst, 'skills', 'bad-skill'), { recursive: true });
    fs.writeFileSync(path.join(dst, 'skills', 'bad-skill', 'SKILL.md'), 'should be purged');
    fs.writeFileSync(path.join(dst, 'mcp_config.json'), '{}');
    fs.mkdirSync(path.join(dst, 'src', 'host'), { recursive: true });
    fs.writeFileSync(path.join(dst, 'src', 'host', 'stale-orphan.mjs'), 'stale');

    const res = installPlugin({
      sourceDir: src,
      targetDir: dst,
      asarPath: fakeAsar,
      skipSuiteCheck: true,
      autoBuild: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.zeroAgent.ok, true);
    assert.equal(res.payload.ok, true);
    assert.equal(res.asarUntouched, true);
    assert.ok(res.fileCount >= SYNC_FILES.length + SYNC_DIRS.length);

    // Verify all forbidden entries are gone
    for (const rel of FORBIDDEN_AGENT_ENTRIES) {
      assert.equal(fs.existsSync(path.join(dst, rel)), false, `${rel} should not exist`);
    }
    // Verify stale orphan was purged
    assert.equal(fs.existsSync(path.join(dst, 'src', 'host', 'stale-orphan.mjs')), false);
    // Verify self-contained webwallgl copied
    assert.equal(
      fs.existsSync(path.join(dst, 'node_modules', 'webwallgl', 'webwallgl.global.min.js')),
      true,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyZeroAgentOverhead detects forbidden directories and manifest keys', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-zero-test-'));
  try {
    fs.writeFileSync(
      path.join(tmp, 'plugin.json'),
      JSON.stringify({
        name: 'test-plugin',
        displayName: 'Test',
        version: '1.0.0',
        mcpServers: { bad: {} },
      }),
    );
    fs.mkdirSync(path.join(tmp, 'rules'), { recursive: true });

    const res = verifyZeroAgentOverhead(tmp);
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.includes('rules')));
    assert.ok(res.violations.some((v) => v.includes('mcpServers')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyInstalledPayload catches syntax errors in dist/client-bundle.js', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-payload-test-'));
  try {
    makeFakeSourceRepo(tmp);
    fs.writeFileSync(path.join(tmp, 'dist', 'client-bundle.js'), 'function broken( {');
    const res = verifyInstalledPayload(tmp);
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.includes('syntax error')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runSuiteCoexistenceCheck handles missing suite script cleanly', () => {
  const res = runSuiteCoexistenceCheck(path.join(os.tmpdir(), 'nonexistent-suite-sync.js'));
  assert.equal(res.ran, false);
  assert.equal(res.ok, true);
});

test('inspectDevToolsPort parses valid port file and ensureWindowsCdpShortcuts skips cleanly on non-win32/empty', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-dtp-test-'));
  try {
    const agDir = path.join(tmp, 'Antigravity');
    fs.mkdirSync(agDir, { recursive: true });
    fs.writeFileSync(path.join(agDir, 'DevToolsActivePort'), '61160\n/devtools/browser/abc\n', 'utf8');
    const info = inspectDevToolsPort({ platform: 'win32', env: { APPDATA: tmp }, homeDir: tmp });
    assert.equal(info.exists, true);
    assert.equal(info.port, 61160);

    const nonWin = ensureWindowsCdpShortcuts({ platform: 'darwin' });
    assert.equal(nonWin.supported, false);
    const emptyWin = ensureWindowsCdpShortcuts({ platform: 'win32', shortcutPaths: [] });
    assert.equal(emptyWin.supported, true);
    assert.equal(emptyWin.checked, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
