/* ============================================================
 * 剪影 · 灵感收藏站 — 桌面版视图逻辑（薄层）
 * 只负责：init/boot、时间线渲染模板（月份分隔/置顶/分页/高亮）、
 * 桌面专属交互（登录屏、拖拽配图、鼠标光晕、回到顶部、设置弹窗）。
 * 状态、筛选/分页、编辑器、草稿、保存/删除/置顶、灯箱/图墙、
 * 那年今日/日历/导出、快捷键等共享逻辑全部在 app-core.js。
 * 加载顺序：common.js → api.js → app-core.js → app-desktop.js
 * 注意：不要在本文件重复声明 core 已暴露的变量/函数（同页全局作用域）。
 * ============================================================ */

'use strict';

/* ---------------- 登录 / 启动 ---------------- */
function init() {
  if (DiaryAPI.getToken()) {
    boot();
  } else {
    $('#loginScreen').classList.remove('hidden');
    $('#app').classList.add('hidden');
  }
  bindEvents();
}

async function boot() {
  setLoading(true);
  try {
    await DiaryAPI.test();
    $('#loginScreen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    await loadData();
    toast('已连接数据仓库', true);
  } catch (err) {
    // 任何失败都要把登录屏亮出来：之前只处理 401/403，像 404（fine-grained token 没勾 diary-data）
    // 或断网、跨域失败时两屏都是 hidden → 白屏，用户连重新粘贴 token 的入口都没有
    $('#loginScreen').classList.remove('hidden');
    $('#app').classList.add('hidden');
    const st = $('#settings'); if (st) st.classList.add('hidden');
    if (err.status === 401) setLoginMsg('Token 无效或已过期，请重新粘贴');
    else if (err.status === 403) setLoginMsg('Token 无权限（或触发限流）：' + err.message);
    else if (err.status === 404) setLoginMsg('找不到数据仓库 diary-data：请确认 token 已勾选该仓库的 Contents 读写权限');
    else setLoginMsg('连接失败：' + (err.message || err));
  } finally {
    setLoading(false);
  }
}

/* ---------------- 渲染：月份分隔 + 置顶区 + 分页 + 搜索高亮 ---------------- */
function render() {
  const { all, shown } = prepareList();          // core: 过滤 + 排序(置顶优先) + 分页切片
  const timeline = $('#timeline');
  const empty = $('#emptyState');
  if (!timeline) return;

  if (!all.length) {
    timeline.innerHTML = '';
    if (empty) {
      empty.innerHTML = emptyStateHtml();          // core: 空仓库引导 / 筛选无结果提示
      empty.classList.remove('hidden');
    }
    state.imageSequence = [];
    updateStats();
    return;
  }
  if (empty) empty.classList.add('hidden');

  // 按「置顶区 / 各个月份」分段：每段 = 吸顶分隔标题 + 多列卡片容器
  // （月份分隔若留在多列流里会被拆散到不同列，所以多列样式移到 .timeline-cols 上）
  let html = filterBarHtml();
  const sections = [];
  let cur = null;
  shown.forEach((e, i) => {
    if (e.pinned) {
      if (!cur || cur.kind !== 'pinned') { cur = { kind: 'pinned', month: '', items: [] }; sections.push(cur); }
    } else {
      const m = monthKeyOf(e.name);
      if (!cur || cur.kind !== 'month' || cur.month !== m) { cur = { kind: 'month', month: m, items: [] }; sections.push(cur); }
    }
    cur.items.push({ e, i });
  });
  for (const sec of sections) {
    const head = sec.kind === 'pinned'
      ? '<div class="month-sep pinned-sep"><span>📌 置顶</span></div>'
      : `<div class="month-sep" data-month="${sec.month}"><span>${sec.month.replace('-', ' 年 ')} 月</span></div>`;
    html += `<section class="month-block${sec.kind === 'pinned' ? ' pinned-block' : ''}"${sec.kind === 'pinned' ? '' : ` data-month="${sec.month}"`}>` +
      head + '<div class="timeline-cols">' +
      sec.items.map(({ e, i }) => renderCard(e, Math.min(i, 12) * 45)).join('') +
      '</div></section>';
  }
  html += loadMoreHtml(all.length, shown.length); // core: 「加载更多（还有 N 条）」按钮
  timeline.innerHTML = html;

  state.imageSequence = buildImageSequence(shown);
  updateStats();
  autoUncollapseShortNotes(timeline);
  lazyLoadImages(timeline);
  applySearchHighlight(timeline);                // core: 搜索命中 <mark class="hl">
}

function renderCard(entry, delay) {
  const t = typeInfo(entry.type);
  const md = moodInfo(entry.mood);
  const tags = entry.tags.map(tg =>
    `<span class="tag${state.filterTags.has(tg) ? ' active' : ''}" data-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</span>`
  ).join('');
  const source = entry.type === 'quote' && entry.source
    ? `<div class="entry-source">${escapeHtml(entry.source)}</div>` : '';
  const bodyHtml = renderMarkdown(entry.body || '', entry.path);
  // 时间只显示 HH:mm（日期由月份分隔/卡片 data-day/日历承担）；兼容同秒冲突的 -N 后缀文件名
  const tm = entry.name.match(/-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.md$/);
  const timeStr = tm ? `${tm[1]}:${tm[2]}` : '';

  // 纯文字笔记：默认收起（限高 + 展开按钮），手动展开过的保持展开；带图笔记保持完整
  const hasImg = /!\[[^\]]*\]\([^)]+\)/.test(entry.body || '');
  const expanded = !hasImg && state.expandedIds.has(entry.name);
  const bodyHtmlFinal = hasImg
    ? `<div class="entry-body">${bodyHtml}</div>`
    : `<div class="entry-body${expanded ? '' : ' entry-body-collapsed'}">${bodyHtml}</div><button class="entry-toggle" data-toggle="${expanded ? 'collapse' : 'expand'}">${expanded ? '收起' : '展开'}</button>`;

  return `<article class="entry-card${entry.pinned ? ' pinned' : ''}${state.restoredId === entry.path ? ' restoring' : ''}" data-id="${escapeHtml(entry.name)}" data-day="${dayKeyOf(entry.name)}" data-month="${monthKeyOf(entry.name)}" data-type="${escapeHtml(entry.type)}" style="--type-color:${t.color};animation-delay:${Math.min(delay, 420)}ms">
    <div class="entry-head">
      <span class="entry-type" style="color:${t.color}"><i>${t.icon}</i>${t.label}</span>
      ${entry.pinned ? '<span class="pin-badge" title="置顶">📌</span>' : ''}
      ${md ? `<span class="entry-mood" title="${md.label}">${md.emoji} ${md.label}</span>` : ''}
      <span class="entry-time">${timeStr}</span>
      <div class="entry-menu">
        <button class="entry-menu-btn" title="操作">⋯</button>
        <div class="entry-menu-pop hidden">
          <button class="entry-menu-item" data-act="pin">${entry.pinned ? '📍 取消置顶' : '📌 置顶'}</button>
          <button class="entry-menu-item" data-act="edit">✎ 编辑</button>
          <button class="entry-menu-item danger" data-act="delete">🗑 删除</button>
        </div>
      </div>
    </div>
    ${bodyHtmlFinal}
    ${source}
    ${tags ? `<div class="entry-tags">${tags}</div>` : ''}
  </article>`;
}

