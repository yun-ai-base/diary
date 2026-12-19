/* ============================================================
 * 剪影 · 灵感收藏站 — 移动版视图层（薄层）
 * 只负责：登录/启动、移动端按天分组的卡片模板、操作底部面板、
 * 设置弹窗、底部导航、下拉刷新、灯箱左右滑动。
 * 共享逻辑（状态、数据加载、筛选分页、编辑器/草稿、保存/删除/置顶、
 * 灯箱、图墙、那年今日、日历、导出、搜索联想、快捷键）全部在
 * app-core.js，它先于本文件加载并已自行绑定核心事件。
 * 注意：不要在此重复声明 app-core.js / common.js 已有的变量、常量或函数。
 * ============================================================ */

'use strict';

/* ---------------- 登录 / 启动 ---------------- */
function init() {
  if (DiaryAPI.getToken()) boot();
  else { $('#loginScreen').classList.remove('hidden'); $('#app').classList.add('hidden'); }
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
    // 任何失败都要把登录屏亮出来（404/断网/跨域时原来两屏全 hidden → 白屏，没法重输 token）
    $('#loginScreen').classList.remove('hidden');
    $('#app').classList.add('hidden');
    const st = $('#settings'); if (st) st.classList.add('hidden');
    if (err.status === 401) setLoginMsg('Token 无效或已过期，请重新粘贴');
    else if (err.status === 403) setLoginMsg('Token 无权限（或触发限流）：' + err.message);
    else if (err.status === 404) setLoginMsg('找不到数据仓库 diary-data：请确认 token 已勾选该仓库的 Contents 读写权限');
    else setLoginMsg('连接失败：' + (err.message || err));
  } finally { setLoading(false); }
}

/* ---------------- 渲染（移动端按天分组 + 筛选条 + 分页 + 高亮） ---------------- */
function render() {
  const { all, shown } = prepareList();           // core：筛选/置顶优先/分页
  const timeline = $('#timeline');
  const empty = $('#emptyState');
  if (!all.length) {
    timeline.innerHTML = '';
    empty.innerHTML = emptyStateHtml();
    empty.classList.remove('hidden');
    state.imageSequence = [];
    updateStats();
    return;
  }
  empty.classList.add('hidden');
  const days = new Map();                          // 保持 shown 的顺序（置顶在前，其余按时间倒序）
  for (const e of shown) {
    const dk = dayKeyOf(e.name);
    if (!days.has(dk)) days.set(dk, []);
    days.get(dk).push(e);
  }
  let html = filterBarHtml();                      // core：多标签筛选 chips
  for (const [dk, items] of days) {
    html += `<div class="day-group visible" data-day="${dk}"><div class="day-label">${formatDayLabel(dk)}</div>` +
      items.map((e, i) => renderCard(e, Math.min(i, 8) * 70)).join('') + '</div>';
  }
  html += loadMoreHtml(all.length, shown.length);
  timeline.innerHTML = html;
  state.imageSequence = buildImageSequence(shown);
  updateStats();
  autoUncollapseShortNotes(timeline);
  lazyLoadImages(timeline);
  applySearchHighlight(timeline);
}

function formatDayLabel(dk) {
  const [y, m, d] = dk.split('-').map(Number);
  const wd = ['日', '一', '二', '三', '四', '五', '六'][new Date(y, m - 1, d).getDay()];
  return `${y}年${m}月${d}日 · 周${wd}`;
}

function renderCard(entry, delay) {
  const t = typeInfo(entry.type);
  const md = moodInfo(entry.mood);
  // 同名秒的重复条目带 -N 后缀（2026-12-18-143502-2.md），时间取前 6 位数字
  const tm = entry.name.match(/-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.md$/);
  const timeStr = tm ? `${tm[1]}:${tm[2]}` : '';
  const tags = entry.tags.map(tg =>
    `<span class="tag${state.filterTags.has(tg) ? ' active' : ''}" data-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</span>`
  ).join('');
  const source = entry.type === 'quote' && entry.source
    ? `<div class="entry-source">${escapeHtml(entry.source)}</div>` : '';
  // 纯文字笔记：默认折叠显示约 4 行，点击展开/收起，手动展开过的保持展开；带图笔记保持完整
  const hasImg = /!\[[^\]]*\]\([^)]+\)/.test(entry.body || '');
  const bodyHtml = renderMarkdown(entry.body || '', entry.path);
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
      <button class="entry-menu-btn" title="操作">⋯</button>
    </div>
    ${bodyHtmlFinal}
    ${source}
    ${tags ? `<div class="entry-tags">${tags}</div>` : ''}
  </article>`;
}

/* ---------------- 操作底部面板（时间线点击由 core 委托到 showActions） ---------------- */
function showActions(entry) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `
    <div class="sheet actions-sheet">
      <button class="action-item" id="actPin">${entry.pinned ? '📍 取消置顶' : '📌 置顶'}</button>
      <button class="action-item" id="actEdit">✎ 编辑这条</button>
      <button class="action-item danger" id="actDelete">🗑 删除这条</button>
      <button class="action-item cancel" id="actCancel">取消</button>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('#actPin').addEventListener('click', () => { overlay.remove(); togglePin(entry); });
  overlay.querySelector('#actEdit').addEventListener('click', () => { overlay.remove(); openEditor(entry); });
  overlay.querySelector('#actDelete').addEventListener('click', () => { overlay.remove(); deleteEntry(entry); });
  overlay.querySelector('#actCancel').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
}

