import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WallpaperEngineDaemon } from '../../src/host/daemon.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    mode: 'daemon', // 'daemon' | 'check' | 'teardown'
    noCdp: false,
    noLock: false,
    printReady: false,
    dataDir: undefined,
    apiPort: undefined,
    cdpPort: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      opts.mode = 'check';
    } else if (arg === '--teardown') {
      opts.mode = 'teardown';
    } else if (arg === '--no-cdp') {
      opts.noCdp = true;
    } else if (arg === '--no-lock') {
      opts.noLock = true;
    } else if (arg === '--print-ready') {
      opts.printReady = true;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      opts.dataDir = path.resolve(argv[++i]);
    } else if (arg === '--api-port' && argv[i + 1]) {
      opts.apiPort = parseInt(argv[++i], 10);
    } else if (arg === '--cdp-port' && argv[i + 1]) {
      opts.cdpPort = parseInt(argv[++i], 10);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.mode === 'check') {
    const report = await WallpaperEngineDaemon.runCheck({
      pluginRoot: PLUGIN_ROOT,
      dataDir: opts.dataDir,
      cdpPort: opts.cdpPort,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exit(0);
  }

  if (opts.mode === 'teardown') {
    const report = await WallpaperEngineDaemon.runTeardown({
      cdpPort: opts.cdpPort,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exit(0);
  }

  const daemon = new WallpaperEngineDaemon({
    pluginRoot: PLUGIN_ROOT,
    dataDir: opts.dataDir,
    apiPort: opts.apiPort,
    cdpPort: opts.cdpPort,
    enableCdp: !opts.noCdp,
    usePidLock: !opts.noLock,
    onLog: opts.printReady
      ? (msg) => process.stderr.write(`[antigravity-wallpaper-engine] ${msg}\n`)
      : undefined,
  });

  const startRes = await daemon.start();
  if (!startRes.ok) {
    if (startRes.reason === 'already_running') {
      const msg = `Another antigravity-wallpaper-engine daemon is already running (pid=${startRes.existing?.pid ?? 'unknown'}); yielding.`;
      process.stderr.write(`[antigravity-wallpaper-engine] ${msg}\n`);
      process.exit(0);
    }
    process.stderr.write(`[antigravity-wallpaper-engine] Failed to start: ${JSON.stringify(startRes)}\n`);
    process.exit(1);
  }

  if (opts.printReady) {
    process.stdout.write(`${JSON.stringify({
      ready: true,
      pid: startRes.pid,
      apiBase: startRes.apiBase,
      mediaOriginBase: startRes.mediaOriginBase,
      token: startRes.token,
      cdpPort: startRes.cdpPort,
    })}\n`);
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    let timer = null;
    try {
      await Promise.race([
        daemon.stop(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 3000);
          timer.unref?.();
        }),
      ]);
    } catch {} finally {
      if (timer) clearTimeout(timer);
      process.exit(0);
    }
  };

  for (const sig of SHUTDOWN_SIGNALS) {
    process.on(sig, () => {
      void shutdown();
    });
  }
}

const isEntry = (() => {
  try {
    const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
    if (!argv1) return false;
    return process.platform === 'win32'
      ? argv1.toLowerCase() === __filename.toLowerCase()
      : argv1 === __filename;
  } catch {
    return false;
  }
})();

if (isEntry) {
  main().catch((err) => {
    process.stderr.write(`[antigravity-wallpaper-engine] Fatal error: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
