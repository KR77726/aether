/**
 * Safe Online Update Checker & Verified Self-Updater for Aether.
 *
 * Security & Safety Invariants:
 * - Queries ONLY GitHub Releases API (https://api.github.com/repos/<owner>/<repo>/releases/latest)
 *   for the configured repository — zero telemetry, zero background tracking.
 * - NEVER touches app.asar.
 * - NEVER kills, signals, or restarts Antigravity.exe.
 * - Validates downloaded release integrity (`plugin.json` + `vm.Script(dist/client-bundle.js)`)
 *   before syncing runtime files in-place; Sidecar hot-reloads the updated client automatically!
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const CHECK_CACHE_MS = 30_000;
const FETCH_TIMEOUT_MS = 6_500;
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const MANAGED_SYNC_FILES = [
  'plugin.json',
  'package.json',
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'assets/logo.png',
  'sidecars/daemon/sidecar.json',
  'sidecars/daemon/main.mjs',
  'dist/client-bundle.js',
];

const MANAGED_SYNC_DIRS = [
  'src/shared',
  'src/host',
  'src/media',
  'src/win-media',
  'src/webwallgl',
];

export function parseSemver(raw) {
  const clean = String(raw || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function parseRepoSlug(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (SAFE_REPO_RE.test(trimmed)) return trimmed;
  const m = /github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git|\/|$)/i.exec(trimmed);
  return m && SAFE_REPO_RE.test(m[1]) ? m[1] : '';
}

export function readRepoFromPackage(pluginRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'));
    const fromAether = parseRepoSlug(pkg?.aether?.updateRepo);
    if (fromAether) return fromAether;
    const repoField = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
    return parseRepoSlug(repoField);
  } catch {
    return '';
  }
}

function copyDirInPlace(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirInPlace(src, dst);
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

function findExtractedRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'plugin.json'))) return extractDir;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isDirectory()) {
      const candidate = path.join(extractDir, e.name);
      if (fs.existsSync(path.join(candidate, 'plugin.json'))) return candidate;
    }
  }
  return null;
}

export function createUpdaterService({
  pluginRoot,
  currentVersion = '1.0.0',
  repoOverride = '',
  env = process.env,
  fetchImpl = globalThis.fetch,
  onUpdated = () => {},
  onLog = () => {},
} = {}) {
  const resolvedRoot = path.resolve(pluginRoot || process.cwd());
  const configuredRepo = parseRepoSlug(repoOverride || env?.AG_WE_UPDATE_REPO || '') || readRepoFromPackage(resolvedRoot);

  let lastStatus = {
    ok: true,
    currentVersion: String(currentVersion || '1.0.0'),
    latestVersion: null,
    updateAvailable: false,
    repo: configuredRepo,
    releaseUrl: configuredRepo ? `https://github.com/${configuredRepo}/releases` : '',
    tarballUrl: '',
    releaseNotes: '',
    publishedAt: '',
    checkedAt: 0,
    status: configuredRepo ? 'idle' : 'unconfigured',
    hint: configuredRepo
      ? '点击「检查在线更新」获取最新 Antigravity 版本兼容补丁'
      : '尚未绑定 GitHub 仓库（发布后在 package.json 配置 repository 或设置 AG_WE_UPDATE_REPO 即自动启用）',
  };
  let inFlightCheck = null;
  let applying = false;

  function getStatus() {
    return { ...lastStatus };
  }

  async function checkForUpdate({ force = false } = {}) {
    if (!configuredRepo) {
      lastStatus = {
        ...lastStatus,
        ok: true,
        status: 'unconfigured',
        checkedAt: Date.now(),
      };
      return getStatus();
    }

    if (!force && lastStatus.checkedAt > 0 && Date.now() - lastStatus.checkedAt < CHECK_CACHE_MS) {
      return getStatus();
    }
    if (inFlightCheck) return inFlightCheck;

    const task = (async () => {
      if (typeof fetchImpl !== 'function') {
        lastStatus = { ...lastStatus, ok: false, status: 'error', hint: '当前运行环境不支持在线请求', checkedAt: Date.now() };
        return getStatus();
      }
      try {
        const apiUrl = `https://api.github.com/repos/${configuredRepo}/releases/latest`;
        const res = await fetchImpl(apiUrl, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `Aether-Antigravity/${currentVersion}`,
          },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.status === 404) {
          lastStatus = {
            ...lastStatus,
            ok: true,
            status: 'up_to_date',
            latestVersion: String(currentVersion),
            updateAvailable: false,
            checkedAt: Date.now(),
            hint: '仓库尚未发布 Release，当前已是本地最新版本',
          };
          return getStatus();
        }
        if (!res.ok) {
          throw new Error(`GitHub API HTTP ${res.status}`);
        }
        const rel = await res.json();
        const tag = String(rel?.tag_name || '').trim();
        const latest = tag.replace(/^v/i, '') || null;
        const cmp = latest ? compareSemver(latest, currentVersion) : 0;
        const updateAvailable = cmp > 0;
        const releaseAsset = Array.isArray(rel?.assets)
          ? rel.assets.find((a) => /\.tar\.gz$|\.tgz$/i.test(String(a?.name || '')) && a?.browser_download_url)
          : null;

        lastStatus = {
          ok: true,
          currentVersion: String(currentVersion),
          latestVersion: latest,
          updateAvailable,
          repo: configuredRepo,
          releaseUrl: String(rel?.html_url || `https://github.com/${configuredRepo}/releases`),
          tarballUrl: String(releaseAsset?.browser_download_url || rel?.tarball_url || ''),
          releaseNotes: String(rel?.body || '').slice(0, 600),
          publishedAt: String(rel?.published_at || ''),
          checkedAt: Date.now(),
          status: updateAvailable ? 'update_available' : 'up_to_date',
          hint: updateAvailable
            ? `发现新版本 v${latest}（当前 v${currentVersion}），支持在线热更新`
            : `已是最新版本 v${currentVersion}`,
        };
        onLog(`Update check (${configuredRepo}): current=${currentVersion}, latest=${latest || 'none'}, available=${updateAvailable}`, 'info');
        return getStatus();
      } catch (err) {
        lastStatus = {
          ...lastStatus,
          ok: false,
          status: 'error',
          checkedAt: Date.now(),
          hint: `检查更新失败：${err?.message || err}`,
        };
        onLog(`Update check failed: ${err?.message || err}`, 'warn');
        return getStatus();
      }
    })();

    inFlightCheck = task;
    try {
      return await task;
    } finally {
      if (inFlightCheck === task) inFlightCheck = null;
    }
  }

  async function applyUpdate() {
    if (applying) {
      return { ok: false, error: 'update_in_progress', hint: '正在执行更新，请稍候' };
    }
    applying = true;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-upd-'));
    try {
      const st = await checkForUpdate({ force: true });
      if (!st.repo) {
        return { ok: false, error: 'unconfigured', hint: st.hint };
      }
      if (!st.tarballUrl) {
        return { ok: false, error: 'no_release_archive', hint: '未找到可下载的发布归档，请前往 GitHub Releases 手动更新' };
      }

      const tarFile = path.join(tmpDir, 'release.tar.gz');
      const extractDir = path.join(tmpDir, 'extract');
      fs.mkdirSync(extractDir, { recursive: true });

      const res = await fetchImpl(st.tarballUrl, {
        headers: { 'User-Agent': `Aether-Antigravity/${currentVersion}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        throw new Error(`Download failed (HTTP ${res.status})`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024) throw new Error('Downloaded archive is unexpectedly small');
      fs.writeFileSync(tarFile, buf);

      execFileSync('tar', ['-xzf', tarFile, '-C', extractDir], {
        windowsHide: true,
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const srcRoot = findExtractedRoot(extractDir);
      if (!srcRoot) throw new Error('Release archive missing plugin.json');

      // Build client bundle if release tarball is source-only
      const bundlePath = path.join(srcRoot, 'dist', 'client-bundle.js');
      const buildScript = path.join(srcRoot, 'scripts', 'build-client.mjs');
      if (!fs.existsSync(bundlePath) && fs.existsSync(buildScript)) {
        execFileSync(process.execPath, [buildScript], {
          cwd: srcRoot,
          windowsHide: true,
          timeout: 30_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }

      // Verify bundle JS syntax before modifying installed files
      if (!fs.existsSync(bundlePath)) throw new Error('Updated bundle missing');
      const bundleCode = fs.readFileSync(bundlePath, 'utf8');
      new vm.Script(bundleCode, { filename: 'dist/client-bundle.js' });

      // In-place safe sync (Windows live-sidecar safe, zero ASAR touch)
      for (const rel of MANAGED_SYNC_FILES) {
        const src = path.join(srcRoot, rel);
        if (fs.existsSync(src)) {
          const dst = path.join(resolvedRoot, rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
        }
      }
      for (const relDir of MANAGED_SYNC_DIRS) {
        const src = path.join(srcRoot, relDir);
        if (fs.existsSync(src)) {
          copyDirInPlace(src, path.join(resolvedRoot, relDir));
        }
      }

      const nextManifest = JSON.parse(fs.readFileSync(path.join(resolvedRoot, 'plugin.json'), 'utf8'));
      const newVer = String(nextManifest?.version || st.latestVersion || currentVersion);

      lastStatus = {
        ...lastStatus,
        ok: true,
        currentVersion: newVer,
        latestVersion: newVer,
        updateAvailable: false,
        status: 'updated',
        hint: `已热更新至 v${newVer}（客户端将在 3 秒内自动无感刷新，无需重启 Antigravity）`,
      };
      onLog(`Applied verified update -> v${newVer}`, 'info');
      try { await onUpdated(newVer); } catch { /* ignore */ }
      return { ok: true, version: newVer, hint: lastStatus.hint };
    } catch (err) {
      const msg = err?.message || String(err);
      onLog(`Apply update failed: ${msg}`, 'error');
      return { ok: false, error: 'update_failed', hint: `在线更新失败：${msg}` };
    } finally {
      applying = false;
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  return {
    getStatus,
    checkForUpdate,
    applyUpdate,
  };
}
