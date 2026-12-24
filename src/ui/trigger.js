/**
 * Collision-Aware Top-Right Titlebar Trigger Button & Global Shortcuts.
 *
 * Dynamically discovers existing top-right titlebar controls (Obsidian Prism theme toggle,
 * Prism dock trigger, Antigravity window controls `.fixed.top-0.right-0`, etc.) and parks
 * `#ag-we-trigger` cleanly 8px to the left of the leftmost existing right-side button.
 *
 * Interactions:
 * - Click / Alt+Shift+W -> Toggle Control Panel
 * - Right-click / Alt+Shift+P -> Toggle Admire / Peek Wallpaper Mode
 */

import { DOM_IDS } from '../shared/contracts.js';
import { ensurePanelStyles } from './panel-styles.js';
import { el, icon, markProtected, clamp } from './utils.js';

const PEER_SELECTORS = [
  '#ag-prism-theme-toggle',
  '[data-testid="ag-prism-dock-trigger"]',
  '[data-testid="custom-window-controls"]',
  '[data-testid="window-controls"]',
  '.agy-window-controls',
  '[data-testid="legacy-window-controls-reserve"]',
  '.fixed.top-0.right-0',
  '[data-testid="pane-titlebar-toolbar"] > div.absolute.right-0',
].join(', ');

const IGNORED_IDS = new Set([
  DOM_IDS.TRIGGER,
  DOM_IDS.PANEL_HOST,
  DOM_IDS.WALLPAPER_ROOT,
  'ag-context-meter-radial-host',
  'ag-prism-overlay-portal',
]);

function isVisibleTitlebarPeer(node, vw) {
  if (!node || !(node instanceof Element)) return false;
  if (IGNORED_IDS.has(node.id)) return false;
  if (node.closest(`#${DOM_IDS.PANEL_HOST}, #${DOM_IDS.TRIGGER}, #ag-context-meter-radial-host, #ag-prism-overlay-portal`)) {
    return false;
  }
  const rect = node.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;
  if (rect.top > 52 || rect.bottom < 0) return false;
  // Ignore full-width bars; only consider right-side clusters or buttons
  if (rect.width > vw * 0.5) return false;
  if (rect.right < vw * 0.45) return false;
  const cs = getComputedStyle(node);
  if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
  return true;
}

