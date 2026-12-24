#!/usr/bin/env node
/**
 * Clean Plugin Installer & Coexistence Validator for Aether (Antigravity Wallpaper Engine).
 *
 * Copies the self-contained runtime payload into:
 *   ~/.gemini/config/plugins/aether
 * (or preserves an existing ~/.gemini/config/plugins/antigravity-wallpaper-engine live install
 *  when upgrading in-place without duplicates; override with --target / AG_WE_PLUGIN_DIR)
 *
 * Safety invariants:
 * - NEVER kills, signals, or restarts Antigravity.exe
 * - NEVER touches app.asar (fingerprints before & after copy)
 * - Verifies ZERO Agent token overhead (no skills/, rules/, agents/, mcp_config.json)
 * - Verifies AntigravitySuite coexistence via read-only `suite-sync.js --check`
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..');

export const PLUGINS_ROOT_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins');
export const LEGACY_TARGET_DIR = path.join(PLUGINS_ROOT_DIR, 'antigravity-wallpaper-engine');
export const DEFAULT_TARGET_DIR = path.join(PLUGINS_ROOT_DIR, 'aether');

export function resolveDefaultTargetDir() {
  if (!fs.existsSync(DEFAULT_TARGET_DIR) && fs.existsSync(LEGACY_TARGET_DIR)) {
    return LEGACY_TARGET_DIR;
  }
  return DEFAULT_TARGET_DIR;
}

export const DEFAULT_ASAR_PATH = path.join(
  os.homedir(),
  'AppData',
  'Local',
  'Programs',
  'antigravity',
  'resources',
  'app.asar',
);

export const DEFAULT_SUITE_SYNC_PATH = path.join(
  os.homedir(),
  'AppData',
  'Local',
  'AntigravitySuite',
  'suite-sync.js',
);

export const SYNC_FILES = [
  'plugin.json',
  'package.json',
  'README.md',
  'LICENSE',
  'assets/logo.png',
  'sidecars/daemon/sidecar.json',
  'sidecars/daemon/main.mjs',
  'dist/client-bundle.js',
];

export const OPTIONAL_SYNC_FILES = [
  'THIRD_PARTY_NOTICES.md',
  'README.en.md',
];

export const SYNC_DIRS = [
  'src/shared',
  'src/host',
  'src/media',
  'src/win-media',
  'src/webwallgl',
  'node_modules/webwallgl',
];

export const FORBIDDEN_AGENT_ENTRIES = [
  'skills',
  'rules',
  'agents',
  'mcp_config.json',
  'hooks',
  'workflows',
];

const FORBIDDEN_MANIFEST_KEYS = [
  'skills',
  'rules',
  'agents',
  'mcpServers',
  'mcp_config',
  'hooks',
  'commands',
  'workflows',
];

function getFileFingerprint(filePath) {
  try {
    const st = fs.statSync(filePath);
    return { exists: true, size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
  } catch {
    return { exists: false, size: 0, mtimeMs: 0 };
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function copyFileClean(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required source file: ${src}`);
  }
  ensureDir(path.dirname(dst));
  fs.copyFileSync(src, dst);
  return fs.statSync(dst).size;
}

function copyDirRecursive(srcDir, dstDir, expectedSet = null, targetRoot = null) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required source directory: ${srcDir}`);
  }
  let fileCount = 0;
  let totalBytes = 0;
  ensureDir(dstDir);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      const sub = copyDirRecursive(srcPath, dstPath, expectedSet, targetRoot);
      fileCount += sub.fileCount;
      totalBytes += sub.totalBytes;
    } else if (entry.isFile()) {
      ensureDir(path.dirname(dstPath));
      fs.copyFileSync(srcPath, dstPath);
      if (expectedSet && targetRoot) {
        expectedSet.add(path.relative(targetRoot, dstPath).replace(/\\/g, '/').toLowerCase());
      }
      fileCount += 1;
      totalBytes += fs.statSync(dstPath).size;
    }
  }
  return { fileCount, totalBytes };
}

/**
 * Prunes stale files and empty directories under a managed subtree in-place
 * without removing directories held open as a running sidecar's CWD on Windows.
 */
