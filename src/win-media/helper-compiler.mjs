/**
 * helper-compiler.mjs — Compiles and SHA-256-caches the native Windows C# helper
 * (`win-media-helper.cs`) into `<dataDir>/bin/ag-we-win-media.exe` using stock
 * .NET Framework 4.x `csc.exe` + Windows WinMetadata (zero SDK download required).
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_HELPER_SOURCE = resolve(SELF_DIR, 'win-media-helper.cs');

const COMPILER_VERSION_SALT = 'ag-we-win-media-csc-v1';
const inFlightCompiles = new Map();

/**
 * Locate stock .NET Framework 4.x `csc.exe` (64-bit preferred).
 * @returns {{ cscPath: string, frameworkDir: string } | null}
 */
export function findCscCompiler() {
  const winDir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const cscPath of candidates) {
    if (existsSync(cscPath)) {
      return { cscPath, frameworkDir: dirname(cscPath) };
    }
  }
  return null;
}

/**
 * Resolve Windows WinRT metadata files required for GSMTC Now Playing.
 * @returns {{ available: boolean, winmdPaths: string[] }}
 */
export function findWinMetadata() {
  const winDir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const metaDir = join(winDir, 'System32', 'WinMetadata');
  const required = [
    join(metaDir, 'Windows.Foundation.winmd'),
    join(metaDir, 'Windows.Media.winmd'),
    join(metaDir, 'Windows.Storage.winmd'),
  ];
  const available = required.every((p) => existsSync(p));
  return { available, winmdPaths: available ? required : [] };
}

/**
 * Compute deterministic SHA-256 fingerprint of C# source + build configuration.
 */
export function computeSourceHash(sourcePath, extraSalt = '') {
  const raw = readFileSync(sourcePath);
  const hash = createHash('sha256');
  hash.update(COMPILER_VERSION_SALT);
  hash.update('\0');
  hash.update(String(extraSalt || ''));
  hash.update('\0');
  hash.update(raw);
  return hash.digest('hex');
}

function execFileAsync(cmd, args, opts) {
  return new Promise((resolvePromise) => {
    try {
      execFile(cmd, args, { ...opts, encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
        resolvePromise({
          err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        });
      });
    } catch (err) {
      resolvePromise({
        err,
        stdout: '',
        stderr: String((err && err.message) || err),
        code: 1,
      });
    }
  });
}

function sleep(ms) {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    if (t.unref) t.unref();
  });
}

