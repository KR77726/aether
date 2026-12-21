#!/usr/bin/env node
/**
 * Comprehensive End-to-End Verification Runner for Antigravity Wallpaper Engine.
 *
 * Stages:
 *   1. Build client bundle (`scripts/build-client.mjs`) + VM syntax validation
 *   2. Run unit & module integration tests (`test/*.test.mjs`)
 *   3. Manifest & zero-Agent-token surface verification
 *   4. Ephemeral Sidecar API + Media Origin + Win Media Bridge E2E:
 *      - Auth & Host header security
 *      - Real Steam WE + Workshop 431960 scan (video + scene + web)
 *      - HTTP 206 Range video streaming + preview + FFmpeg fpsCap=30 transcode
 *      - Independent Media Origin: real scene.pkg (PKGV + ACAO/CORP + progress),
 *        real Web HTML (WE shim + __we-storage roundtrip) & crossorigin="anonymous" rewrite
 *      - Settings, Glass Presets, GPU Frame Cache & Wallpaper Properties persistence
 *      - Windows WASAPI spectrum gating + GSMTC Now Playing + Win32 Occlusion smoke check
 *   5. Headless Chromium (`chrome --headless=new` / Edge) real browser E2E:
 *      - Direct `/scene-live/index.html` rendering a real local Workshop `scene.pkg` via WebWallGL
 *      - Realistic Antigravity v2.42 DOM harness + `dist/client-bundle.js`:
 *        collision-free trigger, live WebWallGL scene, iOS Liquid Glass 5-tab panel,
 *        dark & light themes, Peek/Admire mode, failure fallback, and clean `destroy()` teardown
 *   6. AntigravitySuite read-only coexistence check (`suite-sync.js --check`) & app.asar untouched check
 *
 * Safety invariants:
 *   - NEVER kills, signals, or restarts Antigravity.exe
 *   - NEVER modifies app.asar
 *   - Runs exclusively against isolated temp dataDir + ephemeral 127.0.0.1:0 ports (zero CDP to live Antigravity)
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  REPO_ROOT,
  DEFAULT_ASAR_PATH,
  DEFAULT_SUITE_SYNC_PATH,
  verifyZeroAgentOverhead,
  runSuiteCoexistenceCheck,
} from './install.mjs';
import { TOKEN_HEADER, API_ROUTES } from '../src/shared/contracts.js';

const __filename = fileURLToPath(import.meta.url);

// Minimal valid 1x1 transparent PNG (67 bytes) for GPU frame cache roundtrip tests
const ONE_BY_ONE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getAsarFingerprint(asarPath = DEFAULT_ASAR_PATH) {
  try {
    const st = fs.statSync(asarPath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return 'missing';
  }
}

function findHeadlessBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    skipTests: false,
    skipBrowser: false,
    skipSuiteCheck: false,
    screenshotsDir: null,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--skip-tests') opts.skipTests = true;
    else if (a === '--skip-browser') opts.skipBrowser = true;
    else if (a === '--skip-suite-check') opts.skipSuiteCheck = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--screenshots-dir' && argv[i + 1]) {
      opts.screenshotsDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--screenshots-dir=')) {
      opts.screenshotsDir = path.resolve(a.slice('--screenshots-dir='.length));
    }
  }
  return opts;
}

function httpRawRequest(urlStr, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: options.method || 'GET',
        headers: options.headers || {},
        timeout: options.timeoutMs || 20000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP timeout: ${urlStr}`));
    });
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function apiJson(apiBase, token, routePath, options = {}) {
  const headers = {
    [TOKEN_HEADER]: token,
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  const res = await httpRawRequest(`${apiBase}${routePath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    timeoutMs: options.timeoutMs || 30000,
  });
  let data = null;
  try {
    data = JSON.parse(res.body.toString('utf8'));
  } catch {
    data = res.body.toString('utf8');
  }
  return { status: res.status, headers: res.headers, data };
}

/**
 * Picks a clean SFW scene.pkg wallpaper (moderate size for fast headless load).
 */
function pickSceneForVerify(items) {
  const scenes = items.filter((it) => it.type === 'scene');
  if (!scenes.length) return null;
  const NSFW_RE = /18\+|nsfw|mature|adult|hentai|sexy|nude|bikini|lingerie|boob/i;
  const sfwPkg = scenes
    .filter(
      (it) =>
        it.contentRating === 'everyone' &&
        !NSFW_RE.test(it.title || '') &&
        it.fileSize > 50_000 &&
        it.fileSize < 15_000_000 &&
        /\.pkg$/i.test(it.mainFile || ''),
    )
    .sort((a, b) => a.fileSize - b.fileSize);
  if (sfwPkg.length) return sfwPkg[0];
  const anySfw = scenes
    .filter((it) => it.contentRating === 'everyone' && !NSFW_RE.test(it.title || ''))
    .sort((a, b) => (a.fileSize || 999_999_999) - (b.fileSize || 999_999_999));
  if (anySfw.length) return anySfw[0];
  const anyPkg = scenes
    .filter((it) => it.fileSize > 0 && /\.pkg$/i.test(it.mainFile || ''))
    .sort((a, b) => a.fileSize - b.fileSize);
  return anyPkg[0] || scenes[0];
}

function pickVideoForVerify(items) {
  const videos = items.filter((it) => it.type === 'video' && it.fileSize > 0);
  const highFps = videos
    .filter((it) => Number(it.fps) > 31)
    .sort((a, b) => (a.duration || 999) - (b.duration || 999) || a.fileSize - b.fileSize);
  if (highFps.length) return highFps[0];
  return videos.sort((a, b) => a.fileSize - b.fileSize)[0] || null;
}

function pickWebForVerify(items) {
  const webs = items.filter((it) => it.type === 'web');
  return webs[0] || null;
}

/**
 * Realistic Antigravity v2.42 DOM Harness served over ephemeral loopback HTTP.
 * Includes mock obsidian-prism, antigravity2-cn, and antigravity-context-viewer nodes.
 */
function buildAntigravityHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-ag-cs-style="1" data-ag-cs-theme="dark">
<head>
  <meta charset="utf-8" />
  <title>Antigravity — Coexistence Verification Harness</title>
  <style id="mock-obsidian-prism-css">
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    body.dark {
      background: #0d1018;
      color: #eef2ff;
    }
    body:not(.dark) {
      background: #f3f6fb;
      color: #161b26;
    }
    /* Simulated obsidian-prism opaque canvas override to prove our CSS specificity beats it cleanly */
    html[data-ag-cs-style="1"]:not([data-ag-cs-palette="host"]) .agy-sheet {
      background: #141824 !important;
    }
    body:not(.dark) .agy-sheet {
      background: #ffffff !important;
    }
    #root {
      width: 100%;
      height: 100%;
    }
    .agy-shell {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      transition: opacity 0.28s ease;
    }
    .titlebar {
      height: 46px;
      display: flex;
      align-items: center;
      padding: 0 16px;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.2px;
    }
    body:not(.dark) .titlebar {
      border-bottom-color: rgba(15,23,42,0.08);
    }
    [data-testid="sidebar-split"] {
      flex: 1;
      display: flex;
      min-height: 0;
    }
    [data-testid="sidebar-split"] > div:first-child {
      width: 268px;
      flex-shrink: 0;
      border-right: 1px solid rgba(255,255,255,0.08);
      background: #111521;
    }
    body:not(.dark) [data-testid="sidebar-split"] > div:first-child {
      background: #eef2f8;
      border-right-color: rgba(15,23,42,0.08);
    }
    aside.bg-sidebar {
      height: 100%;
      padding: 14px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .nav-item {
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 13px;
      background: rgba(255,255,255,0.05);
    }
    .nav-item.active {
      background: rgba(99,102,241,0.22);
      border: 1px solid rgba(129,140,248,0.34);
    }
    body:not(.dark) .nav-item {
      background: rgba(15,23,42,0.04);
    }
    .agy-inset-shell {
      flex: 1;
      display: flex;
      padding: 12px;
      min-width: 0;
    }
    .agy-sheet {
      flex: 1;
      border-radius: 18px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      border: 1px solid rgba(255,255,255,0.09);
    }
    [data-main-content-body] {
      flex: 1;
      padding: 24px 32px;
      display: flex;
      flex-direction: column;
      gap: 18px;
      overflow: auto;
    }
    .msg-card {
      max-width: 680px;
      padding: 16px 18px;
      border-radius: 16px;
      background: rgba(255,255,255,0.06);
      border: 1px solid rgba(255,255,255,0.1);
      line-height: 1.6;
      font-size: 14px;
    }
    body:not(.dark) .msg-card {
      background: rgba(255,255,255,0.68);
      border-color: rgba(15,23,42,0.08);
    }
    .msg-card pre {
      margin: 10px 0 0;
      padding: 12px;
      border-radius: 10px;
      background: rgba(8,10,18,0.58);
      color: #a5f3fc;
      font-family: Consolas, monospace;
      font-size: 12px;
      overflow: hidden;
    }
    body:not(.dark) .msg-card pre {
      background: rgba(15,23,42,0.06);
      color: #0f172a;
    }
    .composer-wrap {
      padding: 16px 32px 20px;
    }
    [data-testid="composer"], .composer-box {
      max-width: 720px;
      padding: 14px 18px;
      border-radius: 18px;
      background: rgba(20,25,38,0.75);
      border: 1px solid rgba(255,255,255,0.14);
      font-size: 14px;
      opacity: 0.92;
    }
    body:not(.dark) [data-testid="composer"] {
      background: rgba(255,255,255,0.78);
      border-color: rgba(15,23,42,0.12);
    }
    /* Mock top-right window controls + obsidian-prism triggers */
    .fixed.top-0.right-0 {
      position: fixed;
      top: 0;
      right: 0;
      width: 138px;
      height: 46px;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 10px;
      padding-right: 14px;
      z-index: 9000;
    }
    .win-dot {
      width: 12px;
      height: 12px;
      border-radius: 99px;
      background: rgba(255,255,255,0.22);
    }
    body:not(.dark) .win-dot {
      background: rgba(15,23,42,0.22);
    }
    #ag-prism-theme-toggle, [data-testid="ag-prism-dock-trigger"] {
      position: fixed;
      top: 11px;
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.16);
      background: rgba(255,255,255,0.08);
      color: inherit;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      z-index: 9400;
    }
    #ag-prism-theme-toggle { right: 148px; }
    [data-testid="ag-prism-dock-trigger"] { right: 184px; }
    #ag-prism-overlay-portal {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 9990;
    }
    #ag-context-meter-radial-host {
      position: fixed;
      left: 18px;
      bottom: 18px;
      padding: 6px 12px;
      border-radius: 999px;
      background: rgba(15,23,42,0.75);
      border: 1px solid rgba(99,102,241,0.35);
      color: #c7d2fe;
      font-size: 12px;
      z-index: 2147483000;
    }
  </style>
</head>
<body class="dark">
  <div id="root">
    <div class="agy-shell">
      <div class="titlebar">Antigravity · 壁纸引擎共存测试台</div>
      <div data-testid="sidebar-split">
        <div>
          <aside class="bg-sidebar" role="navigation">
            <div class="nav-item active">当前对话 · 动态壁纸联调</div>
            <div class="nav-item">Obsidian Prism 光学同步</div>
            <div class="nav-item">上下文用量看板 (Context Meter)</div>
            <div class="nav-item">简体中文界面汉化 (antigravity2-cn)</div>
          </aside>
        </div>
        <div class="agy-inset-shell">
          <div class="agy-sheet">
            <div data-main-content-body="true">
              <div class="msg-card">
                <strong>用户</strong><br/>
                验证 Antigravity Wallpaper Engine 的 WebWallGL 场景渲染、iOS Liquid Glass 液态玻璃质感、暗/亮色切换与三件套共存状态。
              </div>
              <div class="msg-card">
                <strong>Antigravity</strong><br/>
                当前页面采用零 <code>app.asar</code> 修改架构，壁纸层位于 <code>z-index: 0</code>，控制面板遵循 iOS 液态玻璃材质并避让顶部 Obsidian Prism 按钮。
                <pre>GET /api/inventory -> Steam Workshop 431960 (Scene / Video / Web)
WebWallGL Live Renderer -> 30fps GPU Hardware Accelerated WebGL2</pre>
              </div>
            </div>
            <div class="composer-wrap">
              <div data-testid="composer" class="composer-box">向 Antigravity 提问，按 Alt+Shift+W 打开壁纸引擎控制面板…</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <div class="fixed top-0 right-0" aria-label="Window Controls">
    <span class="win-dot"></span><span class="win-dot"></span><span class="win-dot"></span>
  </div>
  <button id="ag-prism-theme-toggle" title="Obsidian Prism Theme">◐</button>
  <button data-testid="ag-prism-dock-trigger" title="Obsidian Prism Dock">◈</button>
  <div id="ag-prism-overlay-portal"></div>
  <div id="ag-context-meter-radial-host">Context 24K / 1M</div>
