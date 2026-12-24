/**
 * iOS Liquid Glass Visual Engine & Antigravity v2.42 Coexistence Stylesheet.
 *
 * Strict Coexistence Guarantees:
 * - Uses ONLY our namespace (`data-ag-we-*`, `--ag-we-*`, `#ag-we-*`).
 * - NEVER sets, mutates, or removes `data-ag-prism-wallpaper` or any Prism/Context Viewer state.
 * - Cleanly elevates `#root { position: relative; z-index: 1 }` while `#ag-we-wallpaper-root`
 *   stays at `z-index: 0`, keeping Antigravity modals, Prism overlays (9990), our drawer (9980),
 *   and Context Meter (2147483000) above the wallpaper layer.
 * - Excludes `[data-has-browser-hole="true"]`, `[data-browser-hole="true"]`, and
 *   `[data-has-drawer-browser-hole="true"]` from every transparency rule so native browser views
 *   never glitch.
 */

import { STYLE_IDS, HTML_ATTRS, DOM_IDS } from '../shared/contracts.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../shared/settings-schema.js';
import { clamp, hexToRgbTuple, markProtected } from './utils.js';

const MANAGED_CSS_VARS = Object.freeze([
  '--ag-we-blur',
  '--ag-we-sat',
  '--ag-we-opacity',
  '--ag-we-border-a',
  '--ag-we-spec',
  '--ag-we-scrim',
  '--ag-we-light-scrim',
  '--ag-we-read-floor',
  '--ag-we-read-a',
  '--ag-we-composer-a',
  '--ag-we-card-a',
  '--ag-we-card-ha',
  '--ag-we-msg-a',
  '--ag-we-footer-a',
  '--ag-we-popover-a',
  '--ag-we-modal-a',
  '--ag-we-page-glass-a',
  '--ag-we-page-blur',
  '--ag-we-profile-card-a',
  '--ag-we-sidebar-a',
  '--ag-we-code-a',
  '--ag-we-titlebar-bg',
  '--ag-we-elev-rgb',
  '--ag-we-elev-a',
  '--ag-we-text-primary',
  '--ag-we-text-secondary',
  '--ag-we-text-shadow',
  '--ag-we-link-fg',
  '--ag-we-tint-rgb',
  '--ag-we-tint-dark-rgb',
  '--ag-we-tint-light-rgb',
  '--ag-we-code-rgb',
  '--ag-we-rim-rgb',
  '--ag-we-accent',
  '--ag-we-accent-rgb',
  '--ag-we-wp-opacity',
  '--ag-we-shadow-sm',
  '--ag-we-shadow-md',
  '--ag-we-shadow-lg',
]);

// High specificity prefix cleanly outranks obsidian-prism's non-wallpaper opaque canvas rule
// `html[data-ag-cs-style="1"]:not([data-ag-cs-palette="host"]) .agy-sheet` (0,3,1)
// ONLY when our wallpaper engine is explicitly active.
const ON = `html[${HTML_ATTRS.ACTIVE}="on"][${HTML_ATTRS.ACTIVE}="on"][${HTML_ATTRS.ACTIVE}="on"][${HTML_ATTRS.ACTIVE}="on"]`;
const ON_LIGHT = `${ON}[${HTML_ATTRS.THEME}="light"]`;
const GLASS = `${ON}[${HTML_ATTRS.GLASS}="on"]`;
const SB_GLASS = `${ON}[${HTML_ATTRS.SIDEBAR_MODE}="glass"]`;
const SB_TRANS = `${ON}[${HTML_ATTRS.SIDEBAR_MODE}="transparent"]`;
const PEEK = `${ON}[${HTML_ATTRS.PEEK}="1"]`;
const NO_HOLE = ':not([data-has-browser-hole="true"]):not([data-browser-hole="true"]):not([data-has-drawer-browser-hole="true"])';
const BODY_SAFE = `> body${NO_HOLE}`;

