/**
 * Shared pure-DOM UI primitives, Lucide-grade SVG icons, localization-skip helpers,
 * color/format utilities, and tactile iOS Liquid Glass form controls.
 * Browser-safe ESM (zero Node APIs, zero external dependencies).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export const NO_TR_ATTRS = Object.freeze([
  ['data-ag-we-ui', '1'],
  ['translate', 'no'],
  ['data-no-translate', 'true'],
  ['data-ag-localization-skip', 'true'],
  ['data-agy-no-translate', 'true'],
  ['data-antigravity-zh-skip', '1'],
  ['data-ag-no-i18n', ''],
  ['data-agi18n-ignore', 'true'],
]);

/**
 * Marks a root UI node so antigravity2-cn and host i18n observers never rewrite
 * our controls, labels, or Steam wallpaper titles.
 */
export function markProtected(node) {
  if (!node || typeof node.setAttribute !== 'function') return node;
  if (node.classList && !node.classList.contains('ag-i18n-skip-editor-instance')) {
    node.classList.add('ag-i18n-skip-editor-instance');
  }
  for (let i = 0; i < NO_TR_ATTRS.length; i += 1) {
    node.setAttribute(NO_TR_ATTRS[i][0], NO_TR_ATTRS[i][1]);
  }
  return node;
}

/**
 * Safe, zero-innerHTML DOM builder. Strings are always attached via text nodes.
 */
export function el(tag, props = null, children = null) {
  const node = document.createElement(tag);
  if (props && typeof props === 'object') {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'class' || key === 'className') {
        node.className = String(val);
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === 'text' || key === 'textContent') {
        node.textContent = String(val);
      } else if (key === 'value' && ('value' in node)) {
        node.value = String(val);
      } else if (key === 'checked' && ('checked' in node)) {
        node.checked = Boolean(val);
      } else if (key === 'disabled' && ('disabled' in node)) {
        node.disabled = Boolean(val);
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }
  if (children !== null && children !== undefined) {
    appendChildren(node, children);
  }
  return node;
}

export function appendChildren(parent, children) {
  if (Array.isArray(children)) {
    for (let i = 0; i < children.length; i += 1) {
      appendChildren(parent, children[i]);
    }
    return;
  }
  if (children === null || children === undefined || children === false) return;
  if (typeof children === 'string' || typeof children === 'number') {
    parent.appendChild(document.createTextNode(String(children)));
  } else if (children instanceof Node) {
    parent.appendChild(children);
  }
}