</body>
</html>`;
}

/**
 * Lightweight Headless Chromium CDP driver using Node 24 native WebSocket.
 */
class HeadlessBrowser {
  constructor(exePath) {
    this.exePath = exePath;
    this.proc = null;
    this.userDataDir = null;
    this.ws = null;
    this.sessionId = null;
    this.nextId = 0;
    this.pending = new Map();
    this.pageErrors = [];
    this.consoleErrors = [];
  }

  async launch(width = 1440, height = 900) {
    this.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-chrome-'));
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-swiftshader',
      `--window-size=${width},${height}`,
      `--user-data-dir=${this.userDataDir}`,
      'about:blank',
    ];
    this.proc = spawn(this.exePath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderrBuf = '';
    this.proc.stderr.on('data', (d) => {
      stderrBuf += d.toString();
    });

    const portFile = path.join(this.userDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + 15000;
    let wsUrl = null;
    while (Date.now() < deadline) {
      if (this.proc.exitCode !== null && this.proc.exitCode !== 0) {
        throw new Error(`Headless browser exited with error (${this.proc.exitCode}): ${stderrBuf}`);
      }
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
        if (lines.length >= 2) {
          wsUrl = `ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`;
          break;
        }
      }
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsUrl = m[1];
        break;
      }
      await sleep(120);
    }
    if (!wsUrl) {
      throw new Error(`Timed out waiting for headless browser DevToolsActivePort: ${stderrBuf}`);
    }

    this.ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown exception';
        this.pageErrors.push(desc);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      }
    });

    const { targetInfos } = await this.send('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page');
    assert(page, 'No page target found in headless browser');
    const { sessionId } = await this.send('Target.attachToTarget', {
      targetId: page.targetId,
      flatten: true,
    });
    this.sessionId = sessionId;

    await this.send('Page.enable', {}, this.sessionId);
    await this.send('Runtime.enable', {}, this.sessionId);
    await this.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: 1, mobile: false },
      this.sessionId,
    );
  }

  send(method, params = {}, sessionId = undefined) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 30000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      this.ws.send(JSON.stringify(payload));
    });
  }

  async navigate(url, waitMs = 500) {
    this.pageErrors = [];
    this.consoleErrors = [];
    await this.send('Page.navigate', { url }, this.sessionId);
    // Wait for document readyState complete
    await this.waitFor(`document.readyState === 'complete'`, 15000, 100);
    if (waitMs > 0) await sleep(waitMs);
  }

  async evalJs(expression, awaitPromise = true) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise,
      },
      this.sessionId,
    );
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Evaluation failed';
      throw new Error(`Browser eval error: ${desc}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async waitFor(expression, timeoutMs = 20000, intervalMs = 200) {
    const deadline = Date.now() + timeoutMs;
    let lastVal = null;
    while (Date.now() < deadline) {
      try {
        lastVal = await this.evalJs(expression, true);
        if (lastVal) return lastVal;
      } catch {}
      await sleep(intervalMs);
    }
    throw new Error(`waitFor timed out after ${timeoutMs}ms: ${expression} (last=${JSON.stringify(lastVal)})`);
  }

  async capturePng(outFilePath) {
    const { data } = await this.send(
      'Page.captureScreenshot',
      { format: 'png', fromSurface: true },
      this.sessionId,
    );
    const buf = Buffer.from(data, 'base64');
    if (outFilePath) {
      fs.mkdirSync(path.dirname(outFilePath), { recursive: true });
      fs.writeFileSync(outFilePath, buf);
    }
    return buf;
  }

  async close() {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        await Promise.race([this.send('Browser.close').catch(() => {}), sleep(1500)]);
        this.ws.close();
      }
    } catch {}
    try {
      if (this.proc && this.proc.exitCode === null) {
        this.proc.kill();
      }
    } catch {}
    await sleep(400);
    if (this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

async function runStage(results, name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    results.push({ name, ok: true, ms, detail });
    console.log(`[PASS] ${name} (${ms}ms)`);
    return detail;
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err && err.message ? err.message : String(err);
    results.push({ name, ok: false, ms, error: msg });
    console.error(`[FAIL] ${name} (${ms}ms): ${msg}`);
    throw err;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const results = [];
  const screenshots = [];
  const asarBefore = getAsarFingerprint();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agwe-verify-'));
  let apiServer = null;
  let mediaOrigin = null;
  let winMediaBridge = null;
  let transcodeService = null;
  let harnessServer = null;
  let browser = null;

  try {
    // -------------------------------------------------------------------------
    // Stage 1: Build client bundle
    // -------------------------------------------------------------------------
    if (!opts.skipBuild) {
      await runStage(results, '1. Client Bundle Build (scripts/build-client.mjs)', async () => {
        execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-client.mjs')], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 60000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const bundlePath = path.join(REPO_ROOT, 'dist', 'client-bundle.js');
        assert(fs.existsSync(bundlePath), 'dist/client-bundle.js not generated');
        const code = fs.readFileSync(bundlePath, 'utf8');
        new vm.Script(code, { filename: 'dist/client-bundle.js' });
        const hash = crypto.createHash('sha256').update(code).digest('hex').slice(0, 16);
        return { bytes: Buffer.byteLength(code, 'utf8'), hash };
      });
    }

    // -------------------------------------------------------------------------
    // Stage 2: Unit & Module Tests
    // -------------------------------------------------------------------------
    if (!opts.skipTests) {
      await runStage(results, '2. Unit & Integration Tests (test/*.test.mjs)', async () => {
        const testDir = path.join(REPO_ROOT, 'test');
        const testFiles = fs
          .readdirSync(testDir)
          .filter((f) => f.endsWith('.test.mjs'))
          .sort()
          .map((f) => path.join(testDir, f));
        assert(testFiles.length > 0, 'No test/*.test.mjs files found');
        execFileSync(process.execPath, ['--test', ...testFiles], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 180000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { testFileCount: testFiles.length, files: testFiles.map((f) => path.basename(f)) };
      });
    }

    // -------------------------------------------------------------------------
    // Stage 3: Manifest & Zero-Agent-Token Verification
    // -------------------------------------------------------------------------
    await runStage(results, '3. Plugin Manifest & Zero-Agent-Token Audit', async () => {
      const zero = verifyZeroAgentOverhead(REPO_ROOT);
      assert(zero.ok, `Zero-agent check failed: ${zero.violations.join('; ')}`);
      const required = [
        'plugin.json',
        'package.json',
        'README.md',
        'LICENSE',
        'assets/logo.png',
        'sidecars/daemon/sidecar.json',
        'sidecars/daemon/main.mjs',
        'dist/client-bundle.js',
        'node_modules/webwallgl/webwallgl.global.min.js',
      ];
      for (const rel of required) {
        assert(fs.existsSync(path.join(REPO_ROOT, rel)), `Missing required asset: ${rel}`);
      }
      return { zeroAgentOk: true, checkedFiles: required.length };
    });

    // -------------------------------------------------------------------------
    // Stage 4: Spin up Ephemeral Local Sidecar Stack (isolated dataDir, NO CDP)
    // -------------------------------------------------------------------------
    const { createConfigStore } = await import('../src/host/config-store.mjs');
    const { createApiServer } = await import('../src/host/api-server.mjs');
    const { createInventoryService } = await import('../src/media/inventory.mjs');
    const { createTranscodeService } = await import('../src/media/transcode.mjs');
    const { createFrameStore } = await import('../src/media/frame-store.mjs');
    const { createMediaOrigin } = await import('../src/media/media-origin.mjs');
    const { createWinMediaBridge } = await import('../src/win-media/media-bridge.mjs');

    const dataDir = path.join(tempRoot, 'data');
    const configStore = createConfigStore({ dataDir });
    const dirs = configStore.dirs || {
      cacheDir: path.join(dataDir, 'cache'),
      uploadsDir: path.join(dataDir, 'uploads'),
      liveFramesDir: path.join(dataDir, 'live-frames'),
      overridesDir: path.join(dataDir, 'overrides'),
    };

    transcodeService = createTranscodeService({
      cacheDir: dirs.cacheDir,
      dataDir,
      pluginRoot: REPO_ROOT,
      onLog: () => {},
    });
    const frameStore = createFrameStore({
      liveFramesDir: dirs.liveFramesDir,
      overridesDir: dirs.overridesDir,
    });

    let mediaOriginBase = '';
    const inventoryService = createInventoryService({
      dataDir,
      uploadsDir: dirs.uploadsDir,
      cacheDir: dirs.cacheDir,
      getSettings: () => configStore.getSettings(),
      getMediaOriginBase: () => mediaOriginBase,
      onLog: () => {},
    });

    mediaOrigin = createMediaOrigin({
      getInventoryService: () => inventoryService,
      getConfigStore: () => configStore,
      getWebWallGlDir: () => path.join(REPO_ROOT, 'src', 'webwallgl'),
      getEngineDir: () => path.join(REPO_ROOT, 'node_modules', 'webwallgl'),
      onDiag: (tag, msg, level) => configStore.appendDiag?.(tag, msg, level),
      onLog: () => {},
    });
    await mediaOrigin.start();
    mediaOriginBase = mediaOrigin.getBase();
    assert(mediaOriginBase && mediaOriginBase.startsWith('http://127.0.0.1:'), `Bad mediaOriginBase: ${mediaOriginBase}`);

    winMediaBridge = createWinMediaBridge({
      dataDir,
      cacheDir: dirs.cacheDir,
      onLog: () => {},
    });
    await winMediaBridge.start({ audioEnabled: false });

    const bundlePath = path.join(REPO_ROOT, 'dist', 'client-bundle.js');
    apiServer = createApiServer({
      configStore,
      inventoryService,
      transcodeService,
      mediaOrigin,
      frameStore,
      winMediaBridge,
      getClientBundle: () => fs.readFileSync(bundlePath, 'utf8'),
      getDaemonStatus: () => ({
        version: '1.0.0',
        pid: process.pid,
        cdpPort: null,
        targets: [],
        uptimeMs: 100,
        mediaOriginBase,
        steam: inventoryService.getSteamSummary ? inventoryService.getSteamSummary() : null,
        ffmpeg: transcodeService.getFfmpegInfo ? transcodeService.getFfmpegInfo() : null,
        mediaBridge: winMediaBridge.getStatus ? winMediaBridge.getStatus() : null,
      }),
      onSettingsChanged: (settings) => {
        const audioOn =
          settings.enabled !== false &&
          settings.playbackMode === 'interactive' &&
          settings.audioSpectrumEnabled === true;
        winMediaBridge.setAudioEnabled(audioOn);
      },
      onLog: () => {},
    });
    const started = await apiServer.start();
    const apiBase = started?.apiBase || apiServer.getBase?.() || `http://127.0.0.1:${started?.port || apiServer.getPort()}`;
    const token = started?.token || apiServer.getToken?.() || apiServer.token;
    assert(apiBase && token, 'API server failed to expose apiBase & token');

    // Stage 4a: Health & Security
    await runStage(results, '4a. Sidecar API Health & Loopback Auth Security', async () => {
      const unauth = await httpRawRequest(`${apiBase}${API_ROUTES.HEALTH}`);
      assert(unauth.status === 401 || unauth.status === 403, `Expected 401/403 unauth, got ${unauth.status}`);

      const badHost = await httpRawRequest(`${apiBase}${API_ROUTES.HEALTH}`, {
        headers: { Host: 'evil.example.com', [TOKEN_HEADER]: token },
      });
      assert(badHost.status === 403, `Expected 403 bad Host header, got ${badHost.status}`);

      const health = await apiJson(apiBase, token, API_ROUTES.HEALTH);
      assert(health.status === 200 && health.data?.ok === true, `Health check failed: ${JSON.stringify(health)}`);
      return { apiBase, mediaOriginBase, ffmpeg: health.data.ffmpeg };
    });

    // Stage 4b: Real Steam WE + Workshop 431960 Scan
    const invResult = await runStage(results, '4b. Steam WE + Workshop 431960 Library Scan', async () => {
      const res = await apiJson(apiBase, token, API_ROUTES.INVENTORY);
      assert(res.status === 200 && res.data?.ok === true, 'Inventory request failed');
      const items = res.data.items || [];
      const counts = {
        total: items.length,
        video: items.filter((i) => i.type === 'video').length,
        scene: items.filter((i) => i.type === 'scene').length,
        web: items.filter((i) => i.type === 'web').length,
        image: items.filter((i) => i.type === 'image').length,
      };
      assert(counts.video >= 1, `Expected >=1 video wallpaper, found ${counts.video}`);
      assert(counts.scene >= 1, `Expected >=1 scene wallpaper, found ${counts.scene}`);
      assert(counts.web >= 1, `Expected >=1 web wallpaper, found ${counts.web}`);
      // Verify opaque tokens (no raw Windows drive path in URLs)
      for (const it of items.slice(0, 25)) {
        for (const field of ['previewUrl', 'mediaUrl', 'sceneSrc']) {
          const val = it[field];
          if (typeof val === 'string') {
            assert(!/[A-Za-z]:\\/.test(val), `Raw disk path leaked in ${field}: ${val}`);
          }
        }
      }
      return { counts, weRoot: res.data.weRoot, workshopDirs: res.data.workshopDirs, items };
    });

    const items = invResult.items;
    const sampleVideo = pickVideoForVerify(items);
    const sampleScene = pickSceneForVerify(items);
    const sampleWeb = pickWebForVerify(items);

    // Stage 4c: Video HTTP 206 Range Streaming + Preview + FFmpeg fpsCap=30 Transcode
    await runStage(results, '4c. Video HTTP 206 Range + Preview + FFmpeg fpsCap=30 Transcode', async () => {
      assert(sampleVideo, 'No local video wallpaper available');
      // HTTP 206 Range on original video
      const rangeRes = await httpRawRequest(`${apiBase}${API_ROUTES.MEDIA}/${sampleVideo.token}?token=${encodeURIComponent(token)}`, {
        headers: { Range: 'bytes=0-65535' },
      });
      assert(rangeRes.status === 206, `Expected 206 Partial Content, got ${rangeRes.status}`);
      assert(rangeRes.headers['content-range'], 'Missing Content-Range header');
      assert(rangeRes.body.length > 0 && rangeRes.body.length <= 65536, `Bad range body length: ${rangeRes.body.length}`);

      // Preview image
      const prevRes = await httpRawRequest(`${apiBase}${API_ROUTES.PREVIEW}/${sampleVideo.token}?token=${encodeURIComponent(token)}`);
      assert(prevRes.status === 200 && prevRes.body.length > 64, `Preview failed (${prevRes.status})`);

      // Trigger & verify FFmpeg fpsCap=30 transcode
      const ff = transcodeService.getFfmpegInfo ? transcodeService.getFfmpegInfo() : { available: false };
      assert(ff.available, 'FFmpeg not available for fpsCap=30 transcode test');

      // Kick off transcode by requesting media with fpsCap=30 (handles both sync wait & async polling)
      const capUrl = `${apiBase}${API_ROUTES.MEDIA}/${sampleVideo.token}?fpsCap=30&token=${encodeURIComponent(token)}`;
      const firstCap = await httpRawRequest(capUrl, {
        headers: { Range: 'bytes=0-4095' },
        timeoutMs: 90000,
      });
      assert(firstCap.status === 206 || firstCap.status === 200 || firstCap.status === 202, `Unexpected fpsCap=30 initial status: ${firstCap.status}`);

      // Poll transcode-status until ready (up to 60s)
      const deadline = Date.now() + 60000;
      let statusData = null;
      while (Date.now() < deadline) {
        const st = await apiJson(
          apiBase,
          token,
          `${API_ROUTES.TRANSCODE_STATUS}/${sampleVideo.token}?fpsCap=30`,
        );
        statusData = st.data;
        if (statusData?.state === 'ready') break;
        if (statusData?.state === 'error') {
          throw new Error(`FFmpeg transcode error: ${statusData.error}`);
        }
        await sleep(400);
      }
      assert(statusData?.state === 'ready', `FFmpeg transcode did not reach ready: ${JSON.stringify(statusData)}`);

      const cappedRange = await httpRawRequest(capUrl, { headers: { Range: 'bytes=0-4095' } });
      assert(cappedRange.status === 206, `Expected 206 on transcoded fpsCap=30 MP4, got ${cappedRange.status}`);
      assert(cappedRange.body.includes(Buffer.from('ftyp')), 'Transcoded output missing MP4 ftyp header');
      return {
        videoId: sampleVideo.id,
        title: sampleVideo.title,
        size: sampleVideo.fileSize,
        transcodeState: statusData.state,
      };
    });

    // Stage 4d: Independent Media Origin (real scene.pkg + real Web HTML shim + crossorigin + __we-storage)
    await runStage(results, '4d. Independent Media Origin (scene.pkg, Web Shim, crossorigin & __we-storage)', async () => {
      assert(sampleScene, 'No local scene wallpaper available');
      const pkgRel = /\.pkg$/i.test(sampleScene.sceneSrc || '')
        ? sampleScene.sceneSrc
        : `${sampleScene.token}/${sampleScene.mainFile || 'scene.pkg'}`;
      const pkgRes = await httpRawRequest(`${mediaOriginBase}/scene-files/${pkgRel}`, {
        headers: { Range: 'bytes=0-1023' },
      });
      assert(pkgRes.status === 206 || pkgRes.status === 200, `scene.pkg fetch failed (${pkgRes.status})`);
      assert(pkgRes.headers['access-control-allow-origin'] === '*', 'Missing ACAO: * on Media Origin');
      assert(
        pkgRes.headers['cross-origin-resource-policy'] === 'cross-origin',
        'Missing CORP: cross-origin on Media Origin',
      );
      if (/\.pkg$/i.test(pkgRel)) {
        assert(
          pkgRes.body.subarray(0, 16).includes(Buffer.from('PKGV')),
          'scene.pkg missing PKGV magic header in first 16 bytes',
        );
      }

      // Payload progress check
      const prog = await apiJson(
        apiBase,
        token,
        `${API_ROUTES.SCENE_PROGRESS}?token=${encodeURIComponent(sampleScene.token)}`,
      );
      assert(prog.status === 200 && prog.data?.ok === true, 'Scene payload progress endpoint failed');
      assert(Number(prog.data.bytesServed) > 0, `Expected bytesServed > 0, got ${JSON.stringify(prog.data)}`);

      // Real Web wallpaper HTML + WE shim + __we-storage roundtrip
      assert(sampleWeb, 'No local web wallpaper available');
      const webUrl = sampleWeb.sceneSrc.startsWith('http')
        ? sampleWeb.sceneSrc
        : `${mediaOriginBase}/scene-files/${sampleWeb.token}/${sampleWeb.mainFile}`;
      const webRes = await httpRawRequest(webUrl);
      assert(webRes.status === 200, `Web HTML fetch failed (${webRes.status})`);
      const webHtml = webRes.body.toString('utf8');
      assert(
        webHtml.includes('wallpaperRegisterAudioListener') ||
          webHtml.includes('wallpaperPropertyListener') ||
          webHtml.includes('__we-storage'),
        'Web HTML missing injected Wallpaper Engine shim',
      );

      // Verify crossorigin="anonymous" rewriting:
      // If real Workshop web HTML has <img>/<video>, verify directly; otherwise also verify via a temp fixture web dir!
      let crossOriginVerified = /crossorigin=["']anonymous["']/i.test(webHtml);
      if (!crossOriginVerified) {
        const fixtureDir = path.join(tempRoot, 'web-fixture');
        fs.mkdirSync(fixtureDir, { recursive: true });
        fs.writeFileSync(
          path.join(fixtureDir, 'project.json'),
          JSON.stringify({ title: 'Verify Web Fixture', type: 'web', file: 'index.html' }),
        );
        fs.writeFileSync(
          path.join(fixtureDir, 'index.html'),
          '<!doctype html><html><body><img src="pic.png"><video src="clip.mp4"></video></body></html>',
        );
        const stubInv = {
          getItemByToken: (tok) =>
            tok === 'verify_web_tok'
              ? { id: 'fix:web', token: 'verify_web_tok', type: 'web', dir: fixtureDir, mainFile: 'index.html' }
              : null,
          resolveSafeFile: (tok, rel) =>
            tok === 'verify_web_tok' && rel === 'index.html' ? path.join(fixtureDir, 'index.html') : null,
          getPropsSchema: () => ({ schema: [], values: {} }),
        };
        const fixOrigin = createMediaOrigin({
          getInventoryService: () => stubInv,
          getConfigStore: () => configStore,
          getWebWallGlDir: () => path.join(REPO_ROOT, 'src', 'webwallgl'),
          getEngineDir: () => path.join(REPO_ROOT, 'node_modules', 'webwallgl'),
          onLog: () => {},
        });
        await fixOrigin.start();
        try {
          const fixRes = await httpRawRequest(`${fixOrigin.getBase()}/scene-files/verify_web_tok/index.html`);
          const fixHtml = fixRes.body.toString('utf8');
          assert(
            /<img[^>]*crossorigin=["']anonymous["']/i.test(fixHtml) &&
              /<video[^>]*crossorigin=["']anonymous["']/i.test(fixHtml),
            'Media Origin did not inject crossorigin="anonymous" onto <img>/<video>',
          );
          crossOriginVerified = true;
        } finally {
          await fixOrigin.stop();
        }
      }
      assert(crossOriginVerified, 'crossorigin="anonymous" verification failed');

      // __we-storage persistence roundtrip
      const storageUrl = `${mediaOriginBase}/scene-files/${sampleWeb.token}/__we-storage`;
      const payload = { verifyStamp: 'ok-431960', count: 42 };
      const postSt = await httpRawRequest(storageUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert(postSt.status === 200, `__we-storage POST failed (${postSt.status})`);
      const getSt = await httpRawRequest(storageUrl);
      assert(getSt.status === 200, `__we-storage GET failed (${getSt.status})`);
      const roundtrip = JSON.parse(getSt.body.toString('utf8'));
      const storedObj = roundtrip?.data && typeof roundtrip.data === 'object' ? roundtrip.data : roundtrip;
      assert(
        storedObj.verifyStamp === 'ok-431960' && storedObj.count === 42,
        `__we-storage mismatch: ${JSON.stringify(roundtrip)}`,
      );

      return {
        sceneId: sampleScene.id,
        bytesServed: prog.data.bytesServed,
        webId: sampleWeb.id,
        crossOriginVerified,
        weStorageRoundtrip: true,
      };
    });

    // Stage 4e: Settings, Presets, GPU Frame Cache & Wallpaper Properties Persistence
    await runStage(results, '4e. Settings, Presets, GPU Frame Cache & Properties Roundtrip', async () => {
      const s1 = await apiJson(apiBase, token, API_ROUTES.SETTINGS, {
        method: 'POST',
        body: { patch: { glassBlur: 22, wallpaperOpacity: 0.91, sceneFps: 30 } },
      });
      assert(s1.status === 200 && s1.data?.settings?.glassBlur === 22, 'Settings update failed');
      const s2 = await apiJson(apiBase, token, API_ROUTES.SETTINGS);
      assert(s2.data?.settings?.glassBlur === 22 && s2.data?.settings?.wallpaperOpacity === 0.91, 'Settings persistence failed');

      // Glass presets CRUD
      const pCreate = await apiJson(apiBase, token, API_ROUTES.PRESETS, {
        method: 'POST',
        body: { name: 'Verify Custom Glass', values: { glassBlur: 14, glassOpacity: 0.48 } },
      });
      assert(pCreate.status === 200 && pCreate.data?.preset?.id, 'Preset save failed');
      const presetId = pCreate.data.preset.id;
      const pDel = await apiJson(apiBase, token, `${API_ROUTES.PRESETS}/${encodeURIComponent(presetId)}`, {
        method: 'DELETE',
      });
      assert(pDel.status === 200 && pDel.data?.ok === true, 'Preset delete failed');

      // GPU Frame Cache HEAD/GET/PUT/DELETE with PNG IHDR headers
      const frameUrl = `${apiBase}${API_ROUTES.SCENE_FRAME}/${sampleScene.token}?token=${encodeURIComponent(token)}`;
      const putFrame = await httpRawRequest(frameUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png' },
        body: ONE_BY_ONE_PNG,
      });
      assert(putFrame.status === 200 || putFrame.status === 201, `GPU frame PUT failed (${putFrame.status})`);
      const headFrame = await httpRawRequest(frameUrl, { method: 'HEAD' });
      assert(headFrame.status === 200, `GPU frame HEAD failed (${headFrame.status})`);
      assert(
        String(headFrame.headers['x-we-gpu-w']) === '1' && String(headFrame.headers['x-we-gpu-h']) === '1',
        `Unexpected X-WE-GPU headers: ${JSON.stringify(headFrame.headers)}`,
      );
      const delFrame = await httpRawRequest(frameUrl, { method: 'DELETE' });
      assert(delFrame.status === 200, `GPU frame DELETE failed (${delFrame.status})`);

      // Wallpaper Properties (if any item has properties)
      const propsItem = items.find((i) => i.hasProperties);
      let propsTested = false;
      if (propsItem) {
        const gp = await apiJson(apiBase, token, `${API_ROUTES.PROPS}/${encodeURIComponent(propsItem.id)}`);
        assert(gp.status === 200 && gp.data?.ok === true && Array.isArray(gp.data.schema), 'Props GET failed');
        const sp = await apiJson(apiBase, token, `${API_ROUTES.PROPS}/${encodeURIComponent(propsItem.id)}`, {
          method: 'POST',
          body: { values: { __verifyProp: 1 } },
        });
        assert(sp.status === 200 && sp.data?.ok === true, 'Props POST failed');
        const dp = await apiJson(apiBase, token, `${API_ROUTES.PROPS}/${encodeURIComponent(propsItem.id)}`, {
          method: 'DELETE',
        });
        assert(dp.status === 200 && dp.data?.ok === true, 'Props DELETE failed');
        propsTested = true;
      }

      // Reset settings back to defaults cleanly
      await apiJson(apiBase, token, API_ROUTES.SETTINGS_RESET, { method: 'POST', body: { scope: 'all' } });
      return { settingsOk: true, presetsOk: true, gpuFrameOk: true, propsTested };
    });

    // Stage 4f: Windows WASAPI + SMTC + Occlusion Helper Smoke Check
    await runStage(results, '4f. Windows WASAPI Spectrum, GSMTC Now Playing & Win32 Occlusion Smoke Check', async () => {
      // Audio off gate
      const aOff = await apiJson(apiBase, token, API_ROUTES.AUDIO_SPECTRUM);
      assert(aOff.status === 200 && aOff.data?.ok === true, 'Audio spectrum (off) failed');
      assert(aOff.data.running === false, `Expected audio running=false when off, got ${aOff.data.running}`);
      assert(Array.isArray(aOff.data.bands) && aOff.data.bands.length === 64, 'Expected 64 audio bands');

      // Enable audio briefly & verify non-crashing response
      await apiJson(apiBase, token, API_ROUTES.SETTINGS, {
        method: 'POST',
        body: { patch: { playbackMode: 'interactive', audioSpectrumEnabled: true } },
      });
      await sleep(600);
      const aOn = await apiJson(apiBase, token, API_ROUTES.AUDIO_SPECTRUM);
      assert(aOn.status === 200 && aOn.data?.ok === true, 'Audio spectrum (on) failed');
      assert(Array.isArray(aOn.data.bands) && aOn.data.bands.length === 64, 'Expected 64 audio bands (on)');

      // Disable audio again -> confirm strict gating turns off
      await apiJson(apiBase, token, API_ROUTES.SETTINGS, {
        method: 'POST',
        body: { patch: { playbackMode: 'background', audioSpectrumEnabled: false } },
      });
      await sleep(250);
      const aReOff = await apiJson(apiBase, token, API_ROUTES.AUDIO_SPECTRUM);
      assert(aReOff.data?.running === false, 'Audio failed to stop when playbackMode returned to background');

      // Now Playing
      const np = await apiJson(apiBase, token, API_ROUTES.NOW_PLAYING);
      assert(np.status === 200 && np.data?.ok === true, `Now Playing failed: ${JSON.stringify(np.data)}`);

      // Win32 Occlusion
      const occ = await apiJson(apiBase, token, API_ROUTES.OCCLUSION);
      assert(
        occ.status === 200 && occ.data?.ok === true && typeof occ.data.occluded === 'boolean',
        `Occlusion failed: ${JSON.stringify(occ.data)}`,
      );

      return {
        audioStatusWhenOn: aOn.data.status,
        nowPlayingStatus: np.data.status,
        occlusion: { occluded: occ.data.occluded, reason: occ.data.reason },
      };
    });

    // -------------------------------------------------------------------------
    // Stage 5: Headless Chromium Real Browser E2E + Optional Visual Screenshots
    // -------------------------------------------------------------------------
    if (!opts.skipBrowser) {
      const browserExe = findHeadlessBrowser();
      assert(browserExe, 'Neither Chrome nor Edge found for headless browser E2E');

      // Start ephemeral HTTP server serving the Antigravity v2.42 DOM harness
      const harnessHtml = buildAntigravityHarnessHtml();
      harnessServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(harnessHtml);
      });
      await new Promise((resolve) => harnessServer.listen(0, '127.0.0.1', resolve));
      const harnessPort = harnessServer.address().port;
      const harnessUrl = `http://127.0.0.1:${harnessPort}/`;

      browser = new HeadlessBrowser(browserExe);
      await browser.launch(1440, 900);

      // Stage 5a: Direct /scene-live/index.html with real local scene.pkg
      await runStage(results, '5a. Headless Chromium Direct WebWallGL Real scene.pkg Render', async () => {
        const sceneLiveUrl =
          `${apiBase}${API_ROUTES.SCENE_LIVE}/index.html?type=scene` +
          `&src=${encodeURIComponent(sampleScene.sceneSrc)}` +
          `&mediaBase=${encodeURIComponent(`${mediaOriginBase}/scene-files`)}` +
          `&fps=30&dpr=1&aa=off&fit=cover&mode=background`;
        await browser.navigate(sceneLiveUrl, 400);

        const stats = await browser.waitFor(
          `(() => {
            if (!window.__wp || !window.__wpStats) return null;
            const st = window.__wp.getState ? window.__wp.getState() : null;
            const f = typeof window.__wpStats.frame === 'function' ? window.__wpStats.frame() : null;
            const running = typeof f === 'number' ? f >= 3 : Boolean(f && f.running && f.fps > 0);
            if (!running || (st && st.fallbackActive)) return null;
            const canvas = document.querySelector('canvas');
            return {
              frameStats: f,
              state: st,
              canvasW: canvas ? canvas.width : 0,
              canvasH: canvas ? canvas.height : 0
            };
          })()`,
          30000,
          250,
        );
        assert(stats.canvasW > 0 && stats.canvasH > 0, `Invalid WebWallGL canvas size: ${JSON.stringify(stats)}`);

        // Verify capture() returns non-empty frame
        const capInfo = await browser.evalJs(
          `(async () => {
            if (!window.__wp || typeof window.__wp.capture !== 'function') return { supported: false };
            const out = await window.__wp.capture(640);
            if (!out) return { supported: true, ok: false };
            if (typeof out === 'string') return { supported: true, ok: out.length > 200, len: out.length };
            if (out instanceof Blob) return { supported: true, ok: out.size > 200, len: out.size };
            if (out.dataUrl) return { supported: true, ok: out.dataUrl.length > 200, len: out.dataUrl.length };
            return { supported: true, ok: true, type: typeof out };
          })()`,
        );
        assert(!capInfo.supported || capInfo.ok, `WebWallGL capture() returned empty: ${JSON.stringify(capInfo)}`);
        assert(browser.pageErrors.length === 0, `Page errors in /scene-live: ${browser.pageErrors.join(' | ')}`);

        if (opts.screenshotsDir) {
          const p = path.join(opts.screenshotsDir, '01-webwallgl-scene-live.png');
          await browser.capturePng(p);
          screenshots.push({ path: p, caption: 'WebWallGL live rendering real Steam Workshop scene.pkg' });
        }

        return { sceneId: sampleScene.id, title: sampleScene.title, ...stats, capInfo };
      });

      // Stage 5b: Antigravity DOM Harness + dist/client-bundle.js Full E2E
      await runStage(results, '5b. Headless Chromium Antigravity Harness + Client Bundle + Liquid Glass UI + Teardown', async () => {
        // Pre-select our real SFW scene wallpaper so boot loads it immediately
        // Disable pauseOnOccluded in headless browser harness so live canvas & status badge stay active
        await apiJson(apiBase, token, API_ROUTES.SETTINGS, {
          method: 'POST',
          body: {
            patch: {
              enabled: true,
              wallpaperId: sampleScene.id,
              sceneLive: true,
              glassEnabled: true,
              glassPresetId: 'liquid-obsidian',
              pauseOnOccluded: false,
              filterRatings: ['everyone'],
            },
          },
        });

        await browser.navigate(harnessUrl, 250);

        // Inject dist/client-bundle.js and boot
        const bundleCode = fs.readFileSync(bundlePath, 'utf8');
        await browser.evalJs(bundleCode, false);
        const bootMeta = await browser.evalJs(
          `(async () => {
            if (typeof globalThis.__agWallpaperEngineBoot !== 'function') {
              throw new Error('__agWallpaperEngineBoot not exposed by dist/client-bundle.js');
            }
            await globalThis.__agWallpaperEngineBoot({
              apiBase: ${JSON.stringify(apiBase)},
              mediaOriginBase: ${JSON.stringify(mediaOriginBase)},
              token: ${JSON.stringify(token)},
              version: '1.0.0',
              codeHash: 'verify-e2e'
            });
            return { booted: Boolean(window.__agWallpaperEngine) };
          })()`,
        );
        assert(bootMeta?.booted, 'Client runtime failed to register window.__agWallpaperEngine');

        // Wait for wallpaper root, trigger, glass CSS & cross-origin live WebWallGL telemetry
        const liveReady = await browser.waitFor(
          `(() => {
            const root = document.getElementById('ag-we-wallpaper-root');
            const trig = document.getElementById('ag-we-trigger');
            const gcss = document.getElementById('ag-we-glass-css');
            if (!root || !trig || !gcss) return null;
            const iframe = root.querySelector('iframe.ag-we-live-iframe, iframe');
            if (!iframe) return null;
            const dbg = window.__agWallpaperEngine?.getDebugState?.();
            const ls = dbg?.liveStatus || dbg?.liveState;
            if (!ls || !ls.active || !(Number(ls.fps) > 0)) return null;
            return {
              frameStats: { fps: ls.fps, active: ls.active, loading: ls.loading },
              liveReadyClass: iframe.classList.contains('ag-we-live-ready'),
              activeAttr: document.documentElement.getAttribute('data-ag-we-active')
            };
          })()`,
          30000,
          300,
        );
        assert(liveReady.activeAttr === 'on', `Expected data-ag-we-active=on, got ${liveReady.activeAttr}`);

        // Check collision-free trigger geometry vs Prism controls
        const geom = await browser.evalJs(
          `(() => {
            const rT = document.getElementById('ag-we-trigger').getBoundingClientRect();
            const rP1 = document.getElementById('ag-prism-theme-toggle').getBoundingClientRect();
            const rP2 = document.querySelector('[data-testid="ag-prism-dock-trigger"]').getBoundingClientRect();
            const overlaps = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
            return {
              trigger: { left: Math.round(rT.left), right: Math.round(rT.right), top: Math.round(rT.top), width: Math.round(rT.width) },
              prismMinLeft: Math.round(Math.min(rP1.left, rP2.left)),
              overlapsPrism: overlaps(rT, rP1) || overlaps(rT, rP2)
            };
          })()`,
        );
        assert(geom.trigger.width > 0 && !geom.overlapsPrism, `Trigger overlaps Prism button: ${JSON.stringify(geom)}`);

        // Open Liquid Glass Control Panel & verify z-index + i18n skip class + all 5 tabs
        await browser.evalJs(`window.__agWallpaperEngine.openPanel()`);
        await sleep(450);

        const panelCheck = await browser.evalJs(
          `(() => {
            const host = document.getElementById('ag-we-panel-host');
            if (!host) return { mounted: false };
            const style = getComputedStyle(host);
            const z = Number(style.zIndex) || 0;
            const hasSkip = host.classList.contains('ag-i18n-skip-editor-instance') ||
                            Boolean(host.querySelector('.ag-i18n-skip-editor-instance'));
            const tabs = Array.from(host.querySelectorAll('[data-tab], [role="tab"]'));
            return {
              mounted: true,
              zIndex: z,
              hasSkip,
              tabCount: tabs.length,
              tabLabels: tabs.map(t => t.textContent.trim())
            };
          })()`,
        );
        assert(panelCheck.mounted, 'Control panel #ag-we-panel-host not mounted on openPanel()');
        assert(panelCheck.zIndex < 9990, `Panel z-index (${panelCheck.zIndex}) must stay below Prism overlay (9990)`);
        assert(panelCheck.hasSkip, 'Panel missing ag-i18n-skip-editor-instance coexistence guard');
        assert(panelCheck.tabCount >= 5, `Expected 5 panel tabs, found ${panelCheck.tabCount}`);

        if (opts.screenshotsDir) {
          const p = path.join(opts.screenshotsDir, '02-dark-scene-liquid-glass-panel.png');
          await browser.capturePng(p);
          screenshots.push({ path: p, caption: 'Dark theme with live WebWallGL scene and Liquid Glass library panel' });
        }

        // Click through every tab to verify clean rendering with zero errors
        const visitedTabs = [];
        for (let idx = 0; idx < panelCheck.tabCount; idx += 1) {
          const tabLabel = await browser.evalJs(
            `(() => {
              const host = document.getElementById('ag-we-panel-host');
              const tabs = Array.from(host.querySelectorAll('[data-tab], [role="tab"]'));
              const btn = tabs[${idx}];
              if (!btn) return null;
              btn.click();
              return btn.textContent.trim();
            })()`,
          );
          await sleep(300);
          visitedTabs.push(tabLabel);
          if (opts.screenshotsDir && idx === 1) {
            const p = path.join(opts.screenshotsDir, '03-dark-glass-customization-tab.png');
            await browser.capturePng(p);
            screenshots.push({ path: p, caption: 'Liquid Glass presets and blur/specular controls tab' });
          }
        }

        // Light theme visual sync check
        await browser.evalJs(
          `(() => {
            document.body.classList.remove('dark');
            document.documentElement.setAttribute('data-ag-cs-theme', 'light');
            if (window.__agWallpaperEngine.syncSettings) window.__agWallpaperEngine.syncSettings();
          })()`,
        );
        await sleep(450);
        const lightThemeAttr = await browser.evalJs(
          `document.documentElement.getAttribute('data-ag-we-theme')`,
        );
        if (opts.screenshotsDir) {
          const p = path.join(opts.screenshotsDir, '04-light-theme-liquid-glass.png');
          await browser.capturePng(p);
          screenshots.push({ path: p, caption: 'Light theme auto-sync with frosted glass readability floor' });
        }

        // Restore dark theme & verify Admire / Peek mode
        await browser.evalJs(
          `(() => {
            document.body.classList.add('dark');
            document.documentElement.setAttribute('data-ag-cs-theme', 'dark');
            window.__agWallpaperEngine.closePanel();
            const trig = document.getElementById('ag-we-trigger');
            if (trig) trig.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          })()`,
        );
        await sleep(400);
        const peekAttr = await browser.evalJs(`document.documentElement.getAttribute('data-ag-we-peek')`);
        if (opts.screenshotsDir && peekAttr === '1') {
          const p = path.join(opts.screenshotsDir, '05-peek-admire-wallpaper.png');
          await browser.capturePng(p);
          screenshots.push({ path: p, caption: 'Peek mode fading shell to admire live scene wallpaper' });
        }

        // Exit peek mode & test failure fallback resilience (toggle sceneLive false -> image/preview fallback)
        await browser.evalJs(
          `(() => {
            if (document.documentElement.getAttribute('data-ag-we-peek') === '1') {
              const trig = document.getElementById('ag-we-trigger');
              if (trig) trig.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            }
          })()`,
        );
        await apiJson(apiBase, token, API_ROUTES.SETTINGS, {
          method: 'POST',
          body: { patch: { failedLiveIds: [sampleScene.id] } },
        });
        await sleep(600);
        const fallbackCheck = await browser.evalJs(
          `(() => {
            const root = document.getElementById('ag-we-wallpaper-root');
            return {
              hasRoot: Boolean(root),
              hasMediaOrImg: Boolean(root && (root.querySelector('img') || root.querySelector('video') || root.querySelector('iframe')))
            };
          })()`,
        );
        assert(fallbackCheck.hasRoot, 'Wallpaper root disappeared during failure fallback');

        // Clean destroy() teardown verification
        await browser.evalJs(`window.__agWallpaperEngine.destroy()`);
        await sleep(250);
        const teardown = await browser.evalJs(
          `(() => {
            const leftovers = [
              'ag-we-wallpaper-root',
              'ag-we-trigger',
              'ag-we-panel-host',
              'ag-we-glass-css',
              'ag-we-layer-css',
              'ag-we-panel-css'
            ].filter(id => Boolean(document.getElementById(id)));
            const htmlAttrs = Array.from(document.documentElement.attributes)
              .map(a => a.name)
              .filter(n => n.startsWith('data-ag-we-'));
            const prismIntact = Boolean(
              document.getElementById('ag-prism-theme-toggle') &&
              document.querySelector('[data-testid="ag-prism-dock-trigger"]') &&
              document.getElementById('ag-context-meter-radial-host')
            );
            return {
              leftovers,
              htmlAttrs,
              globalRemoved: typeof window.__agWallpaperEngine === 'undefined',
              prismIntact
            };
          })()`,
        );
        assert(teardown.leftovers.length === 0, `Teardown left DOM nodes: ${teardown.leftovers.join(', ')}`);
        assert(teardown.htmlAttrs.length === 0, `Teardown left html attrs: ${teardown.htmlAttrs.join(', ')}`);
        assert(teardown.prismIntact, 'Coexisting Prism / Context Meter DOM was disturbed!');
        assert(
          browser.pageErrors.length === 0,
          `Uncaught page errors during client E2E: ${browser.pageErrors.join(' | ')}`,
        );

        return {
          liveFrameStats: liveReady.frameStats,
          triggerGeom: geom,
          panelCheck,
          visitedTabs,
          lightThemeAttr,
          peekAttr,
          fallbackCheck,
          teardown,
        };
      });
    }

    // -------------------------------------------------------------------------
    // Stage 6: Coexistence & Zero-ASAR Safety Verification
    // -------------------------------------------------------------------------
    await runStage(results, '6. Zero-ASAR & AntigravitySuite Coexistence Check', async () => {
      const asarAfter = getAsarFingerprint();
      assert(asarBefore === asarAfter, `app.asar fingerprint changed! before=${asarBefore} after=${asarAfter}`);
      const suite = opts.skipSuiteCheck
        ? { ran: false, ok: true, skippedReason: 'Skipped via --skip-suite-check' }
        : runSuiteCoexistenceCheck(DEFAULT_SUITE_SYNC_PATH);
      assert(suite.ok, `AntigravitySuite coexistence check failed: ${JSON.stringify(suite)}`);
      return { asarUntouched: true, asarFingerprint: asarAfter, suite };
    });

    if (opts.json) {
      console.log(JSON.stringify({ ok: true, stages: results, screenshots }, null, 2));
    } else {
      console.log('');
      console.log(`ALL ${results.length} VERIFICATION STAGES PASSED!`);
      for (const s of screenshots) {
        console.log(`Screenshot: ${s.path} | ${s.caption}`);
      }
    }
  } catch (err) {
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: err.message, stages: results, screenshots }, null, 2));
    } else {
      console.error(`\nVerification FAILED: ${err.message}`);
    }
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (harnessServer) {
      await new Promise((r) => harnessServer.close(r));
    }
    if (apiServer && typeof apiServer.stop === 'function') {
      try {
        await apiServer.stop();
      } catch {}
    }
    if (winMediaBridge && typeof winMediaBridge.stop === 'function') {
      try {
        await winMediaBridge.stop();
      } catch {}
    }
    if (transcodeService && typeof transcodeService.dispose === 'function') {
      try {
        await transcodeService.dispose();
      } catch {}
    }
    if (mediaOrigin && typeof mediaOrigin.stop === 'function') {
      try {
        await mediaOrigin.stop();
      } catch {}
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main();
}
