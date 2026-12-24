/**
 * Liquid Glass & Wallpaper Visuals Tab:
 * - Built-in & Custom Glass Presets (Apply / Save New / Inline Confirm Delete)
 * - Glass Toggle & Sidebar Mode (Liquid Glass / Transparent / Native)
 * - Optical Material Sliders with instant zero-lag preview + debounced persistence
 * - Dark/Light Tint & Panel Accent Color Pickers
 * - Wallpaper Fit, Opacity, CSS Filter, and Reset Glass
 */

import {
  BUILTIN_GLASS_PRESETS,
  DEFAULT_SETTINGS,
  FILTER_VALUES,
} from '../../shared/settings-schema.js';
import { applyGlassStyles } from '../glass-styles.js';
import {
  el,
  icon,
  clearChildren,
  debounce,
  FILTER_LABELS,
  createToggleRow,
  createSliderRow,
  createSegmented,
  createColorRow,
  createInlineConfirmBtn,
  createSectionCard,
} from '../utils.js';

const GLASS_PRESET_KEYS = [
  'glassEnabled',
  'glassBlur',
  'glassOpacity',
  'glassSaturation',
  'glassBorderOpacity',
  'glassSpecular',
  'glassScrim',
  'glassTintDark',
  'glassTintLight',
  'readabilityFloor',
  'sidebarGlassMode',
  'composerGlassOpacity',
  'cardGlassOpacity',
];

