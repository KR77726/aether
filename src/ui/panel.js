/**
 * iOS Liquid Glass Floating Slide-Over Control Panel Shell.
 *
 * Pure vanilla DOM + CSS (zero React dependency, zero flicker, dark/light theme auto-sync).
 * Protected from antigravity2-cn via `ag-i18n-skip-editor-instance` and `data-ag-we-ui="1"`.
 * Floats at `z-index: 9980` (safely below Prism overlay `9990` and Context Meter `2147483000`).
 */

import { DOM_IDS } from '../shared/contracts.js';
import { ensurePanelStyles, removePanelStyles } from './panel-styles.js';
import { el, icon, markProtected } from './utils.js';
import { createLibraryTab } from './tabs/library-tab.js';
import { createGlassTab } from './tabs/glass-tab.js';
import { createPlaybackTab } from './tabs/playback-tab.js';
import { createAudioPropsTab } from './tabs/audio-props-tab.js';
import { createSystemTab } from './tabs/system-tab.js';

const TAB_DEFS = [
  { id: 'library', label: '壁纸库', iconName: 'wallpaper' },
  { id: 'glass', label: '液态玻璃', iconName: 'layers' },
  { id: 'playback', label: '播放性能', iconName: 'zap' },
  { id: 'audio', label: '音频属性', iconName: 'music' },
  { id: 'system', label: '系统诊断', iconName: 'cpu' },
];

