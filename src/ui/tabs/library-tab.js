/**
 * Library Tab: Search, Type/Favorites/Rating filters, 2-column visual wallpaper grid,
 * Drag-and-Drop custom uploader, and pinned Quick Transport Bar.
 */

import { RATING_TIERS } from '../../shared/settings-schema.js';
import {
  el,
  icon,
  clearChildren,
  formatBytes,
  TYPE_LABELS,
  RATING_LABELS,
} from '../utils.js';

const TYPE_FILTERS = ['all', 'video', 'scene', 'web', 'image', 'upload'];
const ACCEPT_EXTS = '.mp4,.webm,.mov,.mkv,.m4v,.jpg,.jpeg,.png,.webp,.gif,.avif,.bmp';

function resolvePreviewUrl(api, url) {
  if (!url) return '';
  if (typeof api?.authUrl === 'function' && !String(url).includes('token=')) {
    return api.authUrl(url);
  }
  return url;
}

function itemTypeKey(item) {
  if (!item) return 'image';
  if (item.source === 'upload' || item.own) return 'upload';
  return item.type || 'image';
}

function buildMetaTag(item) {
  const parts = [];
  if (item.height && Number(item.height) > 0) {
    parts.push(`${Math.round(Number(item.height))}p`);
  }
  if (item.fps && Number(item.fps) > 0) {
    parts.push(`${Math.round(Number(item.fps))}fps`);
  }
  if (!parts.length && item.fileSize > 0) {
    parts.push(formatBytes(item.fileSize));
  }
  if (!parts.length) {
    if (item.type === 'scene') parts.push('实时场景');
    else if (item.type === 'web') parts.push('交互网页');
    else if (item.slides && item.slides.length > 1) parts.push(`${item.slides.length} 张幻灯`);
  }
  return parts.join(' · ');
}