function buildGlassCss() {
  const blurFn = 'blur(var(--ag-we-blur, 18px)) saturate(var(--ag-we-sat, 145%))';
  const rim = 'rgba(var(--ag-we-rim-rgb, 255, 255, 255), var(--ag-we-border-a, 0.16))';
  const spec = 'rgba(255, 255, 255, var(--ag-we-spec, 0.24))';
  const tint = 'var(--ag-we-tint-rgb, 16, 21, 34)';

  return [
    /* Suppress Antigravity static theme wallpapers (e.g. cream-doll-theme) while Wallpaper Engine is active to prevent double-image ghosting */
    `${ON}${BODY_SAFE} :is([data-testid="plugin-theme-chat-wallpaper"], [data-testid="plugin-theme-home-wallpaper"], img[data-testid^="plugin-theme-"][data-testid*="wallpaper"]) { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }`,

    /* Layer stacking: #root (z-index: 1) above #ag-we-wallpaper-root (z-index: 0), portals untouched */
    `${ON} #root { position: relative; z-index: 1; background: transparent !important; }`,
    `${ON}${BODY_SAFE} { background: transparent !important; background-color: transparent !important; background-image: none !important; }`,

    /* Transparent Antigravity v2.42/v2.43+ shell, layout & adaptive auto-healed containers (never inside browser holes) */
    `${ON}${BODY_SAFE} :is(.agy-shell, .agy-inset-shell, .agy-sheet, .agy-home, main, [role="main"], [data-ag-cs-home-sheet="1"], [data-main-content-body], [data-ag-cs-conv-seat="1"], [data-testid="sidebar-split"], [data-testid="conversation-view"], [data-testid="overview-panel-host"], [data-side-panel-strip], [data-ag-we-auto-clear="1"])${NO_HOLE} { background-color: transparent !important; background-image: none !important; }`,
    `${ON}${BODY_SAFE} :is([data-testid="sidebar-split"], [data-testid="aux-pane-split"]) > div:first-child${NO_HOLE} { background-color: transparent !important; background-image: none !important; }`,
    `${ON}${BODY_SAFE} .agy-sheet${NO_HOLE}, ${ON}${BODY_SAFE} .agy-shell${NO_HOLE}, ${ON}${BODY_SAFE} [data-ag-cs-home-sheet="1"]${NO_HOLE}, ${ON}${BODY_SAFE} [data-ag-we-auto-clear="1"]${NO_HOLE} { background: transparent !important; }`,
    `${ON}${BODY_SAFE} .agy-sheet${NO_HOLE} > div.flex-1.min-h-0.flex.flex-col, ${ON}${BODY_SAFE} .agy-sheet${NO_HOLE} > div.flex-1.min-h-0.flex.flex-col > div.flex-1.min-w-0.h-full, ${ON}${BODY_SAFE} [data-tiling-pane]${NO_HOLE} > div.flex-1 { background: transparent !important; background-color: transparent !important; }`,

    /* Clear top titlebar & pane toolbar washes in dark mode; add luminous pearl glass wash in light mode for crisp dark ink/icon legibility */
    `${ON}${BODY_SAFE} :is(.agy-shell > div.shrink-0.flex, [data-testid="aux-pane-split"] > div > div.shrink-0, [data-testid="title-menu-bar"], [data-testid="legacy-window-controls-reserve"], [data-testid="pane-titlebar-toolbar"] > div.absolute.right-0, [data-testid="right-cluster-fade"]) { background: transparent !important; background-image: none !important; }`,
    `${ON_LIGHT}${BODY_SAFE} :is(.agy-shell > div.shrink-0.flex, [data-testid="aux-pane-split"] > div > div.shrink-0, [data-side-panel-strip]) { background: var(--ag-we-titlebar-bg, rgba(248, 250, 255, 0.68)) !important; border-bottom: 1px solid rgba(15, 23, 42, 0.06) !important; }`,
    `${ON}${BODY_SAFE} [data-testid="conversation-view"]::before { background: transparent !important; display: none !important; }`,
    /* Keep maximized/overlaid Antigravity v2.43 side-panel tab controls clickable (no-drag) */
    `${ON}${BODY_SAFE} [data-split-overlaid="true"] :is([data-testid="side-panel-tab-strip-scroller"], [data-testid="side-panel-tab-strip-scroller"] button, #${DOM_IDS.TRIGGER}) { -webkit-app-region: no-drag !important; app-region: no-drag !important; }`,

    /* Right auxiliary & v2.43 inset side-panel (files / artifacts / terminal / plugins) glass matching left sidebar (excludes native browser holes) */
    `${SB_GLASS}${BODY_SAFE} :is([data-testid="aux-pane-split"] > div:last-child${NO_HOLE} div.flex-grow.basis-0.overflow-hidden${NO_HOLE}, [data-side-panel-body]${NO_HOLE}) {` +
      ` background: rgba(${tint}, var(--ag-we-sidebar-a, 0.52)) !important;` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
      ` border-left: 1px solid ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec} !important;` +
    ` }`,
    `${SB_TRANS}${BODY_SAFE} :is([data-testid="aux-pane-split"] > div:last-child${NO_HOLE} div.flex-grow.basis-0.overflow-hidden${NO_HOLE}, [data-side-panel-body]${NO_HOLE}) {` +
      ` background: rgba(${tint}, 0.14) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border-left: 1px solid ${rim} !important;` +
    ` }`,

    /* Bottom Context Meter status pills crisp translucent readability (zero extra GPU backdrop-filter passes) */
    `${GLASS}${BODY_SAFE} :is(#csb-group-tokens, #csb-group-daily, .csb-pill) {` +
      ` background: rgba(${tint}, 0.58) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` border-radius: 999px !important;` +
      ` padding: 1px 8px !important;` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} :is(#csb-group-tokens, #csb-group-daily, .csb-pill) {` +
      ` background: rgba(250, 252, 255, 0.80) !important;` +
      ` color: #0f172a !important;` +
      ` border-color: rgba(15, 23, 42, 0.14) !important;` +
    ` }`,

    /* Sidebar Glass Mode (avoid double-stacking nested .bg-sidebar containers like sticky "空闲" section headers) */
    `${SB_GLASS}${BODY_SAFE} :is(aside.bg-sidebar, [role="navigation"].bg-sidebar, .agy-shell > div > div.bg-sidebar:not(.shrink-0):not(.surface-opaque), [data-testid="sidebar-split"] > div:first-child.bg-sidebar)${NO_HOLE} {` +
      ` background: rgba(${tint}, var(--ag-we-sidebar-a, 0.52)) !important;` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
      ` border-right: 1px solid ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec} !important;` +
      ` transition: background-color 220ms cubic-bezier(0.23, 1, 0.32, 1), border-color 220ms ease !important;` +
    ` }`,
    `${SB_GLASS}${BODY_SAFE} :is(aside, [role="navigation"], [data-testid="sidebar-split"] > div:first-child) :is(.bg-sidebar, [data-testid="section-header"], [data-testid="pinned-section-header"], [data-testid="coordinator-section-header"]):not([data-testid="title-menu-bar"]) {` +
      ` background: transparent !important; background-color: transparent !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; border-right: 0 !important; box-shadow: none !important;` +
    ` }`,

    /* Sidebar Transparent Mode */
    `${SB_TRANS}${BODY_SAFE} :is(aside.bg-sidebar, [role="navigation"].bg-sidebar, .agy-shell > div > div.bg-sidebar:not(.shrink-0):not(.surface-opaque), [data-testid="sidebar-split"] > div:first-child.bg-sidebar)${NO_HOLE} {` +
      ` background: rgba(${tint}, 0.08) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border-right: 1px solid ${rim} !important;` +
    ` }`,
    `${SB_TRANS}${BODY_SAFE} :is(aside, [role="navigation"], [data-testid="sidebar-split"] > div:first-child) .bg-sidebar:not([data-testid="title-menu-bar"]) {` +
      ` background: transparent !important; background-color: transparent !important; backdrop-filter: none !important; border-right: 0 !important; box-shadow: none !important;` +
    ` }`,

    /* Main reading column balanced readability veil (smooth open canvas without boxy message cards) */
    `${GLASS}${BODY_SAFE} :is([data-main-content-body], [data-ag-cs-conv-seat="1"])${NO_HOLE} {` +
      ` background: rgba(${tint}, var(--ag-we-read-a, 0.22)) !important;` +
      ` background-color: rgba(${tint}, var(--ag-we-read-a, 0.22)) !important;` +
    ` }`,

    /* Open, borderless AI prose with crisp typography & subtle text-shadow for legibility over bright/complex wallpapers */
    `${ON}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] {` +
      ` background: transparent !important;` +
      ` color: var(--ag-we-text-primary, #f8fafc) !important;` +
      ` text-shadow: var(--ag-we-text-shadow, 0 1px 3px rgba(0, 0, 0, 0.72), 0 0 12px rgba(0, 0, 0, 0.38));` +
    ` }`,
    `${ON}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] :is(p, li, h1, h2, h3, h4, strong, td, th) {` +
      ` color: var(--ag-we-text-primary, #f8fafc) !important;` +
    ` }`,
    `${ON}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] blockquote {` +
      ` color: var(--ag-we-text-secondary, rgba(240, 245, 255, 0.94)) !important;` +
      ` text-shadow: var(--ag-we-text-shadow, 0 1px 3px rgba(0, 0, 0, 0.72), 0 0 12px rgba(0, 0, 0, 0.38));` +
    ` }`,
    `${ON}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] a {` +
      ` color: var(--ag-we-link-fg, #93c5fd) !important;` +
    ` }`,
    /* Light-mode global readability polish: crisp dark slate ink on Home greeting, sidebar, toolbars, inline code & file chips */
    `${ON_LIGHT}${BODY_SAFE} :is(.agy-home h1, .agy-home h2, .agy-home h3, [data-testid="conversation-row-sidebar"], [data-testid="pane-titlebar-toolbar"]) {` +
      ` color: var(--ag-we-text-primary, #0f172a) !important;` +
      ` text-shadow: 0 1px 2px rgba(255, 255, 255, 0.88);` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} :is([data-main-content-body], .agy-home, aside.bg-sidebar, [role="navigation"].bg-sidebar) {` +
      ` --muted-foreground: rgba(30, 41, 59, 0.80);` +
      ` --foreground: #0f172a;` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] :is(code:not(pre code), a[href^="file://"]) {` +
      ` background: rgba(255, 255, 255, 0.84) !important;` +
      ` border: 1px solid rgba(15, 23, 42, 0.14) !important;` +
      ` border-radius: 6px !important;` +
      ` color: #0f172a !important;` +
      ` text-shadow: none !important;` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} :is([data-testid="agent-response"], [data-testid="planner-response-text"]) [data-markdown-root] a[href^="file://"] {` +
      ` color: #1d4ed8 !important;` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} [data-testid="settings-sidebar"] {` +
      ` background: rgba(244, 247, 252, 0.56) !important;` +
      ` background-color: rgba(244, 247, 252, 0.56) !important;` +
    ` }`,
    `${ON_LIGHT}${BODY_SAFE} [data-testid="settings-main-scroller"] :is(.rounded-xl, .bg-card, [data-testid="settings-app-version-card"], [data-testid="api-keys-section"], [data-testid^="voice-settings-"], [data-testid^="settings-"][data-testid$="-card"], [data-testid^="settings-"][data-testid$="-section"]) {` +
      ` background: rgba(255, 255, 255, 0.68) !important;` +
      ` background-color: rgba(255, 255, 255, 0.68) !important;` +
      ` border-color: rgba(15, 23, 42, 0.12) !important;` +
    ` }`,

    /* User Message Bubbles (single-pass glass on outer frame, zero nested double blur on inner bubble) */
    `${GLASS}${BODY_SAFE} :is([data-testid="user-input-step"] .agy-user-bubble-frame, .agy-user-bubble-frame) {` +
      ` background: rgba(${tint}, var(--ag-we-composer-a, 0.64)) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` border-radius: 14px !important;` +
      ` box-shadow: inset 0 1px 0 ${spec}, var(--ag-we-shadow-sm) !important;` +
      ` color: var(--ag-we-text-primary, #f8fafc) !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} .agy-user-bubble-frame :is([data-testid="user-message-bubble"], .agy-user-bubble) {` +
      ` background: transparent !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border: 0 !important;` +
      ` box-shadow: none !important;` +
      ` color: var(--ag-we-text-primary, #f8fafc) !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} :is([data-testid="user-message-bubble"], .agy-user-bubble):not(.agy-user-bubble-frame *) {` +
      ` background: rgba(${tint}, var(--ag-we-composer-a, 0.64)) !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` border-radius: 14px !important;` +
      ` color: var(--ag-we-text-primary, #f8fafc) !important;` +
    ` }`,
    `${ON}${BODY_SAFE} :is(.ag-cm-turn-footer, [data-testid="agent-response"] + fieldset.min-w-0 > div, fieldset.min-w-0:has([data-ag-turn-footer-kind]) > div) {` +
      ` color: var(--ag-we-text-secondary, rgba(240, 245, 255, 0.92)) !important;` +
      ` text-shadow: var(--ag-we-text-shadow, 0 1px 3px rgba(0, 0, 0, 0.75));` +
    ` }`,

    /* iOS Liquid Glass Composer Surface */
    `${GLASS}${BODY_SAFE} :is(.surface-composer-card, [data-testid="subagent-tab-composer"] > div.rounded-xl) {` +
      ` background: rgba(${tint}, var(--ag-we-composer-a, 0.66)) !important;` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec}, var(--ag-we-shadow-md) !important;` +
    ` }`,

    /* Translucent Cards, Artifact & Plan Surfaces (lightweight GPU composite — crisp glass without per-card blur storm) */
    `${GLASS}${BODY_SAFE} :is([data-testid="artifact-card"], [data-testid="bubble-artifact-card"], .artifact-card, [data-testid="step-plan"], [data-testid="step-plan-card"], [data-testid="running-items-panel"], [data-testid="queued-messages-card"], [data-testid="interaction-takeover-card"], .agy-takeover-frame, .ag-cs-home-panel, [data-testid="changed-files-card"], [data-testid="side-question-panel"], [data-testid="side-question-card"]) {` +
      ` background: rgba(${tint}, var(--ag-we-card-a, 0.56)) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec}, var(--ag-we-shadow-sm) !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} .ag-cs-home-panel {` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} :is([data-testid="artifact-card"], [data-testid="bubble-artifact-card"], .artifact-card):hover {` +
      ` background: rgba(${tint}, var(--ag-we-card-ha, 0.68)) !important;` +
    ` }`,

    /* Menus, Hover Popups & Native Settings Dialogs (single-pass Liquid Glass, zero opaque black slabs!) */
    `${GLASS}${BODY_SAFE} :is([role="menu"], [role="dialog"], [data-hover-card-popup], .agy-overlay):not(#${DOM_IDS.PANEL_HOST}):not(#${DOM_IDS.PANEL_HOST} *):not(#ag-prism-overlay-portal):not(#ag-prism-overlay-portal *):not([data-ag-we-ui="1"]) {` +
      ` background: rgba(${tint}, var(--ag-we-modal-a, 0.70)) !important;` +
      ` background-color: rgba(${tint}, var(--ag-we-modal-a, 0.70)) !important;` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
      ` border-color: ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec}, var(--ag-we-shadow-lg) !important;` +
    ` }`,
    /* Fallback for Settings modal shells rendered without role="dialog" (never matching outer app shell or already inside role="dialog") */
    `${GLASS}${BODY_SAFE} :is(div:has(> [data-testid="settings-sidebar"]), div:has(> * > [data-testid="settings-sidebar"])):not([role="dialog"]):not([role="dialog"] *):not(.agy-shell):not(.agy-sheet):not(.agy-inset-shell):not(#root):not(#${DOM_IDS.PANEL_HOST}):not(#ag-prism-overlay-portal) {` +
      ` background: rgba(${tint}, var(--ag-we-modal-a, 0.70)) !important;` +
      ` background-color: rgba(${tint}, var(--ag-we-modal-a, 0.70)) !important;` +
      ` backdrop-filter: ${blurFn} !important;` +
      ` -webkit-backdrop-filter: ${blurFn} !important;` +
      ` border-color: ${rim} !important;` +
    ` }`,
    /* Settings Modal & Full-Page Settings internal panes (clear opaque solid overrides so outer glass shines through) */
    `${GLASS}${BODY_SAFE} [data-testid="settings-sidebar"] {` +
      ` background: rgba(${tint}, 0.28) !important;` +
      ` background-color: rgba(${tint}, 0.28) !important;` +
      ` backdrop-filter: none !important;` +
      ` -webkit-backdrop-filter: none !important;` +
      ` border-right: 1px solid ${rim} !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} :is([data-testid="settings-main-scroller"], [data-ag-cm-host-open="true"], [data-ag-cm-right-pane="true"], #ag-cm-host-settings-page, #ag-cm-host-compact-progress-page, #ag-cm-host-accounts-page, #ag-cm-host-models-page, #ag-cm-host-usage-billing-page, #ag-cm-host-composer-glow-page) {` +
      ` --ag-hs-surface: transparent !important;` +
      ` --ag-custom-panel-bg: transparent !important;` +
      ` background: transparent !important;` +
      ` background-color: transparent !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} [data-testid="settings-main-scroller"] :is(.rounded-xl, .bg-card, [data-testid="settings-app-version-card"], [data-testid="api-keys-section"], [data-testid^="voice-settings-"], [data-testid^="settings-"][data-testid$="-card"], [data-testid^="settings-"][data-testid$="-section"]) {` +
      ` background: rgba(var(--ag-we-elev-rgb, 255, 255, 255), var(--ag-we-elev-a, 0.055)) !important;` +
      ` background-color: rgba(var(--ag-we-elev-rgb, 255, 255, 255), var(--ag-we-elev-a, 0.055)) !important;` +
      ` border: 1px solid ${rim} !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} [data-testid="settings-main-scroller"] :is(.rounded-xl, .bg-card) :is(.rounded-xl, .bg-card) {` +
      ` background: transparent !important;` +
      ` background-color: transparent !important;` +
      ` border-color: transparent !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} [role="dialog"] :is(.bg-background, .bg-popover, .bg-sidebar, .surface-opaque):not([data-testid="settings-sidebar"]) {` +
      ` background: transparent !important;` +
      ` background-color: transparent !important;` +
    ` }`,

    /* Hide underlying conversation/home content (keeping sidebar & top titlebar visible) while full-page Context Viewer ("上下文汇总" / "数据洞察" / "社区广场") overlay is open so chat text NEVER bleeds through! */
    `${ON}:has(#ag-profile-home-page:not([hidden]), #ag-context-insights-page:not([hidden]), #ag-community-lounge-page:not([hidden]))${BODY_SAFE} :is([data-main-content-body], [data-testid="conversation-view"], .agy-home, .surface-composer-card, #composer-status-bar, [data-ag-cs-home-sheet="1"], [data-ag-cs-conv-seat="1"]):not(:has(#ag-profile-home-page:not([hidden]), #ag-context-insights-page:not([hidden]), #ag-community-lounge-page:not([hidden]))) {` +
      ` opacity: 0 !important;` +
      ` visibility: hidden !important;` +
      ` pointer-events: none !important;` +
    ` }`,

    /* Context Viewer / Profile Home / Community Lounge full-page views — single-pass dynamic Liquid Glass over live wallpaper */
    `${ON}${BODY_SAFE} :is(#ag-profile-home-page, #ag-context-insights-page, #ag-community-lounge-page) {` +
      ` --ag-custom-panel-bg: transparent;` +
      ` --ag-si-page-bg: transparent;` +
      ` --ag-ph-bg: rgba(${tint}, 0.78);` +
      ` --card: rgba(${tint}, var(--ag-we-profile-card-a, 0.64));` +
      ` --ag-host-card: rgba(${tint}, var(--ag-we-profile-card-a, 0.64));` +
      ` --popover: rgba(${tint}, var(--ag-we-popover-a, 0.78));` +
      ` --om-hm-bg: rgba(${tint}, var(--ag-we-profile-card-a, 0.64));` +
      ` --om-hm-m-elev: rgba(${tint}, 0.50);` +
      ` --om-hm-m-inset: rgba(${tint}, 0.38);` +
      ` background: rgba(${tint}, var(--ag-we-page-glass-a, 0.42)) !important;` +
      ` background-color: rgba(${tint}, var(--ag-we-page-glass-a, 0.42)) !important;` +
      ` backdrop-filter: blur(var(--ag-we-page-blur, 14px)) saturate(var(--ag-we-sat, 145%)) !important;` +
      ` -webkit-backdrop-filter: blur(var(--ag-we-page-blur, 14px)) saturate(var(--ag-we-sat, 145%)) !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} :is(#ag-profile-home-page, #ag-context-insights-page, #ag-community-lounge-page) :is(.ag-ph-capsule-strip, .ag-ph-ctrl-bar, .ag-ph-period-card, .ag-ph-card, .ag-ci-kpi-card, .ag-ci-card, .om-hm-wrap, #ag-community-floating-card) {` +
      ` background: rgba(${tint}, var(--ag-we-profile-card-a, 0.64)) !important;` +
      ` background-color: rgba(${tint}, var(--ag-we-profile-card-a, 0.64)) !important;` +
      ` border-color: ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec}, var(--ag-we-shadow-sm) !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} :is(#ag-profile-home-page, #ag-context-insights-page, #ag-community-lounge-page) :is(.ag-ph-btn, .ag-ci-btn) {` +
      ` background: rgba(${tint}, 0.56) !important;` +
      ` border-color: ${rim} !important;` +
    ` }`,
    `${GLASS}${BODY_SAFE} #ag-profile-home-page .ag-ph-avatar-ring.is-paid-ring .ag-ph-avatar-ring-gap {` +
      ` background: rgba(${tint}, 0.88) !important;` +
    ` }`,

    /* High-contrast code block readability floor */
    `${GLASS}${BODY_SAFE} :is([data-testid="planner-response-text"], [data-testid="agent-response"], [data-testid="artifact-view"]) :is(pre:not([data-ag-cs-rich-pre="1"]), pre > div:is(.border, .bg-muted)) {` +
      ` background: rgba(var(--ag-we-code-rgb, 13, 16, 24), var(--ag-we-code-a, 0.84)) !important;` +
      ` border: 1px solid ${rim} !important;` +
      ` box-shadow: inset 0 1px 0 ${spec} !important;` +
    ` }`,

    /* Admire / Peek Wallpaper Mode (gently fades Antigravity UI to 0.06 while keeping our controls interactive) */
    `${ON}${BODY_SAFE} .agy-shell { transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1); }`,
    `${PEEK}${BODY_SAFE} .agy-shell { opacity: 0.06 !important; transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1) !important; }`,
    `${PEEK} #${DOM_IDS.WALLPAPER_ROOT} .ag-we-scrim, ${PEEK} #${DOM_IDS.WALLPAPER_ROOT} [data-ag-we-scrim="1"] { opacity: 0 !important; transition: opacity 220ms cubic-bezier(0.23, 1, 0.32, 1) !important; }`,

    /* Respect reduced motion preference */
    `@media (prefers-reduced-motion: reduce) { ${ON}${BODY_SAFE} .agy-shell, ${PEEK}${BODY_SAFE} .agy-shell { transition: none !important; } }`,
  ].join('\n');
}

