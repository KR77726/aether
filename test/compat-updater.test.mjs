import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseHostVersion, createCompatGuard } from '../src/ui/compat-guard.js';
import {
  parseSemver,
  compareSemver,
  parseRepoSlug,
  createUpdaterService,
} from '../src/host/updater.mjs';

test('parseHostVersion extracts Antigravity, Electron, and Chromium versions cleanly', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Antigravity/2.42.0 Chrome/152.0.7977.167 Electron/44.9.1 Safari/537.36';
  const parsed = parseHostVersion(ua);
  assert.deepEqual(parsed, {
    host: '2.42.0',
    electron: '44.9.1',
    chromium: '152.0.7977.167',
  });
});

test('updater semver comparison and GitHub repo slug parsing work accurately', () => {
  assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3]);
  assert.equal(compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);

  assert.equal(parseRepoSlug('owner/aether'), 'owner/aether');
  assert.equal(parseRepoSlug('https://github.com/owner/aether.git'), 'owner/aether');
  assert.equal(parseRepoSlug('git@github.com:owner/aether.git'), 'owner/aether');
  assert.equal(parseRepoSlug('not a valid repo!'), '');
});

test('createUpdaterService reports unconfigured cleanly and detects newer GitHub releases', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-upd-test-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'aether', version: '1.1.0' }));

    const unconf = createUpdaterService({ pluginRoot: tmp, currentVersion: '1.1.0', env: {} });
    const st0 = await unconf.checkForUpdate({ force: true });
    assert.equal(st0.ok, true);
    assert.equal(st0.status, 'unconfigured');
    assert.equal(st0.updateAvailable, false);

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/demo/aether/releases/tag/v1.2.0',
          tarball_url: 'https://api.github.com/repos/demo/aether/tarball/v1.2.0',
          body: 'Antigravity 2.45 DOM compat patch',
          published_at: '2026-12-21T00:00:00Z',
        };
      },
    });

    const configured = createUpdaterService({
      pluginRoot: tmp,
      currentVersion: '1.1.0',
      repoOverride: 'demo/aether',
      fetchImpl: mockFetch,
    });
    const st1 = await configured.checkForUpdate({ force: true });
    assert.equal(st1.ok, true);
    assert.equal(st1.status, 'update_available');
    assert.equal(st1.latestVersion, '1.2.0');
    assert.equal(st1.updateAvailable, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createCompatGuard runs safely in headless/minimal environments and cleans up on destroy', () => {
  const guard = createCompatGuard({ getEnabled: () => true });
  const rep = guard.runCheck({ heal: true });
  assert.equal(rep.totalAnchors, 5);
  assert.equal(rep.autoHealedCount, 0);
  guard.destroy();
});
