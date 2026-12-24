#!/usr/bin/env node
/**
 * Builds a verified, prebuilt Release archive (`release/aether-v<version>.tar.gz`)
 * plus `release/SHA256SUMS.txt` ready for GitHub Releases upload.
 *
 * Including prebuilt `dist/client-bundle.js` lets Aether's in-app online hot-updater
 * verify SHA-256 and sync directly without rebuilding on the user's machine.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const RELEASE_FILES = [
  'plugin.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'README.en.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'assets/logo.png',
  'sidecars/daemon/sidecar.json',
  'sidecars/daemon/main.mjs',
  'dist/client-bundle.js',
];

const RELEASE_DIRS = [
  'src',
  'scripts',
];

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyTree(s, d);
    else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
    }
  }
}

export function packRelease({ outDir = path.join(REPO_ROOT, 'release') } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  if (pkg.version !== manifest.version) {
    throw new Error(`Version mismatch: package.json (${pkg.version}) != plugin.json (${manifest.version})`);
  }
  const version = String(pkg.version);

  // Ensure fresh client bundle
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-client.mjs')], {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const bundleCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'client-bundle.js'), 'utf8');
  new vm.Script(bundleCode, { filename: 'dist/client-bundle.js' });

  fs.mkdirSync(outDir, { recursive: true });
  const stageParent = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-pack-'));
  const folderName = `aether-v${version}`;
  const stageRoot = path.join(stageParent, folderName);
  const archiveName = `${folderName}.tar.gz`;
  const archivePath = path.join(outDir, archiveName);
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');

  try {
    fs.mkdirSync(stageRoot, { recursive: true });
    for (const rel of RELEASE_FILES) {
      const src = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(src)) throw new Error(`Missing release file: ${rel}`);
      const dst = path.join(stageRoot, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
    for (const dir of RELEASE_DIRS) {
      const src = path.join(REPO_ROOT, dir);
      if (fs.existsSync(src)) copyTree(src, path.join(stageRoot, dir));
    }

    execFileSync('tar', ['-czf', archivePath, '-C', stageParent, folderName], {
      windowsHide: true,
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const buf = fs.readFileSync(archivePath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    fs.writeFileSync(sumsPath, `${sha256}  ${archiveName}\n`, 'utf8');

    return {
      ok: true,
      version,
      archiveName,
      archivePath,
      sumsPath,
      bytes: buf.length,
      sha256,
    };
  } finally {
    fs.rmSync(stageParent, { recursive: true, force: true });
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  const res = packRelease();
  console.log(`Packed ${res.archiveName} (${(res.bytes / 1024).toFixed(1)} KB)`);
  console.log(`SHA256: ${res.sha256}`);
  console.log(`Files : ${res.archivePath}`);
  console.log(`        ${res.sumsPath}`);
}