async function renameWithRetry(src, dest, maxAttempts = 6) {
  let lastErr = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        await sleep(50 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Ensure `<dataDir>/bin/ag-we-win-media.exe` is compiled and up to date with `win-media-helper.cs`.
 * Subsequent invocations hit the SHA-256 cache in <5ms.
 *
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {(msg: string, level?: string) => void} [opts.onLog]
 * @param {string} [opts.sourcePath]
 * @param {boolean} [opts.forceRebuild]
 * @returns {Promise<{ ok: boolean, exePath?: string, cached?: boolean, hash?: string, hasWinRt?: boolean, compileMs?: number, compiler?: string, error?: string, stdout?: string, stderr?: string }>}
 */
export async function ensureWinMediaHelper({
  dataDir,
  onLog = () => {},
  sourcePath = DEFAULT_HELPER_SOURCE,
  forceRebuild = false,
} = {}) {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'win-media-helper is Windows-only' };
  }
  if (!dataDir || typeof dataDir !== 'string') {
    return { ok: false, error: 'dataDir is required' };
  }
  if (!existsSync(sourcePath)) {
    return { ok: false, error: `helper source not found: ${sourcePath}` };
  }

  const compiler = findCscCompiler();
  if (!compiler) {
    return { ok: false, error: '未找到 .NET Framework csc.exe 编译器' };
  }

  const winMeta = findWinMetadata();
  const runtimeDll = join(compiler.frameworkDir, 'System.Runtime.dll');
  const webExtDll = join(compiler.frameworkDir, 'System.Web.Extensions.dll');
  const hasWinRt = Boolean(winMeta.available && existsSync(runtimeDll));

  const binDir = join(dataDir, 'bin');
  const exePath = join(binDir, 'ag-we-win-media.exe');
  const hashPath = join(binDir, 'ag-we-win-media.sha256');

  let sourceHash;
  try {
    sourceHash = computeSourceHash(
      sourcePath,
      `${compiler.cscPath}|winrt=${hasWinRt ? 1 : 0}`,
    );
  } catch (err) {
    return { ok: false, error: `读取源码哈希失败: ${err.message || err}` };
  }

  // Fast cached path (<5ms)
  if (!forceRebuild && existsSync(exePath) && existsSync(hashPath)) {
    try {
      const savedHash = readFileSync(hashPath, 'utf8').trim();
      const st = statSync(exePath);
      if (savedHash === sourceHash && st.isFile() && st.size > 4096) {
        return {
          ok: true,
          exePath,
          cached: true,
          hash: sourceHash,
          hasWinRt,
          compileMs: 0,
          compiler: compiler.cscPath,
        };
      }
    } catch {
      // Fall through to rebuild
    }
  }

  const flightKey = `${resolve(exePath)}::${sourceHash}`;
  if (inFlightCompiles.has(flightKey)) {
    return inFlightCompiles.get(flightKey);
  }

  const compilePromise = (async () => {
    const t0 = Date.now();
    try {
      mkdirSync(binDir, { recursive: true });
    } catch (err) {
      return { ok: false, error: `无法创建编译目录: ${err.message || err}` };
    }

    const tmpExe = join(binDir, `ag-we-win-media.${process.pid}.${Date.now()}.tmp.exe`);
    const args = [
      '/nologo',
      '/optimize+',
      '/target:exe',
      '/utf8output',
      `/out:${tmpExe}`,
      '/r:System.dll',
      '/r:System.Core.dll',
    ];
    if (existsSync(webExtDll)) {
      args.push(`/r:${webExtDll}`);
    } else {
      args.push('/r:System.Web.Extensions.dll');
    }

    if (hasWinRt) {
      args.push('/define:HAS_WINRT_SMTC');
      args.push(`/r:${runtimeDll}`);
      for (const wm of winMeta.winmdPaths) {
        args.push(`/r:${wm}`);
      }
    }
    args.push(sourcePath);

    onLog(`正在编译原生 Windows 媒体助手 (${hasWinRt ? 'WASAPI+SMTC+Occlusion' : 'WASAPI+Occlusion'})…`, 'info');
    const res = await execFileAsync(compiler.cscPath, args, { timeout: 60000 });
    const compileMs = Date.now() - t0;

    if (res.err || res.code !== 0 || !existsSync(tmpExe)) {
      try { if (existsSync(tmpExe)) unlinkSync(tmpExe); } catch { /* ignore */ }
      const detail = (res.stdout || res.stderr || (res.err && res.err.message) || 'unknown csc error').trim();
      onLog(`原生 Windows 媒体助手编译失败 (${compileMs}ms): ${detail.slice(0, 300)}`, 'warn');
      return {
        ok: false,
        error: `csc 编译失败: ${detail.slice(0, 400)}`,
        stdout: res.stdout,
        stderr: res.stderr,
        compileMs,
        compiler: compiler.cscPath,
      };
    }

    try {
      await renameWithRetry(tmpExe, exePath);
      writeFileSync(hashPath, sourceHash + '\n', 'utf8');
    } catch (err) {
      try { if (existsSync(tmpExe)) unlinkSync(tmpExe); } catch { /* ignore */ }
      return {
        ok: false,
        error: `写入编译产物失败: ${err.message || err}`,
        compileMs,
        compiler: compiler.cscPath,
      };
    }

    onLog(`原生 Windows 媒体助手编译完成 (${compileMs}ms, sha256=${sourceHash.slice(0, 12)})`, 'info');
    return {
      ok: true,
      exePath,
      cached: false,
      hash: sourceHash,
      hasWinRt,
      compileMs,
      compiler: compiler.cscPath,
    };
  })().finally(() => {
    if (inFlightCompiles.get(flightKey) === compilePromise) {
      inFlightCompiles.delete(flightKey);
    }
  });

  inFlightCompiles.set(flightKey, compilePromise);
  return compilePromise;
}