export function createControlPanel(ctx = {}) {
  let openState = false;
  let activeTab = 'library';
  let destroyed = false;
  let hydrated = false;
  let toastTimer = null;
  let lastState = ctx.getState?.() || {};

  // Remove any stale panel host from a prior injection
  const stale = document.getElementById(DOM_IDS.PANEL_HOST);
  if (stale && stale.parentNode) stale.parentNode.removeChild(stale);

  // Mount lightweight empty host immediately (zero GPU backdrop-filter & zero 130-card DOM at boot!)
  const hostEl = el('div', {
    id: DOM_IDS.PANEL_HOST,
    'data-open': '0',
  });
  markProtected(hostEl);
  (document.body || document.documentElement).appendChild(hostEl);

  let toastEl = null;
  let subtitleEl = null;
  let headerPeekBtn = null;
  let masterInput = null;
  const tabBtns = new Map();
  const tabInstances = new Map();

  function notify(message, tone = 'info') {
    if (destroyed || !message || !toastEl) return;
    toastEl.textContent = String(message);
    toastEl.setAttribute('data-tone', tone);
    toastEl.setAttribute('data-show', '1');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (toastEl) toastEl.setAttribute('data-show', '0');
    }, 2600);
  }

  function ensureHydrated() {
    if (hydrated || destroyed) return;
    hydrated = true;
    ensurePanelStyles();

    toastEl = el('div', { class: 'ag-we-toast', role: 'status', 'aria-live': 'polite' });

    /* ---------- Header Controls ---------- */
    subtitleEl = el('div', { class: 'ag-we-brand-sub', text: '正在连接 Aether 引擎...' });
    headerPeekBtn = el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-icon',
      title: '透视壁纸 (Alt+Shift+P)',
      onClick: () => ctx.togglePeek?.(),
    }, [icon('eye', 14)]);

    masterInput = el('input', {
      type: 'checkbox',
      class: 'ag-we-switch-input',
      checked: true,
      'aria-label': '启用或关闭动态壁纸',
      onChange: () => ctx.updateSettings?.({ enabled: masterInput.checked }),
    });
    const headerSwitch = el('label', { class: 'ag-we-switch', title: '壁纸总开关' }, [
      masterInput,
      el('span', { class: 'ag-we-switch-track' }, [el('span', { class: 'ag-we-switch-thumb' })]),
    ]);

    const closeBtn = el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-ghost ag-we-btn-icon',
      title: '关闭控制面板 (Esc)',
      'aria-label': '关闭控制面板',
      onClick: () => close(),
    }, [icon('x', 15)]);

    const headerEl = el('header', { class: 'ag-we-header' }, [
      el('div', { class: 'ag-we-brand' }, [
        el('div', { class: 'ag-we-brand-icon' }, [icon('sparkles', 16)]),
        el('div', { class: 'ag-we-brand-meta' }, [
          el('div', { class: 'ag-we-brand-title', text: 'Aether' }),
          subtitleEl,
        ]),
      ]),
      el('div', { class: 'ag-we-header-actions' }, [headerPeekBtn, headerSwitch, closeBtn]),
    ]);

    /* ---------- Segmented 5-Tab Bar ---------- */
    const tabsBar = el('nav', { class: 'ag-we-tabs', role: 'tablist', 'aria-label': '控制面板分区' });
    for (let i = 0; i < TAB_DEFS.length; i += 1) {
      const def = TAB_DEFS[i];
      const btn = el('button', {
        type: 'button',
        class: def.id === activeTab ? 'ag-we-tab-btn is-active' : 'ag-we-tab-btn',
        role: 'tab',
        'aria-selected': String(def.id === activeTab),
        dataset: { tab: def.id },
        onClick: () => setActiveTab(def.id),
      }, [icon(def.iconName, 14), el('span', { text: def.label })]);
      tabBtns.set(def.id, btn);
      tabsBar.appendChild(btn);
    }
    const tabsWrap = el('div', { class: 'ag-we-tabs-wrap' }, [tabsBar]);

    /* ---------- Modular Tab Instances (built lazily on first panel open) ---------- */
    const createdTabs = [
      ['library', createLibraryTab(ctx, { notify })],
      ['glass', createGlassTab(ctx, { notify })],
      ['playback', createPlaybackTab(ctx, { notify })],
      ['audio', createAudioPropsTab(ctx, { notify })],
      ['system', createSystemTab(ctx, { notify })],
    ];
    const bodyEl = el('div', { class: 'ag-we-body' });
    for (let i = 0; i < createdTabs.length; i += 1) {
      const [id, tab] = createdTabs[i];
      tabInstances.set(id, tab);
      if (id === activeTab) tab.el.classList.add('is-active');
      bodyEl.appendChild(tab.el);
    }
    bodyEl.appendChild(toastEl);

    const drawerEl = el('aside', {
      id: 'ag-we-panel',
      class: 'ag-we-drawer',
      role: 'region',
      'aria-label': 'Aether 动态壁纸控制面板',
    }, [headerEl, tabsWrap, bodyEl]);

    hostEl.appendChild(drawerEl);
  }

  function notifyHostHooks() {
    ctx.onTabChange?.(openState ? activeTab : null);
    ctx.onPanelStateChange?.({ open: openState, activeTab });
    try {
      window.dispatchEvent(new CustomEvent('ag-we:panel-state', {
        detail: { open: openState, activeTab },
      }));
    } catch {
      // ignore environments without CustomEvent
    }
  }

  function setActiveTab(tabId) {
    if (!hydrated || !tabInstances.has(tabId)) return;
    activeTab = tabId;
    for (const [id, btn] of tabBtns.entries()) {
      const active = id === activeTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [id, inst] of tabInstances.entries()) {
      inst.el.classList.toggle('is-active', id === activeTab);
    }
    const inst = tabInstances.get(activeTab);
    inst?.sync?.(lastState);
    if (openState) inst?.onActivate?.();
    notifyHostHooks();
  }

  function onKeyDown(e) {
    if (destroyed || !openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
  window.addEventListener('keydown', onKeyDown, true);

  function open(tabId) {
    if (destroyed) return;
    ensureHydrated();
    if (tabId && tabInstances.has(tabId)) activeTab = tabId;
    openState = true;
    hostEl.setAttribute('data-open', '1');
    setActiveTab(activeTab);
    sync(ctx.getState?.() || lastState);
  }

  function close() {
    if (destroyed || !openState) return;
    openState = false;
    hostEl.setAttribute('data-open', '0');
    notifyHostHooks();
  }

  function toggle() {
    if (openState) close();
    else open();
  }

  function isOpen() {
    return openState;
  }

  function getActiveTab() {
    return activeTab;
  }

  function sync(state) {
    if (destroyed) return;
    lastState = state || ctx.getState?.() || {};
    // Skip all DOM updates while panel is closed or unhydrated (zero background CPU/GPU cost!)
    if (!hydrated || !openState) return;

    const s = lastState.settings || {};
    const enabled = s.enabled !== false;
    const peek = Boolean(lastState.peekMode ?? lastState.peek);
    const curTitle = lastState.currentItem?.title || '';

    masterInput.checked = enabled;
    headerPeekBtn.classList.toggle('is-active', peek);

    if (!enabled) {
      subtitleEl.textContent = '已关闭 · 恢复原生界面';
    } else if (peek) {
      subtitleEl.textContent = '透视壁纸模式中 (Alt+Shift+P 退出)';
    } else if (curTitle) {
      subtitleEl.textContent = lastState.paused ? `已暂停 · ${curTitle}` : curTitle;
    } else {
      const count = Array.isArray(lastState.inventory?.items) ? lastState.inventory.items.length : 0;
      subtitleEl.textContent = count > 0 ? `已就绪 · 共 ${count} 个可用壁纸` : '暂未选择壁纸';
    }

    const activeInst = tabInstances.get(activeTab);
    activeInst?.sync?.(lastState);
    for (const [id, inst] of tabInstances.entries()) {
      if (id !== activeTab && id !== 'audio') {
        inst.sync?.(lastState);
      }
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    window.removeEventListener('keydown', onKeyDown, true);
    for (const inst of tabInstances.values()) {
      try { inst.destroy?.(); } catch {}
    }
    tabInstances.clear();
    tabBtns.clear();
    if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    removePanelStyles();
  }

  return {
    open,
    close,
    toggle,
    isOpen,
    getActiveTab,
    sync,
    destroy,
  };
}