export function clearChildren(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Minimalist Lucide-grade 24x24 SVG icons (1.65px stroke, crisp round caps).
 */
const ICON_PATHS = Object.freeze({
  wallpaper: [
    ['rect', { x: 3, y: 4, width: 18, height: 14, rx: 3 }],
    ['circle', { cx: 8.5, cy: 9.5, r: 1.5 }],
    ['path', { d: 'M21 15l-4.6-4.6a1.5 1.5 0 0 0-2.12 0L7 17.7' }],
    ['path', { d: 'M8 21h8' }],
  ],
  sparkles: [
    ['path', { d: 'M12 3l1.7 4.7L18.4 9.4l-4.7 1.7L12 15.8l-1.7-4.7-4.7-1.7 4.7-1.7L12 3z' }],
    ['path', { d: 'M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z' }],
  ],
  image: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }],
    ['circle', { cx: 8.5, cy: 9.5, r: 1.5 }],
    ['path', { d: 'M21 15.5l-4.8-4.8a1.5 1.5 0 0 0-2.12 0L6.5 18.3' }],
  ],
  video: [
    ['rect', { x: 2.5, y: 5.5, width: 14, height: 13, rx: 2.5 }],
    ['path', { d: 'M16.5 10l4.6-2.8A.8.8 0 0 1 22.3 7.9v8.2a.8.8 0 0 1-1.2.7L16.5 14' }],
  ],
  globe: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M3.6 9h16.8M3.6 15h16.8' }],
    ['path', { d: 'M12 3a13 13 0 0 0 0 18M12 3a13 13 0 0 1 0 18' }],
  ],
  upload: [
    ['path', { d: 'M12 16V4' }],
    ['path', { d: 'M7.5 8.5L12 4l4.5 4.5' }],
    ['path', { d: 'M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16' }],
  ],
  download: [
    ['path', { d: 'M12 4v12' }],
    ['path', { d: 'M7.5 11.5L12 16l4.5-4.5' }],
    ['path', { d: 'M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16' }],
  ],
  heart: [
    ['path', { d: 'M12 20.5s-7.5-4.8-9.3-8.9A5.1 5.1 0 0 1 12 6.5a5.1 5.1 0 0 1 9.3 5.1C19.5 15.7 12 20.5 12 20.5z' }],
  ],
  heartFilled: [
    ['path', { d: 'M12 20.5s-7.5-4.8-9.3-8.9A5.1 5.1 0 0 1 12 6.5a5.1 5.1 0 0 1 9.3 5.1C19.5 15.7 12 20.5 12 20.5z', fill: 'currentColor' }],
  ],
  search: [
    ['circle', { cx: 11, cy: 11, r: 7 }],
    ['path', { d: 'M20 20l-3.8-3.8' }],
  ],
  refresh: [
    ['path', { d: 'M20 11a8 8 0 1 0-2.3 5.7' }],
    ['path', { d: 'M20 4v7h-7' }],
  ],
  play: [
    ['path', { d: 'M7 5.5l12 6.5-12 6.5V5.5z', fill: 'currentColor' }],
  ],
  pause: [
    ['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor' }],
    ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor' }],
  ],
  skipPrev: [
    ['path', { d: 'M18 6l-8 6 8 6V6z', fill: 'currentColor' }],
    ['path', { d: 'M6 6v12' }],
  ],
  skipNext: [
    ['path', { d: 'M6 6l8 6-8 6V6z', fill: 'currentColor' }],
    ['path', { d: 'M18 6v12' }],
  ],
  eye: [
    ['path', { d: 'M2.5 12s3.6-6.5 9.5-6.5S21.5 12 21.5 12s-3.6 6.5-9.5 6.5S2.5 12 2.5 12z' }],
    ['circle', { cx: 12, cy: 12, r: 2.8 }],
  ],
  eyeOff: [
    ['path', { d: 'M3 3l18 18' }],
    ['path', { d: 'M10.6 10.6a2.8 2.8 0 0 0 3.8 3.8' }],
    ['path', { d: 'M6.5 6.8C4 8.6 2.5 12 2.5 12s3.6 6.5 9.5 6.5c1.8 0 3.4-.5 4.8-1.3' }],
    ['path', { d: 'M9.8 5.7A9.7 9.7 0 0 1 12 5.5c5.9 0 9.5 6.5 9.5 6.5a15.8 15.8 0 0 1-2.5 3.3' }],
  ],
  sliders: [
    ['path', { d: 'M4 7h16M4 17h16' }],
    ['circle', { cx: 9, cy: 7, r: 2.2, fill: 'var(--ag-we-p-surface-solid, #141925)' }],
    ['circle', { cx: 15, cy: 17, r: 2.2, fill: 'var(--ag-we-p-surface-solid, #141925)' }],
  ],
  layers: [
    ['path', { d: 'M12 3l9 4.8-9 4.8-9-4.8L12 3z' }],
    ['path', { d: 'M3 12.6l9 4.8 9-4.8' }],
    ['path', { d: 'M3 17.2l9 4.8 9-4.8' }],
  ],
  zap: [
    ['path', { d: 'M13 2.5L4.5 13.5H12L11 21.5l8.5-11H12L13 2.5z' }],
  ],
  music: [
    ['path', { d: 'M9 18V6l11-2v12' }],
    ['circle', { cx: 6.5, cy: 18, r: 2.5 }],
    ['circle', { cx: 17.5, cy: 16, r: 2.5 }],
  ],
  cpu: [
    ['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }],
    ['rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 0.7 }],
    ['path', { d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' }],
  ],
  volume: [
    ['path', { d: 'M11 5L6.5 9H3v6h3.5L11 19V5z' }],
    ['path', { d: 'M15.5 8.8a4.8 4.8 0 0 1 0 6.4' }],
    ['path', { d: 'M18.3 6.2a8.4 8.4 0 0 1 0 11.6' }],
  ],
  volumeX: [
    ['path', { d: 'M11 5L6.5 9H3v6h3.5L11 19V5z' }],
    ['path', { d: 'M16 9.5l5 5M21 9.5l-5 5' }],
  ],
  trash: [
    ['path', { d: 'M4 7h16' }],
    ['path', { d: 'M9.5 4h5a1 1 0 0 1 1 1v2h-7V5a1 1 0 0 1 1-1z' }],
    ['path', { d: 'M6.5 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5L17.5 7' }],
  ],
  plus: [
    ['path', { d: 'M12 5v14M5 12h14' }],
  ],
  check: [
    ['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }],
  ],
  x: [
    ['path', { d: 'M6 6l12 12M18 6L6 18' }],
  ],
  alert: [
    ['path', { d: 'M12 3.5L21 19.5H3L12 3.5z' }],
    ['path', { d: 'M12 9.5v4.5M12 17h.01' }],
  ],
  copy: [
    ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
    ['path', { d: 'M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1' }],
  ],
  rotateCcw: [
    ['path', { d: 'M4 12a8 8 0 1 0 2.3-5.7L4 8.5' }],
    ['path', { d: 'M4 4v4.5h4.5' }],
  ],
  shield: [
    ['path', { d: 'M12 3l7.5 3v5.5c0 4.6-3.1 8.4-7.5 9.5-4.4-1.1-7.5-4.9-7.5-9.5V6L12 3z' }],
    ['path', { d: 'M9 12l2 2 4-4' }],
  ],
  folder: [
    ['path', { d: 'M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z' }],
  ],
  activity: [
    ['path', { d: 'M2.5 12h4l2.5-6.5 4.5 13 2.8-6.5h5.2' }],
  ],
});

export function icon(name, size = 15, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  const spec = ICON_PATHS[name] || ICON_PATHS.sparkles;
  for (let i = 0; i < spec.length; i += 1) {
    const [tag, attrs] = spec[i];
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [ak, av] of Object.entries(attrs)) {
      shape.setAttribute(ak, String(av));
    }
    svg.appendChild(shape);
  }
  return svg;
}

export function clamp(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return n < min ? min : n > max ? max : n;
}

export function hexToRgbTuple(hex, fallback = '16, 21, 34') {
  if (typeof hex !== 'string') return fallback;
  const s = hex.trim();
  const m = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

export function weColorToHex(val, fallback = '#5ac8fa') {
  if (typeof val !== 'string') return fallback;
  const s = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  const rgbMatch = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(s);
  if (rgbMatch) {
    return rgbToHex(Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3]));
  }
  const parts = s.split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    const scale = parts.some((n) => n > 1.001) ? 1 : 255;
    return rgbToHex(
      Math.round(clamp(parts[0] * scale, 0, 255)),
      Math.round(clamp(parts[1] * scale, 0, 255)),
      Math.round(clamp(parts[2] * scale, 0, 255)),
    );
  }
  return fallback;
}

