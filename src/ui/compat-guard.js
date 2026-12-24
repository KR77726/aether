/**
 * Adaptive Antigravity Host Compatibility Guard & Self-Healing Shell Detector.
 *
 * Ensures Aether keeps working gracefully across Antigravity Desktop version updates:
 * - Parses live host version (Antigravity / Electron / Chromium) from userAgent.
 * - Audits key semantic host DOM anchors (rootShell, titlebar, sidebar, mainCanvas, composer).
 * - Runs a bounded, ultra-lightweight (<0.5ms) BFS over top-level `#root` layout wrappers to
 *   detect newly-renamed opaque full-viewport containers introduced by future Antigravity updates
 *   and marks them with `data-ag-we-auto-clear="1"` (strictly skipping modals, dialogs, popovers,
 *   browser holes, plugin portals, and media elements).
 * - Cleans up every `data-ag-we-auto-clear` attribute cleanly on `destroy()` for zero residue.
 */

import { DOM_IDS } from '../shared/contracts.js';

const AUTO_CLEAR_ATTR = 'data-ag-we-auto-clear';
const MAX_BFS_DEPTH = 5;
const MAX_BFS_NODES = 48;
const MIN_VIEWPORT_RATIO = 0.65;
const OPAQUE_ALPHA_THRESHOLD = 0.85;

const SKIP_SELECTOR = [
  `#${DOM_IDS.WALLPAPER_ROOT}`,
  `#${DOM_IDS.PANEL_HOST}`,
  `#${DOM_IDS.TRIGGER}`,
  '#ag-prism-overlay-portal',
  '#ag-prism-dock-host',
  '#ag-prism-periodic-picker-root',
  '#ag-context-meter-radial-host',
  '#ag-profile-home-page',
  '#ag-context-insights-page',
  '#ag-community-lounge-page',
  '#ag-community-floating-card',
  '#ag-sidebar-account-popover-host',
  '#ag-sidebar-quota-portal-host',
  '[data-side-panel-body]',
  '[data-split-overlaid="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[data-hover-card-popup]',
  '[data-has-browser-hole="true"]',
  '[data-browser-hole="true"]',
  '[data-has-drawer-browser-hole="true"]',
  '[data-ag-we-ui="1"]',
  'aside',
  '[role="navigation"]',
].join(', ');

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'SVG', 'BUTTON', 'INPUT', 'TEXTAREA']);

