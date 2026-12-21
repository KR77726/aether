/**
 * Playback, WebWallGL Performance, Smart Power-Saving & Auto-Rotation Tab.
 */

import { DEFAULT_SETTINGS } from '../../shared/settings-schema.js';
import {
  el,
  icon,
  clearChildren,
  debounce,
  clamp,
  PAUSE_REASON_LABELS,
  createToggleRow,
  createSliderRow,
  createSegmented,
  createInlineConfirmBtn,
  createSectionCard,
} from '../utils.js';

const INTERVAL_PRESETS = [
  { label: '30秒', sec: 30 },
  { label: '1分', sec: 60 },
  { label: '5分', sec: 300 },
  { label: '15分', sec: 900 },
  { label: '30分', sec: 1800 },
  { label: '1小时', sec: 3600 },
];

export function createPlaybackTab(ctx, { notify } = {}) {
  let lastState = null;
  let lastGroupSig = '';
  let lastPlaylistSig = '';

  const commitDebounced = debounce((patch) => {
    ctx.updateSettings?.(patch);
  }, 120);

  const root = el('div', { class: 'ag-we-pane', dataset: { tab: 'playback' } });
  const scroll = el('div', { class: 'ag-we-scroll' });
  root.appendChild(scroll);

  /* ---------- 1. Master Enable & Playback Mode ---------- */
  const masterStatusBadge = el('span', { class: 'ag-we-badge is-ok', text: '运行中' });
  const enabledToggle = createToggleRow({
    label: '启用动态壁纸引擎',
    hint: '关闭后立即释放壁纸图层并恢复原生不透明界面',
    checked: DEFAULT_SETTINGS.enabled,
    onChange: (v) => ctx.updateSettings?.({ enabled: v }),
  });

  const modeHint = el('div', {
    class: 'ag-we-row-hint',
    text: '背景节能：零鼠标转发、零 WASAPI 音频捕获，GPU/CPU 占用最低。',
  });

  const modeSeg = createSegmented({
    options: [
      { value: 'background', label: '背景节能模式' },
      { value: 'interactive', label: '交互响应模式' },
    ],
    value: DEFAULT_SETTINGS.playbackMode,
    onChange: (v) => ctx.updateSettings?.({ playbackMode: v }),
  });

  scroll.appendChild(createSectionCard('总控与运行模式', masterStatusBadge, [
    enabledToggle.el,
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '交互与音频门控模式' }),
      modeSeg.el,
      modeHint,
    ]),
  ]));

  /* ---------- 2. Video Playback & FFmpeg FPS Cap ---------- */
  const transcodeBadge = el('span', { class: 'ag-we-badge', style: { display: 'none' } });
  const transcodeFill = el('div', { class: 'ag-we-progress-fill' });
  const transcodeWrap = el('div', { class: 'ag-we-col', style: { display: 'none' } }, [
    el('div', { class: 'ag-we-row' }, [
      el('span', { class: 'ag-we-row-hint', text: 'FFmpeg 后台帧率转码中...' }),
      transcodeBadge,
    ]),
    el('div', { class: 'ag-we-progress-bar' }, [transcodeFill]),
  ]);

  const fpsCapSeg = createSegmented({
    options: [
      { value: 0, label: '原画帧率' },
      { value: 60, label: '60 FPS' },
      { value: 30, label: '30 FPS (省电)' },
    ],
    value: DEFAULT_SETTINGS.fpsCap,
    onChange: (v) => ctx.updateSettings?.({ fpsCap: Number(v) }),
  });

  const rateSlider = createSliderRow({
    label: '视频播放倍速',
    min: 0.25,
    max: 2.0,
    step: 0.05,
    value: DEFAULT_SETTINGS.playbackRate,
    format: (v) => `${Number(v).toFixed(2)}x`,
    onInput: (v) => commitDebounced({ playbackRate: Number(v.toFixed(2)) }),
    onChange: (v) => ctx.updateSettings?.({ playbackRate: Number(v.toFixed(2)) }),
  });

  const mutedToggle = createToggleRow({
    label: '壁纸静音',
    checked: DEFAULT_SETTINGS.muted,
    onChange: (v) => ctx.updateSettings?.({ muted: v }),
  });

  const volumeSlider = createSliderRow({
    label: '壁纸音量',
    min: 0,
    max: 100,
    step: 1,
    value: Math.round(DEFAULT_SETTINGS.volume * 100),
    format: (v) => `${Math.round(v)}%`,
    onInput: (v) => {
      const vol = Number((v / 100).toFixed(2));
      commitDebounced(vol > 0 ? { volume: vol, muted: false } : { volume: 0 });
    },
    onChange: (v) => {
      const vol = Number((v / 100).toFixed(2));
      ctx.updateSettings?.(vol > 0 ? { volume: vol, muted: false } : { volume: 0 });
    },
  });

  scroll.appendChild(createSectionCard('视频播放与转码', null, [
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '视频帧率上限 (FFmpeg 缓存转码)' }),
      fpsCapSeg.el,
      transcodeWrap,
    ]),
    rateSlider.el,
    mutedToggle.el,
    volumeSlider.el,
  ]));

  /* ---------- 3. WebWallGL Scene & Web Live Renderer ---------- */
  const liveStatusBadge = el('span', { class: 'ag-we-badge', text: '待命' });
  const sceneLiveToggle = createToggleRow({
    label: '启用 Scene / Web 实时渲染',
    hint: '通过 WebWallGL 引擎实时渲染 Steam Scene 与交互式网页壁纸',
    checked: DEFAULT_SETTINGS.sceneLive,
    onChange: (v) => ctx.updateSettings?.({ sceneLive: v }),
  });

  const sceneFpsSeg = createSegmented({
    options: [
      { value: 15, label: '15 FPS' },
      { value: 30, label: '30 FPS' },
      { value: 60, label: '60 FPS' },
    ],
    value: DEFAULT_SETTINGS.sceneFps,
    onChange: (v) => ctx.updateSettings?.({ sceneFps: Number(v) }),
  });

  const sceneQualitySeg = createSegmented({
    options: [
      { value: 'auto', label: '自动平衡' },
      { value: 'native', label: '原生画质' },
    ],
    value: DEFAULT_SETTINGS.sceneQuality,
    onChange: (v) => ctx.updateSettings?.({ sceneQuality: v }),
  });

  const sceneDprSeg = createSegmented({
    options: [
      { value: 0.75, label: '0.75x' },
      { value: 1, label: '1.0x' },
      { value: 1.5, label: '1.5x' },
      { value: 2, label: '2.0x' },
    ],
    value: DEFAULT_SETTINGS.sceneRenderDpr,
    compact: true,
    onChange: (v) => ctx.updateSettings?.({ sceneRenderDpr: Number(v) }),
  });

  const sceneAaSeg = createSegmented({
    options: [
      { value: 'off', label: '关闭' },
      { value: 'fxaa', label: 'FXAA' },
      { value: 'msaa2', label: 'MSAA 2x' },
      { value: 'msaa4', label: 'MSAA 4x' },
    ],
    value: DEFAULT_SETTINGS.sceneAntiAliasing,
    compact: true,
    onChange: (v) => ctx.updateSettings?.({ sceneAntiAliasing: v }),
  });

  const failedText = el('span', { class: 'ag-we-row-hint', text: '' });
  const retryFailedBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs ag-we-btn-primary',
    onClick: async () => {
      try {
        await ctx.retryFailedLive?.();
        notify?.('已清除失败记录并重试实时渲染');
      } catch (err) {
        notify?.(`重试失败：${err?.message || err}`, 'error');
      }
    },
  }, [icon('rotateCcw', 12), el('span', { text: '重试全部' })]);

  const failedBanner = el('div', {
    class: 'ag-we-row',
    style: {
      display: 'none',
      padding: '8px 10px',
      borderRadius: '10px',
      background: 'rgba(251, 191, 36, 0.10)',
      border: '1px solid rgba(251, 191, 36, 0.34)',
    },
  }, [
    el('div', { class: 'ag-we-inline-row' }, [icon('alert', 14), failedText]),
    retryFailedBtn,
  ]);

  scroll.appendChild(createSectionCard('WebWallGL 场景渲染', liveStatusBadge, [
    sceneLiveToggle.el,
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '场景目标帧率' }),
      sceneFpsSeg.el,
    ]),
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '画质策略' }),
      sceneQualitySeg.el,
    ]),
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '渲染分辨率缩放 (DPR)' }),
      sceneDprSeg.el,
    ]),
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '抗锯齿模式' }),
      sceneAaSeg.el,
    ]),
    failedBanner,
  ]));

  /* ---------- 4. Switch Transition ---------- */
  const transSeg = createSegmented({
    options: [
      { value: 'cut', label: '瞬切' },
      { value: 'fade', label: '淡入' },
      { value: 'zoom', label: '缩放' },
      { value: 'wipe', label: '擦除' },
      { value: 'random', label: '随机' },
    ],
    value: DEFAULT_SETTINGS.switchTransition,
    compact: true,
    onChange: (v) => ctx.updateSettings?.({ switchTransition: v }),
  });

  const transDurSlider = createSliderRow({
    label: '切换过渡时长',
    min: 0,
    max: 2000,
    step: 20,
    value: DEFAULT_SETTINGS.transitionDurationMs,
    format: (v) => `${Math.round(v)} ms`,
    onInput: (v) => commitDebounced({ transitionDurationMs: Math.round(v) }),
    onChange: (v) => ctx.updateSettings?.({ transitionDurationMs: Math.round(v) }),
  });

  scroll.appendChild(createSectionCard('切换过渡动效', null, [transSeg.el, transDurSlider.el]));

  /* ---------- 5. Smart Power-Saving & Occlusion ---------- */
  const pauseReasonBadge = el('span', { class: 'ag-we-badge is-ok', text: '运行中' });
  const pauseHiddenToggle = createToggleRow({
    label: '最小化 / 隐藏时自动暂停',
    checked: DEFAULT_SETTINGS.pauseOnHidden,
    onChange: (v) => ctx.updateSettings?.({ pauseOnHidden: v }),
  });
  const pauseBlurToggle = createToggleRow({
    label: '窗口失去焦点时暂停',
    checked: DEFAULT_SETTINGS.pauseOnBlur,
    onChange: (v) => ctx.updateSettings?.({ pauseOnBlur: v }),
  });
  const pauseBatteryToggle = createToggleRow({
    label: '笔记本电池供电时暂停',
    checked: DEFAULT_SETTINGS.pauseOnBattery,
    onChange: (v) => ctx.updateSettings?.({ pauseOnBattery: v }),
  });
  const pauseOccludedToggle = createToggleRow({
    label: '被其他最大化 / 全屏窗口遮挡时暂停',
    hint: '由本地 Win32 Z-Order 探针低功耗检测',
    checked: DEFAULT_SETTINGS.pauseOnOccluded,
    onChange: (v) => ctx.updateSettings?.({ pauseOnOccluded: v }),
  });

  scroll.appendChild(createSectionCard('智能节能与遮挡暂停', pauseReasonBadge, [
    pauseHiddenToggle.el,
    pauseBlurToggle.el,
    pauseBatteryToggle.el,
    pauseOccludedToggle.el,
  ]));

  /* ---------- 6. Auto-Rotation & Custom Groups ---------- */
  const rotationBadge = el('span', { class: 'ag-we-badge', text: '未开启' });
  const rotationToggle = createToggleRow({
    label: '启用定时自动轮播',
    checked: DEFAULT_SETTINGS.rotationEnabled,
    onChange: (v) => ctx.updateSettings?.({ rotationEnabled: v }),
  });

  const intervalInput = el('input', {
    type: 'number',
    class: 'ag-we-input',
    min: '10',
    max: '86400',
    step: '10',
    value: String(DEFAULT_SETTINGS.rotationIntervalSec),
    style: { width: '92px', flex: 'none' },
    onChange: () => {
      const sec = Math.round(clamp(Number(intervalInput.value), 10, 86400));
      intervalInput.value = String(sec);
      ctx.updateSettings?.({ rotationIntervalSec: sec });
    },
  });

  const intervalChipsWrap = el('div', { class: 'ag-we-chips' });
  const intervalChipBtns = new Map();
  for (let i = 0; i < INTERVAL_PRESETS.length; i += 1) {
    const p = INTERVAL_PRESETS[i];
    const b = el('button', {
      type: 'button',
      class: 'ag-we-chip',
      text: p.label,
      onClick: () => ctx.updateSettings?.({ rotationIntervalSec: p.sec }),
    });
    intervalChipBtns.set(p.sec, b);
    intervalChipsWrap.appendChild(b);
  }

  const orderSeg = createSegmented({
    options: [
      { value: 'random', label: '随机不重复' },
      { value: 'sequential', label: '顺序轮播' },
    ],
    value: DEFAULT_SETTINGS.rotationOrder,
    onChange: (v) => ctx.updateSettings?.({ rotationOrder: v }),
  });

  const sourceSeg = createSegmented({
    options: [
      { value: 'all', label: '全部' },
      { value: 'favorites', label: '收藏' },
      { value: 'group', label: '自定义组' },
      { value: 'playlist', label: 'WE列表' },
    ],
    value: DEFAULT_SETTINGS.rotationSource,
    compact: true,
    onChange: (v) => ctx.updateSettings?.({ rotationSource: v }),
  });

  /* Playlist selector */
  const playlistSelect = el('select', {
    class: 'ag-we-select',
    onChange: () => ctx.updateSettings?.({ rotationPlaylistName: playlistSelect.value }),
  });
  const playlistSection = el('div', { class: 'ag-we-col', style: { display: 'none' } }, [
    el('div', { class: 'ag-we-row-title', text: '选择 Steam Wallpaper Engine 播放列表' }),
    playlistSelect,
  ]);

  /* Custom Group Editor */
  const groupSelect = el('select', {
    class: 'ag-we-select',
    onChange: () => ctx.updateSettings?.({ rotationGroupId: groupSelect.value }),
  });
  const newGroupInput = el('input', {
    type: 'text',
    class: 'ag-we-input',
    placeholder: '新分组名称...',
    maxlength: '40',
  });
  const addGroupBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-primary ag-we-btn-xs',
    onClick: () => {
      const name = newGroupInput.value.trim();
      if (!name) {
        notify?.('请输入分组名称', 'error');
        return;
      }
      const curGroups = Array.isArray(lastState?.settings?.rotationGroups)
        ? lastState.settings.rotationGroups.slice()
        : [];
      const id = `grp_${Date.now().toString(36)}`;
      const curWp = lastState?.settings?.wallpaperId || lastState?.currentItem?.id || '';
      curGroups.push({ id, name, items: curWp ? [curWp] : [] });
      newGroupInput.value = '';
      ctx.updateSettings?.({ rotationGroups: curGroups, rotationGroupId: id });
      notify?.(`已创建分组「${name}」`);
    },
  }, [icon('plus', 12), el('span', { text: '新建' })]);

  const deleteGroupBtn = createInlineConfirmBtn({
    label: '删除组',
    confirmLabel: '确认删?',
    className: 'ag-we-btn ag-we-btn-danger-soft ag-we-btn-xs',
    onConfirm: () => {
      const curGroups = Array.isArray(lastState?.settings?.rotationGroups)
        ? lastState.settings.rotationGroups
        : [];
      const targetId = lastState?.settings?.rotationGroupId || '';
      if (!targetId) return;
      const next = curGroups.filter((g) => g.id !== targetId);
      ctx.updateSettings?.({
        rotationGroups: next,
        rotationGroupId: next[0]?.id || '',
      });
      notify?.('已删除自定义分组');
    },
  });

  const groupMembersBox = el('div', { class: 'ag-we-group-members' });
  const groupSection = el('div', { class: 'ag-we-col', style: { display: 'none' } }, [
    el('div', { class: 'ag-we-inline-row' }, [groupSelect, deleteGroupBtn]),
    el('div', { class: 'ag-we-inline-row' }, [newGroupInput, addGroupBtn]),
    el('div', { class: 'ag-we-row-hint', text: '勾选要加入此分组的壁纸：' }),
    groupMembersBox,
  ]);

  scroll.appendChild(createSectionCard('自动轮播与自定义分组', rotationBadge, [
    rotationToggle.el,
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row' }, [
        el('div', { class: 'ag-we-row-title', text: '轮播间隔 (秒)' }),
        intervalInput,
      ]),
      intervalChipsWrap,
    ]),
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '轮播顺序' }),
      orderSeg.el,
    ]),
    el('div', { class: 'ag-we-col' }, [
      el('div', { class: 'ag-we-row-title', text: '轮播来源' }),
      sourceSeg.el,
    ]),
    playlistSection,
    groupSection,
  ]));

  function syncPlaylists(state) {
    const playlists = Array.isArray(state.inventory?.playlists) ? state.inventory.playlists : [];
    const cur = state.settings?.rotationPlaylistName || '';
    const sig = `${cur}##${playlists.map((p) => `${p.name}:${p.items?.length || 0}`).join('|')}`;
    if (sig === lastPlaylistSig) return;
    lastPlaylistSig = sig;
    clearChildren(playlistSelect);
    if (!playlists.length) {
      playlistSelect.appendChild(el('option', { value: '', text: '未检测到 Steam WE 播放列表' }));
      return;
    }
    playlistSelect.appendChild(el('option', { value: '', text: '-- 请选择播放列表 --' }));
    for (let i = 0; i < playlists.length; i += 1) {
      const pl = playlists[i];
      const count = Array.isArray(pl.items) ? pl.items.length : 0;
      playlistSelect.appendChild(el('option', {
        value: pl.name,
        text: `${pl.name} (${count} 项)`,
      }));
    }
    playlistSelect.value = cur;
  }

  function syncGroups(state) {
    const groups = Array.isArray(state.settings?.rotationGroups) ? state.settings.rotationGroups : [];
    const activeGroupId = state.settings?.rotationGroupId || groups[0]?.id || '';
    const items = Array.isArray(state.inventory?.items) ? state.inventory.items : [];
    const activeGroup = groups.find((g) => g.id === activeGroupId) || null;
    const sig = [
      activeGroupId,
      groups.map((g) => `${g.id}:${g.name}:${(g.items || []).join(',')}`).join('|'),
      items.map((it) => it.id).join(','),
    ].join('##');
    if (sig === lastGroupSig) return;
    lastGroupSig = sig;

    clearChildren(groupSelect);
    if (!groups.length) {
      groupSelect.appendChild(el('option', { value: '', text: '暂无分组，请在下方新建' }));
      deleteGroupBtn.disabled = true;
    } else {
      deleteGroupBtn.disabled = false;
      for (let i = 0; i < groups.length; i += 1) {
        const g = groups[i];
        groupSelect.appendChild(el('option', {
          value: g.id,
          text: `${g.name} (${(g.items || []).length} 项)`,
        }));
      }
      groupSelect.value = activeGroupId;
    }

    clearChildren(groupMembersBox);
    if (!activeGroup) {
      groupMembersBox.appendChild(el('div', { class: 'ag-we-row-hint', text: '新建分组后可在此自由勾选壁纸成员' }));
      return;
    }
    const memberSet = new Set(activeGroup.items || []);
    const frag = document.createDocumentFragment();
    const limit = Math.min(items.length, 150);
    for (let i = 0; i < limit; i += 1) {
      const it = items[i];
      const cb = el('input', {
        type: 'checkbox',
        checked: memberSet.has(it.id),
        onChange: () => {
          const nextGroups = groups.map((g) => {
            if (g.id !== activeGroup.id) return g;
            const s = new Set(g.items || []);
            if (cb.checked) s.add(it.id);
            else s.delete(it.id);
            return { ...g, items: Array.from(s) };
          });
          ctx.updateSettings?.({ rotationGroups: nextGroups, rotationGroupId: activeGroup.id });
        },
      });
      frag.appendChild(el('label', { class: 'ag-we-group-member' }, [
        cb,
        el('span', { class: 'ag-we-wp-title', text: it.title || it.id }),
      ]));
    }
    if (!limit) {
      frag.appendChild(el('div', { class: 'ag-we-row-hint', text: '壁纸库暂无可选项目' }));
    }
    groupMembersBox.appendChild(frag);
  }

  function sync(state) {
    lastState = state || {};
    const s = lastState.settings || DEFAULT_SETTINGS;
    const paused = Boolean(lastState.paused);
    const reason = !s.enabled ? 'disabled' : (lastState.pauseReason || (paused ? 'manual' : ''));
    const reasonLabel = PAUSE_REASON_LABELS[reason] || (paused ? `已暂停 (${reason})` : '运行中');

    masterStatusBadge.textContent = reasonLabel;
    masterStatusBadge.className = !s.enabled
      ? 'ag-we-badge'
      : paused
        ? 'ag-we-badge is-warn'
        : 'ag-we-badge is-ok';

    pauseReasonBadge.textContent = reasonLabel;
    pauseReasonBadge.className = masterStatusBadge.className;

    enabledToggle.setValue(s.enabled !== false);
    modeSeg.setValue(s.playbackMode || 'background');
    modeHint.textContent = s.playbackMode === 'interactive'
      ? '交互响应：启用窗口鼠标/滚轮被动转发与 WASAPI 系统音频频谱捕获，动态交互更完整。'
      : '背景节能：关闭鼠标转发与音频频谱捕获，仅作为纯净动态背景，占用最低。';

    fpsCapSeg.setValue(Number(s.fpsCap) || 0);
    const tc = lastState.transcodeStatus || lastState.transcode || null;
    if (tc && tc.state === 'running') {
      transcodeWrap.style.display = 'flex';
      const pct = Math.round(clamp(Number(tc.progress) || 0, 0, 1) * 100);
      transcodeBadge.style.display = 'inline-flex';
      transcodeBadge.className = 'ag-we-badge is-accent';
      transcodeBadge.textContent = `${pct}%`;
      transcodeFill.style.width = `${Math.max(4, pct)}%`;
    } else if (tc && tc.state === 'error') {
      transcodeWrap.style.display = 'flex';
      transcodeBadge.style.display = 'inline-flex';
      transcodeBadge.className = 'ag-we-badge is-danger';
      transcodeBadge.textContent = tc.error || '转码失败';
      transcodeFill.style.width = '0%';
    } else {
      transcodeWrap.style.display = 'none';
    }

    rateSlider.setValue(s.playbackRate ?? 1.0);
    mutedToggle.setValue(s.muted !== false);
    volumeSlider.setValue(Math.round((s.volume ?? 0) * 100));

    sceneLiveToggle.setValue(s.sceneLive !== false);
    sceneFpsSeg.setValue(Number(s.sceneFps) || 30);
    sceneQualitySeg.setValue(s.sceneQuality || 'auto');
    sceneDprSeg.setValue(Number(s.sceneRenderDpr) || 1);
    sceneAaSeg.setValue(s.sceneAntiAliasing || 'off');

    const live = lastState.liveStatus || lastState.liveState || null;
    if (live?.active) {
      liveStatusBadge.className = 'ag-we-badge is-ok';
      liveStatusBadge.textContent = live.fps ? `实时 ${Math.round(live.fps)} FPS` : '实时渲染中';
    } else if (live?.loading) {
      liveStatusBadge.className = 'ag-we-badge is-accent';
      liveStatusBadge.textContent = '加载场景中...';
    } else if (live?.fallbackMode) {
      liveStatusBadge.className = 'ag-we-badge is-warn';
      liveStatusBadge.textContent = `已回退 (${live.fallbackMode})`;
    } else {
      liveStatusBadge.className = 'ag-we-badge';
      liveStatusBadge.textContent = '待命';
    }

    const failedIds = Array.isArray(s.failedLiveIds) ? s.failedLiveIds : [];
    if (failedIds.length > 0) {
      failedBanner.style.display = 'flex';
      failedText.textContent = `${failedIds.length} 个 Scene 壁纸曾触发渲染回退`;
    } else {
      failedBanner.style.display = 'none';
    }

    transSeg.setValue(s.switchTransition || 'fade');
    transDurSlider.setValue(s.transitionDurationMs ?? 420);

    pauseHiddenToggle.setValue(s.pauseOnHidden !== false);
    pauseBlurToggle.setValue(s.pauseOnBlur === true);
    pauseBatteryToggle.setValue(s.pauseOnBattery !== false);
    pauseOccludedToggle.setValue(s.pauseOnOccluded !== false);

    rotationToggle.setValue(s.rotationEnabled === true);
    const sec = Number(s.rotationIntervalSec) || 300;
    if (document.activeElement !== intervalInput) intervalInput.value = String(sec);
    for (const [presetSec, btn] of intervalChipBtns.entries()) {
      btn.classList.toggle('is-active', presetSec === sec);
    }
    orderSeg.setValue(s.rotationOrder || 'random');
    const rotSource = s.rotationSource || 'all';
    sourceSeg.setValue(rotSource);

    playlistSection.style.display = rotSource === 'playlist' ? 'flex' : 'none';
    groupSection.style.display = rotSource === 'group' ? 'flex' : 'none';
    if (rotSource === 'playlist') syncPlaylists(lastState);
    if (rotSource === 'group') syncGroups(lastState);

    const rot = lastState.rotation || null;
    if (s.rotationEnabled) {
      rotationBadge.className = 'ag-we-badge is-accent';
      const pool = rot?.poolSize ?? 0;
      const nextIn = Number.isFinite(rot?.nextInSec) ? ` · ${Math.max(0, Math.round(rot.nextInSec))}s` : '';
      rotationBadge.textContent = `${pool} 项池${nextIn}`;
    } else {
      rotationBadge.className = 'ag-we-badge';
      rotationBadge.textContent = '未开启';
    }
  }

  return {
    id: 'playback',
    el: root,
    sync,
    destroy() {
      commitDebounced.cancel();
    },
  };
}