/* ---------------- 设置 ---------------- */
function openSettings() {
  $('#settingsToken').value = DiaryAPI.getToken();
  $('#settingsMsg').textContent = '';
  $('#settings').classList.remove('hidden');
}

function closeSettings() {
  $('#settings').classList.add('hidden');
}

function saveSettings() {
  const t = $('#settingsToken').value.trim();
  if (t) {
    DiaryAPI.setToken(t);
    setLoginMsg('');
    closeSettings();
    boot();
  } else {
    $('#settingsMsg').textContent = 'Token 不能为空';
  }
}

/* ---------------- 事件绑定（只绑桌面专属；共享事件已由 core 的 bindCoreEvents 绑定） ---------------- */
function bindEvents() {
  const on = (sel, ev, fn, opts) => { const el = $(sel); if (el) el.addEventListener(ev, fn, opts); };

  /* 1) 登录屏 */
  on('#loginBtn', 'click', async () => {
    const t = $('#loginToken').value.trim();
    if (!t) { setLoginMsg('请粘贴 Token'); return; }
    DiaryAPI.setToken(t);
    await boot();
  });
  on('#loginGuideBtn', 'click', () => {
    const guide = $('#loginGuide');
    if (guide) guide.classList.toggle('hidden');
  });
  on('#loginToken', 'keydown', e => {
    if (e.key === 'Enter') $('#loginBtn').click();
  });

  /* 2) 拖拽图片到编辑器上传（文件选择 change / 粘贴 / 光标与草稿由 core 负责） */
  const dropHint = $('#dropHint');
  const editorEl = $('#editor');
  if (editorEl) {
    ['dragenter', 'dragover'].forEach(ev => editorEl.addEventListener(ev, e => {
      e.preventDefault();
      if (dropHint) dropHint.classList.add('dragover');
    }));
    ['dragleave', 'drop'].forEach(ev => editorEl.addEventListener(ev, e => {
      e.preventDefault();
      if (dropHint) dropHint.classList.remove('dragover');
    }));
    editorEl.addEventListener('drop', e => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) onFilesPicked(Array.from(files));
    });
  }

  /* 3) 鼠标光晕跟随 */
  on('#timeline', 'mousemove', e => {
    const card = e.target.closest('.entry-card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  });

  /* 4) 回到顶部 */
  const backTop = $('#backTop');
  if (backTop) {
    backTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    window.addEventListener('scroll', () => {
      backTop.classList.toggle('hidden', window.scrollY < 600);
    }, { passive: true });
  }

  /* 5) 设置 */
  on('#settingsBtn', 'click', openSettings);
  on('#settingsClose', 'click', closeSettings);
  on('#settingsSave', 'click', saveSettings);
  // #settingsClear → clearSettings 由 core 统一绑定，这里不要重复绑
  on('#goMobile', 'click', e => {
    e.preventDefault();
    try { localStorage.setItem('diary_view', 'mobile'); } catch {}
    location.href = viewUrl('index-mobile.html');
  });
  on('#resetView', 'click', e => {
    e.preventDefault();
    try { localStorage.removeItem('diary_view'); } catch {}
    location.reload();
  });
}

init();
