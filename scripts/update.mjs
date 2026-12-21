#!/usr/bin/env node
/**
 * Aether One-Command Safe Updater CLI.
 *
 * Usage:
 *   node scripts/update.mjs --check                # Check GitHub Releases only
 *   node scripts/update.mjs                        # Download, verify, and hot-sync into plugin dir
 *   node scripts/update.mjs --repo owner/aether    # Override GitHub repo slug
 *   node scripts/update.mjs --target <pluginDir>   # Override target plugin directory
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUpdaterService } from '../src/host/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function resolveInstalledDir(override) {
  if (override) return path.resolve(override);
  const pluginsRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins');
  const aetherDir = path.join(pluginsRoot, 'aether');
  const legacyDir = path.join(pluginsRoot, 'antigravity-wallpaper-engine');
  if (fs.existsSync(aetherDir)) return aetherDir;
  if (fs.existsSync(legacyDir)) return legacyDir;
  return REPO_ROOT;
}

function readVersion(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (pkg?.version) return String(pkg.version);
  } catch {}
  return '1.0.0';
}

const args = process.argv.slice(2);
let checkOnly = false;
let repoOverride = '';
let targetOverride = '';
let jsonOut = false;

for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--check') checkOnly = true;
  else if (a === '--json') jsonOut = true;
  else if (a === '--repo' && args[i + 1]) { repoOverride = args[++i]; }
  else if (a.startsWith('--repo=')) { repoOverride = a.slice('--repo='.length); }
  else if (a === '--target' && args[i + 1]) { targetOverride = args[++i]; }
  else if (a.startsWith('--target=')) { targetOverride = a.slice('--target='.length); }
}

const targetDir = resolveInstalledDir(targetOverride);
const currentVersion = readVersion(targetDir);

const updater = createUpdaterService({
  pluginRoot: targetDir,
  currentVersion,
  repoOverride,
  onLog: (msg) => {
    if (!jsonOut) console.log(`[aether-update] ${msg}`);
  },
});

const result = checkOnly
  ? await updater.checkForUpdate({ force: true })
  : await updater.applyUpdate();

if (jsonOut) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('');
  console.log(`Aether Updater (${targetDir})`);
  console.log(`Status : ${result.status || (result.ok ? 'ok' : 'error')}`);
  console.log(`Detail : ${result.hint || result.error || ''}`);
  if (result.releaseUrl) console.log(`Release: ${result.releaseUrl}`);
  console.log('');
}

if (!result.ok && result.error !== 'unconfigured') {
  process.exitCode = 1;
}
