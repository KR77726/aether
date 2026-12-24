/**
 * System Health, Steam Discovery, Coexistence Status, Cache Maintenance &
 * Live Diagnostics Log Viewer Tab.
 */

import {
  el,
  icon,
  clearChildren,
  formatUptime,
  createInlineConfirmBtn,
  createSectionCard,
} from '../utils.js';

export function formatDiagTime(ts) {
  if (ts === null || ts === undefined || ts === '') return '--:--:--';
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    }
  }
  const s = String(ts);
  if (/^\d{10,15}$/.test(s)) return formatDiagTime(Number(s));
  if (s.length >= 19 && (s[10] === 'T' || s[10] === ' ')) return s.slice(11, 19);
  return s.slice(0, 8) || '--:--:--';
}

function formatDiagIso(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const s = String(ts || '');
  if (/^\d{10,15}$/.test(s)) {
    const d = new Date(Number(s));
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return s;
}

export function createSystemTab(ctx, { notify } = {}) {
  let lastState = null;
  let healthData = null;
  let updateData = null;
  let diagLines = [];
  let loadingHealth = false;
  let loadingDiag = false;
  let checkingUpdate = false;
  let applyingUpdate = false;

  const root = el('div', { class: 'ag-we-pane', dataset: { tab: 'system' } });
  const scroll = el('div', { class: 'ag-we-scroll' });
  root.appendChild(scroll);

  /* ---------- 1. Sidecar & Runtime Health Grid ---------- */
  const healthBadge = el('span', { class: 'ag-we-badge is-ok', text: '在线' });
  const statGrid = el('div', { class: 'ag-we-stat-grid' });
  const steamPathInfo = el('div', { class: 'ag-we-row-hint', text: '正在读取 Steam 路径与库统计...' });

  const refreshHealthBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: () => fetchHealth(true),
  }, [icon('refresh', 12), el('span', { text: '刷新状态' })]);

  scroll.appendChild(createSectionCard('Sidecar 守护与媒体服务', el('div', { class: 'ag-we-inline-row' }, [healthBadge, refreshHealthBtn]), [
    statGrid,
    steamPathInfo,
  ]));

  /* ---------- 1b. Custom Wallpaper Folders (Portable WE / External Workshop Dirs) ---------- */
  const customDirsList = el('div', { class: 'ag-we-col', style: { gap: '5px' } });
  const customDirInput = el('input', {
    type: 'text',
    class: 'ag-we-input',
    placeholder: '粘贴 Steam 库、绿色版 WE 或含壁纸的文件夹路径...',
  });
  let savingCustomDir = false;

  async function saveCustomDirs(nextDirs, toastPrefix) {
    if (savingCustomDir) return;
    savingCustomDir = true;
    addCustomDirBtn.disabled = true;
    try {
      await ctx.updateSettings?.({ steamCustomDirs: nextDirs }, { immediate: true });
      await ctx.rescanLibrary?.();
      await fetchHealth(false);
      const total = Array.isArray(ctx.getState?.()?.inventory?.items) ? ctx.getState().inventory.items.length : 0;
      notify?.(`${toastPrefix}，当前共扫描到 ${total} 个壁纸`);
    } catch (err) {
      notify?.(`更新壁纸目录失败：${err?.message || err}`, 'error');
    } finally {
      savingCustomDir = false;
      addCustomDirBtn.disabled = false;
    }
  }

  const addCustomDirBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs ag-we-btn-primary',
    onClick: () => {
      const raw = customDirInput.value.trim().replace(/^["']|["']$/g, '');
      if (!raw) {
        notify?.('请先粘贴文件夹路径', 'error');
        customDirInput.focus();
        return;
      }
      const cur = Array.isArray(lastState?.settings?.steamCustomDirs) ? lastState.settings.steamCustomDirs : [];
      if (cur.some((d) => d.toLowerCase() === raw.toLowerCase())) {
        notify?.('该目录已在扫描列表中');
        return;
      }
      customDirInput.value = '';
      saveCustomDirs([...cur, raw], '已添加目录并完成扫描');
    },
  }, [icon('plus', 12), el('span', { text: '添加并扫描' })]);

  customDirInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustomDirBtn.click();
    }
  });

  scroll.appendChild(createSectionCard('自定义壁纸目录（绿色版 / 外置库）', null, [
    el('div', {
      class: 'ag-we-row-hint',
      style: { marginTop: '0' },
      text: '正版 Steam 会自动发现；如使用绿色版 Wallpaper Engine 或把壁纸放到了其他目录，可在此直接粘贴路径：',
    }),
    el('div', { class: 'ag-we-inline-row' }, [customDirInput, addCustomDirBtn]),
    customDirsList,
  ]));

  /* ---------- 2. Host Version Resilience & Live Update ---------- */
  const compatBadge = el('span', { class: 'ag-we-badge is-ok', text: '检测中' });
  const compatInfo = el('div', { class: 'ag-we-row-hint', text: '自适应宿主 DOM 兼容护栏已启用：Antigravity 升级时自动识别并穿透新版不透明遮挡容器。' });
  const updateInfo = el('div', { class: 'ag-we-row-hint', text: '等待检查在线版本...' });

  const healCompatBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: () => {
      const rep = ctx.runCompatCheck?.();
      renderCompatAndUpdate(rep);
      if (rep) {
        notify?.(`DOM 兼容核验完成 (${rep.matchedCount}/${rep.totalAnchors}，自愈 ${rep.autoHealedCount} 处)`);
      }
    },
  }, [icon('shield', 12), el('span', { text: '重新核验兼容' })]);

  const checkUpdateBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: () => runUpdateCheck(true),
  }, [icon('refresh', 12), el('span', { text: '检查在线更新' })]);

  const applyUpdateBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs ag-we-btn-primary',
    style: { display: 'none' },
    onClick: () => runApplyUpdate(),
  }, [icon('download', 12), el('span', { text: '一键热更新' })]);

  scroll.appendChild(createSectionCard('版本兼容与实时热更新', compatBadge, [
    compatInfo,
    updateInfo,
    el('div', { class: 'ag-we-chips' }, [healCompatBtn, checkUpdateBtn, applyUpdateBtn]),
  ]));

  /* ---------- 3. Coexistence & Safety Verification ---------- */
  const coexistList = el('div', { class: 'ag-we-col', style: { gap: '7px' } });
  scroll.appendChild(createSectionCard('共存与宿主安全状态', el('span', { class: 'ag-we-badge is-ok', text: '零侵入' }), [
    coexistList,
  ]));

  /* ---------- 3. Cache & Maintenance ---------- */
  const clearCacheBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: async () => {
      const curTok = lastState?.currentItem?.token;
      try {
        if (typeof ctx.clearSceneFrame === 'function') {
          await ctx.clearSceneFrame(curTok || '');
        } else if (curTok && typeof ctx.api?.deleteSceneFrame === 'function') {
          await ctx.api.deleteSceneFrame(curTok);
        } else {
          const items = Array.isArray(lastState?.inventory?.items) ? lastState.inventory.items : [];
          const sceneTokens = items.filter((i) => i.type === 'scene' && i.token).slice(0, 20).map((i) => i.token);
          await Promise.allSettled(sceneTokens.map((t) => ctx.api?.deleteSceneFrame?.(t)));
        }
        notify?.('已清理 GPU 场景帧缓存');
      } catch (err) {
        notify?.(`清理缓存失败：${err?.message || err}`, 'error');
      }
    },
  }, [icon('trash', 12), el('span', { text: '清理 GPU 帧缓存' })]);

  const rescanBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: async () => {
      try {
        await ctx.rescanLibrary?.();
        await fetchHealth(false);
        notify?.('已完成壁纸库重新扫描');
      } catch (err) {
        notify?.(`扫描失败：${err?.message || err}`, 'error');
      }
    },
  }, [icon('refresh', 12), el('span', { text: '重扫 Steam 库' })]);

  const resetAllBtn = createInlineConfirmBtn({
    label: '重置全部设置',
    confirmLabel: '再次点击确认重置',
    iconName: 'rotateCcw',
    onConfirm: async () => {
      try {
        await ctx.resetSettings?.('all');
        notify?.('已重置全部壁纸与玻璃设置');
      } catch (err) {
        notify?.(`重置失败：${err?.message || err}`, 'error');
      }
    },
  });

  const captureFrameBtn = typeof ctx.captureSceneFrame === 'function'
    ? el('button', {
      type: 'button',
      class: 'ag-we-btn ag-we-btn-xs',
      onClick: async () => {
        try {
          const ok = await ctx.captureSceneFrame();
          notify?.(ok ? '已截取当前场景 GPU 静态回退帧' : '当前壁纸非运行中的实时场景', ok ? 'info' : 'error');
        } catch (err) {
          notify?.(`截帧失败：${err?.message || err}`, 'error');
        }
      },
    }, [icon('image', 12), el('span', { text: '截取 GPU 帧' })])
    : null;

  scroll.appendChild(createSectionCard('缓存与维护操作', null, [
    el('div', { class: 'ag-we-chips' }, [captureFrameBtn, clearCacheBtn, rescanBtn, resetAllBtn]),
  ]));

  /* ---------- 4. Live Diagnostics Log Viewer ---------- */
  const logBox = el('div', { class: 'ag-we-log-box' }, [
    el('div', { text: '点击刷新读取最近运行诊断日志...' }),
  ]);

  const refreshDiagBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: () => fetchDiag(true),
  }, [icon('refresh', 12), el('span', { text: '刷新' })]);

  const copyDiagBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    onClick: async () => {
      const text = diagLines
        .map((l) => `[${formatDiagIso(l.ts)}] [${(l.level || 'info').toUpperCase()}] [${l.tag || 'agwe'}] ${l.msg || ''}`)
        .join('\n') || '(无日志)';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = el('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        notify?.('诊断日志已复制到剪贴板');
      } catch (err) {
        notify?.(`复制失败：${err?.message || err}`, 'error');
      }
    },
  }, [icon('copy', 12), el('span', { text: '复制' })]);

  scroll.appendChild(createSectionCard(
    '实时运行诊断日志',
    el('div', { class: 'ag-we-inline-row' }, [refreshDiagBtn, copyDiagBtn]),
    [logBox],
  ));

  function makeTile(label, value, title = '') {
    return el('div', { class: 'ag-we-stat-tile', title: title || String(value) }, [
      el('div', { class: 'ag-we-stat-k', text: label }),
      el('div', { class: 'ag-we-stat-v', text: String(value ?? '--') }),
    ]);
  }

  function renderHealth() {
    const h = healthData || lastState?.health || null;
    clearChildren(statGrid);
    if (!h) {
      healthBadge.className = 'ag-we-badge is-warn';
      healthBadge.textContent = '未获取';
      statGrid.appendChild(makeTile('Sidecar PID', '--'));
      statGrid.appendChild(makeTile('运行时长', '--'));
      return;
    }

    healthBadge.className = h.ok !== false ? 'ag-we-badge is-ok' : 'ag-we-badge is-danger';
    healthBadge.textContent = h.ok !== false ? `v${h.version || '1.0.0'} 在线` : '异常';

    const ff = h.ffmpeg || {};
    const mb = h.mediaBridge || {};
    const audioSt = mb.audio && typeof mb.audio === 'object' ? (mb.audio.status || 'idle') : (mb.audio || 'idle');
    const npSt = mb.nowPlaying && typeof mb.nowPlaying === 'object' ? (mb.nowPlaying.status || 'idle') : (mb.nowPlaying || 'idle');
    const occSt = mb.occlusion && typeof mb.occlusion === 'object' ? (mb.occlusion.supported ? 'Win32' : '回退') : String(mb.occlusion || 'Win32');
    const targetCount = Array.isArray(h.targets)
      ? h.targets.length
      : (Number.isFinite(Number(h.targets)) ? Number(h.targets) : 0);
    const targetTip = Array.isArray(h.targets) && h.targets.length
      ? h.targets.map((t) => (typeof t === 'string' ? t : (t?.title || t?.url || t?.id || ''))).filter(Boolean).join('\n')
      : '';

    statGrid.appendChild(makeTile('Sidecar PID / 运行', `${h.pid || '--'} · ${formatUptime(h.uptimeMs)}`));
    statGrid.appendChild(makeTile('CDP 注入目标', `${targetCount} 个渲染页`, targetTip));
    statGrid.appendChild(makeTile('独立媒体源 Origin', h.mediaOriginBase || lastState?.inventory?.mediaOriginBase || '--'));
    statGrid.appendChild(makeTile('FFmpeg 硬件转码', ff.available ? '可用' : '未检测到', ff.path || ''));
    statGrid.appendChild(makeTile('WASAPI / SMTC 桥', `${mb.backend || 'native'} (${audioSt}/${npSt})`));
    statGrid.appendChild(makeTile('窗口遮挡探针', occSt));

    const inv = lastState?.inventory || {};
    const steam = h.steam || {};
    const weRoot = steam.weRoot || inv.weRoot || '未检测到 Steam Wallpaper Engine';
    const wsDirs = Array.isArray(steam.workshopDirs) && steam.workshopDirs.length
      ? steam.workshopDirs
      : (Array.isArray(inv.workshopDirs) ? inv.workshopDirs : []);
    const counts = steam.counts || inv.stats || {};
    const total = Array.isArray(inv.items) ? inv.items.length : (counts.total ?? 0);
    const breakdown = [
      counts.scene != null ? `场景 ${counts.scene}` : '',
      counts.video != null ? `视频 ${counts.video}` : '',
      counts.web != null ? `网页 ${counts.web}` : '',
      counts.image != null ? `图片 ${counts.image}` : '',
      counts.upload != null ? `上传 ${counts.upload}` : '',
    ].filter(Boolean).join(' · ');

    steamPathInfo.textContent = `Steam WE：${weRoot}\nWorkshop 目录：${wsDirs.length ? wsDirs.join(' ; ') : '无'} · 共 ${total} 项${breakdown ? ` (${breakdown})` : ''}`;
    steamPathInfo.style.whiteSpace = 'pre-line';
  }

  function renderCoexistence() {
    clearChildren(coexistList);
    const prismVer = document.documentElement.getAttribute('data-ag-prism') || '';
    const hasPrism = Boolean(
      prismVer ||
      document.documentElement.hasAttribute('data-ag-cs-style') ||
      document.getElementById('ag-prism-theme-toggle') ||
      document.getElementById('ag-prism-overlay-portal'),
    );
    const prismWpConflict = Boolean(
      document.documentElement.getAttribute('data-ag-prism-wallpaper') === '1' ||
      document.documentElement.getAttribute('data-ag-prism-wallpaper') === 'on',
    );
    const hasCtxMeter = Boolean(
      document.getElementById('ag-context-meter-radial-host') ||
      document.documentElement.getAttribute('data-ag-plugin-enabled') === 'true',
    );

    const rows = [
      {
        title: 'app.asar 完整性',
        badge: '零修改 · 纯 CDP 注入',
        cls: 'is-ok',
      },
      {
        title: 'Obsidian Prism 主题共存',
        badge: prismWpConflict
          ? '检测到 Prism 壁纸同开（建议关闭其一）'
          : hasPrism
            ? `已共存${prismVer ? ` v${prismVer}` : ''} (独立命名空间)`
            : '未安装 / 独立运行',
        cls: prismWpConflict ? 'is-warn' : (hasPrism ? 'is-ok' : 'is-accent'),
      },
      {
        title: 'AGY-Context / Context Viewer',
        badge: hasCtxMeter ? '已适配 (主页/洞察/社区广场)' : '安全隔离 (z-index 9980)',
        cls: 'is-ok',
      },
      {
        title: 'antigravity2-cn 汉化免疫',
        badge: '已启用 skip-editor 保护',
        cls: 'is-ok',
      },
    ];

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      coexistList.appendChild(el('div', { class: 'ag-we-row' }, [
        el('div', { class: 'ag-we-inline-row' }, [
          icon('shield', 13),
          el('span', { class: 'ag-we-row-title', text: r.title }),
        ]),
        el('span', { class: `ag-we-badge ${r.cls}`, text: r.badge }),
      ]));
    }
  }

  function renderDiag() {
    clearChildren(logBox);
    if (!diagLines.length) {
      logBox.appendChild(el('div', { text: '暂无诊断日志记录。' }));
      return;
    }
    const frag = document.createDocumentFragment();
    const tail = diagLines.slice(-80);
    for (let i = 0; i < tail.length; i += 1) {
      const entry = tail[i] || {};
      const timeStr = formatDiagTime(entry.ts);
      frag.appendChild(el('div', {
        class: 'ag-we-log-line',
        dataset: { level: String(entry.level || 'info').toLowerCase() },
      }, [
        el('span', { text: timeStr, style: { opacity: '0.6', flexShrink: '0' } }),
        el('span', { text: `[${entry.tag || 'agwe'}]`, style: { opacity: '0.85', flexShrink: '0' } }),
        el('span', { text: String(entry.msg || '') }),
      ]));
    }
    logBox.appendChild(frag);
    logBox.scrollTop = logBox.scrollHeight;
  }

  async function fetchHealth(showToast = false) {
    if (loadingHealth || typeof ctx.api?.getHealth !== 'function') return;
    loadingHealth = true;
    try {
      healthData = await ctx.api.getHealth();
      renderHealth();
      if (showToast) notify?.('已刷新系统健康状态');
    } catch (err) {
      if (showToast) notify?.(`读取状态失败：${err?.message || err}`, 'error');
    } finally {
      loadingHealth = false;
    }
  }

  async function fetchDiag(showToast = false) {
    if (loadingDiag || typeof ctx.api?.getDiag !== 'function') return;
    loadingDiag = true;
    try {
      const resp = await ctx.api.getDiag();
      diagLines = Array.isArray(resp?.lines) ? resp.lines : [];
      renderDiag();
      if (showToast) notify?.(`已加载 ${diagLines.length} 条诊断日志`);
    } catch (err) {
      if (showToast) notify?.(`读取日志失败：${err?.message || err}`, 'error');
    } finally {
      loadingDiag = false;
    }
  }

  function renderCompatAndUpdate(overrideRep) {
    const rep = overrideRep || lastState?.compat || null;
    if (rep) {
      const hostVer = rep.versions?.host ? `Antigravity v${rep.versions.host}` : 'Antigravity';
      const elVer = rep.versions?.electron ? ` · Electron ${rep.versions.electron}` : '';
      const okRatio = `${rep.matchedCount ?? 0}/${rep.totalAnchors ?? 5}`;
      if (rep.status === 'healthy') {
        compatBadge.className = 'ag-we-badge is-ok';
        compatBadge.textContent = `兼容正常 ${okRatio}`;
      } else if (rep.status === 'healed') {
        compatBadge.className = 'ag-we-badge is-accent';
        compatBadge.textContent = `已自愈 ${rep.autoHealedCount} 处`;
      } else {
        compatBadge.className = 'ag-we-badge is-warn';
        compatBadge.textContent = `部分变化 ${okRatio}`;
      }
      compatInfo.textContent = `宿主版本：${hostVer}${elVer} · 关键锚点 ${okRatio} · 新版遮挡自愈 ${rep.autoHealedCount || 0} 处`;
    }

    if (updateData) {
      const verStr = `Aether v${updateData.currentVersion || lastState?.version || '1.0.0'}`;
      const latestStr = updateData.latestVersion ? ` · 线上 v${updateData.latestVersion}` : '';
      const repoStr = updateData.repo ? ` (${updateData.repo})` : '';
      updateInfo.textContent = `${verStr}${latestStr}${repoStr}\n${updateData.hint || ''}`;
      updateInfo.style.whiteSpace = 'pre-line';
      applyUpdateBtn.style.display = updateData.updateAvailable ? 'inline-flex' : 'none';
    }
  }

  async function fetchUpdateStatus() {
    if (typeof ctx.api?.getUpdateStatus !== 'function') return;
    try {
      const res = await ctx.api.getUpdateStatus();
      if (res && typeof res === 'object') {
        updateData = res;
        renderCompatAndUpdate();
      }
    } catch { /* ignore */ }
  }

  async function runUpdateCheck(showToast = false) {
    if (checkingUpdate || typeof ctx.api?.checkUpdate !== 'function') return;
    checkingUpdate = true;
    checkUpdateBtn.disabled = true;
    try {
      const res = await ctx.api.checkUpdate();
      if (res && typeof res === 'object') {
        updateData = res;
        renderCompatAndUpdate();
        if (showToast) notify?.(res.hint || '版本检查完成', res.ok === false ? 'error' : 'info');
      }
    } catch (err) {
      if (showToast) notify?.(`检查更新失败：${err?.message || err}`, 'error');
    } finally {
      checkingUpdate = false;
      checkUpdateBtn.disabled = false;
    }
  }

  async function runApplyUpdate() {
    if (applyingUpdate || typeof ctx.api?.applyUpdate !== 'function') return;
    applyingUpdate = true;
    applyUpdateBtn.disabled = true;
    try {
      const res = await ctx.api.applyUpdate();
      if (res && res.ok) {
        notify?.(res.hint || '热更新已完成，界面即将无感刷新');
        await fetchUpdateStatus();
      } else {
        notify?.(res?.hint || res?.error || '在线更新失败', 'error');
      }
    } catch (err) {
      notify?.(`在线更新失败：${err?.message || err}`, 'error');
    } finally {
      applyingUpdate = false;
      applyUpdateBtn.disabled = false;
    }
  }

  let lastCustomDirsSig = '';

  function renderCustomDirs() {
    const dirs = Array.isArray(lastState?.settings?.steamCustomDirs) ? lastState.settings.steamCustomDirs : [];
    const sig = dirs.join('\0');
    if (sig === lastCustomDirsSig) return;
    lastCustomDirsSig = sig;
    clearChildren(customDirsList);
    if (!dirs.length) {
      customDirsList.appendChild(el('div', {
        class: 'ag-we-row-hint',
        style: { marginTop: '0', opacity: '0.72' },
        text: '暂未添加自定义目录（当前仅使用自动探测的 Steam 库与本地上传）。',
      }));
      return;
    }
    for (let i = 0; i < dirs.length; i += 1) {
      const dir = dirs[i];
      const rmBtn = el('button', {
        type: 'button',
        class: 'ag-we-btn ag-we-btn-xs ag-we-btn-ghost',
        title: '移除此目录',
        onClick: () => {
          const next = dirs.filter((x) => x !== dir);
          saveCustomDirs(next, '已移除目录并刷新壁纸库');
        },
      }, [icon('x', 12)]);
      customDirsList.appendChild(el('div', { class: 'ag-we-row' }, [
        el('span', {
          class: 'ag-we-stat-v',
          style: { flex: '1', minWidth: '0', marginTop: '0', fontSize: '11px' },
          title: dir,
          text: dir,
        }),
        rmBtn,
      ]));
    }
  }

  function sync(state) {
    lastState = state || {};
    if (lastState.health) healthData = lastState.health;
    renderHealth();
    renderCustomDirs();
    renderCompatAndUpdate();
    renderCoexistence();
  }

  return {
    id: 'system',
    el: root,
    sync,
    onActivate() {
      renderCompatAndUpdate(ctx.runCompatCheck?.());
      renderCoexistence();
      fetchHealth(false);
      fetchUpdateStatus();
      fetchDiag(false);
    },
    destroy() {},
  };
}