function pruneStaleInDir(dirPath, targetRoot, expectedSet) {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    const rel = path.relative(targetRoot, full).replace(/\\/g, '/').toLowerCase();
    if (entry.isDirectory()) {
      pruneStaleInDir(full, targetRoot, expectedSet);
      try {
        if (fs.readdirSync(full).length === 0) {
          fs.rmdirSync(full);
        }
      } catch {
        // Ignore EBUSY/EPERM on an active Windows CWD directory
      }
    } else if (!expectedSet.has(rel)) {
      fs.rmSync(full, { force: true });
    }
  }
}

/**
 * Validates that a plugin directory has zero Agent-facing surfaces (0 token cost).
 */
export function verifyZeroAgentOverhead(pluginDir) {
  const violations = [];
  for (const rel of FORBIDDEN_AGENT_ENTRIES) {
    const full = path.join(pluginDir, rel);
    if (fs.existsSync(full)) {
      violations.push(`Forbidden agent entry present: ${rel}`);
    }
  }

  const manifestPath = path.join(pluginDir, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    violations.push('Missing plugin.json');
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      for (const key of FORBIDDEN_MANIFEST_KEYS) {
        if (key in manifest) {
          violations.push(`Forbidden agent manifest key in plugin.json: ${key}`);
        }
      }
      if (!manifest.name || !manifest.displayName || !manifest.version) {
        violations.push('plugin.json missing required name/displayName/version');
      }
    } catch (err) {
      violations.push(`Invalid plugin.json: ${err.message}`);
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Validates installed runtime artifacts (JSON configs, sidecar entry, client bundle JS syntax, webwallgl).
 */
export function verifyInstalledPayload(pluginDir) {
  const issues = [];

  for (const rel of SYNC_FILES) {
    const full = path.join(pluginDir, rel);
    if (!fs.existsSync(full)) {
      issues.push(`Missing installed file: ${rel}`);
    }
  }

  // Validate package.json & sidecar.json
  for (const rel of ['plugin.json', 'package.json', 'sidecars/daemon/sidecar.json']) {
    const full = path.join(pluginDir, rel);
    if (fs.existsSync(full)) {
      try {
        JSON.parse(fs.readFileSync(full, 'utf8'));
      } catch (err) {
        issues.push(`Invalid JSON in ${rel}: ${err.message}`);
      }
    }
  }

  // Validate sidecar.json entry target resolves
  const sidecarJsonPath = path.join(pluginDir, 'sidecars/daemon/sidecar.json');
  if (fs.existsSync(sidecarJsonPath)) {
    try {
      const sc = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
      const firstArg = Array.isArray(sc.args) ? sc.args[0] : null;
      if (!firstArg) {
        issues.push('sidecar.json args[0] is empty');
      } else {
        const resolved = path.resolve(path.dirname(sidecarJsonPath), firstArg);
        if (!fs.existsSync(resolved)) {
          issues.push(`sidecar.json entry does not resolve on disk: ${firstArg} -> ${resolved}`);
        }
      }
    } catch {}
  }

  // Validate dist/client-bundle.js parses cleanly
  const bundlePath = path.join(pluginDir, 'dist/client-bundle.js');
  let bundleHash = null;
  let bundleBytes = 0;
  if (fs.existsSync(bundlePath)) {
    try {
      const code = fs.readFileSync(bundlePath, 'utf8');
      bundleBytes = Buffer.byteLength(code, 'utf8');
      if (bundleBytes < 100) {
        issues.push('dist/client-bundle.js looks unexpectedly small');
      }
      new vm.Script(code, { filename: 'dist/client-bundle.js' });
      bundleHash = sha256File(bundlePath).slice(0, 16);
    } catch (err) {
      issues.push(`dist/client-bundle.js syntax error: ${err.message}`);
    }
  }

  // Validate self-contained WebWallGL runtime
  const wwglGlobal = path.join(pluginDir, 'node_modules/webwallgl/webwallgl.global.min.js');
  if (!fs.existsSync(wwglGlobal)) {
    issues.push('Missing self-contained WebWallGL bundle: node_modules/webwallgl/webwallgl.global.min.js');
  }

  return {
    ok: issues.length === 0,
    issues,
    bundleHash,
    bundleBytes,
  };
}

/**
 * Inspects whether Antigravity's DevToolsActivePort file currently exists and contains a valid port.
 */
export function inspectDevToolsPort({ platform = process.platform, env = process.env, homeDir = os.homedir() } = {}) {
  let portFile;
  if (platform === 'darwin') {
    portFile = path.join(homeDir, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  } else if (platform === 'win32') {
    const appData = env?.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    portFile = path.join(appData, 'Antigravity', 'DevToolsActivePort');
  } else {
    const configHome = env?.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    portFile = path.join(configHome, 'Antigravity', 'DevToolsActivePort');
  }
  try {
    const raw = fs.readFileSync(portFile, 'utf8');
    const first = (raw.split(/\r?\n/)[0] || '').trim();
    const port = parseInt(first, 10);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { exists: true, port, portFile };
    }
  } catch {}
  return { exists: false, port: null, portFile };
}

export function defaultWindowsShortcutCandidates(env = process.env, homeDir = os.homedir()) {
  const appData = env?.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
  const candidates = [
    path.join(homeDir, 'Desktop', 'Antigravity.lnk'),
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Antigravity.lnk'),
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Antigravity', 'Antigravity.lnk'),
  ];
  return candidates.filter((p) => fs.existsSync(p));
}

/**
 * Safely ensures Windows Antigravity `.lnk` shortcuts include `--remote-debugging-port=0`
 * so standalone users without Obsidian Prism get zero-touch Sidecar CDP injection.
 * Never touches `app.asar` and never kills or restarts `Antigravity.exe`.
 */
export function ensureWindowsCdpShortcuts({
  dryRun = false,
  shortcutPaths = null,
  dataDir = null,
  platform = process.platform,
} = {}) {
  if (platform !== 'win32') {
    return { supported: false, checked: 0, alreadyConfigured: [], patched: [], skipped: [] };
  }
  const paths = Array.isArray(shortcutPaths)
    ? shortcutPaths.filter((p) => typeof p === 'string' && fs.existsSync(p))
    : defaultWindowsShortcutCandidates();

  if (paths.length === 0) {
    return { supported: true, checked: 0, alreadyConfigured: [], patched: [], skipped: [] };
  }

  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$paths = $env:AG_WE_LNK_PATHS -split "\\|"',
    '$dry = $env:AG_WE_LNK_DRY -eq "1"',
    '$shell = New-Object -ComObject WScript.Shell',
    '$already = @(); $patched = @(); $skipped = @()',
    'foreach ($p in $paths) {',
    '  if (-not $p -or -not (Test-Path $p)) { continue }',
    '  try {',
    '    $sc = $shell.CreateShortcut($p)',
    '    $target = [string]$sc.TargetPath',
    '    if ($target -notmatch "Antigravity\\.exe$") { $skipped += $p; continue }',
    '    $args = [string]$sc.Arguments',
    '    if ($args -match "--remote-debugging-port=") { $already += $p; continue }',
    '    if (-not $dry) {',
    '      $sc.Arguments = if ([string]::IsNullOrWhiteSpace($args)) { "--remote-debugging-port=0" } else { "$args --remote-debugging-port=0" }',
    '      $sc.Save()',
    '    }',
    '    $patched += $p',
    '  } catch {',
    '    $skipped += $p',
    '  }',
    '}',
    '[PSCustomObject]@{ alreadyConfigured = $already; patched = $patched; skipped = $skipped } | ConvertTo-Json -Compress',
  ].join('\n');

  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      env: {
        ...process.env,
        AG_WE_LNK_PATHS: paths.join('|'),
        AG_WE_LNK_DRY: dryRun ? '1' : '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const parsed = out ? JSON.parse(out) : {};
    const toArr = (v) => (Array.isArray(v) ? v : (v ? [v] : []));
    const alreadyConfigured = toArr(parsed.alreadyConfigured);
    const patched = toArr(parsed.patched);
    const skipped = toArr(parsed.skipped);

    if (!dryRun && patched.length > 0) {
      try {
        const receiptDir = dataDir || path.join(os.homedir(), '.antigravity-wallpaper-engine');
        ensureDir(receiptDir);
        fs.writeFileSync(
          path.join(receiptDir, '.patched-shortcuts.json'),
          JSON.stringify({ patchedPaths: [...new Set([...alreadyConfigured, ...patched])], updatedAt: Date.now() }, null, 2),
          'utf8',
        );
      } catch {}
    }

    return {
      supported: true,
      checked: paths.length,
      alreadyConfigured,
      patched,
      skipped,
    };
  } catch (err) {
    return {
      supported: true,
      checked: paths.length,
      alreadyConfigured: [],
      patched: [],
      skipped: paths,
      error: err?.message || String(err),
    };
  }
}

/**
 * Runs read-only AntigravitySuite coexistence check (`suite-sync.js --check`).
 */
export function runSuiteCoexistenceCheck(suiteSyncPath = DEFAULT_SUITE_SYNC_PATH) {
  if (!fs.existsSync(suiteSyncPath)) {
    return {
      ran: false,
      ok: true,
      skippedReason: `AntigravitySuite script not found at ${suiteSyncPath}`,
    };
  }
  try {
    const stdout = execFileSync(process.execPath, [suiteSyncPath, '--check'], {
      cwd: path.dirname(suiteSyncPath),
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const parsed = JSON.parse(stdout);
    if (parsed.skipped) {
      return {
        ran: true,
        ok: true,
        warning: `suite-sync --check skipped (${parsed.reason || 'lock_held'})`,
        summary: parsed,
      };
    }
    const verifyOk = Boolean(parsed.verify && parsed.verify.ok === true);
    return {
      ran: true,
      ok: verifyOk,
      hostVersion: parsed.hostVersion,
      cnLocalized: Boolean(parsed.cn && parsed.cn.localized),
      meterPatched: Boolean(parsed.meter && parsed.meter.asarPatched),
      prismVersion: parsed.prism ? parsed.prism.version : null,
      prismWatcherRunning: Boolean(parsed.prism && (parsed.prism.watcherRunning || parsed.prism.daemonAlive)),
      asarFingerprint: parsed.asarFingerprint,
      verify: parsed.verify,
    };
  } catch (err) {
    return {
      ran: true,
      ok: false,
      error: err && err.message ? err.message : String(err),
    };
  }
}

export function installPlugin(options = {}) {
  const sourceDir = path.resolve(options.sourceDir || REPO_ROOT);
  const targetDir = path.resolve(
    options.targetDir || process.env.AG_WE_PLUGIN_DIR || resolveDefaultTargetDir(),
  );
  const asarPath = options.asarPath ?? DEFAULT_ASAR_PATH;
  const suiteSyncPath = options.suiteSyncPath ?? DEFAULT_SUITE_SYNC_PATH;
  const skipSuiteCheck = Boolean(options.skipSuiteCheck);
  const autoBuild = options.autoBuild !== false;
  const patchShortcuts = Boolean(options.patchShortcuts);

  // Guard: targetDir must not be the source repo itself
  if (path.resolve(sourceDir).toLowerCase() === path.resolve(targetDir).toLowerCase()) {
    throw new Error('Target directory cannot be the same as the source repository directory');
  }

  // Capture app.asar fingerprint BEFORE any filesystem operations
  const asarBefore = getFileFingerprint(asarPath);

  // Ensure client bundle exists (auto-build if missing and builder script is present)
  const bundleSrc = path.join(sourceDir, 'dist', 'client-bundle.js');
  const buildScript = path.join(sourceDir, 'scripts', 'build-client.mjs');
  if ((!fs.existsSync(bundleSrc) || options.forceBuild) && autoBuild && fs.existsSync(buildScript)) {
    execFileSync(process.execPath, [buildScript], {
      cwd: sourceDir,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  ensureDir(targetDir);

  // Always purge any forbidden Agent-facing directories/files first
  for (const rel of FORBIDDEN_AGENT_ENTRIES) {
    const full = path.join(targetDir, rel);
    if (fs.existsSync(full)) {
      fs.rmSync(full, { recursive: true, force: true });
    }
  }

  let fileCount = 0;
  let totalBytes = 0;
  const expectedFiles = new Set();

  // 1. Copy/overwrite explicit files in-place (Windows live-sidecar CWD safe)
  for (const rel of SYNC_FILES) {
    const src = path.join(sourceDir, rel);
    const dst = path.join(targetDir, rel);
    totalBytes += copyFileClean(src, dst);
    expectedFiles.add(rel.replace(/\\/g, '/').toLowerCase());
    fileCount += 1;
  }
  for (const rel of OPTIONAL_SYNC_FILES) {
    const src = path.join(sourceDir, rel);
    if (fs.existsSync(src)) {
      const dst = path.join(targetDir, rel);
      totalBytes += copyFileClean(src, dst);
      expectedFiles.add(rel.replace(/\\/g, '/').toLowerCase());
      fileCount += 1;
    }
  }

  // 2. Copy/overwrite managed runtime directories in-place
  for (const rel of SYNC_DIRS) {
    const src = path.join(sourceDir, rel);
    const dst = path.join(targetDir, rel);
    const stats = copyDirRecursive(src, dst, expectedFiles, targetDir);
    fileCount += stats.fileCount;
    totalBytes += stats.totalBytes;
  }

  // 3. Prune stale files/subdirs inside managed trees without deleting active CWD dirs
  for (const managedRoot of ['assets', 'sidecars', 'src', 'dist', 'node_modules/webwallgl']) {
    pruneStaleInDir(path.join(targetDir, managedRoot), targetDir, expectedFiles);
  }

  // 3. Verify zero Agent token overhead
  const zeroAgent = verifyZeroAgentOverhead(targetDir);

  // 4. Verify installed payload integrity
  const payload = verifyInstalledPayload(targetDir);

  // 5. Verify app.asar was untouched
  const asarAfter = getFileFingerprint(asarPath);
  const asarUntouched =
    asarBefore.exists === asarAfter.exists &&
    asarBefore.size === asarAfter.size &&
    asarBefore.mtimeMs === asarAfter.mtimeMs;

  // 6. Verify AntigravitySuite coexistence (read-only --check)
  const suiteCheck = skipSuiteCheck
    ? { ran: false, ok: true, skippedReason: 'Skipped via --skip-suite-check' }
    : runSuiteCoexistenceCheck(suiteSyncPath);

  // 7. Optional safe Windows shortcut CDP setup & read-only DevToolsActivePort probe
  const shortcutCheck = patchShortcuts
    ? ensureWindowsCdpShortcuts({ dryRun: false })
    : { supported: process.platform === 'win32', checked: 0, alreadyConfigured: [], patched: [], skipped: [], disabled: true };
  const cdpPortInfo = inspectDevToolsPort();

  const ok = zeroAgent.ok && payload.ok && asarUntouched && suiteCheck.ok;

  return {
    ok,
    sourceDir,
    targetDir,
    fileCount,
    totalBytes,
    bundleHash: payload.bundleHash,
    bundleBytes: payload.bundleBytes,
    zeroAgent,
    payload,
    asarUntouched,
    asarBefore,
    asarAfter,
    suiteCheck,
    shortcutCheck,
    cdpPortInfo,
  };
}

function parseArgs(argv) {
  const opts = {
    json: false,
    forceBuild: false,
    skipSuiteCheck: false,
    noPatchShortcuts: false,
    targetDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--build') opts.forceBuild = true;
    else if (a === '--skip-suite-check') opts.skipSuiteCheck = true;
    else if (a === '--no-patch-shortcuts') opts.noPatchShortcuts = true;
    else if (a === '--target' && argv[i + 1]) {
      opts.targetDir = argv[i + 1];
      i += 1;
    } else if (a.startsWith('--target=')) {
      opts.targetDir = a.slice('--target='.length);
    }
  }
  return opts;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const res = installPlugin({
    ...opts,
    patchShortcuts: !opts.noPatchShortcuts && process.platform === 'win32',
  });

  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  console.log('');
  console.log('=== Aether (Antigravity Wallpaper Engine) Installer ===');
  console.log(`Source : ${res.sourceDir}`);
  console.log(`Target : ${res.targetDir}`);
  console.log(`Synced : ${res.fileCount} files (${formatBytes(res.totalBytes)})`);
  console.log(
    `Bundle : dist/client-bundle.js (${formatBytes(res.bundleBytes)}, sha256:${res.bundleHash})`,
  );
  console.log('');
  console.log(`[${res.zeroAgent.ok ? 'PASS' : 'FAIL'}] Zero Agent Token Overhead (no skills/rules/agents/mcp_config.json)`);
  if (!res.zeroAgent.ok) {
    for (const v of res.zeroAgent.violations) console.log(`       - ${v}`);
  }
  console.log(`[${res.payload.ok ? 'PASS' : 'FAIL'}] Installed Payload & Self-Contained WebWallGL Integrity`);
  if (!res.payload.ok) {
    for (const issue of res.payload.issues) console.log(`       - ${issue}`);
  }
  console.log(
    `[${res.asarUntouched ? 'PASS' : 'FAIL'}] Zero-ASAR Safety (app.asar unmodified: ${
      res.asarAfter.exists ? `${res.asarAfter.size}:${res.asarAfter.mtimeMs}` : 'not present'
    })`,
  );
  if (res.suiteCheck.ran) {
    console.log(
      `[${res.suiteCheck.ok ? 'PASS' : 'FAIL'}] AntigravitySuite Coexistence (host v${res.suiteCheck.hostVersion || '?'}, CN=${res.suiteCheck.cnLocalized}, Meter=${res.suiteCheck.meterPatched}, Prism=v${res.suiteCheck.prismVersion || '?'})`,
    );
    if (!res.suiteCheck.ok && res.suiteCheck.error) {
      console.log(`       - ${res.suiteCheck.error}`);
    }
  } else {
    console.log(`[SKIP] AntigravitySuite Coexistence (${res.suiteCheck.skippedReason})`);
  }

  if (res.cdpPortInfo?.exists) {
    console.log(`[PASS] Local CDP Port Active (port ${res.cdpPortInfo.port} via DevToolsActivePort)`);
  } else {
    console.log('[INFO] Local CDP Port not active yet (reopen Antigravity with --remote-debugging-port=0)');
  }
  if (res.shortcutCheck?.supported && !res.shortcutCheck.disabled) {
    if (res.shortcutCheck.patched.length > 0) {
      console.log(`[PASS] Auto-configured --remote-debugging-port=0 on ${res.shortcutCheck.patched.length} Windows shortcut(s)`);
    } else if (res.shortcutCheck.alreadyConfigured.length > 0) {
      console.log(`[PASS] Windows Antigravity shortcut(s) already configured (${res.shortcutCheck.alreadyConfigured.length} verified)`);
    } else if (res.shortcutCheck.error) {
      console.log(`[WARN] Shortcut check skipped: ${res.shortcutCheck.error}`);
    }
  }

  console.log('');
  if (res.ok) {
    const pluginSlug = path.basename(res.targetDir);
    console.log('安装完成，未触碰 app.asar，未重启 Antigravity.exe。');
    console.log('后续步骤：');
    console.log(`  1. 在 Antigravity 插件管理器中打开：customization://${pluginSlug}`);
    console.log('  2. 启用 Aether 插件后，Sidecar 守护进程将自动启动并注入控制面板');
    console.log('  3. 快捷键：Alt+Shift+W 打开/关闭面板，Alt+Shift+P 透视欣赏壁纸');
  } else {
    console.error('安装校验未通过，请查看上方 FAIL 项。');
    process.exitCode = 1;
  }
  console.log('');
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  runCli();
}