export function createLibraryTab(ctx, { notify } = {}) {
  let searchQuery = '';
  let activeType = 'all';
  let favOnly = false;
  let uploading = false;
  let rescanning = false;
  let lastGridSig = '';
  let lastState = null;

  const root = el('div', { class: 'ag-we-pane', dataset: { tab: 'library' } });

  /* ---------- Top Search & Filter Strip ---------- */
  const searchClearBtn = el('button', {
    type: 'button',
    class: 'ag-we-search-clear',
    title: '清除搜索',
    style: { display: 'none' },
    onClick: () => {
      searchQuery = '';
      searchInput.value = '';
      searchClearBtn.style.display = 'none';
      renderGrid(lastState, true);
    },
  }, [icon('x', 13)]);

  const searchInput = el('input', {
    type: 'text',
    class: 'ag-we-input ag-we-search-input',
    placeholder: '搜索壁纸标题、ID 或类型...',
    onInput: () => {
      searchQuery = searchInput.value.trim().toLowerCase();
      searchClearBtn.style.display = searchQuery ? 'inline-flex' : 'none';
      renderGrid(lastState, true);
    },
  });

  const searchBox = el('div', { class: 'ag-we-search-box' }, [
    el('span', { class: 'ag-we-search-ico' }, [icon('search', 14)]),
    searchInput,
    searchClearBtn,
  ]);

  const typeChips = new Map();
  const typeChipRow = el('div', { class: 'ag-we-chips' });

  for (let i = 0; i < TYPE_FILTERS.length; i += 1) {
    const key = TYPE_FILTERS[i];
    const chip = el('button', {
      type: 'button',
      class: key === activeType ? 'ag-we-chip is-active' : 'ag-we-chip',
      text: TYPE_LABELS[key] || key,
      onClick: () => {
        activeType = key;
        for (const [k, btn] of typeChips.entries()) {
          btn.classList.toggle('is-active', k === activeType);
        }
        renderGrid(lastState, true);
      },
    });
    typeChips.set(key, chip);
    typeChipRow.appendChild(chip);
  }

  const favChip = el('button', {
    type: 'button',
    class: 'ag-we-chip is-fav',
    onClick: () => {
      favOnly = !favOnly;
      favChip.classList.toggle('is-active', favOnly);
      renderGrid(lastState, true);
    },
  }, [icon('heart', 11), el('span', { text: '收藏' })]);
  typeChipRow.appendChild(favChip);

  const ratingChips = new Map();
  const ratingRow = el('div', { class: 'ag-we-chips' }, [
    el('span', { class: 'ag-we-row-hint', text: '分级：', style: { marginTop: '0', marginRight: '2px' } }),
  ]);

  for (let i = 0; i < RATING_TIERS.length; i += 1) {
    const tier = RATING_TIERS[i];
    const chip = el('button', {
      type: 'button',
      class: 'ag-we-chip is-active',
      text: RATING_LABELS[tier] || tier,
      onClick: () => {
        const cur = lastState?.settings?.filterRatings;
        const set = new Set(Array.isArray(cur) && cur.length ? cur : RATING_TIERS);
        if (set.has(tier)) {
          if (set.size <= 1) {
            notify?.('至少保留一个内容分级', 'info');
            return;
          }
          set.delete(tier);
        } else {
          set.add(tier);
        }
        ctx.updateSettings?.({ filterRatings: Array.from(set) });
      },
    });
    ratingChips.set(tier, chip);
    ratingRow.appendChild(chip);
  }

  const countBadge = el('span', { class: 'ag-we-badge', text: '0 项', style: { marginLeft: 'auto' } });
  ratingRow.appendChild(countBadge);

  const topBar = el('div', { class: 'ag-we-lib-top' }, [searchBox, typeChipRow, ratingRow]);

  /* ---------- Scrollable Grid & Upload Zone ---------- */
  const scrollWrap = el('div', { class: 'ag-we-scroll' });

  const fileInput = el('input', {
    type: 'file',
    accept: ACCEPT_EXTS,
    style: { display: 'none' },
    onChange: () => {
      const f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (f) handleUpload(f);
    },
  });

  const uploadStatusText = el('div', {
    class: 'ag-we-row-hint',
    text: '支持 MP4 / WebM / MOV / MKV / JPG / PNG / WebP / GIF / AVIF，拖放或点击上传',
  });
  const uploadProgressFill = el('div', { class: 'ag-we-progress-fill' });
  const uploadProgressWrap = el('div', {
    class: 'ag-we-progress-bar',
    style: { display: 'none', marginTop: '6px' },
  }, [uploadProgressFill]);

  const dropzone = el('div', {
    class: 'ag-we-dropzone',
    role: 'button',
    tabindex: '0',
    onClick: () => {
      if (!uploading) fileInput.click();
    },
    onKeydown: (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
        e.preventDefault();
        fileInput.click();
      }
    },
    onDragover: (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    },
    onDragleave: () => {
      dropzone.classList.remove('is-dragover');
    },
    onDrop: (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) handleUpload(f);
    },
  }, [
    el('div', { class: 'ag-we-row-text' }, [
      el('div', { class: 'ag-we-row-title', text: '导入本地动态壁纸 / 图片' }),
      uploadStatusText,
      uploadProgressWrap,
    ]),
    el('span', { class: 'ag-we-btn ag-we-btn-xs ag-we-btn-primary' }, [
      icon('upload', 12),
      el('span', { text: '选择文件' }),
    ]),
  ]);

  async function handleUpload(file) {
    if (uploading || !file) return;
    uploading = true;
    uploadProgressWrap.style.display = 'block';
    uploadProgressFill.style.width = '4%';
    uploadStatusText.textContent = `正在上传：${file.name}...`;
    try {
      const title = file.name.replace(/\.[^.]+$/, '');
      const onProg = (p) => {
        const pct = Math.max(4, Math.min(100, Math.round((Number(p) || 0) * 100)));
        uploadProgressFill.style.width = `${pct}%`;
        uploadStatusText.textContent = `正在上传 ${file.name} (${pct}%)`;
      };
      if (typeof ctx.uploadFile === 'function') {
        await ctx.uploadFile(file, title, onProg);
      } else if (typeof ctx.api?.uploadFile === 'function') {
        await ctx.api.uploadFile(file, title, onProg);
        await ctx.rescanLibrary?.();
      } else {
        throw new Error('上传接口未就绪');
      }
      uploadProgressFill.style.width = '100%';
      notify?.(`已上传壁纸「${title}」`);
    } catch (err) {
      notify?.(`上传失败：${err?.message || err}`, 'error');
    } finally {
      uploading = false;
      setTimeout(() => {
        uploadProgressWrap.style.display = 'none';
        uploadProgressFill.style.width = '0%';
        uploadStatusText.textContent = '支持 MP4 / WebM / MOV / MKV / JPG / PNG / WebP / GIF / AVIF，拖放或点击上传';
      }, 900);
    }
  }

  const gridEl = el('div', { class: 'ag-we-grid' });
  const emptyEl = el('div', { class: 'ag-we-empty', style: { display: 'none' } });

  scrollWrap.appendChild(fileInput);
  scrollWrap.appendChild(dropzone);
  scrollWrap.appendChild(gridEl);
  scrollWrap.appendChild(emptyEl);

  /* ---------- Pinned Quick Transport Bar ---------- */
  const pauseBtnIconSlot = el('span', { style: { display: 'inline-flex' } }, [icon('pause', 14)]);
  const pauseBtnLabel = el('span', { text: '暂停' });
  const pauseBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    title: '手动暂停 / 继续播放',
    onClick: () => ctx.toggleManualPause?.(),
  }, [pauseBtnIconSlot, pauseBtnLabel]);

  const peekBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    title: '透视壁纸 (Alt+Shift+P)',
    onClick: () => ctx.togglePeek?.(),
  }, [icon('eye', 13), el('span', { text: '透视' })]);

  const rescanIcon = icon('refresh', 13);
  const rescanBtn = el('button', {
    type: 'button',
    class: 'ag-we-btn ag-we-btn-xs',
    title: '重新扫描 Steam Wallpaper Engine 与本地上传库',
    onClick: async () => {
      if (rescanning) return;
      rescanning = true;
      rescanIcon.classList.add('ag-we-spin');
      rescanBtn.disabled = true;
      try {
        await ctx.rescanLibrary?.();
        notify?.('壁纸库扫描完成');
      } catch (err) {
        notify?.(`扫描失败：${err?.message || err}`, 'error');
      } finally {
        rescanning = false;
        rescanIcon.classList.remove('ag-we-spin');
        rescanBtn.disabled = false;
      }
    },
  }, [rescanIcon, el('span', { text: '扫描' })]);

  const transportBar = el('div', { class: 'ag-we-transport' }, [
    el('div', { class: 'ag-we-transport-group' }, [
      el('button', {
        type: 'button',
        class: 'ag-we-btn ag-we-btn-icon',
        title: '上一张壁纸',
        onClick: () => ctx.prevWallpaper?.(),
      }, [icon('skipPrev', 14)]),
      pauseBtn,
      el('button', {
        type: 'button',
        class: 'ag-we-btn ag-we-btn-icon',
        title: '下一张壁纸',
        onClick: () => ctx.nextWallpaper?.(),
      }, [icon('skipNext', 14)]),
    ]),
    el('div', { class: 'ag-we-transport-group' }, [peekBtn, rescanBtn]),
  ]);

  root.appendChild(topBar);
  root.appendChild(scrollWrap);
  root.appendChild(transportBar);

  function buildCard(item, { isSelected, isFav, isFailed }) {
    const typeKey = itemTypeKey(item);
    const thumbWrap = el('div', { class: 'ag-we-wp-thumb-wrap' });
    if (item.schemeColor) {
      thumbWrap.style.background = `linear-gradient(135deg, ${item.schemeColor}, rgba(15, 23, 42, 0.72))`;
    }

    const rawPreview = item.previewUrl || (item.type === 'image' ? item.mediaUrl : '');
    const previewSrc = resolvePreviewUrl(ctx.api, rawPreview);
    if (previewSrc) {
      const img = el('img', {
        class: 'ag-we-wp-thumb',
        src: previewSrc,
        alt: item.title || item.id,
        loading: 'lazy',
        decoding: 'async',
      });
      img.addEventListener('error', () => {
        img.style.display = 'none';
      });
      thumbWrap.appendChild(img);
    }

    const badges = [
      el('span', {
        class: 'ag-we-wp-type',
        dataset: { type: typeKey },
        text: TYPE_LABELS[typeKey] || typeKey,
      }),
    ];
    if (isSelected) {
      badges.push(el('span', { class: 'ag-we-wp-active-pill', text: '使用中' }));
    }
    thumbWrap.appendChild(el('div', { class: 'ag-we-wp-badge-row' }, badges));

    const actionRow = el('div', { class: 'ag-we-wp-actions' });
    const favBtn = el('button', {
      type: 'button',
      class: isFav ? 'ag-we-wp-icon-btn is-fav' : 'ag-we-wp-icon-btn',
      title: isFav ? '取消收藏' : '加入收藏',
      onClick: (e) => {
        e.stopPropagation();
        ctx.toggleFavorite?.(item.id);
      },
    }, [icon(isFav ? 'heartFilled' : 'heart', 12)]);
    actionRow.appendChild(favBtn);

    if (item.own || item.source === 'upload') {
      let armed = false;
      let armTimer = null;
      const delBtn = el('button', {
        type: 'button',
        class: 'ag-we-wp-icon-btn',
        title: '删除此本地上传壁纸',
      }, [icon('trash', 12)]);

      const disarm = () => {
        armed = false;
        if (armTimer) {
          clearTimeout(armTimer);
          armTimer = null;
        }
        delBtn.classList.remove('is-armed');
        clearChildren(delBtn);
        delBtn.appendChild(icon('trash', 12));
      };

      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!armed) {
          armed = true;
          delBtn.classList.add('is-armed');
          clearChildren(delBtn);
          delBtn.textContent = '确认删?';
          armTimer = setTimeout(disarm, 3500);
          return;
        }
        disarm();
        try {
          await ctx.deleteUpload?.(item.id);
          notify?.(`已删除「${item.title || item.id}」`);
        } catch (err) {
          notify?.(`删除失败：${err?.message || err}`, 'error');
        }
      });
      actionRow.appendChild(delBtn);
    }
    thumbWrap.appendChild(actionRow);

    const metaStr = buildMetaTag(item);
    if (metaStr) {
      thumbWrap.appendChild(el('span', { class: 'ag-we-wp-meta-tag', text: metaStr }));
    }

    const infoChildren = [el('span', { class: 'ag-we-wp-title', text: item.title || item.id })];
    if (isFailed) {
      infoChildren.push(el('span', {
        class: 'ag-we-wp-warn-dot',
        title: '此 Scene 实时渲染曾触发回退，可在「播放性能」中重试',
      }));
    }

    return el('article', {
      class: isSelected ? 'ag-we-wp-card is-selected' : 'ag-we-wp-card',
      title: `${item.title || item.id} (${TYPE_LABELS[typeKey] || typeKey})`,
      onClick: () => ctx.selectWallpaper?.(item.id),
    }, [thumbWrap, el('div', { class: 'ag-we-wp-info' }, infoChildren)]);
  }

  function renderGrid(state, force = false) {
    if (!state) return;
    const settings = state.settings || {};
    const items = Array.isArray(state.inventory?.items) ? state.inventory.items : [];
    const favSet = new Set(Array.isArray(settings.favorites) ? settings.favorites : []);
    const failSet = new Set(Array.isArray(settings.failedLiveIds) ? settings.failedLiveIds : []);
    const allowedRatings = new Set(
      Array.isArray(settings.filterRatings) && settings.filterRatings.length
        ? settings.filterRatings
        : RATING_TIERS,
    );
    const activeId = settings.wallpaperId || state.currentItem?.id || '';

    for (const [tier, chip] of ratingChips.entries()) {
      chip.classList.toggle('is-active', allowedRatings.has(tier));
    }

    const filtered = [];
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (!it) continue;
      const tKey = itemTypeKey(it);
      if (activeType !== 'all' && tKey !== activeType) continue;
      if (favOnly && !favSet.has(it.id)) continue;
      const rating = it.contentRating || 'unrated';
      if (!allowedRatings.has(rating)) continue;
      if (searchQuery) {
        const hay = `${it.title || ''} ${it.id || ''} ${TYPE_LABELS[tKey] || tKey}`.toLowerCase();
        if (!hay.includes(searchQuery)) continue;
      }
      filtered.push(it);
    }

    countBadge.textContent = `${filtered.length} / ${items.length}`;

    const sig = [
      activeId,
      activeType,
      favOnly ? '1' : '0',
      searchQuery,
      Array.from(allowedRatings).sort().join(','),
      Array.from(favSet).sort().join(','),
      Array.from(failSet).sort().join(','),
      filtered.map((x) => `${x.id}:${x.previewUrl || ''}`).join('|'),
    ].join('##');

    if (!force && sig === lastGridSig) return;
    lastGridSig = sig;

    clearChildren(gridEl);
    if (!filtered.length) {
      gridEl.style.display = 'none';
      emptyEl.style.display = 'flex';
      clearChildren(emptyEl);
      emptyEl.appendChild(icon('wallpaper', 26));
      emptyEl.appendChild(el('div', {
        text: items.length
          ? '没有符合当前筛选条件的壁纸'
          : '暂未扫描到 Steam Wallpaper Engine 或本地上传壁纸',
      }));
      emptyEl.appendChild(el('button', {
        type: 'button',
        class: 'ag-we-btn ag-we-btn-primary ag-we-btn-xs',
        text: items.length ? '重置筛选条件' : '立即扫描壁纸库',
        onClick: () => {
          if (items.length) {
            searchQuery = '';
            searchInput.value = '';
            searchClearBtn.style.display = 'none';
            activeType = 'all';
            favOnly = false;
            favChip.classList.remove('is-active');
            for (const [k, btn] of typeChips.entries()) btn.classList.toggle('is-active', k === 'all');
            ctx.updateSettings?.({ filterRatings: [...RATING_TIERS] });
            renderGrid(lastState, true);
          } else {
            rescanBtn.click();
          }
        },
      }));
      return;
    }

    emptyEl.style.display = 'none';
    gridEl.style.display = 'grid';
    const frag = document.createDocumentFragment();
    for (let i = 0; i < filtered.length; i += 1) {
      const it = filtered[i];
      frag.appendChild(buildCard(it, {
        isSelected: it.id === activeId,
        isFav: favSet.has(it.id),
        isFailed: failSet.has(it.id),
      }));
    }
    gridEl.appendChild(frag);
  }

  function sync(state) {
    lastState = state || {};
    const paused = Boolean(lastState.manualPaused || lastState.paused);
    const peek = Boolean(lastState.peekMode ?? lastState.peek);

    clearChildren(pauseBtnIconSlot);
    pauseBtnIconSlot.appendChild(icon(paused ? 'play' : 'pause', 13));
    pauseBtnLabel.textContent = paused ? '继续' : '暂停';
    pauseBtn.classList.toggle('ag-we-btn-primary', paused);
    peekBtn.classList.toggle('ag-we-btn-primary', peek);

    renderGrid(lastState, false);
  }

  return {
    id: 'library',
    el: root,
    sync,
    destroy() {},
  };
}
