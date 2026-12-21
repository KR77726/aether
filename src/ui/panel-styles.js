/**
 * iOS 26 / visionOS Liquid Glass Stylesheet for the Floating Control Panel
 * and Collision-Aware Titlebar Trigger Button.
 *
 * Strictly scoped to `#ag-we-trigger` and `#ag-we-panel-host` (`.ag-we-*`).
 * Auto-syncs with `html[data-ag-we-theme="dark" | "light"]`.
 */

import { STYLE_IDS, DOM_IDS, HTML_ATTRS } from '../shared/contracts.js';
import { markProtected } from './utils.js';

function buildPanelCss() {
  const T = `#${DOM_IDS.TRIGGER}`;
  const H = `#${DOM_IDS.PANEL_HOST}`;
  const L = `html[${HTML_ATTRS.THEME}="light"]`;

  return `
/* ==========================================================================
   Antigravity Wallpaper Engine — iOS Liquid Glass Trigger & Floating Drawer
   ========================================================================== */

${T}, ${H} {
  --ag-we-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ag-we-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --ag-we-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", "PingFang SC", "Microsoft YaHei UI", sans-serif;
  --ag-we-mono: "Cascadia Code", "JetBrains Mono", Consolas, ui-monospace, monospace;
  --ag-we-p-accent: var(--ag-we-accent, #5ac8fa);
  --ag-we-p-accent-rgb: var(--ag-we-accent-rgb, 90, 200, 250);
  --ag-we-p-bg: rgba(17, 21, 32, 0.78);
  --ag-we-p-bg-elev: rgba(255, 255, 255, 0.055);
  --ag-we-p-bg-elev-hover: rgba(255, 255, 255, 0.095);
  --ag-we-p-bg-input: rgba(8, 11, 18, 0.46);
  --ag-we-p-surface-solid: #161b28;
  --ag-we-p-border: rgba(255, 255, 255, 0.12);
  --ag-we-p-border-strong: rgba(255, 255, 255, 0.22);
  --ag-we-p-spec: rgba(255, 255, 255, 0.22);
  --ag-we-p-fg: rgba(244, 247, 252, 0.96);
  --ag-we-p-fg-muted: rgba(203, 213, 225, 0.68);
  --ag-we-p-fg-dim: rgba(148, 163, 184, 0.56);
  --ag-we-p-shadow: 0 26px 64px -14px rgba(0, 0, 0, 0.66), 0 6px 20px -4px rgba(0, 0, 0, 0.36);
  --ag-we-p-danger: #ff5c6c;
  --ag-we-p-danger-rgb: 255, 92, 108;
  --ag-we-p-ok: #34d399;
  --ag-we-p-warn: #fbbf24;
  font-family: var(--ag-we-font);
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}

${L} ${T}, ${L} ${H} {
  --ag-we-p-accent: var(--ag-we-accent, #007aff);
  --ag-we-p-accent-rgb: var(--ag-we-accent-rgb, 0, 122, 255);
  --ag-we-p-bg: rgba(246, 249, 255, 0.80);
  --ag-we-p-bg-elev: rgba(15, 23, 42, 0.045);
  --ag-we-p-bg-elev-hover: rgba(15, 23, 42, 0.085);
  --ag-we-p-bg-input: rgba(255, 255, 255, 0.72);
  --ag-we-p-surface-solid: #f4f7fc;
  --ag-we-p-border: rgba(15, 23, 42, 0.10);
  --ag-we-p-border-strong: rgba(15, 23, 42, 0.19);
  --ag-we-p-spec: rgba(255, 255, 255, 0.86);
  --ag-we-p-fg: rgba(15, 23, 42, 0.94);
  --ag-we-p-fg-muted: rgba(51, 65, 85, 0.72);
  --ag-we-p-fg-dim: rgba(100, 116, 139, 0.68);
  --ag-we-p-shadow: 0 24px 58px -16px rgba(15, 23, 42, 0.22), 0 4px 16px -4px rgba(15, 23, 42, 0.10);
  --ag-we-p-danger: #e11d48;
  --ag-we-p-danger-rgb: 225, 29, 72;
  --ag-we-p-ok: #059669;
  --ag-we-p-warn: #d97706;
}

${H} *, ${H} *::before, ${H} *::after {
  box-sizing: border-box;
}

/* ---------- Titlebar Trigger Button (#ag-we-trigger) ---------- */
/* Native inline mode inside [data-testid="pane-titlebar-toolbar"] (zero overlap with host/Prism controls) */
${T}[data-inline="1"] {
  position: relative;
  top: auto;
  right: auto;
  z-index: auto;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  box-shadow: none;
  color: var(--ag-we-p-fg-muted);
  cursor: pointer;
  outline: none;
  user-select: none;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition: transform 150ms var(--ag-we-ease-out), background-color 160ms ease, border-color 160ms ease, color 160ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${T}[data-inline="1"]:hover {
    color: var(--ag-we-p-fg);
    background: var(--ag-we-p-bg-elev-hover);
    border-color: var(--ag-we-p-border);
    box-shadow: none;
  }
}

${T}[data-inline="1"][data-open="1"],
${T}[data-inline="1"][data-peek="1"] {
  color: var(--ag-we-p-accent);
  background: rgba(var(--ag-we-p-accent-rgb), 0.14);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.36);
  box-shadow: none;
}

/* Fallback fixed mode (only when [data-testid="pane-titlebar-toolbar"] is absent) */
${T}:not([data-inline="1"]) {
  position: fixed;
  top: 11px;
  right: 156px;
  z-index: 9500;
  width: 28px;
  height: 28px;
  padding: 0;
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg);
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec), 0 4px 12px -4px rgba(0, 0, 0, 0.32);
  color: var(--ag-we-p-fg-muted);
  cursor: pointer;
  outline: none;
  user-select: none;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition: transform 150ms var(--ag-we-ease-out), background-color 160ms ease, border-color 160ms ease, color 160ms ease, box-shadow 180ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${T}:not([data-inline="1"]):hover {
    color: var(--ag-we-p-fg);
    border-color: var(--ag-we-p-border-strong);
    box-shadow: inset 0 1px 0 var(--ag-we-p-spec), 0 0 0 1px rgba(var(--ag-we-p-accent-rgb), 0.25), 0 6px 16px -4px rgba(0, 0, 0, 0.38);
  }
}

${T}:active {
  transform: scale(0.94);
}

${T}:focus-visible {
  outline: 2px solid var(--ag-we-p-accent);
  outline-offset: 2px;
}

${T}:not([data-inline="1"])[data-open="1"],
${T}:not([data-inline="1"])[data-peek="1"] {
  color: var(--ag-we-p-accent);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.48);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec), 0 0 14px -3px rgba(var(--ag-we-p-accent-rgb), 0.48);
}

${T} .ag-we-trig-dot {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--ag-we-p-ok);
  box-shadow: 0 0 6px var(--ag-we-p-ok);
  pointer-events: none;
  transition: background-color 180ms ease, opacity 180ms ease;
}

${T}[data-enabled="0"] .ag-we-trig-dot {
  opacity: 0.35;
  background: var(--ag-we-p-fg-dim);
  box-shadow: none;
}

${T}[data-paused="1"] .ag-we-trig-dot {
  background: var(--ag-we-p-warn);
  box-shadow: 0 0 6px var(--ag-we-p-warn);
}

${T}[data-peek="1"] .ag-we-trig-dot {
  background: var(--ag-we-p-accent);
  box-shadow: 0 0 8px var(--ag-we-p-accent);
}

/* ---------- Floating Drawer Host & Shell ---------- */
${H} {
  position: fixed;
  inset: 0;
  z-index: 9980;
  pointer-events: none;
  color: var(--ag-we-p-fg);
  font-size: 12.5px;
  line-height: 1.45;
}

${H}[data-open="0"] {
  display: none;
}

${H} .ag-we-drawer {
  position: fixed;
  top: 12px;
  right: 12px;
  bottom: 12px;
  width: 440px;
  max-width: min(92vw, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  border-radius: 20px;
  overflow: hidden;
  pointer-events: none;
  background: var(--ag-we-p-bg);
  background-image: linear-gradient(168deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0) 36%);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border: 1px solid var(--ag-we-p-border);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec), inset 0 -1px 0 rgba(255, 255, 255, 0.04), var(--ag-we-p-shadow);
  opacity: 0;
  visibility: hidden;
  transform: translate3d(28px, 0, 0) scale(0.97);
  transform-origin: top right;
  transition: transform 190ms var(--ag-we-ease-out), opacity 170ms var(--ag-we-ease-out), visibility 0s linear 190ms;
}

${H}[data-open="1"] .ag-we-drawer {
  pointer-events: auto;
  opacity: 1;
  visibility: visible;
  backdrop-filter: blur(24px) saturate(165%);
  -webkit-backdrop-filter: blur(24px) saturate(165%);
  transform: translate3d(0, 0, 0) scale(1);
  transition: transform 240ms var(--ag-we-ease-drawer), opacity 190ms var(--ag-we-ease-out), visibility 0s linear 0s;
}

/* ---------- Header ---------- */
${H} .ag-we-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--ag-we-p-border);
  flex-shrink: 0;
}

${H} .ag-we-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

${H} .ag-we-brand-icon {
  width: 30px;
  height: 30px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--ag-we-p-accent);
  background: rgba(var(--ag-we-p-accent-rgb), 0.14);
  border: 1px solid rgba(var(--ag-we-p-accent-rgb), 0.28);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
}

${H} .ag-we-brand-meta {
  min-width: 0;
  flex: 1;
}

${H} .ag-we-brand-title {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ag-we-p-fg);
  display: flex;
  align-items: center;
  gap: 6px;
}

${H} .ag-we-brand-sub {
  font-size: 11px;
  color: var(--ag-we-p-fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 1px;
}

${H} .ag-we-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* ---------- Segmented Tab Bar ---------- */
${H} .ag-we-tabs-wrap {
  padding: 10px 14px 8px;
  flex-shrink: 0;
}

${H} .ag-we-tabs {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 12px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
}

${H} .ag-we-tab-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-we-p-fg-muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 6px 4px;
  border-radius: 9px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
  white-space: nowrap;
  transition: transform 140ms var(--ag-we-ease-out), background-color 160ms ease, color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-tab-btn:hover:not(.is-active) {
    color: var(--ag-we-p-fg);
    background: var(--ag-we-p-bg-elev);
  }
}

${H} .ag-we-tab-btn:active {
  transform: scale(0.96);
}

${H} .ag-we-tab-btn.is-active {
  color: var(--ag-we-p-fg);
  background: rgba(var(--ag-we-p-accent-rgb), 0.18);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.34);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec), 0 2px 8px -2px rgba(0, 0, 0, 0.25);
}

${H} .ag-we-tab-btn.is-active svg {
  color: var(--ag-we-p-accent);
}

/* ---------- Panel Body & Panes ---------- */
${H} .ag-we-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

${H} .ag-we-pane {
  display: none;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
}

${H} .ag-we-pane.is-active {
  display: flex;
}

${H} .ag-we-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overscroll-behavior: contain;
}

${H} .ag-we-scroll::-webkit-scrollbar,
${H} .ag-we-log-box::-webkit-scrollbar {
  width: 5px;
  height: 5px;
}

${H} .ag-we-scroll::-webkit-scrollbar-track,
${H} .ag-we-log-box::-webkit-scrollbar-track {
  background: transparent;
}

${H} .ag-we-scroll::-webkit-scrollbar-thumb,
${H} .ag-we-log-box::-webkit-scrollbar-thumb {
  background: var(--ag-we-p-border-strong);
  border-radius: 999px;
}

/* ---------- Glass Section Card ---------- */
${H} .ag-we-card {
  border-radius: 14px;
  background: var(--ag-we-p-bg-elev);
  border: 1px solid var(--ag-we-p-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  overflow: hidden;
  flex-shrink: 0;
}

${H} .ag-we-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 8px;
  border-bottom: 1px solid var(--ag-we-p-border);
}

${H} .ag-we-card-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-we-p-fg);
  letter-spacing: 0.01em;
}

${H} .ag-we-card-body {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* ---------- Rows, Typography & Badges ---------- */
${H} .ag-we-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

${H} .ag-we-row.is-disabled {
  opacity: 0.48;
  pointer-events: none;
}

${H} .ag-we-row-text {
  min-width: 0;
  flex: 1;
}

${H} .ag-we-row-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ag-we-p-fg);
}

${H} .ag-we-row-hint {
  font-size: 11px;
  color: var(--ag-we-p-fg-muted);
  margin-top: 2px;
  line-height: 1.38;
}

${H} .ag-we-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

${H} .ag-we-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  background: var(--ag-we-p-bg-elev);
  border: 1px solid var(--ag-we-p-border);
  color: var(--ag-we-p-fg-muted);
  white-space: nowrap;
}

${H} .ag-we-badge.is-ok {
  color: var(--ag-we-p-ok);
  border-color: rgba(52, 211, 153, 0.34);
  background: rgba(52, 211, 153, 0.10);
}

${H} .ag-we-badge.is-warn {
  color: var(--ag-we-p-warn);
  border-color: rgba(251, 191, 36, 0.36);
  background: rgba(251, 191, 36, 0.12);
}

${H} .ag-we-badge.is-accent {
  color: var(--ag-we-p-accent);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.36);
  background: rgba(var(--ag-we-p-accent-rgb), 0.12);
}

${H} .ag-we-badge.is-danger {
  color: var(--ag-we-p-danger);
  border-color: rgba(var(--ag-we-p-danger-rgb), 0.36);
  background: rgba(var(--ag-we-p-danger-rgb), 0.12);
}

/* ---------- Buttons ---------- */
${H} .ag-we-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 11px;
  border-radius: 9px;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-elev);
  color: var(--ag-we-p-fg);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: transform 140ms var(--ag-we-ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-btn:hover:not(:disabled) {
    background: var(--ag-we-p-bg-elev-hover);
    border-color: var(--ag-we-p-border-strong);
  }
}

${H} .ag-we-btn:active:not(:disabled) {
  transform: scale(0.97);
}

${H} .ag-we-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

${H} .ag-we-btn-primary {
  background: rgba(var(--ag-we-p-accent-rgb), 0.22);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.48);
  color: var(--ag-we-p-fg);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec);
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-btn-primary:hover:not(:disabled) {
    background: rgba(var(--ag-we-p-accent-rgb), 0.32);
    border-color: rgba(var(--ag-we-p-accent-rgb), 0.68);
  }
}

${H} .ag-we-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ag-we-p-fg-muted);
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-btn-ghost:hover:not(:disabled) {
    background: var(--ag-we-p-bg-elev);
    color: var(--ag-we-p-fg);
  }
}

${H} .ag-we-btn-icon {
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 8px;
}

${H} .ag-we-btn-icon.is-active {
  color: var(--ag-we-p-accent);
  background: rgba(var(--ag-we-p-accent-rgb), 0.16);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.42);
}

${H} .ag-we-btn-xs {
  padding: 3px 8px;
  font-size: 11px;
  border-radius: 7px;
}

${H} .ag-we-btn-danger-soft {
  color: var(--ag-we-p-danger);
  border-color: rgba(var(--ag-we-p-danger-rgb), 0.28);
  background: rgba(var(--ag-we-p-danger-rgb), 0.08);
}

${H} .ag-we-btn-danger-soft.is-armed {
  color: #ffffff;
  background: var(--ag-we-p-danger);
  border-color: var(--ag-we-p-danger);
  box-shadow: 0 0 14px -2px rgba(var(--ag-we-p-danger-rgb), 0.55);
}

/* ---------- iOS Toggle Switch ---------- */
${H} .ag-we-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 38px;
  height: 22px;
  flex-shrink: 0;
  cursor: pointer;
}

${H} .ag-we-switch-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
  pointer-events: none;
}

${H} .ag-we-switch-track {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
  position: relative;
  transition: background-color 180ms var(--ag-we-ease-out), border-color 180ms ease;
}

${H} .ag-we-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.32);
  transition: transform 180ms var(--ag-we-ease-out), width 140ms var(--ag-we-ease-out);
}

${H} .ag-we-switch:active .ag-we-switch-thumb {
  width: 19px;
}

${H} .ag-we-switch-input:checked + .ag-we-switch-track {
  background: var(--ag-we-p-accent);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.85);
}

${H} .ag-we-switch-input:checked + .ag-we-switch-track .ag-we-switch-thumb {
  transform: translateX(16px);
}

${H} .ag-we-switch:active .ag-we-switch-input:checked + .ag-we-switch-track .ag-we-switch-thumb {
  transform: translateX(13px);
}

${H} .ag-we-switch-input:focus-visible + .ag-we-switch-track {
  outline: 2px solid var(--ag-we-p-accent);
  outline-offset: 2px;
}

/* ---------- Range Slider ---------- */
${H} .ag-we-slider-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

${H} .ag-we-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

${H} .ag-we-slider-val {
  font-family: var(--ag-we-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-we-p-fg);
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
  flex-shrink: 0;
}

${H} .ag-we-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 5px;
  border-radius: 999px;
  outline: none;
  cursor: pointer;
  background: linear-gradient(
    to right,
    var(--ag-we-p-accent) 0%,
    var(--ag-we-p-accent) var(--ag-we-pct, 50%),
    var(--ag-we-p-border-strong) var(--ag-we-pct, 50%),
    var(--ag-we-p-border-strong) 100%
  );
}

${H} .ag-we-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 999px;
  background: #ffffff;
  border: 1.5px solid rgba(var(--ag-we-p-accent-rgb), 0.72);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.36);
  transition: transform 130ms var(--ag-we-ease-out), box-shadow 150ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-range::-webkit-slider-thumb:hover {
    transform: scale(1.12);
    box-shadow: 0 0 0 4px rgba(var(--ag-we-p-accent-rgb), 0.22), 0 2px 8px rgba(0, 0, 0, 0.4);
  }
}

${H} .ag-we-range:active::-webkit-slider-thumb {
  transform: scale(1.04);
}

/* ---------- Segmented Pill Control ---------- */
${H} .ag-we-segmented {
  display: flex;
  align-items: stretch;
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
  width: 100%;
}

${H} .ag-we-seg-btn {
  appearance: none;
  flex: 1;
  min-width: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-we-p-fg-muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 5px 6px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: transform 140ms var(--ag-we-ease-out), background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}

${H} .ag-we-segmented.is-compact .ag-we-seg-btn {
  padding: 4px 5px;
  font-size: 11px;
}

${H} .ag-we-seg-btn:active {
  transform: scale(0.97);
}

${H} .ag-we-seg-btn.is-active {
  color: var(--ag-we-p-fg);
  background: rgba(var(--ag-we-p-accent-rgb), 0.22);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.44);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec);
}

/* ---------- Inputs, Selects, Color Pickers ---------- */
${H} .ag-we-input,
${H} .ag-we-select {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-input);
  color: var(--ag-we-p-fg);
  font-family: inherit;
  font-size: 12px;
  outline: none;
  transition: border-color 150ms ease, box-shadow 150ms ease;
}

${H} .ag-we-input::placeholder {
  color: var(--ag-we-p-fg-dim);
}

${H} .ag-we-input:focus,
${H} .ag-we-select:focus {
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.65);
  box-shadow: 0 0 0 3px rgba(var(--ag-we-p-accent-rgb), 0.16);
}

${H} .ag-we-select option {
  background: var(--ag-we-p-surface-solid);
  color: var(--ag-we-p-fg);
}

${H} .ag-we-color-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

${H} .ag-we-color-hex {
  font-family: var(--ag-we-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-we-p-fg-muted);
}

${H} .ag-we-color-swatch {
  position: relative;
  width: 26px;
  height: 22px;
  border-radius: 7px;
  border: 1px solid var(--ag-we-p-border-strong);
  background: var(--ag-we-swatch, transparent);
  cursor: pointer;
  overflow: hidden;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25);
}

${H} .ag-we-color-swatch.is-empty {
  background-image: linear-gradient(135deg, var(--ag-we-p-border) 25%, transparent 25%, transparent 50%, var(--ag-we-p-border) 50%, var(--ag-we-p-border) 75%, transparent 75%);
  background-size: 8px 8px;
}

${H} .ag-we-color-input {
  position: absolute;
  inset: -4px;
  width: calc(100% + 8px);
  height: calc(100% + 8px);
  opacity: 0;
  cursor: pointer;
}

/* ---------- Library Tab: Search, Chips, Grid, Upload, Transport ---------- */
${H} .ag-we-lib-top {
  padding: 6px 14px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--ag-we-p-border);
  flex-shrink: 0;
}

${H} .ag-we-search-box {
  position: relative;
  display: flex;
  align-items: center;
}

${H} .ag-we-search-ico {
  position: absolute;
  left: 10px;
  color: var(--ag-we-p-fg-dim);
  pointer-events: none;
  display: inline-flex;
}

${H} .ag-we-search-input {
  padding-left: 30px;
  padding-right: 30px;
}

${H} .ag-we-search-clear {
  position: absolute;
  right: 6px;
  width: 20px;
  height: 20px;
  border: 0;
  background: transparent;
  color: var(--ag-we-p-fg-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  cursor: pointer;
}

${H} .ag-we-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}

${H} .ag-we-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3.5px 9px;
  border-radius: 999px;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-elev);
  color: var(--ag-we-p-fg-muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: transform 140ms var(--ag-we-ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}

${H} .ag-we-chip:active {
  transform: scale(0.96);
}

${H} .ag-we-chip.is-active {
  color: var(--ag-we-p-fg);
  background: rgba(var(--ag-we-p-accent-rgb), 0.20);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.48);
}

${H} .ag-we-chip.is-fav.is-active {
  color: #fb7185;
  background: rgba(251, 113, 133, 0.16);
  border-color: rgba(251, 113, 133, 0.44);
}

${H} .ag-we-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}

${H} .ag-we-wp-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-elev);
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: auto 156px;
  transition: transform 160ms var(--ag-we-ease-out), border-color 160ms ease, box-shadow 180ms ease;
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-wp-card:hover {
    border-color: var(--ag-we-p-border-strong);
    transform: translateY(-1px);
    box-shadow: 0 10px 22px -10px rgba(0, 0, 0, 0.48);
  }
}

${H} .ag-we-wp-card:active {
  transform: scale(0.98);
}

${H} .ag-we-wp-card.is-selected {
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.85);
  box-shadow: 0 0 0 1.5px rgba(var(--ag-we-p-accent-rgb), 0.55), 0 8px 22px -8px rgba(var(--ag-we-p-accent-rgb), 0.42);
}

${H} .ag-we-wp-thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  background: linear-gradient(135deg, rgba(var(--ag-we-p-accent-rgb), 0.16), rgba(15, 23, 42, 0.45));
}

${H} .ag-we-wp-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 240ms var(--ag-we-ease-out);
}

@media (hover: hover) and (pointer: fine) {
  ${H} .ag-we-wp-card:hover .ag-we-wp-thumb {
    transform: scale(1.04);
  }
}

${H} .ag-we-wp-badge-row {
  position: absolute;
  top: 6px;
  left: 6px;
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: none;
}

${H} .ag-we-wp-type {
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 600;
  color: #f8fafc;
  background: rgba(10, 14, 24, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
}

${H} .ag-we-wp-type[data-type="scene"] { border-color: rgba(167, 139, 250, 0.55); }
${H} .ag-we-wp-type[data-type="video"] { border-color: rgba(56, 189, 248, 0.55); }
${H} .ag-we-wp-type[data-type="web"] { border-color: rgba(52, 211, 153, 0.55); }
${H} .ag-we-wp-type[data-type="upload"] { border-color: rgba(251, 191, 36, 0.55); }

${H} .ag-we-wp-active-pill {
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 9.5px;
  font-weight: 600;
  color: #ffffff;
  background: rgba(var(--ag-we-p-accent-rgb), 0.88);
}

${H} .ag-we-wp-actions {
  position: absolute;
  top: 5px;
  right: 5px;
  display: flex;
  align-items: center;
  gap: 4px;
}

${H} .ag-we-wp-icon-btn {
  appearance: none;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(10, 14, 24, 0.76);
  color: rgba(248, 250, 252, 0.88);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  transition: transform 140ms var(--ag-we-ease-out), background-color 150ms ease, color 150ms ease;
}

${H} .ag-we-wp-icon-btn:active {
  transform: scale(0.92);
}

${H} .ag-we-wp-icon-btn.is-fav {
  color: #fb7185;
  border-color: rgba(251, 113, 133, 0.5);
}

${H} .ag-we-wp-icon-btn.is-armed {
  width: auto;
  padding: 0 7px;
  font-size: 10px;
  font-weight: 600;
  color: #ffffff;
  background: var(--ag-we-p-danger);
  border-color: var(--ag-we-p-danger);
}

${H} .ag-we-wp-meta-tag {
  position: absolute;
  left: 6px;
  bottom: 5px;
  padding: 1.5px 6px;
  border-radius: 5px;
  font-family: var(--ag-we-mono);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  color: rgba(248, 250, 252, 0.92);
  background: rgba(10, 13, 22, 0.78);
  pointer-events: none;
}

${H} .ag-we-wp-info {
  padding: 7px 8px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

${H} .ag-we-wp-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ag-we-p-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
}

${H} .ag-we-wp-warn-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--ag-we-p-warn);
  flex-shrink: 0;
}

/* ---------- Upload Dropzone ---------- */
${H} .ag-we-dropzone {
  border: 1.5px dashed var(--ag-we-p-border-strong);
  border-radius: 12px;
  padding: 11px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--ag-we-p-bg-elev);
  cursor: pointer;
  transition: border-color 160ms ease, background-color 160ms ease;
}

${H} .ag-we-dropzone.is-dragover {
  border-color: var(--ag-we-p-accent);
  background: rgba(var(--ag-we-p-accent-rgb), 0.12);
}

${H} .ag-we-progress-bar {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--ag-we-p-border);
  overflow: hidden;
}

${H} .ag-we-progress-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: var(--ag-we-p-accent);
  transition: width 160ms linear;
}

/* ---------- Bottom Quick Transport Bar ---------- */
${H} .ag-we-transport {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 14px 11px;
  border-top: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-elev);
  flex-shrink: 0;
}

${H} .ag-we-transport-group {
  display: flex;
  align-items: center;
  gap: 5px;
}

/* ---------- Presets Pills ---------- */
${H} .ag-we-preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

${H} .ag-we-preset-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-elev);
  color: var(--ag-we-p-fg);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: transform 140ms var(--ag-we-ease-out), background-color 150ms ease, border-color 150ms ease;
}

${H} .ag-we-preset-pill:active {
  transform: scale(0.97);
}

${H} .ag-we-preset-pill.is-active {
  background: rgba(var(--ag-we-p-accent-rgb), 0.22);
  border-color: rgba(var(--ag-we-p-accent-rgb), 0.56);
  box-shadow: inset 0 1px 0 var(--ag-we-p-spec);
}

${H} .ag-we-preset-del {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--ag-we-p-fg-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 3px;
  border-radius: 5px;
  cursor: pointer;
  font-size: 10px;
}

${H} .ag-we-preset-del.is-armed {
  color: #ffffff;
  background: var(--ag-we-p-danger);
}

/* ---------- Audio Spectrum & Now Playing ---------- */
${H} .ag-we-spectrum-wrap {
  position: relative;
  width: 100%;
  height: 82px;
  border-radius: 11px;
  overflow: hidden;
  border: 1px solid var(--ag-we-p-border);
  background: var(--ag-we-p-bg-input);
}

${H} .ag-we-spectrum-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

${H} .ag-we-np-card {
  display: flex;
  align-items: center;
  gap: 11px;
}

${H} .ag-we-np-art {
  width: 56px;
  height: 56px;
  border-radius: 11px;
  flex-shrink: 0;
  overflow: hidden;
  border: 1px solid var(--ag-we-p-border-strong);
  background: linear-gradient(135deg, rgba(var(--ag-we-p-accent-rgb), 0.22), rgba(15, 23, 42, 0.45));
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ag-we-p-accent);
}

${H} .ag-we-np-art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

${H} .ag-we-np-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

${H} .ag-we-np-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ag-we-p-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

${H} .ag-we-np-artist {
  font-size: 11.5px;
  color: var(--ag-we-p-fg-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

${H} .ag-we-np-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 2px;
}

${H} .ag-we-prop-heading {
  font-size: 11px;
  font-weight: 600;
  color: var(--ag-we-p-accent);
  padding-top: 4px;
  border-top: 1px dashed var(--ag-we-p-border);
  white-space: pre-line;
}

/* ---------- System Health Grid & Diag Terminal ---------- */
${H} .ag-we-stat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

${H} .ag-we-stat-tile {
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
  min-width: 0;
}

${H} .ag-we-stat-k {
  font-size: 10.5px;
  color: var(--ag-we-p-fg-muted);
}

${H} .ag-we-stat-v {
  font-family: var(--ag-we-mono);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-we-p-fg);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

${H} .ag-we-log-box {
  max-height: 185px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
  font-family: var(--ag-we-mono);
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--ag-we-p-fg-muted);
  word-break: break-all;
}

${H} .ag-we-log-line {
  display: flex;
  gap: 6px;
  padding: 1px 0;
}

${H} .ag-we-log-line[data-level="error"] { color: var(--ag-we-p-danger); }
${H} .ag-we-log-line[data-level="warn"] { color: var(--ag-we-p-warn); }

/* ---------- Rotation Group Member Picker ---------- */
${H} .ag-we-group-members {
  max-height: 132px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: 9px;
  background: var(--ag-we-p-bg-input);
  border: 1px solid var(--ag-we-p-border);
}

${H} .ag-we-group-member {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--ag-we-p-fg);
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 6px;
}

/* ---------- Empty State & Inline Toast ---------- */
${H} .ag-we-empty {
  padding: 26px 14px;
  text-align: center;
  color: var(--ag-we-p-fg-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

${H} .ag-we-toast {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 14px;
  padding: 9px 12px;
  border-radius: 11px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ag-we-p-fg);
  background: var(--ag-we-p-surface-solid);
  border: 1px solid var(--ag-we-p-border-strong);
  box-shadow: 0 12px 28px -8px rgba(0, 0, 0, 0.55);
  pointer-events: none;
  opacity: 0;
  transform: translate3d(0, 8px, 0) scale(0.98);
  transition: opacity 180ms var(--ag-we-ease-out), transform 180ms var(--ag-we-ease-out);
  z-index: 20;
}

${H} .ag-we-toast[data-show="1"] {
  opacity: 1;
  transform: translate3d(0, 0, 0) scale(1);
}

${H} .ag-we-toast[data-tone="error"] {
  border-color: rgba(var(--ag-we-p-danger-rgb), 0.55);
  color: var(--ag-we-p-danger);
}

${H} .ag-we-inline-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

${H} .ag-we-inline-row .ag-we-input,
${H} .ag-we-inline-row .ag-we-select {
  flex: 1;
  min-width: 0;
}

${H} .ag-we-spin {
  animation: ag-we-spin-anim 800ms linear infinite;
}

@keyframes ag-we-spin-anim {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  ${T}, ${H} .ag-we-drawer, ${H} .ag-we-toast, ${H} .ag-we-wp-card, ${H} .ag-we-btn {
    transition-duration: 0.01ms !important;
  }
}
`;
}

export function ensurePanelStyles() {
  let styleEl = document.getElementById(STYLE_IDS.PANEL);
  const css = buildPanelCss();
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_IDS.PANEL;
    markProtected(styleEl);
    styleEl.textContent = css;
    (document.head || document.documentElement).appendChild(styleEl);
  } else if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
  return styleEl;
}

export function removePanelStyles() {
  const styleEl = document.getElementById(STYLE_IDS.PANEL);
  if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
}