export function createTriggerController({ onTogglePanel, onTogglePeek, getState } = {}) {
  let btn = null;
  let dot = null;
  let resizeObs = null;
  let mutObs = null;
  let observedHost = null;
  let rafId = 0;
  let throttleTimer = 0;
  let destroyed = false;

  function computeRightOffset() {
    const vw = document.documentElement.clientWidth || window.innerWidth || 1280;
    // Safe baseline reserving Windows titlebar min/max/close buttons (~144px)
    let minLeft = vw - 148;

    try {
      const candidates = document.querySelectorAll(PEER_SELECTORS);
      for (let i = 0; i < candidates.length; i += 1) {
        const node = candidates[i];
        if (!isVisibleTitlebarPeer(node, vw)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.left < minLeft) minLeft = rect.left;
        // Also inspect direct interactive children inside fixed top-right wrappers
        if (node.matches('.fixed.top-0.right-0')) {
          const kids = node.querySelectorAll('button, [role="button"], a');
          for (let j = 0; j < kids.length; j += 1) {
            if (!isVisibleTitlebarPeer(kids[j], vw)) continue;
            const kr = kids[j].getBoundingClientRect();
            if (kr.left < minLeft) minLeft = kr.left;
          }
        }
      }
    } catch {
      // ignore selector errors on exotic DOMs
    }

    const desiredRight = Math.round(vw - minLeft + 8);
    return clamp(desiredRight, 12, Math.max(12, vw - 48));
  }

  function findTitlebarHost() {
    try {
      const tb = document.querySelector('[data-testid="pane-titlebar-toolbar"]');
      if (tb && tb.isConnected) return tb;
    } catch {
      // ignore selector errors
    }
    return null;
  }

  function isBtnHealthyInToolbar(host) {
    if (!btn || !host || btn.parentElement !== host) return false;
    const ref =
      host.querySelector('#ag-prism-theme-toggle') ||
      host.querySelector('[data-testid="ag-prism-dock-trigger"]') ||
      host.querySelector('[data-testid="toggle-aux-sidebar"]') ||
      host.querySelector('[data-testid="toggle-overview-panel"]') ||
      null;
    return !ref || btn.nextElementSibling === ref;
  }

  function attachTargetedObserver(host) {
    if (destroyed || typeof MutationObserver !== 'function') return;
    const target = host || document.getElementById('root') || document.body;
    if (!target || observedHost === target) return;
    if (mutObs) {
      try { mutObs.disconnect(); } catch {}
    }
    observedHost = target;
    // Observe ONLY direct childList on toolbar when mounted inline, or subtree childList (NO attributes!) when awaiting toolbar
    mutObs = new MutationObserver(() => {
      if (destroyed || !btn) return;
      if (host && btn.isConnected && btn.parentElement === host && isBtnHealthyInToolbar(host)) {
        return;
      }
      scheduleReposition();
    });
    mutObs.observe(target, host ? { childList: true } : { childList: true, subtree: true });
  }

  function anchorButton() {
    if (destroyed || !btn) return;
    const host = findTitlebarHost();
    if (host) {
      if (btn.getAttribute('data-inline') !== '1') {
        btn.setAttribute('data-inline', '1');
        btn.style.right = '';
      }
      if (!isBtnHealthyInToolbar(host)) {
        const ref =
          host.querySelector('#ag-prism-theme-toggle') ||
          host.querySelector('[data-testid="ag-prism-dock-trigger"]') ||
          host.querySelector('[data-testid="toggle-aux-sidebar"]') ||
          host.querySelector('[data-testid="toggle-overview-panel"]') ||
          null;
        if (ref && ref.parentElement === host) host.insertBefore(btn, ref);
        else host.appendChild(btn);
      }
      attachTargetedObserver(host);
      return;
    }

    // Fallback: fixed positioning only when native titlebar toolbar is absent
    btn.removeAttribute('data-inline');
    const body = document.body || document.documentElement;
    if (btn.parentElement !== body && body) {
      body.appendChild(btn);
    }
    const rightPx = computeRightOffset();
    btn.style.right = `${rightPx}px`;
    attachTargetedObserver(null);
  }

  function repositionNow() {
    rafId = 0;
    if (destroyed || !btn) return;
    anchorButton();
  }

  function scheduleReposition() {
    if (destroyed || throttleTimer || rafId) return;
    throttleTimer = setTimeout(() => {
      throttleTimer = 0;
      if (!destroyed && !rafId) {
        rafId = requestAnimationFrame(repositionNow);
      }
    }, 180);
  }

  function onKeyDown(e) {
    if (destroyed || e.repeat) return;
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
    const code = e.code || '';
    const key = (e.key || '').toLowerCase();
    if (code === 'KeyW' || key === 'w') {
      e.preventDefault();
      e.stopPropagation();
      onTogglePanel?.();
    } else if (code === 'KeyP' || key === 'p') {
      e.preventDefault();
      e.stopPropagation();
      onTogglePeek?.();
    }
  }

  function onResize() {
    scheduleReposition();
  }

  function onPanelStateEvent(e) {
    if (destroyed || !btn) return;
    const isOpen = Boolean(e?.detail?.open);
    btn.setAttribute('data-open', isOpen ? '1' : '0');
    btn.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
  }

  function update(overrideState) {
    if (destroyed || !btn) return;
    const st = overrideState || getState?.() || {};
    const settings = st.settings || {};
    const enabled = settings.enabled !== false;
    const paused = Boolean(st.paused);
    const peek = Boolean(st.peekMode ?? st.peek);
    const open = Boolean(st.panelOpen);
    const title = st.currentItem?.title || '';

    btn.setAttribute('data-enabled', enabled ? '1' : '0');
    btn.setAttribute('data-paused', paused ? '1' : '0');
    btn.setAttribute('data-peek', peek ? '1' : '0');
    btn.setAttribute('data-open', open ? '1' : '0');
    btn.setAttribute('aria-pressed', open ? 'true' : 'false');

    const statusText = !enabled
      ? '壁纸已关闭'
      : peek
        ? '透视壁纸中'
        : paused
          ? '壁纸已暂停'
          : title
            ? `当前：${title}`
            : '动态壁纸运行中';
    btn.title = `Aether · ${statusText}\n左键 / Alt+Shift+W：控制面板\n右键 / Alt+Shift+P：透视壁纸`;
  }

  function mount() {
    if (destroyed) return;
    ensurePanelStyles();

    const existing = document.getElementById(DOM_IDS.TRIGGER);
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    dot = el('span', { class: 'ag-we-trig-dot', 'aria-hidden': 'true' });
    btn = el('button', {
      id: DOM_IDS.TRIGGER,
      type: 'button',
      'data-testid': 'ag-we-trigger',
      'aria-label': 'Aether 动态壁纸控制面板',
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        onTogglePanel?.();
      },
      onContextmenu: (e) => {
        e.preventDefault();
        e.stopPropagation();
        onTogglePeek?.();
      },
    }, [icon('wallpaper', 15), dot]);
    markProtected(btn);

    (document.body || document.documentElement).appendChild(btn);
    update();
    repositionNow();

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('ag-we:panel-state', onPanelStateEvent);

    if (typeof ResizeObserver === 'function' && document.documentElement) {
      resizeObs = new ResizeObserver(() => {
        if (btn && btn.getAttribute('data-inline') === '1' && btn.isConnected) return;
        scheduleReposition();
      });
      resizeObs.observe(document.documentElement);
    }
  }

  function destroy() {
    destroyed = true;
    if (throttleTimer) {
      clearTimeout(throttleTimer);
      throttleTimer = 0;
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('ag-we:panel-state', onPanelStateEvent);
    if (resizeObs) {
      try { resizeObs.disconnect(); } catch {}
      resizeObs = null;
    }
    if (mutObs) {
      try { mutObs.disconnect(); } catch {}
      mutObs = null;
    }
    observedHost = null;
    if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
    btn = null;
    dot = null;
  }

  return { mount, update, destroy };
}