/**
 * Detects whether Antigravity is currently rendering in light or dark theme.
 */
export function detectHostTheme() {
  const html = document.documentElement;
  const body = document.body;
  const prismTheme = html?.getAttribute('data-ag-cs-theme');
  if (prismTheme === 'light' || prismTheme === 'dark') return prismTheme;
  const dataTheme = html?.getAttribute('data-theme') || body?.getAttribute('data-theme') || body?.getAttribute('data-agy-theme');
  if (dataTheme === 'light' || dataTheme === 'dark') return dataTheme;
  if (
    html?.classList.contains('light') ||
    body?.classList.contains('light') ||
    body?.classList.contains('theme-light') ||
    body?.classList.contains('light-theme')
  ) return 'light';
  if (
    html?.classList.contains('dark') ||
    body?.classList.contains('dark') ||
    body?.classList.contains('theme-dark') ||
    body?.classList.contains('dark-theme')
  ) return 'dark';
  const inlineCs = html?.style?.colorScheme || '';
  if (inlineCs.startsWith('light')) return 'light';
  if (inlineCs.startsWith('dark')) return 'dark';
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      // Confirm computed color-scheme if host didn't set explicit class
      const cs = getComputedStyle(html).colorScheme;
      if (cs && cs.includes('dark') && !cs.startsWith('light')) return 'dark';
      if (cs && cs.startsWith('light')) return 'light';
    }
  } catch {
    // ignore matchMedia failures
  }
  return 'dark';
}

