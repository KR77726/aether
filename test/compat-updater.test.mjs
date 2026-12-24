import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseHostVersion, createCompatGuard } from '../src/ui/compat-guard.js';
import { formatDiagTime } from '../src/ui/tabs/system-tab.js';
import {
  parseSemver,
  compareSemver,
  parseRepoSlug,
  parseSha256Sums,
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

test('parseSha256Sums matches exact release asset checksum and updater reads live plugin.json version', async () => {
  const sumText = [
    '# SHA256 checksums',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  aether-v1.2.0.tar.gz',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *other.tar.gz',
  ].join('\n');
  assert.equal(parseSha256Sums(sumText, 'aether-v1.2.0.tar.gz'), 'a'.repeat(64));
  assert.equal(parseSha256Sums(sumText, 'other.tar.gz'), 'b'.repeat(64));
  assert.equal(parseSha256Sums(sumText, 'missing.tar.gz'), '');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-upd-ver-'));
  try {
    fs.writeFileSync(path.join(tmp, 'plugin.json'), JSON.stringify({ name: 'aether', version: '1.2.0' }));
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'aether', version: '1.2.0' }));
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/demo/aether/releases/tag/v1.2.0',
          assets: [
            { name: 'aether-v1.2.0.tar.gz', browser_download_url: 'https://example.invalid/aether-v1.2.0.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.invalid/SHA256SUMS.txt' },
          ],
        };
      },
    });
    // Start with stale constructor currentVersion 1.1.1 while plugin.json on disk is already 1.2.0
    const svc = createUpdaterService({
      pluginRoot: tmp,
      currentVersion: '1.1.1',
      repoOverride: 'demo/aether',
      fetchImpl: mockFetch,
    });
    const st = await svc.checkForUpdate({ force: true });
    assert.equal(st.currentVersion, '1.2.0');
    assert.equal(st.updateAvailable, false);
    assert.equal(st.status, 'up_to_date');
    assert.equal(st.assetName, 'aether-v1.2.0.tar.gz');
    assert.equal(st.checksumsUrl, 'https://example.invalid/SHA256SUMS.txt');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('formatDiagTime formats Unix epoch ms and ISO strings cleanly into HH:MM:SS', () => {
  const fixed = Date.UTC(2026, 11, 24, 0, 29, 15);
  const formatted = formatDiagTime(fixed);
  assert.match(formatted, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatDiagTime('2026-12-24T08:29:15.123Z'), '08:29:15');
  assert.equal(formatDiagTime(''), '--:--:--');
});