export function rgbToHex(r, g, b) {
  const toHex = (c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToWeColor(hex, originalSample = '') {
  const clean = weColorToHex(hex, '#ffffff');
  if (typeof originalSample === 'string' && originalSample.trim().startsWith('#')) {
    return clean;
  }
  const n = parseInt(clean.slice(1), 16);
  const r = (((n >> 16) & 255) / 255).toFixed(3).replace(/\.?0+$/, '') || '0';
  const g = (((n >> 8) & 255) / 255).toFixed(3).replace(/\.?0+$/, '') || '0';
  const b = ((n & 255) / 255).toFixed(3).replace(/\.?0+$/, '') || '0';
  return `${r} ${g} ${b}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const total = Math.floor(s);
  const m = Math.floor(total / 60);
  const rem = total % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function formatUptime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '--';
  const sec = Math.floor(n / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

export function debounce(fn, waitMs) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  wrapped.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return wrapped;
}

export const TYPE_LABELS = Object.freeze({
  all: '全部',
  video: '视频',
  scene: '场景',
  web: '网页',
  image: '图片',
  upload: '上传',
});

export const RATING_LABELS = Object.freeze({
  everyone: '全年龄',
  pg13: 'PG-13',
  mature: '成人',
  unrated: '未分级',
});

export const PAUSE_REASON_LABELS = Object.freeze({
  '': '运行中',
  manual: '已手动暂停',
  hidden: '窗口已隐藏 / 最小化',
  blur: '窗口失焦暂停',
  battery: '电池节能暂停',
  occluded: '窗口被遮挡暂停',
  disabled: '壁纸已关闭',
});

export const FILTER_LABELS = Object.freeze({
  none: '无滤镜',
  blur: '柔焦雾化',
  grayscale: '黑白质感',
  sepia: '复古暖棕',
  vivid: '鲜艳通透',
  warm: '暖色夕阳',
  cool: '冷色极光',
  invert: '胶片反色',
  brighten: '柔和提亮',
  darken: '暗调沉浸',
  contrast: '高对比度',
});

/**
 * Tactile iOS switch control.
 */
export function createToggleRow({ label, hint = '', checked = false, onChange }) {
  const input = el('input', {
    type: 'checkbox',
    class: 'ag-we-switch-input',
    checked: Boolean(checked),
  });
  const track = el('span', { class: 'ag-we-switch-track' }, [
    el('span', { class: 'ag-we-switch-thumb' }),
  ]);
  const switchLabel = el('label', { class: 'ag-we-switch' }, [input, track]);
  input.addEventListener('change', () => onChange?.(input.checked));

  const titleEl = el('div', { class: 'ag-we-row-title', text: label });
  const textWrap = el('div', { class: 'ag-we-row-text' }, [
    titleEl,
    hint ? el('div', { class: 'ag-we-row-hint', text: hint }) : null,
  ]);
  const root = el('div', { class: 'ag-we-row ag-we-row-toggle' }, [textWrap, switchLabel]);

  return {
    el: root,
    input,
    setValue(v) {
      input.checked = Boolean(v);
    },
    setDisabled(d) {
      input.disabled = Boolean(d);
      root.classList.toggle('is-disabled', Boolean(d));
    },
  };
}

/**
 * Tactile iOS range slider with live tabular-nums pill readout and fill track.
 */
export function createSliderRow({
  label,
  hint = '',
  min = 0,
  max = 100,
  step = 1,
  value = 0,
  format = (v) => String(v),
  onInput,
  onChange,
}) {
  const readout = el('span', { class: 'ag-we-slider-val', text: format(value) });
  const input = el('input', {
    type: 'range',
    class: 'ag-we-range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
  });

  const syncTrack = (v) => {
    const span = max - min || 1;
    const pct = clamp(((Number(v) - min) / span) * 100, 0, 100);
    input.style.setProperty('--ag-we-pct', `${pct.toFixed(1)}%`);
    readout.textContent = format(Number(v));
  };
  syncTrack(value);

  input.addEventListener('input', () => {
    const v = Number(input.value);
    syncTrack(v);
    onInput?.(v);
  });
  input.addEventListener('change', () => {
    const v = Number(input.value);
    syncTrack(v);
    onChange?.(v);
  });

  const head = el('div', { class: 'ag-we-slider-head' }, [
    el('div', { class: 'ag-we-row-text' }, [
      el('div', { class: 'ag-we-row-title', text: label }),
      hint ? el('div', { class: 'ag-we-row-hint', text: hint }) : null,
    ]),
    readout,
  ]);

  const root = el('div', { class: 'ag-we-slider-row' }, [head, input]);
  return {
    el: root,
    input,
    setValue(v) {
      if (document.activeElement === input) return;
      input.value = String(v);
      syncTrack(v);
    },
  };
}

/**
 * iOS Segmented Control (pill strip).
 */
export function createSegmented({ options, value, onChange, compact = false }) {
  const buttons = new Map();
  let current = value;
  const root = el('div', {
    class: compact ? 'ag-we-segmented is-compact' : 'ag-we-segmented',
    role: 'radiogroup',
  });

  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i];
    const btn = el('button', {
      type: 'button',
      class: 'ag-we-seg-btn',
      role: 'radio',
      'aria-checked': String(opt.value === current),
      title: opt.title || opt.label,
      text: opt.label,
      onClick: () => {
        if (current === opt.value) return;
        current = opt.value;
        updateActive();
        onChange?.(opt.value);
      },
    });
    if (opt.value === current) btn.classList.add('is-active');
    buttons.set(opt.value, btn);
    root.appendChild(btn);
  }

  function updateActive() {
    for (const [val, btn] of buttons.entries()) {
      const active = val === current;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
  }

  return {
    el: root,
    setValue(v) {
      current = v;
      updateActive();
    },
  };
}

/**
 * Color swatch row with native <input type="color"> and optional clear button.
 */
export function createColorRow({ label, hint = '', value = '#101522', allowClear = false, clearLabel = '跟随系统', onInput, onChange }) {
  const hexDisplay = el('span', { class: 'ag-we-color-hex', text: value || clearLabel });
  const input = el('input', {
    type: 'color',
    class: 'ag-we-color-input',
    value: value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#5ac8fa',
  });
  const swatch = el('label', { class: 'ag-we-color-swatch' }, [input]);
  const updateSwatch = (hex) => {
    const valid = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex);
    swatch.style.setProperty('--ag-we-swatch', valid ? hex : 'transparent');
    swatch.classList.toggle('is-empty', !valid);
    hexDisplay.textContent = valid ? hex.toUpperCase() : clearLabel;
    if (valid && document.activeElement !== input) input.value = hex;
  };
  updateSwatch(value);

  input.addEventListener('input', () => {
    updateSwatch(input.value);
    onInput?.(input.value);
  });
  input.addEventListener('change', () => {
    updateSwatch(input.value);
    onChange?.(input.value);
  });

  const right = el('div', { class: 'ag-we-color-right' }, [hexDisplay, swatch]);
  if (allowClear) {
    const clrBtn = el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-ghost ag-we-btn-xs',
      text: clearLabel,
      onClick: () => {
        updateSwatch('');
        onChange?.('');
      },
    });
    right.appendChild(clrBtn);
  }

  const root = el('div', { class: 'ag-we-row' }, [
    el('div', { class: 'ag-we-row-text' }, [
      el('div', { class: 'ag-we-row-title', text: label }),
      hint ? el('div', { class: 'ag-we-row-hint', text: hint }) : null,
    ]),
    right,
  ]);

  return {
    el: root,
    setValue(v) {
      updateSwatch(v);
    },
  };
}

/**
 * Inline two-click confirmation button (replaces window.confirm cleanly inside Electron).
 */
export function createInlineConfirmBtn({
  label,
  confirmLabel = '再次点击确认',
  iconName = '',
  className = 'ag-we-btn ag-we-btn-danger-soft',
  timeoutMs = 3500,
  onConfirm,
}) {
  let armed = false;
  let timer = null;
  const textNode = el('span', { text: label });
  const btn = el('button', {
    type: 'button',
    class: className,
  }, [iconName ? icon(iconName, 14) : null, textNode]);

  const disarm = () => {
    armed = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    btn.classList.remove('is-armed');
    textNode.textContent = label;
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!armed) {
      armed = true;
      btn.classList.add('is-armed');
      textNode.textContent = confirmLabel;
      timer = setTimeout(disarm, timeoutMs);
      return;
    }
    disarm();
    onConfirm?.();
  });

  btn.disarm = disarm;
  return btn;
}

/**
 * Glass Section Card container.
 */
export function createSectionCard(title, badge = null, children = []) {
  const headerChildren = [el('span', { class: 'ag-we-card-title', text: title })];
  if (badge) headerChildren.push(badge);
  return el('section', { class: 'ag-we-card' }, [
    el('div', { class: 'ag-we-card-head' }, headerChildren),
    el('div', { class: 'ag-we-card-body' }, children),
  ]);
}