/* ---------------- 设置（移动端底部弹层；清空退出用 core 的 clearSettings） ---------------- */
function openSettings() {
  $('#settingsToken').value = DiaryAPI.getToken();
  $('#settingsMsg').textContent = '';
  $('#settings').classList.remove('hidden');
  updateStats();
}
function closeSettings() { $('#settings').classList.add('hidden'); }
function saveSettings() {
  const t = $('#settingsToken').value.trim();
  if (!t) { $('#settingsMsg').textContent = 'Token 不能为空'; return; }
  DiaryAPI.setToken(t);
  $('#settingsMsg').textContent = '';
  closeSettings();
  boot();
}

/* ---------------- 移动端专属事件（core 已绑定的不要再绑） ---------------- */
function bindEvents() {
  // 登录
  $('#loginBtn').addEventListener('click', async () => {
    const t = $('#loginToken').value.trim();
    if (!t) { setLoginMsg('请粘贴 Token'); return; }
    setLoginMsg('');
    DiaryAPI.setToken(t);
    await boot();
  });
  $('#loginGuideBtn').addEventListener('click', () => $('#loginGuide').classList.toggle('hidden'));
  $('#loginToken').addEventListener('keydown', e => { if (e.key === 'Enter') $('#loginBtn').click(); });

  // 下拉刷新：位于时间线顶部时下拉触发重新加载（preventDefault 拦掉浏览器原生下拉刷新）
  let pullStart = null, pulling = false, pullFired = false;
  const timeline = $('#timeline');
  timeline.addEventListener('touchstart', e => {
    const t = e.touches && e.touches[0];
    if (t && window.scrollY <= 0 && state.entries.length) {
      pullStart = t.clientY; pulling = true; pullFired = false;
    }
  }, { passive: true });
  timeline.addEventListener('touchmove', e => {
    if (!pulling || pullStart == null || window.scrollY > 0) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    const dy = t.clientY - pullStart;
    if (dy > 10) {
      e.preventDefault();   // 非 passive，拦截原生下拉刷新 / 橡皮筋
      if (dy > 70 && !pullFired) {
        pullFired = true;
        toast('正在刷新…');
        loadData().then(() => toast('已刷新 ✓', true)).catch(err => toast('刷新失败：' + err.message));
      }
    }
  }, { passive: false });
  const endPull = () => { pulling = false; pullStart = null; };
  timeline.addEventListener('touchend', endPull);
  timeline.addEventListener('touchcancel', endPull);

  // 底部导航
  $('#tabHome').addEventListener('click', () => {
    state.filterType = 'all';
    state.filterTags.clear();
    state.search = '';
    const si = $('#searchInput');
    if (si) si.value = '';
    syncTypeTabs();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#tabSettings').addEventListener('click', openSettings);
  $('#settingsBtn').addEventListener('click', openSettings);

  // 设置区（#settingsClear 由 core 绑定 clearSettings；拍照/相册按钮、文件选择也由 core 负责）
  $('#settingsClose').addEventListener('click', closeSettings);
  $('#settingsSave').addEventListener('click', saveSettings);
  $('#refreshBtn').addEventListener('click', async () => {
    toast('正在同步…');
    try { await loadData(); toast('已刷新 ✓', true); } catch (err) { toast('刷新失败：' + err.message); }
  });
  $('#goDesktop').addEventListener('click', e => {
    e.preventDefault();
    try { localStorage.setItem('diary_view', 'desktop'); } catch {}
    location.href = viewUrl('index.html');
  });
  $('#resetView').addEventListener('click', e => {
    e.preventDefault();
    try { localStorage.removeItem('diary_view'); } catch {}
    location.reload();
  });

  // 灯箱（多图左右滑动）：只加触屏滑动；关闭/翻页按钮、背景点击、键盘 ←→ 由 core 负责
  const lbEl = $('#lightbox');
  let lbTouchX = 0, lbTouchY = 0, lbSwiped = false;
  lbEl.addEventListener('touchstart', e => {
    const t = e.touches && e.touches[0];
    if (!t) return;
    lbTouchX = t.clientX;
    lbTouchY = t.clientY;
    lbSwiped = false;
  }, { passive: true });
  lbEl.addEventListener('touchend', e => {
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - lbTouchX;
    const dy = t.clientY - lbTouchY;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      lbSwiped = true;
      moveLightbox(dx < 0 ? 1 : -1);
      // core 的背景点击关闭会检查 _justSwiped：滑完合成的 click 不算关闭
      lbEl._justSwiped = true;
      setTimeout(() => { lbEl._justSwiped = false; }, 500);
    }
  }, { passive: true });
}

init();