export function createGlassTab(ctx, { notify } = {}) {
  let lastState = null;
  let lastPresetSig = '';
  let pendingPatch = {};

  const flushPatch = debounce(() => {
    const patch = pendingPatch;
    pendingPatch = {};
    if (Object.keys(patch).length > 0) {
      ctx.updateSettings?.(patch);
    }
  }, 110);

  function previewAndCommit(patch, immediate = false) {
    const base = lastState?.settings || DEFAULT_SETTINGS;
    const nextSettings = { ...base, ...patch };
    if (lastState) lastState = { ...lastState, settings: nextSettings };
    applyGlassStyles(nextSettings, lastState || {});
    if (immediate) {
      flushPatch.cancel();
      pendingPatch = {};
      ctx.updateSettings?.(patch, { immediate: true });
    } else {
      pendingPatch = { ...pendingPatch, ...patch };
      flushPatch();
    }
  }

  const root = el('div', { class: 'ag-we-pane', dataset: { tab: 'glass' } });
  const scroll = el('div', { class: 'ag-we-scroll' });
  root.appendChild(scroll);

  /* ---------- 1. Glass Presets Card ---------- */
  const presetGrid = el('div', { class: 'ag-we-preset-grid' });
  const presetNameInput = el('input', {
    type: 'text',
    class: 'ag-we-input',
    placeholder: '输入自定义预设名称...',
    maxlength: '40',
  });
  const savePresetBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-primary',
    onClick: async () => {
      const name = presetNameInput.value.trim();
      if (!name) {
        notify?.('请先输入预设名称', 'error');
        presetNameInput.focus();
        return;
      }
      const s = lastState?.settings || DEFAULT_SETTINGS;
      const values = {};
      for (let i = 0; i < GLASS_PRESET_KEYS.length; i += 1) {
        const k = GLASS_PRESET_KEYS[i];
        values[k] = s[k];
      }
      try {
        await ctx.savePreset?.({ name, values });
        presetNameInput.value = '';
        notify?.(`已保存玻璃预设「${name}」`);
      } catch (err) {
        notify?.(`保存预设失败：${err?.message || err}`, 'error');
      }
    },
  }, [icon('plus', 13), el('span', { text: '保存当前' })]);

  scroll.appendChild(createSectionCard('液态玻璃预设', null, [
    presetGrid,
    el('div', { class: 'ag-we-inline-row' }, [presetNameInput, savePresetBtn]),
  ]));

  /* ---------- 2. Glass Surface & Sidebar Card ---------- */
  const glassToggle = createToggleRow({
    label: '启用 iOS 液态玻璃界面',
    hint: '为输入框、卡片、侧边栏与弹层注入毛玻璃模糊与镜面高光',
    checked: DEFAULT_SETTINGS.glassEnabled,
    onChange: (v) => previewAndCommit({ glassEnabled: v, glassPresetId: 'custom' }, true),
  });

  const sidebarSeg = createSegmented({
    options: [
      { value: 'glass', label: '液态玻璃' },
      { value: 'transparent', label: '完全透明' },
      { value: 'native', label: '原生不透明' },
    ],
    value: DEFAULT_SETTINGS.sidebarGlassMode,
    onChange: (v) => previewAndCommit({ sidebarGlassMode: v, glassPresetId: 'custom' }, true),
  });

  scroll.appendChild(createSectionCard('界面材质与侧边栏', null, [
    glassToggle.el,
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '侧边栏风格' }),
      sidebarSeg.el,
    ]),
  ]));

  /* ---------- 3. Optical Parameters Sliders ---------- */
  const sliders = {
    glassBlur: createSliderRow({
      label: '背景模糊强度',
      min: 0,
      max: 40,
      step: 1,
      value: DEFAULT_SETTINGS.glassBlur,
      format: (v) => `${Math.round(v)} px`,
      onInput: (v) => previewAndCommit({ glassBlur: Math.round(v), glassPresetId: 'custom' }),
    }),
    glassOpacity: createSliderRow({
      label: '玻璃层不透明度',
      min: 5,
      max: 98,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.glassOpacity * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ glassOpacity: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    glassSaturation: createSliderRow({
      label: '透光色彩饱和度',
      min: 80,
      max: 250,
      step: 5,
      value: Math.round(DEFAULT_SETTINGS.glassSaturation * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ glassSaturation: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    glassScrim: createSliderRow({
      label: '背景柔雾 / 暗幕浓度',
      hint: '深色模式压暗高亮壁纸，浅色模式增厚珠光白柔雾，提升文字对比度',
      min: 0,
      max: 85,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.glassScrim * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ glassScrim: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    glassBorderOpacity: createSliderRow({
      label: '玻璃描边亮度',
      min: 0,
      max: 60,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.glassBorderOpacity * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ glassBorderOpacity: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    glassSpecular: createSliderRow({
      label: '顶部镜面高光',
      min: 0,
      max: 80,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.glassSpecular * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ glassSpecular: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    readabilityFloor: createSliderRow({
      label: '阅读区可读性保护',
      hint: '保证长对话与代码块在浅色/复杂壁纸下依然清晰锐利',
      min: 10,
      max: 90,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.readabilityFloor * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ readabilityFloor: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    composerGlassOpacity: createSliderRow({
      label: '输入框玻璃浓度',
      min: 10,
      max: 98,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.composerGlassOpacity * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ composerGlassOpacity: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
    cardGlassOpacity: createSliderRow({
      label: '气泡与卡片浓度',
      min: 10,
      max: 98,
      step: 1,
      value: Math.round(DEFAULT_SETTINGS.cardGlassOpacity * 100),
      format: (v) => `${Math.round(v)}%`,
      onInput: (v) => previewAndCommit({ cardGlassOpacity: Number((v / 100).toFixed(2)), glassPresetId: 'custom' }),
    }),
  };

  scroll.appendChild(createSectionCard('光学微调参数', null, Object.values(sliders).map((s) => s.el)));

  /* ---------- 4. Tint & Accent Colors ---------- */
  const darkTintColor = createColorRow({
    label: '深色主题玻璃底色',
    value: DEFAULT_SETTINGS.glassTintDark,
    onInput: (hex) => previewAndCommit({ glassTintDark: hex, glassPresetId: 'custom' }),
    onChange: (hex) => previewAndCommit({ glassTintDark: hex, glassPresetId: 'custom' }, true),
  });

  const lightTintColor = createColorRow({
    label: '浅色主题玻璃底色',
    value: DEFAULT_SETTINGS.glassTintLight,
    onInput: (hex) => previewAndCommit({ glassTintLight: hex, glassPresetId: 'custom' }),
    onChange: (hex) => previewAndCommit({ glassTintLight: hex, glassPresetId: 'custom' }, true),
  });

  const accentColor = createColorRow({
    label: '面板强调色',
    hint: '留空时自动随深浅主题切换 Apple 冰蓝 / 亮蓝',
    value: DEFAULT_SETTINGS.panelAccentColor,
    allowClear: true,
    clearLabel: '自动',
    onInput: (hex) => previewAndCommit({ panelAccentColor: hex }),
    onChange: (hex) => previewAndCommit({ panelAccentColor: hex }, true),
  });

  scroll.appendChild(createSectionCard('染色与强调色', null, [
    darkTintColor.el,
    lightTintColor.el,
    accentColor.el,
  ]));

  /* ---------- 5. Wallpaper Display & Reset ---------- */
  const fitSeg = createSegmented({
    options: [
      { value: 'cover', label: '裁切填满' },
      { value: 'contain', label: '完整适应' },
      { value: 'center', label: '原始居中' },
      { value: 'fill', label: '拉伸铺满' },
    ],
    value: DEFAULT_SETTINGS.objectFit,
    compact: true,
    onChange: (v) => previewAndCommit({ objectFit: v }, true),
  });

  const wpOpacitySlider = createSliderRow({
    label: '壁纸画面不透明度',
    min: 5,
    max: 100,
    step: 1,
    value: Math.round(DEFAULT_SETTINGS.wallpaperOpacity * 100),
    format: (v) => `${Math.round(v)}%`,
    onInput: (v) => previewAndCommit({ wallpaperOpacity: Number((v / 100).toFixed(2)) }),
  });

  const filterSelect = el('select', {
    class: 'ag-we-select',
    onChange: () => previewAndCommit({ wallpaperFilter: filterSelect.value }, true),
  }, FILTER_VALUES.map((f) => el('option', { value: f, text: FILTER_LABELS[f] || f })));

  const resetGlassBtn = createInlineConfirmBtn({
    label: '恢复默认液态玻璃参数',
    confirmLabel: '再次点击确认重置',
    iconName: 'rotateCcw',
    onConfirm: async () => {
      try {
        await ctx.resetSettings?.('glass');
        notify?.('已恢复默认液态玻璃参数');
      } catch (err) {
        notify?.(`重置失败：${err?.message || err}`, 'error');
      }
    },
  });

  scroll.appendChild(createSectionCard('壁纸画面呈现', null, [
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '画面填充模式' }),
      fitSeg.el,
    ]),
    wpOpacitySlider.el,
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '画面 CSS 滤镜' }),
      filterSelect,
    ]),
    el('div', { class: 'ag-we-row', style: { paddingTop: '4px' } }, [
      el('span', { class: 'ag-we-row-hint', text: '仅重置本页玻璃与染色参数' }),
      resetGlassBtn,
    ]),
  ]));

  function renderPresets(state) {
    const settings = state.settings || DEFAULT_SETTINGS;
    const list = Array.isArray(state.presets) && state.presets.length
      ? state.presets
      : BUILTIN_GLASS_PRESETS;
    const activePresetId = settings.glassPresetId || '';

    const sig = `${activePresetId}##${list.map((p) => `${p.id}:${p.name}:${p.builtin ? 1 : 0}`).join('|')}`;
    if (sig === lastPresetSig) return;
    lastPresetSig = sig;

    clearChildren(presetGrid);
    for (let i = 0; i < list.length; i += 1) {
      const preset = list[i];
      const applyThisPreset = async () => {
        try {
          if (typeof ctx.applyPreset === 'function') {
            await ctx.applyPreset(preset);
          } else {
            await ctx.updateSettings?.({ ...(preset.values || {}), glassPresetId: preset.id }, { immediate: true });
          }
          notify?.(`已应用预设「${preset.name}」`);
        } catch (err) {
          notify?.(`应用预设失败：${err?.message || err}`, 'error');
        }
      };

      const pill = el('div', {
        class: preset.id === activePresetId ? 'ag-we-preset-pill is-active' : 'ag-we-preset-pill',
        role: 'button',
        tabindex: '0',
        onClick: applyThisPreset,
        onKeydown: (e) => {
          if (e.target === pill && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            applyThisPreset();
          }
        },
      }, [el('span', { text: preset.name })]);

      if (!preset.builtin) {
        let armed = false;
        let armTimer = null;
        const delBtn = el('button', {
          type: 'button',
          class: 'ag-we-preset-del',
          title: '删除自定义预设',
        }, [icon('x', 11)]);

        const disarm = () => {
          armed = false;
          if (armTimer) {
            clearTimeout(armTimer);
            armTimer = null;
          }
          delBtn.classList.remove('is-armed');
          clearChildren(delBtn);
          delBtn.appendChild(icon('x', 11));
        };

        delBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!armed) {
            armed = true;
            delBtn.classList.add('is-armed');
            clearChildren(delBtn);
            delBtn.textContent = '删?';
            armTimer = setTimeout(disarm, 3200);
            return;
          }
          disarm();
          try {
            await ctx.deletePreset?.(preset.id);
            notify?.(`已删除预设「${preset.name}」`);
          } catch (err) {
            notify?.(`删除失败：${err?.message || err}`, 'error');
          }
        });
        pill.appendChild(delBtn);
      }

      presetGrid.appendChild(pill);
    }
  }

  function sync(state) {
    lastState = state || {};
    const s = lastState.settings || DEFAULT_SETTINGS;

    renderPresets(lastState);
    glassToggle.setValue(s.glassEnabled !== false);
    sidebarSeg.setValue(s.sidebarGlassMode || 'glass');

    sliders.glassBlur.setValue(s.glassBlur ?? DEFAULT_SETTINGS.glassBlur);
    sliders.glassOpacity.setValue(Math.round((s.glassOpacity ?? DEFAULT_SETTINGS.glassOpacity) * 100));
    sliders.glassSaturation.setValue(Math.round((s.glassSaturation ?? DEFAULT_SETTINGS.glassSaturation) * 100));
    sliders.glassScrim.setValue(Math.round((s.glassScrim ?? DEFAULT_SETTINGS.glassScrim) * 100));
    sliders.glassBorderOpacity.setValue(Math.round((s.glassBorderOpacity ?? DEFAULT_SETTINGS.glassBorderOpacity) * 100));
    sliders.glassSpecular.setValue(Math.round((s.glassSpecular ?? DEFAULT_SETTINGS.glassSpecular) * 100));
    sliders.readabilityFloor.setValue(Math.round((s.readabilityFloor ?? DEFAULT_SETTINGS.readabilityFloor) * 100));
    sliders.composerGlassOpacity.setValue(Math.round((s.composerGlassOpacity ?? DEFAULT_SETTINGS.composerGlassOpacity) * 100));
    sliders.cardGlassOpacity.setValue(Math.round((s.cardGlassOpacity ?? DEFAULT_SETTINGS.cardGlassOpacity) * 100));

    darkTintColor.setValue(s.glassTintDark || DEFAULT_SETTINGS.glassTintDark);
    lightTintColor.setValue(s.glassTintLight || DEFAULT_SETTINGS.glassTintLight);
    accentColor.setValue(s.panelAccentColor || '');

    fitSeg.setValue(s.objectFit || DEFAULT_SETTINGS.objectFit);
    wpOpacitySlider.setValue(Math.round((s.wallpaperOpacity ?? DEFAULT_SETTINGS.wallpaperOpacity) * 100));
    if (document.activeElement !== filterSelect) {
      filterSelect.value = s.wallpaperFilter || DEFAULT_SETTINGS.wallpaperFilter;
    }
  }

  return {
    id: 'glass',
    el: root,
    sync,
    destroy() {
      flushPatch.cancel();
    },
  };
}