export function parseHostVersion(ua = '') {
  const s = String(ua || (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '');
  const agMatch = /Antigravity\/([0-9]+(?:\.[0-9]+)*)/i.exec(s);
  const elMatch = /Electron\/([0-9]+(?:\.[0-9]+)*)/i.exec(s);
  const crMatch = /Chrome\/([0-9]+(?:\.[0-9]+)*)/i.exec(s);
  return {
    host: agMatch ? agMatch[1] : '',
    electron: elMatch ? elMatch[1] : '',
    chromium: crMatch ? crMatch[1] : '',
  };
}

function parseColorAlpha(bg) {
  if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') return 0;
  const rgba = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(bg.trim());
  if (!rgba) return 0;
  if (rgba[4] === undefined) return 1;
  const raw = rgba[4];
  const a = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
  return Number.isFinite(a) ? a : 0;
}

function isSkippedElement(el) {
  if (!el || el.nodeType !== 1) return true;
  if (SKIP_TAGS.has(el.tagName)) return true;
  try {
    if (typeof el.matches === 'function' && el.matches(SKIP_SELECTOR)) return true;
    if (typeof el.closest === 'function' && el.closest('[data-has-browser-hole="true"], [data-browser-hole="true"], [role="dialog"], [role="menu"]')) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function createCompatGuard({ getEnabled = () => true, onReport = () => {} } = {}) {
  let destroyed = false;
  let bootTimer = 0;
  let healTimer = 0;
  let origPushState = null;
  let origReplaceState = null;
  let patchedHistory = false;
  const markedNodes = new Set();

  let lastReport = {
    versions: parseHostVersion(),
    anchors: {
      rootShell: false,
      titlebar: false,
      sidebar: false,
      mainCanvas: false,
      composer: false,
    },
    matchedCount: 0,
    totalAnchors: 5,
    autoHealedCount: 0,
    status: 'pending',
    checkedAt: 0,
  };

  function clearAllAutoMarks() {
    for (const node of [...markedNodes]) {
      try {
        node.removeAttribute(AUTO_CLEAR_ATTR);
      } catch { /* ignore */ }
    }
    markedNodes.clear();
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      try {
        const leftovers = document.querySelectorAll(`[${AUTO_CLEAR_ATTR}]`);
        for (let i = 0; i < leftovers.length; i += 1) {
          leftovers[i].removeAttribute(AUTO_CLEAR_ATTR);
        }
      } catch { /* ignore */ }
    }
  }

  function probeAnchors() {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') {
      return { rootShell: false, titlebar: false, sidebar: false, mainCanvas: false, composer: false };
    }
    const has = (sel) => {
      try { return Boolean(document.querySelector(sel)); } catch { return false; }
    };
    return {
      rootShell: has('.agy-shell, .agy-inset-shell, #root > div'),
      titlebar: has('[data-testid="pane-titlebar-toolbar"], [data-testid="title-menu-bar"]'),
      sidebar: has('aside.bg-sidebar, [role="navigation"], [data-testid="sidebar-split"]'),
      mainCanvas: has('[data-main-content-body], .agy-sheet, .agy-home, main, [role="main"]'),
      composer: has('.surface-composer-card, [data-testid="subagent-tab-composer"], [data-testid="settings-main-scroller"], textarea, [contenteditable="true"]'),
    };
  }

  function healOpaqueShells() {
    if (destroyed || !getEnabled()) {
      clearAllAutoMarks();
      return 0;
    }
    if (typeof document === 'undefined' || typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
      return 0;
    }
    const root = document.getElementById('root');
    if (!root) return 0;

    // Prune disconnected nodes first
    for (const node of [...markedNodes]) {
      if (!node || !node.isConnected) markedNodes.delete(node);
    }

    const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 720;
    const minW = vw * MIN_VIEWPORT_RATIO;
    const minH = vh * MIN_VIEWPORT_RATIO;

    const queue = [{ node: root, depth: 0 }];
    let visited = 0;

    while (queue.length > 0 && visited < MAX_BFS_NODES) {
      const { node, depth } = queue.shift();
      visited += 1;
      if (depth > 0 && !isSkippedElement(node)) {
        try {
          const rect = node.getBoundingClientRect();
          if (rect.width >= minW && rect.height >= minH) {
            const cs = getComputedStyle(node);
            const alpha = parseColorAlpha(cs.backgroundColor);
            if (alpha >= OPAQUE_ALPHA_THRESHOLD) {
              node.setAttribute(AUTO_CLEAR_ATTR, '1');
              markedNodes.add(node);
            }
          }
        } catch { /* ignore */ }
      }
      if (depth < MAX_BFS_DEPTH && node.children && node.children.length > 0) {
        const limit = Math.min(node.children.length, 6);
        for (let i = 0; i < limit; i += 1) {
          const child = node.children[i];
          if (child && !isSkippedElement(child)) {
            queue.push({ node: child, depth: depth + 1 });
          }
        }
      }
    }

    return markedNodes.size;
  }

  function runCheck({ heal = true } = {}) {
    if (destroyed) return lastReport;
    const versions = parseHostVersion();
    const anchors = probeAnchors();
    const vals = Object.values(anchors);
    const matchedCount = vals.filter(Boolean).length;
    const autoHealedCount = heal ? healOpaqueShells() : markedNodes.size;
    const status = matchedCount >= 4
      ? (autoHealedCount > 0 ? 'healed' : 'healthy')
      : (matchedCount >= 2 ? 'partial' : 'degraded');

    lastReport = {
      versions,
      anchors,
      matchedCount,
      totalAnchors: vals.length,
      autoHealedCount,
      status,
      checkedAt: Date.now(),
    };
    try { onReport(lastReport); } catch { /* ignore */ }
    return lastReport;
  }

  function scheduleCheck(delayMs = 900) {
    if (destroyed) return;
    if (healTimer) clearTimeout(healTimer);
    healTimer = setTimeout(() => {
      healTimer = 0;
      if (!destroyed) runCheck({ heal: true });
    }, delayMs);
  }

  function onNavEvent() {
    scheduleCheck(420);
  }

  function patchHistoryNavigation() {
    if (patchedHistory || typeof history === 'undefined' || !history) return;
    try {
      if (typeof history.pushState === 'function') {
        origPushState = history.pushState;
        history.pushState = function patchedPushState(...args) {
          const ret = origPushState.apply(this, args);
          onNavEvent();
          return ret;
        };
      }
      if (typeof history.replaceState === 'function') {
        origReplaceState = history.replaceState;
        history.replaceState = function patchedReplaceState(...args) {
          const ret = origReplaceState.apply(this, args);
          onNavEvent();
          return ret;
        };
      }
      patchedHistory = Boolean(origPushState || origReplaceState);
    } catch {
      patchedHistory = false;
    }
  }

  function restoreHistoryNavigation() {
    if (!patchedHistory || typeof history === 'undefined' || !history) return;
    try {
      if (origPushState) history.pushState = origPushState;
      if (origReplaceState) history.replaceState = origReplaceState;
    } catch { /* ignore */ }
    origPushState = null;
    origReplaceState = null;
    patchedHistory = false;
  }

  function start() {
    if (destroyed) return;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('popstate', onNavEvent);
      window.addEventListener('hashchange', onNavEvent);
    }
    patchHistoryNavigation();
    bootTimer = setTimeout(() => {
      bootTimer = 0;
      if (!destroyed) runCheck({ heal: true });
    }, 900);
  }

  function destroy() {
    destroyed = true;
    if (bootTimer) { clearTimeout(bootTimer); bootTimer = 0; }
    if (healTimer) { clearTimeout(healTimer); healTimer = 0; }
    restoreHistoryNavigation();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('popstate', onNavEvent);
      window.removeEventListener('hashchange', onNavEvent);
    }
    clearAllAutoMarks();
  }

  return {
    start,
    runCheck,
    scheduleCheck,
    getReport: () => ({ ...lastReport, anchors: { ...lastReport.anchors }, versions: { ...lastReport.versions } }),
    destroy,
  };
}