function ensureStyleNode() {
  let styleEl = document.getElementById(STYLE_IDS.GLASS);
  const css = buildGlassCss();
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_IDS.GLASS;
    markProtected(styleEl);
    styleEl.textContent = css;
    (document.head || document.documentElement).appendChild(styleEl);
  } else if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
  return styleEl;
}

let themeObserver = null;
let mediaQueryList = null;
let mediaQueryHandler = null;
let lastAppliedSettings = null;
let lastAppliedRuntime = null;
let lastAppliedTheme = '';

function ensureThemeWatcher() {
  if (typeof MutationObserver === 'function' && !themeObserver && document.documentElement) {
    themeObserver = new MutationObserver(() => {
      const nextTheme = detectHostTheme();
      if (nextTheme !== lastAppliedTheme && lastAppliedSettings) {
        applyGlassStyles(lastAppliedSettings, lastAppliedRuntime || {});
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ag-cs-theme', 'data-theme', 'class'],
    });
    if (document.body) {
      themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-agy-theme', 'class'],
      });
    }
  }
  if (!mediaQueryList && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      mediaQueryList = window.matchMedia('(prefers-color-scheme: light)');
      mediaQueryHandler = () => {
        const nextTheme = detectHostTheme();
        if (nextTheme !== lastAppliedTheme && lastAppliedSettings) {
          applyGlassStyles(lastAppliedSettings, lastAppliedRuntime || {});
        }
      };
      if (typeof mediaQueryList.addEventListener === 'function') {
        mediaQueryList.addEventListener('change', mediaQueryHandler);
      }
    } catch {
      mediaQueryList = null;
      mediaQueryHandler = null;
    }
  }
}

