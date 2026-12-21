/**
 * Audio Spectrum (WASAPI 64-band), Now Playing (Windows SMTC) &
 * Dynamic Wallpaper Engine Properties Editor Tab.
 */

import { DEFAULT_SETTINGS } from '../../shared/settings-schema.js';
import {
  el,
  icon,
  clearChildren,
  clamp,
  debounce,
  weColorToHex,
  hexToWeColor,
  formatDuration,
  createToggleRow,
  createSliderRow,
  createInlineConfirmBtn,
  createSectionCard,
} from '../utils.js';

function resolveMediaUrl(api, url) {
  if (!url) return '';
  if (typeof api?.authUrl === 'function' && !String(url).includes('token=')) {
    return api.authUrl(url);
  }
  return url;
}

/**
 * Safe evaluator for simple Wallpaper Engine `condition` strings
 * (e.g. "enable_clock.value == true", "mode.value != 0 && show.value").
 * Zero eval / Function usage.
 */
function evalWeCondition(expr, values) {
  if (!expr || typeof expr !== 'string') return true;
  const trimmed = expr.trim();
  if (!trimmed) return true;

  const orParts = trimmed.split('||');
  for (let i = 0; i < orParts.length; i += 1) {
    const andParts = orParts[i].split('&&');
    let allTrue = true;
    for (let j = 0; j < andParts.length; j += 1) {
      if (!evalAtom(andParts[j].trim(), values)) {
        allTrue = false;
        break;
      }
    }
    if (allTrue) return true;
  }
  return false;
}

