import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const NODE_IMAGE_RE = /^(?:node|nodejs)(?:\.exe)?$/i;
const HOST_ELECTRON_IMAGE_RE = /^(?:antigravity|electron|agy)(?:\.exe)?$/i;
const WIN_RETRYABLE_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EEXIST']);

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export function parseTasklistCsvImageName(csvOutput, expectedPid) {
  const targetPid = Number(expectedPid);
  if (!Number.isInteger(targetPid) || targetPid <= 0) return '';
  const lines = String(csvOutput || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('"')) continue;
    const fields = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        fields.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    fields.push(cur);
    if (fields.length >= 2 && Number(fields[1].trim()) === targetPid) {
      return String(fields[0] || '').trim();
    }
  }
  return '';
}

export function isWallpaperEngineDaemonCommand(commandLine, lockScript = '') {
  const cmd = String(commandLine || '').replace(/\\/g, '/').trim().toLowerCase();
  if (!cmd) return false;
  // Never match Chromium/Electron renderer, GPU, or utility helper processes
  if (/--type=/.test(cmd)) return false;

  const hasBrand = /antigravity-wallpaper-engine/.test(cmd);
  const hasEntry = /(?:sidecars\/daemon\/main\.mjs|src\/host\/daemon\.mjs)\b/.test(cmd);
  if (hasBrand && hasEntry) return true;

  // Host sidecar runner with plugin cwd may invoke `main.mjs` relatively via register_loader
  const hasRelativeMain = /(?:^|[\s"'=])(?:\.\.?\/daemon\/|daemon\/)?main\.mjs(?:$|[\s"'])/.test(cmd);
  const lockHintsOurDaemon = /antigravity-wallpaper-engine|sidecars\/daemon\/main\.mjs/i.test(
    String(lockScript || '').replace(/\\/g, '/')
  );
  if (hasRelativeMain && lockHintsOurDaemon) {
    if (/(?:^|\s|\/)(?:node|nodejs)(?:\.exe)?(?:\s|"|'|$)|sidecar_sdk\/register_loader\.js\b/.test(cmd)) {
      return true;
    }
  }
  return false;
}

export function probeProcessIdentitySync(pid, { execFn = execFileSync, platform = process.platform } = {}) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) {
    return { alive: false, imageName: '', commandLine: '' };
  }

  if (platform === 'linux') {
    try {
      const raw = fs.readFileSync(`/proc/${n}/cmdline`);
      const commandLine = raw.toString('utf8').replace(/\0+/g, ' ').trim();
      const imageName = path.basename((commandLine.split(/\s+/)[0] || '').trim());
      return { alive: true, imageName, commandLine };
    } catch {
      return { alive: false, imageName: '', commandLine: '' };
    }
  }

  if (platform !== 'win32') {
    try {
      const out = execFn('ps', ['-p', String(n), '-o', 'command='], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const commandLine = String(out || '').trim();
      if (!commandLine) return { alive: false, imageName: '', commandLine: '' };
      const imageName = path.basename((commandLine.split(/\s+/)[0] || '').trim());
      return { alive: true, imageName, commandLine };
    } catch {
      return { alive: false, imageName: '', commandLine: '' };
    }
  }

  // Windows: fast tasklist check first (no PowerShell unless image matches Node/Electron)
  let imageName = '';
  try {
    const csv = execFn('tasklist', ['/FI', `PID eq ${n}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    imageName = parseTasklistCsvImageName(csv, n);
  } catch {
    return { alive: true, imageName: '', commandLine: '' };
  }

  if (!imageName) {
    return { alive: false, imageName: '', commandLine: '' };
  }

  if (!NODE_IMAGE_RE.test(imageName) && !HOST_ELECTRON_IMAGE_RE.test(imageName)) {
    return { alive: true, imageName, commandLine: '' };
  }

  let commandLine = '';
  try {
    const out = execFn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${n}').CommandLine`,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    );
    commandLine = String(out || '').trim();
  } catch {
    commandLine = '';
  }

  return { alive: true, imageName, commandLine };
}

function writeFileAtomicSync(targetPath, content) {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });

  try {
    const existing = fs.lstatSync(resolved);
    if (existing.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link PID lock file: ${resolved}`);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }

  const tmpPath = path.join(dir, `.daemon.pid.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    try { fs.fsyncSync(fd); } catch {}
    fs.closeSync(fd);
    fd = null;
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }

  try {
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmpPath, resolved);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (process.platform !== 'win32' || !WIN_RETRYABLE_RENAME_CODES.has(err?.code) || attempt === 3) {
          throw err;
        }
        // Tiny sync busy-wait replacement using Atomics.wait
        const sab = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(sab, 0, 0, 20 * (attempt + 1));
      }
    }
    if (lastErr) throw lastErr;
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

export class PidLockManager {
  constructor({
    dataDir = '',
    pidFile = '',
    script = '',
    token = '',
    isPidAliveImpl = isPidAlive,
    probeProcessImpl = probeProcessIdentitySync,
  } = {}) {
    if (!pidFile && !dataDir) {
      throw new Error('PidLockManager requires dataDir or pidFile');
    }
    this.pidFile = path.resolve(pidFile || path.join(dataDir, '.daemon.pid'));
    this.token = token || crypto.randomBytes(16).toString('hex');
    this.script = String(script || process.argv[1] || 'sidecars/daemon/main.mjs');
    this._isPidAlive = isPidAliveImpl;
    this._probeProcess = probeProcessImpl;
    this.acquired = false;
  }

  readLock() {
    try {
      const st = fs.lstatSync(this.pidFile);
      if (st.isSymbolicLink() || !st.isFile()) return null;
      const raw = fs.readFileSync(this.pidFile, 'utf8').trim();
      if (!raw || !raw.startsWith('{')) return null;
      const parsed = JSON.parse(raw);
      const pid = Number(parsed?.pid);
      if (!Number.isInteger(pid) || pid <= 0) return null;
      return {
        pid,
        token: typeof parsed.token === 'string' ? parsed.token : '',
        startedAt: Number(parsed.startedAt) || 0,
        script: typeof parsed.script === 'string' ? parsed.script : '',
      };
    } catch {
      return null;
    }
  }

  inspectExisting() {
    const lock = this.readLock();
    if (!lock) {
      return { active: false, reason: 'no_lock', lock: null };
    }
    if (lock.pid === process.pid && lock.token === this.token) {
      return { active: false, reason: 'self', lock };
    }
    if (!this._isPidAlive(lock.pid)) {
      return { active: false, reason: 'pid_dead', lock };
    }

    const proc = this._probeProcess(lock.pid) || { alive: false, imageName: '', commandLine: '' };
    if (!proc.alive) {
      return { active: false, reason: 'pid_dead', lock };
    }

    if (proc.commandLine) {
      if (isWallpaperEngineDaemonCommand(proc.commandLine, lock.script)) {
        return { active: true, reason: 'daemon_running', lock, process: proc };
      }
      return { active: false, reason: 'unrelated_process', lock, process: proc };
    }

    // Fallback when commandLine could not be queried (e.g. restricted Windows shell):
    // NEVER mistake Antigravity.exe itself for our daemon; only accept node.exe matching our lock script.
    if (
      NODE_IMAGE_RE.test(proc.imageName || '') &&
      /antigravity-wallpaper-engine|sidecars[\\/]daemon[\\/]main\.mjs/i.test(lock.script)
    ) {
      return { active: true, reason: 'daemon_running_image_fallback', lock, process: proc };
    }

    return { active: false, reason: 'unrelated_process', lock, process: proc };
  }

  acquire() {
    const check = this.inspectExisting();
    if (check.active) {
      this.acquired = false;
      return {
        acquired: false,
        reason: 'already_running',
        existing: check.lock,
        process: check.process || null,
      };
    }

    const record = {
      pid: process.pid,
      token: this.token,
      startedAt: Date.now(),
      script: this.script,
    };
    writeFileAtomicSync(this.pidFile, `${JSON.stringify(record, null, 2)}\n`);
    this.acquired = true;
    return {
      acquired: true,
      tookOverStale: Boolean(check.lock && check.reason !== 'self'),
      staleReason: check.lock ? check.reason : null,
      record,
    };
  }

  isOwner() {
    const cur = this.readLock();
    return Boolean(cur && cur.pid === process.pid && cur.token === this.token);
  }

  release() {
    this.acquired = false;
    try {
      const st = fs.lstatSync(this.pidFile);
      if (st.isSymbolicLink() || !st.isFile()) return false;
      const cur = this.readLock();
      if (cur && cur.token === this.token) {
        fs.unlinkSync(this.pidFile);
        return true;
      }
    } catch {}
    return false;
  }
}