function stopThemeWatcher() {
  if (themeObserver) {
    try { themeObserver.disconnect(); } catch {}
    themeObserver = null;
  }
  if (mediaQueryList && mediaQueryHandler) {
    try {
      if (typeof mediaQueryList.removeEventListener === 'function') {
        mediaQueryList.removeEventListener('change', mediaQueryHandler);
      }
    } catch {}
  }
  mediaQueryList = null;
  mediaQueryHandler = null;
  lastAppliedSettings = null;
  lastAppliedRuntime = null;
  lastAppliedTheme = '';
}

/**
 * Applies all iOS Liquid Glass CSS variables, HTML namespace attributes,
 * and coexistence stylesheet for the given settings & runtimeState.
 */
export function applyGlassStyles(rawSettings, runtimeState = {}) {
  const html = document.documentElement;
  if (!html) return;

  const s = sanitizeSettings(rawSettings || DEFAULT_SETTINGS);
  const theme = detectHostTheme();
  lastAppliedSettings = s;
  lastAppliedRuntime = runtimeState || {};
  lastAppliedTheme = theme;
  const isLight = theme === 'light';
  const active = Boolean(s.enabled);
  const glassOn = active && Boolean(s.glassEnabled);
  const paused = Boolean(runtimeState?.paused);
  const peek = Boolean(runtimeState?.peekMode ?? runtimeState?.peek);

  html.setAttribute(HTML_ATTRS.THEME, theme);
  html.setAttribute(HTML_ATTRS.PAUSED, paused ? '1' : '0');
  html.setAttribute(HTML_ATTRS.PEEK, peek ? '1' : '0');
  html.setAttribute(HTML_ATTRS.SIDEBAR_MODE, s.sidebarGlassMode);

  if (active) {
    html.setAttribute(HTML_ATTRS.ACTIVE, 'on');
    html.setAttribute(HTML_ATTRS.GLASS, glassOn ? 'on' : 'off');
  } else {
    html.removeAttribute(HTML_ATTRS.ACTIVE);
    html.setAttribute(HTML_ATTRS.GLASS, 'off');
  }

  const darkRgb = hexToRgbTuple(s.glassTintDark, '16, 21, 34');
  const lightRgb = hexToRgbTuple(s.glassTintLight, '244, 247, 252');
  const tintRgb = isLight ? lightRgb : darkRgb;
  const accentHex = s.panelAccentColor || (isLight ? '#007aff' : '#5ac8fa');
  const accentRgb = hexToRgbTuple(accentHex, isLight ? '0, 122, 255' : '90, 200, 250');

  const sidebarAlpha = s.sidebarGlassMode === 'transparent'
    ? 0.08
    : clamp(s.glassOpacity * (isLight ? 1.24 : 0.92), isLight ? 0.50 : 0.16, 0.94);
  const readAlpha = isLight
    ? clamp(Math.max(0.32, s.readabilityFloor * 0.72), 0.26, 0.64)
    : clamp(s.readabilityFloor * 0.28, 0.03, 0.45);
  const lightScrimAlpha = s.glassEnabled === false
    ? clamp(Math.max(0.46, s.glassScrim), 0.38, 0.74)
    : clamp(Math.max(0.50, s.glassScrim * 0.62 + s.readabilityFloor * 0.68), 0.44, 0.80);
  const pageGlassAlpha = isLight
    ? clamp(Math.max(0.54, s.glassOpacity * 0.92), 0.48, 0.82)
    : clamp(Math.max(0.38, s.glassOpacity * 0.76), 0.34, 0.72);
  const pageBlurPx = s.glassEnabled === false ? 0 : clamp(Math.round(s.glassBlur * 0.78), 8, 22);
  const profileCardAlpha = isLight
    ? clamp(Math.max(0.74, s.cardGlassOpacity + 0.18), 0.68, 0.92)
    : clamp(Math.max(0.62, s.cardGlassOpacity + 0.10), 0.54, 0.86);
  const msgAlpha = clamp(Math.max(s.cardGlassOpacity, s.readabilityFloor + (isLight ? 0.30 : 0.22)), 0.48, 0.92);
  const footerAlpha = clamp(msgAlpha - 0.06, 0.42, 0.86);
  const cardHoverAlpha = clamp(s.cardGlassOpacity + 0.12, 0.16, 0.98);
  const popoverAlpha = clamp(Math.max(0.74, s.glassOpacity), 0.72, 0.94);
  const modalAlpha = isLight
    ? clamp(Math.max(0.76, s.glassOpacity + 0.18), 0.70, 0.92)
    : clamp(Math.max(0.64, s.glassOpacity + 0.10), 0.58, 0.88);
  const codeAlpha = clamp(s.readabilityFloor + (isLight ? 0.46 : 0.36), 0.74, 0.96);

  const vars = {
    '--ag-we-blur': `${Math.round(s.glassBlur)}px`,
    '--ag-we-sat': `${Math.round(s.glassSaturation * 100)}%`,
    '--ag-we-opacity': String(Number(s.glassOpacity.toFixed(3))),
    '--ag-we-border-a': String(Number(s.glassBorderOpacity.toFixed(3))),
    '--ag-we-spec': String(Number((isLight ? Math.min(0.92, s.glassSpecular * 2.4 + 0.22) : s.glassSpecular).toFixed(3))),
    '--ag-we-scrim': String(Number(s.glassScrim.toFixed(3))),
    '--ag-we-light-scrim': String(Number(lightScrimAlpha.toFixed(3))),
    '--ag-we-read-floor': String(Number(s.readabilityFloor.toFixed(3))),
    '--ag-we-read-a': String(Number(readAlpha.toFixed(3))),
    '--ag-we-composer-a': String(Number((isLight ? Math.max(0.74, s.composerGlassOpacity) : s.composerGlassOpacity).toFixed(3))),
    '--ag-we-card-a': String(Number((isLight ? Math.max(0.68, s.cardGlassOpacity) : s.cardGlassOpacity).toFixed(3))),
    '--ag-we-card-ha': String(Number(cardHoverAlpha.toFixed(3))),
    '--ag-we-msg-a': String(Number(msgAlpha.toFixed(3))),
    '--ag-we-footer-a': String(Number(footerAlpha.toFixed(3))),
    '--ag-we-popover-a': String(Number(popoverAlpha.toFixed(3))),
    '--ag-we-modal-a': String(Number(modalAlpha.toFixed(3))),
    '--ag-we-page-glass-a': String(Number(pageGlassAlpha.toFixed(3))),
    '--ag-we-page-blur': `${pageBlurPx}px`,
    '--ag-we-profile-card-a': String(Number(profileCardAlpha.toFixed(3))),
    '--ag-we-sidebar-a': String(Number(sidebarAlpha.toFixed(3))),
    '--ag-we-code-a': String(Number(codeAlpha.toFixed(3))),
    '--ag-we-titlebar-bg': isLight ? 'rgba(248, 250, 255, 0.68)' : 'transparent',
    '--ag-we-elev-rgb': isLight ? '15, 23, 42' : '255, 255, 255',
    '--ag-we-elev-a': isLight ? '0.045' : '0.055',
    '--ag-we-text-primary': isLight ? '#0f172a' : '#f8fafc',
    '--ag-we-text-secondary': isLight ? 'rgba(15, 23, 42, 0.88)' : 'rgba(238, 243, 252, 0.93)',
    '--ag-we-text-shadow': isLight
      ? '0 1px 2px rgba(255, 255, 255, 0.94), 0 0 10px rgba(255, 255, 255, 0.82)'
      : '0 1px 3px rgba(0, 0, 0, 0.78), 0 0 12px rgba(0, 0, 0, 0.42)',
    '--ag-we-link-fg': isLight ? '#1d4ed8' : '#93c5fd',
    '--ag-we-tint-rgb': tintRgb,
    '--ag-we-tint-dark-rgb': darkRgb,
    '--ag-we-tint-light-rgb': lightRgb,
    '--ag-we-code-rgb': isLight ? '244, 246, 251' : '12, 15, 22',
    '--ag-we-rim-rgb': isLight ? '15, 23, 42' : '255, 255, 255',
    '--ag-we-accent': accentHex,
    '--ag-we-accent-rgb': accentRgb,
    '--ag-we-wp-opacity': String(Number(s.wallpaperOpacity.toFixed(3))),
    '--ag-we-shadow-sm': isLight
      ? '0 4px 14px -4px rgba(15, 23, 42, 0.10)'
      : '0 4px 16px -4px rgba(0, 0, 0, 0.42)',
    '--ag-we-shadow-md': isLight
      ? '0 12px 32px -12px rgba(15, 23, 42, 0.16)'
      : '0 12px 34px -12px rgba(0, 0, 0, 0.55)',
    '--ag-we-shadow-lg': isLight
      ? '0 20px 52px -16px rgba(15, 23, 42, 0.20)'
      : '0 20px 56px -14px rgba(0, 0, 0, 0.68)',
  };

  for (const [k, v] of Object.entries(vars)) {
    html.style.setProperty(k, v);
  }

  ensureStyleNode();
  ensureThemeWatcher();
}

/**
 * Cleanly tears down all CSS overrides, custom properties, and HTML attributes.
 */
export function removeGlassStyles() {
  stopThemeWatcher();
  const styleEl = document.getElementById(STYLE_IDS.GLASS);
  if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);

  const html = document.documentElement;
  if (!html) return;
  for (const attr of Object.values(HTML_ATTRS)) {
    html.removeAttribute(attr);
  }
  for (let i = 0; i < MANAGED_CSS_VARS.length; i += 1) {
    html.style.removeProperty(MANAGED_CSS_VARS[i]);
  }
}