function evalAtom(atom, values) {
  if (!atom) return true;
  const clean = atom.replace(/^\(+|\)+$/g, '').trim();
  const cmp = /^(!)?\s*([A-Za-z0-9_]+)(?:\.value)?\s*(===|==|!==|!=|>=|<=|>|<)\s*(.+)$/.exec(clean);
  if (cmp) {
    const neg = Boolean(cmp[1]);
    const key = cmp[2];
    const op = cmp[3];
    const rhsRaw = cmp[4].trim();
    const lhs = values[key];
    let rhs = rhsRaw;
    if (rhsRaw === 'true') rhs = true;
    else if (rhsRaw === 'false') rhs = false;
    else if (rhsRaw === 'null') rhs = null;
    else if (/^['"].*['"]$/.test(rhsRaw)) rhs = rhsRaw.slice(1, -1);
    else if (Number.isFinite(Number(rhsRaw))) rhs = Number(rhsRaw);

    let res = true;
    if (op === '==' || op === '===') res = lhs == rhs; // eslint-disable-line eqeqeq
    else if (op === '!=' || op === '!==') res = lhs != rhs; // eslint-disable-line eqeqeq
    else if (op === '>') res = Number(lhs) > Number(rhs);
    else if (op === '>=') res = Number(lhs) >= Number(rhs);
    else if (op === '<') res = Number(lhs) < Number(rhs);
    else if (op === '<=') res = Number(lhs) <= Number(rhs);
    return neg ? !res : res;
  }
  const simple = /^(!)?\s*([A-Za-z0-9_]+)(?:\.value)?$/.exec(clean);
  if (simple) {
    const neg = Boolean(simple[1]);
    const val = Boolean(values[simple[2]]);
    return neg ? !val : val;
  }
  return true;
}

export function createAudioPropsTab(ctx, { notify } = {}) {
  let lastState = null;
  let loadedPropsWpId = '';
  let propsLoading = false;
  let propsSchema = [];
  let propsValues = {};
  let propRowRefs = [];
  let currentArtworkUrl = '';
  const smoothedBands = new Float32Array(64);
  const peakCaps = new Float32Array(64);

  const pushPropsDebounced = debounce((wpId, nextVals) => {
    commitProps(wpId, nextVals);
  }, 85);

  async function commitProps(wpId, nextVals) {
    if (!wpId) return;
    try {
      if (typeof ctx.updateWallpaperProps === 'function') {
        await ctx.updateWallpaperProps(wpId, nextVals);
      } else if (typeof ctx.api?.setProps === 'function') {
        await ctx.api.setProps(wpId, nextVals);
      }
    } catch (err) {
      notify?.(`更新壁纸属性失败：${err?.message || err}`, 'error');
    }
  }

  const root = el('div', { class: 'ag-we-pane', dataset: { tab: 'audio' } });
  const scroll = el('div', { class: 'ag-we-scroll' });
  root.appendChild(scroll);

  /* ---------- 1. WASAPI 64-Band Audio Spectrum Card ---------- */
  const audioStatusBadge = el('span', { class: 'ag-we-badge', text: '已关闭' });
  const audioToggle = createToggleRow({
    label: '启用系统音频频谱响应',
    hint: '通过本地 Windows WASAPI 环回实时采集 64 频段驱动壁纸律动',
    checked: DEFAULT_SETTINGS.audioSpectrumEnabled,
    onChange: (v) => ctx.updateSettings?.({ audioSpectrumEnabled: v }),
  });

  const interactiveGateNotice = el('div', {
    class: 'ag-we-row',
    style: {
      display: 'none',
      padding: '8px 10px',
      borderRadius: '10px',
      background: 'rgba(var(--ag-we-p-accent-rgb), 0.10)',
      border: '1px solid rgba(var(--ag-we-p-accent-rgb), 0.28)',
    },
  }, [
    el('span', {
      class: 'ag-we-row-hint',
      text: '音频捕获仅在「交互响应模式」下启用，以保持背景模式零开销。',
      style: { marginTop: '0' },
    }),
    el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-xs ag-we-btn-primary',
      text: '一键开启交互',
      onClick: () => ctx.updateSettings?.({ playbackMode: 'interactive', audioSpectrumEnabled: true }),
    }),
  ]);

  const spectrumCanvas = el('canvas', { class: 'ag-we-spectrum-canvas' });
  const spectrumWrap = el('div', { class: 'ag-we-spectrum-wrap' }, [spectrumCanvas]);
  const audioHintText = el('div', { class: 'ag-we-row-hint', text: '等待音频流...' });

  scroll.appendChild(createSectionCard('WASAPI 64 频段音频频谱', audioStatusBadge, [
    audioToggle.el,
    interactiveGateNotice,
    spectrumWrap,
    audioHintText,
  ]));

  function drawSpectrum(bands, running) {
    const rect = spectrumWrap.getBoundingClientRect();
    const cssW = Math.max(220, Math.round(rect.width || 380));
    const cssH = Math.max(70, Math.round(rect.height || 82));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (spectrumCanvas.width !== targetW || spectrumCanvas.height !== targetH) {
      spectrumCanvas.width = targetW;
      spectrumCanvas.height = targetH;
    }

    const g = spectrumCanvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);

    const accentRgb = getComputedStyle(root).getPropertyValue('--ag-we-p-accent-rgb').trim() || '90, 200, 250';
    const count = 64;
    const padX = 8;
    const padY = 8;
    const usableW = cssW - padX * 2;
    const usableH = cssH - padY * 2;
    const gap = 2;
    const barW = Math.max(2, (usableW - gap * (count - 1)) / count);

    const grad = g.createLinearGradient(0, cssH - padY, 0, padY);
    grad.addColorStop(0, `rgba(${accentRgb}, 0.35)`);
    grad.addColorStop(0.65, `rgba(${accentRgb}, 0.85)`);
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.92)');

    for (let i = 0; i < count; i += 1) {
      const raw = running && Array.isArray(bands) ? Number(bands[i]) || 0 : 0;
      const norm = clamp(raw > 1.001 ? raw / 255 : raw, 0, 1);
      // Fast attack, smooth liquid decay
      if (norm >= smoothedBands[i]) {
        smoothedBands[i] = smoothedBands[i] * 0.35 + norm * 0.65;
      } else {
        smoothedBands[i] = Math.max(0, smoothedBands[i] * 0.78);
      }
      if (smoothedBands[i] >= peakCaps[i]) {
        peakCaps[i] = smoothedBands[i];
      } else {
        peakCaps[i] = Math.max(0, peakCaps[i] - 0.025);
      }

      const x = padX + i * (barW + gap);
      const minH = running ? 2.5 : 2;
      const h = Math.max(minH, smoothedBands[i] * usableH);
      const y = cssH - padY - h;

      g.fillStyle = running ? grad : `rgba(${accentRgb}, 0.24)`;
      const r = Math.min(barW / 2, 2.5);
      g.beginPath();
      if (typeof g.roundRect === 'function') {
        g.roundRect(x, y, barW, h, [r, r, 1, 1]);
      } else {
        g.rect(x, y, barW, h);
      }
      g.fill();

      if (running && peakCaps[i] > 0.04) {
        const capY = cssH - padY - peakCaps[i] * usableH - 2;
        g.fillStyle = `rgba(${accentRgb}, 0.95)`;
        g.fillRect(x, Math.max(padY - 2, capY), barW, 1.5);
      }
    }
  }

  /* ---------- 2. Windows SMTC Now Playing Card ---------- */
  const npStatusBadge = el('span', { class: 'ag-we-badge', text: '空闲' });
  const npToggle = createToggleRow({
    label: '同步系统正在播放 (SMTC)',
    hint: '将媒体标题、封面与进度同步至支持音乐信息的壁纸',
    checked: DEFAULT_SETTINGS.nowPlayingEnabled,
    onChange: (v) => ctx.updateSettings?.({ nowPlayingEnabled: v }),
  });

  const npArtBox = el('div', { class: 'ag-we-np-art' }, [icon('music', 22)]);
  const npTitle = el('div', { class: 'ag-we-np-title', text: '当前无正在播放的媒体' });
  const npArtist = el('div', { class: 'ag-we-np-artist', text: '打开 Spotify、网易云音乐或浏览器播放即可同步' });
  const npApp = el('div', { class: 'ag-we-row-hint', text: '' });
  const npTimeLeft = el('span', { class: 'ag-we-row-hint', text: '0:00' });
  const npTimeRight = el('span', { class: 'ag-we-row-hint', text: '0:00' });
  const npProgFill = el('div', { class: 'ag-we-progress-fill' });

  const triggerMediaControl = async (action) => {
    try {
      const res = await ctx.controlMedia?.(action);
      if (res && res.ok === false && res.error) {
        notify?.(`媒体控制失败：${res.error}`, 'error');
      }
    } catch (err) {
      notify?.(`媒体控制失败：${err?.message || err}`, 'error');
    }
  };

  const npPlayIconSlot = el('span', { style: { display: 'inline-flex' } }, [icon('play', 14)]);
  const npControls = el('div', { class: 'ag-we-np-controls' }, [
    el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-icon',
      title: '上一曲',
      onClick: () => triggerMediaControl('previous'),
    }, [icon('skipPrev', 14)]),
    el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-primary ag-we-btn-icon',
      title: '播放 / 暂停',
      onClick: () => triggerMediaControl('toggle'),
    }, [npPlayIconSlot]),
    el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-icon',
      title: '下一曲',
      onClick: () => triggerMediaControl('next'),
    }, [icon('skipNext', 14)]),
  ]);

  scroll.appendChild(createSectionCard('正在播放 (Windows SMTC)', npStatusBadge, [
    npToggle.el,
    el('div', { class: 'ag-we-np-card' }, [
      npArtBox,
      el('div', { class: 'ag-we-np-meta' }, [npTitle, npArtist, npApp]),
    ]),
    el('div', { class: 'ag-we-col', style: { gap: '4px' } }, [
      el('div', { class: 'ag-we-progress-bar' }, [npProgFill]),
      el('div', { class: 'ag-we-row' }, [npTimeLeft, npTimeRight]),
    ]),
    npControls,
  ]));

  /* ---------- 3. Dynamic Wallpaper Properties Editor ---------- */
  const propsBadge = el('span', { class: 'ag-we-badge', text: '无属性' });
  const propsBody = el('div', { class: 'ag-we-col', style: { gap: '10px' } });
  const resetPropsBtn = createInlineConfirmBtn({
    label: '恢复默认属性',
    confirmLabel: '确认恢复?',
    iconName: 'rotateCcw',
    className: 'ag-we-btn ag-we-btn-danger-soft ag-we-btn-xs',
    onConfirm: async () => {
      if (!loadedPropsWpId) return;
      try {
        if (typeof ctx.resetWallpaperProps === 'function') {
          await ctx.resetWallpaperProps(loadedPropsWpId);
        } else if (typeof ctx.api?.resetProps === 'function') {
          await ctx.api.resetProps(loadedPropsWpId);
        }
        await loadPropsForWallpaper(loadedPropsWpId, true);
        notify?.('已恢复壁纸默认属性');
      } catch (err) {
        notify?.(`重置属性失败：${err?.message || err}`, 'error');
      }
    },
  });
  const propsFooter = el('div', {
    class: 'ag-we-row',
    style: { display: 'none', paddingTop: '4px', borderTop: '1px solid var(--ag-we-p-border)' },
  }, [
    el('span', { class: 'ag-we-row-hint', text: '修改实时推送到当前 Scene / Web 壁纸' }),
    resetPropsBtn,
  ]);

  scroll.appendChild(createSectionCard('壁纸自定义属性 (project.json)', propsBadge, [
    propsBody,
    propsFooter,
  ]));

  function refreshConditionalVisibility() {
    for (let i = 0; i < propRowRefs.length; i += 1) {
      const ref = propRowRefs[i];
      if (!ref.condition) continue;
      const visible = evalWeCondition(ref.condition, propsValues);
      ref.el.style.display = visible ? '' : 'none';
    }
  }

  function renderPropsEditor(wpId) {
    clearChildren(propsBody);
    propRowRefs = [];

    const visibleSchema = propsSchema.filter((p) => p && !p.hidden);
    if (!wpId) {
      propsBadge.textContent = '未选择壁纸';
      propsFooter.style.display = 'none';
      propsBody.appendChild(el('div', { class: 'ag-we-row-hint', text: '请先在「壁纸库」中选择一张壁纸' }));
      return;
    }
    if (propsLoading) {
      propsBadge.textContent = '加载中...';
      propsFooter.style.display = 'none';
      propsBody.appendChild(el('div', { class: 'ag-we-row-hint', text: '正在读取壁纸 project.json 属性表...' }));
      return;
    }
    if (!visibleSchema.length) {
      propsBadge.textContent = '无自定义属性';
      propsFooter.style.display = 'none';
      propsBody.appendChild(el('div', {
        class: 'ag-we-row-hint',
        text: '当前壁纸未声明可编辑的 Wallpaper Engine 用户属性。',
      }));
      return;
    }

    propsBadge.textContent = `${visibleSchema.length} 项属性`;
    propsFooter.style.display = 'flex';

    for (let i = 0; i < visibleSchema.length; i += 1) {
      const def = visibleSchema[i];
      const name = def.name || def.key;
      const ptype = def.ptype || def.type || 'other';
      const label = def.text || def.label || name;
      const curVal = Object.prototype.hasOwnProperty.call(propsValues, name) ? propsValues[name] : def.value;
      let rowEl = null;

      const onValChange = (nextVal, immediate = false) => {
        propsValues = { ...propsValues, [name]: nextVal };
        refreshConditionalVisibility();
        if (immediate) {
          pushPropsDebounced.cancel();
          commitProps(wpId, propsValues);
        } else {
          pushPropsDebounced(wpId, propsValues);
        }
      };

      if (ptype === 'text' || ptype === 'group') {
        rowEl = el('div', { class: 'ag-we-prop-heading', text: label });
      } else if (ptype === 'bool') {
        const ctrl = createToggleRow({
          label,
          checked: Boolean(curVal),
          onChange: (v) => onValChange(v, true),
        });
        rowEl = ctrl.el;
      } else if (ptype === 'slider') {
        const min = Number.isFinite(Number(def.min)) ? Number(def.min) : 0;
        const max = Number.isFinite(Number(def.max)) ? Number(def.max) : 100;
        const prec = Number.isFinite(Number(def.precision)) ? Number(def.precision) : null;
        const step = Number.isFinite(Number(def.step))
          ? Number(def.step)
          : prec !== null
            ? Math.pow(10, -Math.min(4, Math.max(0, prec)))
            : (max - min <= 2 ? 0.05 : 1);
        const numVal = Number.isFinite(Number(curVal)) ? Number(curVal) : min;
        const ctrl = createSliderRow({
          label,
          min,
          max,
          step,
          value: numVal,
          format: (v) => (prec !== null ? Number(v).toFixed(prec) : String(Number(v.toFixed(2)))),
          onInput: (v) => onValChange(v, false),
          onChange: (v) => onValChange(v, true),
        });
        rowEl = ctrl.el;
      } else if (ptype === 'color') {
        const sample = typeof def.default === 'string' ? def.default : (typeof curVal === 'string' ? curVal : '1 1 1');
        const hexInit = weColorToHex(String(curVal ?? sample), '#5ac8fa');
        const hexText = el('span', { class: 'ag-we-color-hex', text: hexInit.toUpperCase() });
        const cInput = el('input', {
          type: 'color',
          class: 'ag-we-color-input',
          value: hexInit,
        });
        const swatch = el('label', { class: 'ag-we-color-swatch' }, [cInput]);
        swatch.style.setProperty('--ag-we-swatch', hexInit);
        cInput.addEventListener('input', () => {
          swatch.style.setProperty('--ag-we-swatch', cInput.value);
          hexText.textContent = cInput.value.toUpperCase();
          onValChange(hexToWeColor(cInput.value, sample), false);
        });
        cInput.addEventListener('change', () => {
          swatch.style.setProperty('--ag-we-swatch', cInput.value);
          hexText.textContent = cInput.value.toUpperCase();
          onValChange(hexToWeColor(cInput.value, sample), true);
        });
        rowEl = el('div', { class: 'ag-we-row' }, [
          el('div', { class: 'ag-we-row-title', text: label }),
          el('div', { class: 'ag-we-color-right' }, [hexText, swatch]),
        ]);
      } else if (ptype === 'combo' && Array.isArray(def.options) && def.options.length) {
        const opts = def.options;
        const sel = el('select', { class: 'ag-we-select' });
        let selectedIdx = 0;
        for (let j = 0; j < opts.length; j += 1) {
          const o = opts[j];
          sel.appendChild(el('option', { value: String(j), text: o.label || String(o.value) }));
          if (o.value === curVal || String(o.value) === String(curVal)) {
            selectedIdx = j;
          }
        }
        sel.selectedIndex = selectedIdx;
        sel.addEventListener('change', () => {
          const picked = opts[sel.selectedIndex];
          if (picked) onValChange(picked.value, true);
        });
        rowEl = el('div', { class: 'ag-we-col' }, [
          el('div', { class: 'ag-we-row-title', text: label }),
          sel,
        ]);
      } else if ((ptype === 'file' || ptype === 'directory') && Array.isArray(def.files) && def.files.length) {
        const sel = el('select', {
          class: 'ag-we-select',
          onChange: () => onValChange(sel.value, true),
        }, [
          el('option', { value: '', text: '-- 默认 / 未选择 --' }),
          ...def.files.map((f) => el('option', { value: f, text: f })),
        ]);
        sel.value = typeof curVal === 'string' ? curVal : '';
        rowEl = el('div', { class: 'ag-we-col' }, [
          el('div', { class: 'ag-we-row-title', text: label }),
          sel,
        ]);
      } else {
        const txt = el('input', {
          type: 'text',
          class: 'ag-we-input',
          value: curVal !== null && curVal !== undefined ? String(curVal) : '',
          onChange: () => onValChange(txt.value, true),
        });
        rowEl = el('div', { class: 'ag-we-col' }, [
          el('div', { class: 'ag-we-row-title', text: label }),
          txt,
        ]);
      }

      if (rowEl) {
        propsBody.appendChild(rowEl);
        propRowRefs.push({ el: rowEl, condition: def.condition || '' });
      }
    }

    refreshConditionalVisibility();
  }

  async function loadPropsForWallpaper(wpId, force = false) {
    if (!force && wpId === loadedPropsWpId) return;
    loadedPropsWpId = wpId || '';
    propsSchema = [];
    propsValues = {};
    if (!wpId) {
      propsLoading = false;
      renderPropsEditor('');
      return;
    }
    propsLoading = true;
    renderPropsEditor(wpId);
    try {
      const resp = await ctx.api?.getProps?.(wpId);
      if (loadedPropsWpId !== wpId) return;
      propsSchema = Array.isArray(resp?.schema) ? resp.schema : [];
      const vals = resp?.values && typeof resp.values === 'object' ? { ...resp.values } : {};
      for (let i = 0; i < propsSchema.length; i += 1) {
        const p = propsSchema[i];
        const k = p?.name || p?.key;
        if (k && !Object.prototype.hasOwnProperty.call(vals, k)) {
          vals[k] = p.value;
        }
      }
      propsValues = vals;
    } catch {
      if (loadedPropsWpId !== wpId) return;
      propsSchema = [];
      propsValues = {};
    } finally {
      if (loadedPropsWpId === wpId) {
        propsLoading = false;
        renderPropsEditor(wpId);
      }
    }
  }

  function sync(state) {
    lastState = state || {};
    const s = lastState.settings || DEFAULT_SETTINGS;
    const isInteractive = s.playbackMode === 'interactive';
    const audioEnabled = Boolean(s.audioSpectrumEnabled);

    audioToggle.setValue(audioEnabled);
    interactiveGateNotice.style.display = audioEnabled && !isInteractive ? 'flex' : 'none';

    const spec = lastState.audioSpectrum || {};
    const running = Boolean(spec.running) && isInteractive && audioEnabled;
    if (running) {
      audioStatusBadge.className = 'ag-we-badge is-ok';
      audioStatusBadge.textContent = 'WASAPI 采集中';
    } else if (!audioEnabled) {
      audioStatusBadge.className = 'ag-we-badge';
      audioStatusBadge.textContent = '已关闭';
    } else if (!isInteractive) {
      audioStatusBadge.className = 'ag-we-badge is-warn';
      audioStatusBadge.textContent = '需交互模式';
    } else {
      audioStatusBadge.className = 'ag-we-badge is-warn';
      audioStatusBadge.textContent = spec.status || '待命';
    }
    audioHintText.textContent = spec.hint || (
      running
        ? '实时采集系统播放音频，已向壁纸注入 64 频段频谱。'
        : audioEnabled && !isInteractive
          ? '当前处于背景节能模式，音频采集已自动挂起。'
          : '开启后可在交互模式下驱动音乐可视化壁纸。'
    );
    drawSpectrum(spec.bands, running);

    /* Now Playing */
    npToggle.setValue(s.nowPlayingEnabled !== false);
    const np = lastState.nowPlaying || {};
    const media = np.media || null;
    if (media && (media.title || media.artist)) {
      const playing = media.playbackStatus === 'playing' || media.playing === true || media.state === 'playing';
      npStatusBadge.className = playing ? 'ag-we-badge is-ok' : 'ag-we-badge is-accent';
      npStatusBadge.textContent = playing ? '播放中' : '已暂停';
      npTitle.textContent = media.title || '未知曲目';
      const subParts = [media.artist, media.album].filter(Boolean);
      npArtist.textContent = subParts.join(' · ') || '未知艺术家';
      npApp.textContent = media.appName ? `来源：${media.appName}` : '';

      const pos = Number(media.position ?? media.positionSec ?? 0);
      const dur = Number(media.duration ?? media.durationSec ?? 0);
      npTimeLeft.textContent = formatDuration(pos);
      npTimeRight.textContent = formatDuration(dur);
      const pct = dur > 0 ? clamp((pos / dur) * 100, 0, 100) : 0;
      npProgFill.style.width = `${pct.toFixed(1)}%`;

      clearChildren(npPlayIconSlot);
      npPlayIconSlot.appendChild(icon(playing ? 'pause' : 'play', 14));

      const rawArt = np.artworkUrl || media.artworkUrl || '';
      const resolvedArt = resolveMediaUrl(ctx.api, rawArt);
      if (resolvedArt !== currentArtworkUrl) {
        currentArtworkUrl = resolvedArt;
        clearChildren(npArtBox);
        if (resolvedArt) {
          const img = el('img', { src: resolvedArt, alt: media.title || 'Album Artwork' });
          img.addEventListener('error', () => {
            clearChildren(npArtBox);
            npArtBox.appendChild(icon('music', 22));
          });
          npArtBox.appendChild(img);
        } else {
          npArtBox.appendChild(icon('music', 22));
        }
      }
    } else {
      npStatusBadge.className = 'ag-we-badge';
      npStatusBadge.textContent = s.nowPlayingEnabled === false ? '已关闭' : (np.status === 'unavailable' ? '不可用' : '空闲');
      npTitle.textContent = '当前无正在播放的媒体';
      npArtist.textContent = np.hint || '播放音乐或视频时自动通过 Windows SMTC 同步';
      npApp.textContent = '';
      npTimeLeft.textContent = '0:00';
      npTimeRight.textContent = '0:00';
      npProgFill.style.width = '0%';
      clearChildren(npPlayIconSlot);
      npPlayIconSlot.appendChild(icon('play', 14));
      if (currentArtworkUrl) {
        currentArtworkUrl = '';
        clearChildren(npArtBox);
        npArtBox.appendChild(icon('music', 22));
      }
    }

    /* Wallpaper Properties */
    const wpId = s.wallpaperId || lastState.currentItem?.id || '';
    if (wpId !== loadedPropsWpId) {
      loadPropsForWallpaper(wpId, false);
    }
  }

  return {
    id: 'audio',
    el: root,
    sync,
    onActivate() {
      const wpId = lastState?.settings?.wallpaperId || lastState?.currentItem?.id || '';
      if (wpId && wpId !== loadedPropsWpId) loadPropsForWallpaper(wpId, false);
      drawSpectrum(lastState?.audioSpectrum?.bands, Boolean(lastState?.audioSpectrum?.running));
    },
    destroy() {
      pushPropsDebounced.cancel();
    },
  };
}
