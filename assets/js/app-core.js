/* ============================================================
 * 剪影 · 灵感收藏站 — 共享核心层（桌面 / 移动共用）
 * 状态、数据加载、筛选分页、编辑器、草稿、保存/删除、置顶、
 * 灯箱/图墙、搜索联想与历史、那年今日、日历热力、导出备份、
 * 快捷键、PWA 注册。
 * 界面层（app-desktop.js / app-mobile.js）只负责各自的渲染模板和布局。
 * ============================================================ */

'use strict';

const PAGE_SIZE = 30;
const DRAFT_KEY = 'diary_draft';
const IMG_TOKEN_RE = /!\[[^\]]*\]\(img:\/\/(\d+)\)/g;
const SEARCH_HIST_KEY = 'diary_search_hist';

const state = {
  entries: [],
  mdPaths: new Set(),
  filterType: 'all',
  filterTags: new Set(),  // 多标签 AND 筛选
  search: '',
  editing: null,          // 正在编辑的条目（null = 新建）
  currentType: 'note',
  mood: '',               // 心情 key（MOODS）
  tags: new Set(),
  newImages: [],          // [{ uid, blob, ext, url, cap }]
  imgSeq: 0,
  cursor: 0,
  isLoading: false,
  expandedIds: new Set(),
  snapshot: null,         // 打开编辑器时的快照，用于未保存检测
  imageSequence: [],      // 当前过滤/分页状态下已渲染卡片的图片序列
  lbIndex: 0,
  limit: PAGE_SIZE,       // 分页：当前显示条数
  _filterSig: '',         // 过滤条件签名，变化时重置分页
  selectedImgUid: null,   // 编辑器里选中的缩略图（写说明用）
  restoredId: '',         // 刚撤销删除的条目，用于恢复高亮
  calMonth: '',           // 日历当前月份 YYYY-MM
};

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

/* ---------------- 基础工具 ---------------- */
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function dayKeyOf(name) { return (name.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || ''; }
function monthKeyOf(name) { return (name.match(/^(\d{4}-\d{2})/) || [])[1] || ''; }
function parseDayKey(dk) { const [y, m, d] = dk.split('-').map(Number); return new Date(y, m - 1, d); }
function fmtDayKey(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function cutoffDay() { const n = new Date(); return `${n.getFullYear()}-${pad2(n.getMonth() + 1)}-${pad2(n.getDate())}`; }
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function cleanCaption(c) { return String(c || '').replace(/[[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40); }

/* ---------------- 提示条 ---------------- */
let toastTimer = null;
function toast(msg, ok = false, persist = false) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('ok', ok);
  el.classList.remove('has-act');
  el.classList.add('show');
  clearTimeout(toastTimer);
  if (persist) return;
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function toastAction(msg, label, onAct, ms = 5000) {
  const el = $('#toast');
  el.textContent = '';
  const span = document.createElement('span');
  span.textContent = msg;
  const btn = document.createElement('button');
  btn.className = 'toast-act';
  btn.type = 'button';
  btn.textContent = label;
  el.append(span, btn);
  el.classList.remove('ok');
  el.classList.add('show', 'has-act');
  clearTimeout(toastTimer);
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    clearTimeout(toastTimer);
    el.classList.remove('show', 'has-act');
  };
  btn.addEventListener('click', () => { if (settled) return; done(); onAct(); });
  toastTimer = setTimeout(done, ms);
  return done;
}

/* ---------------- 数据加载 ---------------- */
function setLoading(on) {
  const btn = $('#loginBtn');
  if (!btn) return;
  btn.disabled = on;
  btn.textContent = on ? '连接中…' : '进入 · 连接数据仓库';
}

function renderSkeleton() {
  const empty = $('#emptyState');
  if (empty) empty.classList.add('hidden');
  const t = $('#timeline');
  if (!t) return;
  t.innerHTML = Array.from({ length: 4 }, (_, i) =>
    `<div class="skeleton-card" style="animation-delay:${i * 80}ms">
      <div class="sk sk-head"></div>
      <div class="sk sk-line w90"></div>
      <div class="sk sk-line w100"></div>
      <div class="sk sk-line w60"></div>
    </div>`).join('');
}

/* 空状态：仓库空 → 首次引导；筛不出结果 → 清除筛选 */
function emptyStateHtml() {
  if (!state.entries.length) {
    return `<div class="empty-glyph">✦</div>
      <p class="empty-title">这里还很安静</p>
      <p class="empty-sub">写下第一条灵感吧 — 一句话、一张截图都算</p>
      <div class="empty-actions">
        <button class="btn-primary" id="emptyStartBtn" type="button">✍ 写第一条</button>
        <button class="btn-ghost" id="emptySampleBtn" type="button">📋 用示例模板开始</button>
      </div>
      <ul class="empty-tips">
        <li>支持多图：一次选多张，或直接在编辑区粘贴截图</li>
        <li>支持 #标签、名句出处、心情记录、置顶</li>
        <li>数据存在你自己的私有仓库，设置里可一键导出 zip 备份</li>
      </ul>`;
  }
  return `<div class="empty-glyph">⌕</div>
    <p class="empty-title">没有匹配的记录</p>
    <p class="empty-sub">换个关键词，或清除筛选条件</p>
    <div class="empty-actions"><button class="btn-ghost" id="emptyClearBtn" type="button">清除全部筛选</button></div>`;
}

function clearAllFilters() {
  state.filterType = 'all';
  state.filterTags.clear();
  state.search = '';
  const si = $('#searchInput');
  if (si) si.value = '';
  syncTypeTabs();
  render();
}

function startSample() {
  openEditor(null);
  const body = $('#editorBody');
  if (!body) return;
  body.value = '今天读到一句很喜欢的话：\n> 慢一点，也没关系。\n\n#随手记';
  state.tags.add('随手记');
  state.currentType = 'note';
  renderTagChips();
  renderTypePicker();
  state.cursor = body.value.length;
}

async function loadData() {
  if (!state.entries.length) renderSkeleton();
  const files = await DiaryAPI.listAll();
  const mds = files.filter(f => f.path.endsWith('.md') && /\/\d{4}-\d{2}-\d{2}/.test(f.path));
  state.mdPaths = new Set(mds.map(f => f.path));
  const entries = [];
  await Promise.all(mds.map(async f => {
    try {
      const text = await DiaryAPI.readMdCached(f.path, f.sha);
      entries.push(buildEntry(f, text));
    } catch { /* 单条失败跳过 */ }
  }));
  entries.sort((a, b) => b.name.localeCompare(a.name)); // 时间倒序
  state.entries = entries;
  buildMonthSelect();
  render();
}

function buildMonthSelect() {
  const sel = $('#monthSelect');
  if (!sel) return;
  const cur = sel.value;
  const months = [...new Set(state.entries.map(e => monthKeyOf(e.name)))].filter(Boolean).sort().reverse();
  sel.innerHTML = '<option value="">全部月份</option>' +
    months.map(m => `<option value="${m}">${m.replace('-', ' 年 ')} 月</option>`).join('');
  if (cur && months.includes(cur)) sel.value = cur;
}

function updateStats() {
  const tagCount = new Set(state.entries.flatMap(e => e.tags)).size;
  const imgCount = state.entries.reduce((n, e) =>
    n + ((e.body.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length), 0);
  const set = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
  set('#statCount', state.entries.length); set('#statTag', tagCount); set('#statImg', imgCount);
  set('#mStatCount', state.entries.length); set('#mStatTag', tagCount); set('#mStatImg', imgCount);
  const statsBar = $('#stats');
  if (statsBar) statsBar.classList.remove('hidden');
}

/* ---------------- 筛选 / 分页 ---------------- */
function filteredEntries() {
  const q = state.search.toLowerCase().trim();
  const tags = [...state.filterTags];
  const list = state.entries.filter(e => {
    if (state.filterType !== 'all' && e.type !== state.filterType) return false;
    if (tags.length && !tags.every(tg => e.tags.includes(tg))) return false;
    if (q) {
      const hay = `${e.body} ${e.tags.join(' ')} ${e.source} ${e.mood || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  // 置顶优先，其余按时间倒序
  list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || b.name.localeCompare(a.name));
  return list;
}

/* 过滤条件变化时重置分页，返回 { all, shown } */
function prepareList() {
  const all = filteredEntries();
  const sig = `${state.filterType}|${[...state.filterTags].sort().join(',')}|${state.search.trim().toLowerCase()}`;
  if (sig !== state._filterSig) { state._filterSig = sig; state.limit = PAGE_SIZE; }
  return { all, shown: all.slice(0, state.limit) };
}

function filterBarHtml() {
  if (!state.filterTags.size) return '';
  const chips = [...state.filterTags].map(tg =>
    `<button class="fchip" data-ftag="${escapeHtml(tg)}" type="button">#${escapeHtml(tg)} <i>✕</i></button>`).join('');
  return `<div class="filter-bar"><span class="filter-bar-label">标签筛选（同时满足）：</span>${chips}` +
    `<button class="fchip fchip-clear" data-fclear="1" type="button">清除</button></div>`;
}

function loadMoreHtml(allLen, shownLen) {
  const remain = allLen - shownLen;
  if (remain <= 0) return '';
  return `<div class="load-more-wrap"><button class="btn-ghost load-more" id="loadMoreBtn" type="button">加载更多（还有 ${remain} 条）</button></div>`;
}

/* 搜索命中高亮：只改文本节点，不碰 HTML 结构 */
function applySearchHighlight(container = $('#timeline')) {
  const q = state.search.trim();
  if (!q || !container) return;
  const re = new RegExp(escapeRegExp(q), 'gi');
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest('mark, script, style, textarea, code, pre, .tag, button, .month-sep, .entry-time, .entry-menu, .entry-source, .img-cap-badge, .img-info, .cap-bar, .mood-row, .filter-bar, .load-more-wrap, .suggest-title')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mark = document.createElement('mark');
      mark.className = 'hl';
      mark.textContent = m[0];
      frag.appendChild(mark);
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
}

function flashTarget(el) {
  if (!el) return;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1200);
}

function jumpToMonth(m) {
  if (!m) return;
  const find = () => [...document.querySelectorAll('.entry-card')].find(c => (c.dataset.month || '') === m)
    || document.querySelector(`.day-group[data-day^="${m}-"]`)
    || [...document.querySelectorAll('.day-group')].find(g => (g.dataset.day || '').startsWith(m));
  let el = find();
  if (!el && state.limit < filteredEntries().length) {   // 被分页藏起来了
    state.limit = filteredEntries().length;
    render();
    el = find();
  }
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  flashTarget(el);
}

function goToDay(dk) {
  const sel = `.entry-card[data-day="${dk}"], .day-group[data-day="${dk}"]`;
  let el = document.querySelector(sel);
  if (!el) {   // 被筛选/分页挡住：清筛选并全量显示后再找
    state.filterType = 'all';
    state.filterTags.clear();
    state.search = '';
    const si = $('#searchInput'); if (si) si.value = '';
    syncTypeTabs();
    state.limit = Math.max(state.limit, state.entries.length);
    state._filterSig = '';
    render();
    el = document.querySelector(sel);
  }
  if (!el) { toast('这一天没有记录'); return; }
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  flashTarget(el);
}

function syncTypeTabs() {
  $$('.type-tab').forEach(b => b.classList.toggle('active', b.dataset.type === state.filterType));
}

function toggleTagFilter(tg) {
  if (!tg) return;
  if (state.filterTags.has(tg)) state.filterTags.delete(tg);
  else state.filterTags.add(tg);
  render();
}

/* ---------------- 搜索联想 + 历史 ---------------- */
function allTags() { return [...new Set(state.entries.flatMap(e => e.tags))].sort(); }
function searchHistory() {
  try {
    const a = JSON.parse(localStorage.getItem(SEARCH_HIST_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}
function pushSearchHistory(q) {
  q = (q || '').trim();
  if (!q) return;
  const h = searchHistory().filter(x => x !== q);
  h.unshift(q);
  try { localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(h.slice(0, 6))); } catch {}
}
function updateSuggestions(q) {
  const box = $('#searchSuggest');
  if (!box) return;
  const t = (q || '').trim().toLowerCase();
  let html = '';
  if (!t) {
    const hist = searchHistory();
    if (!hist.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    html = '<div class="suggest-title">最近搜索</div>' + hist.map(h =>
      `<button class="suggest-item history-item" data-q="${escapeHtml(h)}">🕘 ${escapeHtml(h)}</button>`).join('');
  } else {
    const tags = allTags().filter(tg => tg.toLowerCase().includes(t));
    html = tags.slice(0, 8).map(tg =>
      `<button class="suggest-item" data-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</button>`).join('');
  }
  if (!html) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = html;
  box.classList.remove('hidden');
}
function closeSuggestions() {
  const box = $('#searchSuggest');
  if (!box) return;
  box.classList.add('hidden');
  box.innerHTML = '';
}

/* 折叠卡片渲染后：内容未超出折叠高度（短笔记）则去掉折叠态和按钮 */
function autoUncollapseShortNotes(container) {
  if (!container) return;
  container.querySelectorAll('.entry-body-collapsed').forEach(body => {
    if (body.scrollHeight <= body.clientHeight + 1) {
      body.classList.remove('entry-body-collapsed');
      const btn = body.nextElementSibling;
      if (btn && btn.classList.contains('entry-toggle')) btn.remove();
    }
  });
}

/* ---------------- 草稿 ---------------- */
function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (!d) return null;
    if (Date.now() - (d.at || 0) > 1000 * 60 * 60 * 24 * 30) { localStorage.removeItem(DRAFT_KEY); return null; }
    return d;
  } catch { return null; }
}
function clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch {} }
function saveDraft() {
  if (state.editing) return;            // 编辑已有条目不留草稿，避免和原文混淆
  const raw = $('#editorBody').value;
  const hadImages = /!\[[^\]]*\]\(img:\/\/\d+\)/.test(raw);   // 图片没法进 localStorage，恢复时要提醒
  const body = raw.replace(IMG_TOKEN_RE, '').trim();
  const tags = [...state.tags];
  const source = $('#sourceInput').value.trim();
  if (!body && !tags.length && !state.mood) { clearDraft(); return; }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ body, tags, type: state.currentType, source, mood: state.mood, at: Date.now(), hadImages }));
  } catch {}
}
function fmtDraftWhen(at) {
  const d = new Date(at || Date.now());
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------------- 编辑器 ---------------- */
/* 在正文光标处插入文本（配图占位用） */
function insertIntoBody(text) {
  const el = $('#editorBody');
  const cur = el.value;
  const pos = (typeof state.cursor === 'number' && state.cursor >= 0 && state.cursor <= cur.length)
    ? state.cursor : cur.length;
  const before = cur.slice(0, pos);
  const after = cur.slice(pos);
  const lead = before && !/\n$/.test(before) ? '\n\n' : '';
  const ins = lead + text + '\n';
  el.value = before + ins + after;
  state.cursor = (before + ins).length;
  el.selectionStart = el.selectionEnd = state.cursor;
  if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  if (!isMobileDevice()) el.focus();
}

/* 删掉某张图在正文里的占位 */
function removeImgToken(uid) {
  const el = $('#editorBody');
  el.value = el.value
    .replace(new RegExp(`\\n*!\\[[^\\]]*\\]\\(img://${uid}\\)`, 'g'), '')
    .replace(/\n{3,}/g, '\n\n');
  state.cursor = Math.min(state.cursor, el.value.length);
}

function openEditor(entry) {
  state.editing = entry || null;
  state.newImages = [];
  state.imgSeq = 0;
  state.selectedImgUid = null;
  state.tags = new Set(entry ? entry.tags : []);
  state.currentType = entry ? entry.type : 'note';
  state.mood = entry ? (entry.mood || '') : '';

  let initBody = entry ? entry.body : '';
  let initSource = entry ? entry.source : '';
  let restored = null;
  if (!entry) {
    const d = readDraft();
    if (d && (d.body || (d.tags && d.tags.length) || d.mood)) {
      if (confirm(`继续上次没写完的内容吗？\n（${fmtDraftWhen(d.at)}）`)) {
        initBody = d.body || '';
        initSource = d.source || '';
        state.currentType = d.type || 'note';
        state.tags = new Set(d.tags || []);
        state.mood = d.mood || '';
        restored = d;
      } else clearDraft();
    }
  }

  $('#editorTitle').textContent = entry ? '编辑灵感' : '新灵感';
  $('#saveBtn').textContent = entry ? '保存修改' : '保存';
  $('#editorBody').value = initBody;
  $('#sourceInput').value = initSource;
  $('#tagInput').value = '';

  renderTypePicker();
  renderMoodRow();
  renderTagChips();
  renderImgStrip();
  $('#sourceRow').classList.toggle('hidden', state.currentType !== 'quote');
  state.snapshot = {
    body: $('#editorBody').value.trim(), source: $('#sourceInput').value.trim(),
    tags: [...state.tags], imgCount: state.newImages.length, type: state.currentType, mood: state.mood,
  };
  state.cursor = $('#editorBody').value.length;
  resetPreview();
  $('#editor').classList.remove('hidden');
  const sc = $('#editorScroll');
  if (sc) sc.scrollTop = 0;
  // 触屏设备不自动抢焦点，否则软键盘立刻弹起把配图/保存按钮顶到屏幕外
  if (!('ontouchstart' in window)) setTimeout(() => $('#editorBody').focus(), 70);
  if (restored) toast(restored.hadImages ? '已恢复草稿 · 配图需重新添加' : '已恢复上次的草稿', true);
}

/* 预览切换：编辑/预览互斥显示 */
function resetPreview() {
  $('#editorBody').classList.remove('hidden');
  $('#editorPreview').classList.add('hidden');
  $('#previewBtn').textContent = '👁 预览';
}
function togglePreview() {
  const body = $('#editorBody');
  const preview = $('#editorPreview');
  const btn = $('#previewBtn');
  if (preview.classList.contains('hidden')) {
    const mdPath = state.editing ? state.editing.path : '';
    preview.innerHTML = renderMarkdown(body.value.trim() || '*（还没有内容）*', mdPath) || '*（还没有内容）*';
    preview.querySelectorAll('.md-img-rel').forEach(ph => {
      const src = ph.dataset.src || '';
      const m = /^img:\/\/(\d+)$/.exec(src);
      if (m) {
        const img = state.newImages.find(n => n.uid === Number(m[1]));
        if (img) {
          const el = document.createElement('img');
          el.className = 'md-img'; el.src = img.url; el.alt = img.cap || '';
          ph.replaceWith(el);
        } else ph.remove();
        return;
      }
      if (!ph.dataset.mdPath) { ph.remove(); return; }
      const abs = DiaryAPI.resolveImagePath(ph.dataset.mdPath, src);
      DiaryAPI.getImageURL(abs).then(url => {
        const el = document.createElement('img');
        el.className = 'md-img'; el.src = url; el.alt = ph.dataset.alt || '';
        ph.replaceWith(el);
      }).catch(() => ph.remove());
    });
    preview.classList.remove('hidden');
    body.classList.add('hidden');
    btn.textContent = '✎ 编辑';
  } else {
    resetPreview();
  }
}

function hasUnsavedChanges() {
  const snap = state.snapshot;
  if (!snap) return false;
  if ($('#editorBody').value.trim() !== snap.body) return true;
  if ($('#sourceInput').value.trim() !== snap.source) return true;
  if (state.currentType !== snap.type) return true;
  if (state.mood !== snap.mood) return true;
  const tags = [...state.tags];
  if (tags.length !== snap.tags.length || tags.some(t => !snap.tags.includes(t))) return true;
  if (state.newImages.length !== snap.imgCount) return true;
  return false;
}

function closeEditor(force = false) {
  const ed = $('#editor');
  if (!ed || ed.classList.contains('hidden')) return;   // 键盘 Esc 等重复调用直接忽略
  if (!force) {
    const had = hasUnsavedChanges();
    if (state.editing) {
      if (had && !confirm('改动还没保存，确定关闭吗？')) return;
    } else {
      saveDraft();                       // 新条目关掉就落草稿，下次打开可继续
      if (had) toast('已存为草稿，下次点 ＋ 可继续');
    }
  }
  ed.classList.add('hidden');
  ['#fileInput', '#cameraInput', '#albumInput'].forEach(sel => { const el = $(sel); if (el) el.value = ''; });
  state.newImages.forEach(n => URL.revokeObjectURL(n.url));
  state.newImages = [];
  state.editing = null;
  state.snapshot = null;
  state.selectedImgUid = null;
  $('#editorBody').value = '';
  const preview = $('#editorPreview'); if (preview) { preview.classList.add('hidden'); preview.innerHTML = ''; }
  updateImgInfo();
  setCapBar(null);
}

function renderTypePicker() {
  $('#typePicker').innerHTML = TYPE_ORDER.map(t => {
    const info = TYPES[t];
    const on = state.currentType === t;
    return `<button type="button" class="type-opt${on ? ' active' : ''}" data-type="${t}" style="${on ? 'color:' + info.color : ''}">
      <i>${info.icon}</i><span>${info.label}</span>
    </button>`;
  }).join('');
}

function setType(t) {
  state.currentType = t;
  renderTypePicker();
  $('#sourceRow').classList.toggle('hidden', t !== 'quote');
}

function renderMoodRow() {
  const row = $('#moodRow');
  if (!row) return;
  row.innerHTML = MOODS.map(m =>
    `<button type="button" class="mood-opt${state.mood === m.key ? ' active' : ''}" data-mood="${m.key}" title="${m.label}">${m.emoji}<span>${m.label}</span></button>`).join('');
}
function setMood(key) {
  state.mood = key || '';
  renderMoodRow();
}

function renderTagChips() {
  $('#tagChips').innerHTML = [...state.tags].map(tg =>
    `<span class="chip">${escapeHtml(tg)}<button type="button" class="chip-x" data-tag="${escapeHtml(tg)}">×</button></span>`
  ).join('');
}
function addTag(tg) {
  tg = tg.trim().replace(/^#/, '');
  if (!tg || state.tags.has(tg)) return;
  state.tags.add(tg);
  renderTagChips();
}

/* ---------------- 配图缩略图条（选择写说明 / 拖动排序 / 删除） ---------------- */
function renderImgStrip() {
  const strip = $('#imgStrip');
  if (!strip) return;
  strip.innerHTML = state.newImages.map(img =>
    `<div class="img-preview${img.uid === state.selectedImgUid ? ' selected' : ''}" data-uid="${img.uid}" title="点选写说明 · 拖动排序">
      <img src="${img.url}" alt="预览" draggable="false">
      <button class="img-preview-x" type="button" data-uid="${img.uid}" title="移除">✕</button>
      ${img.cap ? `<span class="img-cap-badge">${escapeHtml(img.cap)}</span>` : ''}
    </div>`
  ).join('');
  updateImgInfo();
  setCapBar(state.newImages.find(i => i.uid === state.selectedImgUid) || null);
}

function updateImgInfo() {
  const el = $('#imgInfo');
  if (!el) return;
  const n = state.newImages.length;
  if (!n) { el.classList.add('hidden'); el.textContent = ''; return; }
  const bytes = state.newImages.reduce((s, i) => s + ((i.blob && i.blob.size) || 0), 0);
  el.textContent = `已选 ${n} 张 · 压缩后共 ${fmtBytes(bytes)} · 点缩略图写说明，拖动可排序`;
  el.classList.remove('hidden');
}

function setCapBar(img) {
  const bar = $('#capBar');
  const inp = $('#capInput');
  if (!bar || !inp) return;
  if (!img) { bar.classList.add('hidden'); inp.value = ''; return; }
  bar.classList.remove('hidden');
  inp.value = img.cap || '';
  inp.placeholder = `给第 ${state.newImages.indexOf(img) + 1} 张图写个说明（可选）`;
}

function removeImageByUid(uid) {
  const idx = state.newImages.findIndex(n => n.uid === uid);
  if (idx >= 0) {
    URL.revokeObjectURL(state.newImages[idx].url);
    state.newImages.splice(idx, 1);
  }
  if (state.selectedImgUid === uid) state.selectedImgUid = null;
  removeImgToken(uid);            // 同步清掉正文里的占位，别留死链
  renderImgStrip();
}

/* 正文里 img:// 占位按 state.newImages 的新顺序重排（拖动排序后调用） */
function reorderTokensByImages() {
  const el = $('#editorBody');
  const found = [];
  let m;
  IMG_TOKEN_RE.lastIndex = 0;
  while ((m = IMG_TOKEN_RE.exec(el.value))) found.push({ uid: Number(m[1]), text: m[0] });
  if (found.length < 2) return;
  const byUid = new Map(found.map(f => [f.uid, f.text]));
  const ordered = state.newImages.map(i => i.uid).filter(u => byUid.has(u)).map(u => byUid.get(u));
  let k = 0;
  el.value = el.value.replace(IMG_TOKEN_RE, () => ordered[k++] || '');
}

/* 把 uid 拖到 targetUid 的位置（插到其前/后按原方向换算） */
function moveImage(uid, targetUid) {
  const from = state.newImages.findIndex(i => i.uid === uid);
  const to = state.newImages.findIndex(i => i.uid === targetUid);
  if (from < 0 || to < 0 || from === to) return;
  const [item] = state.newImages.splice(from, 1);
  state.newImages.splice(to, 0, item);
  reorderTokensByImages();
  renderImgStrip();
}

function bindImgStripEvents() {
  const strip = $('#imgStrip');
  if (!strip) return;
  strip.addEventListener('click', e => {
    if (strip._justDragged) { strip._justDragged = false; return; }
    const x = e.target.closest('.img-preview-x');
    if (x) { removeImageByUid(Number(x.dataset.uid)); return; }
    const cell = e.target.closest('.img-preview');
    if (cell) {
      const uid = Number(cell.dataset.uid);
      state.selectedImgUid = state.selectedImgUid === uid ? null : uid;
      renderImgStrip();
      if (state.selectedImgUid) { const ci = $('#capInput'); if (ci) ci.focus(); }
    }
  });

  // 指针拖动排序：鼠标按住直接拖；触屏长按 150ms 再拖（避免误触）
  let drag = null;
  strip.addEventListener('pointerdown', e => {
    const cell = e.target.closest('.img-preview');
    if (!cell || e.target.closest('.img-preview-x')) return;
    if (e.button != null && e.button !== 0) return;
    const uid = Number(cell.dataset.uid);
    let started = false;
    let holdTimer = null;
    const d = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, cell, uid, started: false };
    const begin = () => {
      if (d.started) return;
      d.started = true; started = true;
      cell.classList.add('dragging');
      strip.classList.add('reordering');
      try { cell.setPointerCapture(e.pointerId); } catch {}
    };
    const cleanup = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (drag === d) drag = null;
      strip.removeEventListener('pointermove', onMove);
      strip.removeEventListener('pointerup', onUp);
      strip.removeEventListener('pointercancel', onUp);
    };
    const clearTargets = () => strip.querySelectorAll('.img-preview.drop-target').forEach(n => n.classList.remove('drop-target'));
    const onMove = ev => {
      if (ev.pointerId !== d.pointerId) return;
      const dx = ev.clientX - d.startX, dy = ev.clientY - d.startY;
      if (!d.started) {
        if (e.pointerType === 'touch') return;        // 触屏等长按计时器启动
        if (Math.hypot(dx, dy) < 6) return;
        begin();
      }
      ev.preventDefault();
      cell.style.transform = `translate(${dx}px, ${dy}px) scale(1.05)`;
      cell.style.zIndex = '6';
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.img-preview');
      clearTargets();
      if (over && over !== cell) over.classList.add('drop-target');
    };
    const onUp = ev => {
      if (ev.pointerId !== d.pointerId) return;
      const wasStarted = d.started;
      const over = wasStarted ? document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.img-preview') : null;
      cleanup();
      clearTargets();
      cell.style.transform = '';
      cell.style.zIndex = '';
      cell.classList.remove('dragging');
      strip.classList.remove('reordering');
      if (!wasStarted) return;
      if (over && over !== cell && over.dataset.uid) {
        strip._justDragged = true;
        setTimeout(() => { strip._justDragged = false; }, 60);
        moveImage(uid, Number(over.dataset.uid));
      }
    };
    if (e.pointerType === 'touch') holdTimer = setTimeout(begin, 150);
    drag = d;
    strip.addEventListener('pointermove', onMove);
    strip.addEventListener('pointerup', onUp);
    strip.addEventListener('pointercancel', onUp);
  });
}

async function onFilesPicked(files) {
  const list = Array.from(files || []).filter(f => /^image\//.test(f.type));
  if (!list.length) return;
  const total = list.length;
  let done = 0;
  if (total > 1) toast(`正在处理 ${total} 张图片…`, false, true);
  // 并发压缩（限 3 路），结果按选择顺序返回，保证插图顺序不乱
  const results = await mapPool(list, 3, async file => {
    let r = null;
    try { r = await compressImage(file); } catch { /* 单张失败不中断整批 */ }
    done++;
    if (total > 1) toast(`正在处理 ${done}/${total} 张…`, false, true);
    return r;
  });
  const tokens = [];
  for (const r of results) {
    if (!r) continue;
    const uid = ++state.imgSeq;
    state.newImages.push({ uid, blob: r.blob, ext: r.ext, url: URL.createObjectURL(r.blob), cap: '' });
    tokens.push(`![](img://${uid})`);
  }
  if (!tokens.length) { toast('图片处理失败，换张试试'); return; }
  insertIntoBody(tokens.join('\n'));      // 插到正文光标处，而不是永远追加到末尾
  renderImgStrip();
  toast(`已添加 ${tokens.length} 张图片${tokens.length < total ? `（${total - tokens.length} 张失败）` : ''}`, true);
}

/* ---------------- 保存 ---------------- */
async function uniqueStamp() {
  const t = localTimeParts();
  const base = `${t.Y}-${t.M}-${t.D}-${t.h}${t.m}${t.s}`;
  const year = String(t.Y);
  let stamp = base;
  for (let i = 0; i < 60; i++) {
    if (!state.mdPaths.has(`data/${year}/${stamp}.md`)) return stamp;
    stamp = `${base.slice(0, 14)}${String(Number(base.slice(14)) + 1).padStart(2, '0')}`;
  }
  return stamp;
}

/* 编辑保存后，计算该条目下不再被引用的图片路径（随保存一起原子删除） */
async function orphanImagesOf(stamp, year, body) {
  try {
    const kept = new Set();
    const mdDir = `data/${year}`;
    for (const m of body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      kept.add((mdDir + '/' + m[1]).replace(/\/+/g, '/'));
    }
    const files = await DiaryAPI.listAll();
    const prefix = `data/${year}/images/${stamp}-`;
    return files.filter(f => f.path.startsWith(prefix) && !kept.has(f.path)).map(f => f.path);
  } catch { return []; }
}

async function saveEntry() {
  const body = $('#editorBody').value.trim();
  if (!body && state.newImages.length === 0) { toast('写点内容或加张图吧'); return; }

  const btn = $('#saveBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = '保存中…';

  try {
    const type = state.currentType;
    const tags = [...state.tags];
    const source = $('#sourceInput').value.trim();
    const mood = state.mood || '';

    let stamp, year;
    if (state.editing) {
      const m = state.editing.name.match(/^(\d{4}-\d{2}-\d{2}-\d{6})(?:-(\d+))?\.md$/);
      stamp = m[1] + (m[2] ? '-' + m[2] : '');
      year = state.editing.name.slice(0, 4);
    } else {
      stamp = await uniqueStamp();
      year = stamp.slice(0, 4);
    }
    const mdDir = `data/${year}`;
    const mdPath = `${mdDir}/${stamp}.md`;

    // 编辑时核对远端 sha：别的设备改过同一条 → 先问用户，不静默覆盖
    if (state.editing) {
      let remote = null;
      try { remote = await DiaryAPI.getFileMeta(mdPath); } catch (e) { if (e.status !== 404) throw e; }
      if (remote && state.editing.sha && remote.sha !== state.editing.sha) {
        if (!confirm('这条记录在别的设备上更新过。\n继续保存会覆盖那边的改动，仍然覆盖吗？')) {
          toast('已取消保存 · 刷新后可基于最新内容再改');
          return;
        }
      }
    }

    // 正文里的 img://uid 占位 → 只上传被正文引用的图，并按出现顺序编号
    const order = [];
    let mm;
    IMG_TOKEN_RE.lastIndex = 0;
    while ((mm = IMG_TOKEN_RE.exec(body))) {
      const u = Number(mm[1]);
      if (!order.includes(u)) order.push(u);
    }
    const items = order.map(uid => state.newImages.find(n => n.uid === uid)).filter(Boolean);
    const itemOf = new Map(items.map(i => [i.uid, i]));
    const imgStart = nextImageIndex(state.editing ? state.editing.body : '', stamp);
    const relOf = new Map();
    items.forEach((img, i) => relOf.set(img.uid, `images/${stamp}-${imgStart + i}.${img.ext || 'jpg'}`));

    // 占位替换成真实相对路径；被用户从正文里删掉的占位对应图不会上传
    const finalBody = body.replace(IMG_TOKEN_RE, (m0, u) => {
      const rel = relOf.get(Number(u));
      if (!rel) return '';
      const cap = cleanCaption(itemOf.get(Number(u))?.cap);
      return `![${cap || '图'}](${rel})`;
    }).replace(/\n{3,}/g, '\n\n').trim();
    // 兜底：正文里若还残留 img://（标记被别的操作改坏），不能静默丢图
    const leftover = (finalBody.match(/img:\/\//g) || []).length;

    // 图片 + md + 编辑时的孤儿图清理，全部合并进同一个 commit（原子：要么全成，要么全不成）
    const b64s = await Promise.all(items.map(img => fileToBase64(img.blob)));
    const files = items.map((img, i) => ({
      path: `${mdDir}/${relOf.get(img.uid)}`,
      contentBase64: b64s[i],
    }));
    files.push({
      path: mdPath,
      contentBase64: utf8ToBase64(buildFrontmatter({
        type, tags, source, mood,
        pinned: !!(state.editing && state.editing.pinned),
      }, finalBody)),
    });
    const deletes = state.editing ? await orphanImagesOf(stamp, year, finalBody) : [];
    const uploadedPaths = items.map(img => `${mdDir}/${relOf.get(img.uid)}`);

    if (files.length > 1) btn.textContent = `上传 0/${items.length}…`;
    await DiaryAPI.writeBatch({
      files, deletes,
      message: `${state.editing ? '✎' : '✍'} ${mdPath}`,
      onProgress: (d, t) => { if (t > 1) btn.textContent = d >= t ? '提交中…' : `上传 ${Math.min(d, items.length)}/${items.length}…`; },
    });
    DiaryAPI.invalidateImages([...uploadedPaths, ...deletes]);

    clearDraft();
    closeEditor(true);
    toast(leftover ? `已保存 · ${leftover} 处图片标记异常，那张图没传上去` : '已保存 ✓', true);
    await loadData();
  } catch (err) {
    toast('保存失败：' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

/* 置顶 / 取消置顶：只改 frontmatter */
async function togglePin(entry) {
  if (!entry) return;
  const pinned = !entry.pinned;
  const text = buildFrontmatter({
    type: entry.type, tags: entry.tags, source: entry.source, mood: entry.mood, pinned,
  }, entry.body);
  try {
    await DiaryAPI.writeBatch({
      files: [{ path: entry.path, contentBase64: utf8ToBase64(text) }],
      message: `${pinned ? '📌 置顶' : '📍 取消置顶'} ${entry.path}`,
    });
    await loadData();
    toast(pinned ? '已置顶 📌' : '已取消置顶', true);
  } catch (err) {
    toast('操作失败：' + err.message);
  }
}

/* ---------------- 删除（180ms 收起动效 + 5 秒撤销） ---------------- */
function deleteEntry(entry) {
  const t = typeInfo(entry.type);
  if (!confirm(`删除这条「${t.label}」吗？\n5 秒内可以撤销。`)) return;

  const at = state.entries.indexOf(entry);
  let cancelled = false;
  let removed = false;
  let leaveTimer = null;
  const doRemove = () => {
    if (removed || cancelled) return;
    removed = true;
    state.entries = state.entries.filter(e => e.path !== entry.path);
    render();
  };
  const safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(entry.name) : entry.name;
  const card = document.querySelector(`.entry-card[data-id="${safeId}"]`);
  if (card) {
    card.classList.add('leaving');
    leaveTimer = setTimeout(doRemove, 190);
  } else doRemove();

  toastAction('已删除', '撤销', () => {
    cancelled = true;
    clearTimeout(leaveTimer);
    state.entries = state.entries.filter(e => e.path !== entry.path);   // 未完成收起时先移除再插回原位
    state.entries.splice(at < 0 ? state.entries.length : Math.min(at, state.entries.length), 0, entry);
    state.entries.sort((a, b) => b.name.localeCompare(a.name));
    state.restoredId = entry.path;
    render();
    state.restoredId = '';
    toast('已恢复', true);
  }, 5200);

  // 5.2 秒后才真正删仓库文件，期间撤销零成本
  setTimeout(async () => {
    if (cancelled) return;
    try {
      const files = await DiaryAPI.listAll();
      const dir = entry.path.replace(/\/[^/]+$/, '');
      const base = entry.name.replace(/\.md$/, '');
      const doomed = files.filter(f => f.path.startsWith(dir + '/images/') && f.path.includes(base + '-'));
      // md + 全部配图一次原子删除（逐个并发 DELETE 会互相 409）
      await DiaryAPI.writeBatch({ deletes: [entry.path, ...doomed.map(f => f.path)], message: `🗑 ${entry.path}` });
      state.mdPaths.delete(entry.path);
      DiaryAPI.invalidateImages(doomed.map(f => f.path));
    } catch (err) {
      toast('删除失败：' + err.message);
      await loadData();                 // 拉回仓库真实状态，界面不留幻觉
    }
  }, 5200);
}

/* ---------------- 灯箱（跨卡片图片序列） ---------------- */
function openLightbox(img) {
  const abs = img.dataset.abs || img.src;
  let idx = state.imageSequence.findIndex(it => it.abs === abs);
  if (idx < 0) {
    // 序列未命中：先用当前已渲染列表重建一次（如回忆弹层/预览里临时加入的图）
    const rebuilt = buildImageSequence(prepareList().shown);
    const hit = rebuilt.findIndex(it => it.abs === abs);
    if (hit >= 0) {
      state.imageSequence = rebuilt;
      idx = hit;
    } else {                         // 仍找不到：单独成序（容错）
      const cap = img.alt && img.alt !== '图' ? img.alt : '';
      state.imageSequence = [{ abs, entry: '', cap }];
      idx = 0;
    }
  }
  state.lbIndex = idx;
  $('#lightbox').classList.remove('hidden');
  updateLightbox();
}

function updateLightbox() {
  const n = state.imageSequence.length;
  const idx = state.lbIndex;
  const item = state.imageSequence[idx];
  const imgEl = $('#lightboxImg');
  imgEl.removeAttribute('src');
  if (item) {
    const show = url => {
      if (state.lbIndex !== idx || $('#lightbox').classList.contains('hidden')) return;
      imgEl.src = url;
      imgEl.alt = item.cap || '预览';
    };
    if (/^(https?:|data:)/.test(item.abs)) show(item.abs);   // 外链图直接显示，不走仓库 API
    else DiaryAPI.getImageURL(item.abs).then(show).catch(() => {});
  }
  const capEl = $('#lightboxCap');
  if (capEl) capEl.textContent = (item && item.cap) || '';
  $('#lightboxCount').textContent = n > 1 ? `${idx + 1} / ${n}` : '';
  $('#lightboxPrev').style.display = n > 1 ? '' : 'none';
  $('#lightboxNext').style.display = n > 1 ? '' : 'none';
  renderLightboxStrip();
}

/* 灯箱底部胶片条：只渲染当前附近窗口，缩略图走缓存 */
function renderLightboxStrip() {
  const strip = $('#lbStrip');
  if (!strip) return;
  const n = state.imageSequence.length;
  if (n < 2) { strip.classList.add('hidden'); strip.innerHTML = ''; return; }
  strip.classList.remove('hidden');
  const lo = Math.max(0, state.lbIndex - 8);
  const hi = Math.min(n, state.lbIndex + 9);
  let html = '';
  for (let i = lo; i < hi; i++) html += `<button class="lb-thumb${i === state.lbIndex ? ' active' : ''}" data-idx="${i}" type="button" aria-label="第 ${i + 1} 张"></button>`;
  strip.innerHTML = html;
  [...strip.children].forEach((btn, k) => {
    const i = lo + k;
    DiaryAPI.getImageURL(state.imageSequence[i].abs).then(url => {
      if (btn.isConnected) btn.innerHTML = `<img src="${url}" alt="">`;
    }).catch(() => btn.remove());
  });
  const act = strip.querySelector('.lb-thumb.active');
  if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
}

function moveLightbox(dir) {
  const n = state.imageSequence.length;
  if (n < 2 || $('#lightbox').classList.contains('hidden')) return;
  state.lbIndex = (state.lbIndex + dir + n) % n;   // 首尾循环
  updateLightbox();
}

function downloadLightboxImage() {
  const item = state.imageSequence[state.lbIndex];
  if (!item) return;
  const clickDownload = (url, isExternal) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = (item.abs.split('?')[0].split('/').pop()) || 'image.jpg';
    if (isExternal) { a.target = '_blank'; a.rel = 'noopener'; }
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('已开始下载', true);
  };
  if (/^(https?:|data:)/.test(item.abs)) { clickDownload(item.abs, true); return; }
  DiaryAPI.getImageURL(item.abs).then(url => clickDownload(url, false)).catch(e => toast('下载失败：' + e.message));
}

/* ---------------- 图片墙 ---------------- */
function openWall() {
  const grid = $('#wallGrid');
  const seq = state.imageSequence;
  $('#wallCount').textContent = seq.length + ' 张';
  if (!seq.length) {
    grid.innerHTML = '<div class="empty-wall">还没有图片</div>';
  } else {
    grid.innerHTML = seq.map(it =>
      `<span class="md-img-rel wall-cell" data-src="${escapeHtml(it.abs)}" data-alt="${escapeHtml(it.cap || '图')}" data-md-path=""></span>`).join('');
    lazyLoadImages(grid);
  }
  $('#imageWall').classList.remove('hidden');
}
function closeWall() {
  const wall = $('#imageWall');
  if (wall) wall.classList.add('hidden');
}

/* ---------------- 那年今日 / 随机回忆 ---------------- */
let currentMemory = null;
let memSavedSeq = null;   // 打开回忆前时间线的图片序列（关掉回忆要还回去，否则灯箱/图墙只剩回忆里的图）

function ensureModal(id, cls, html) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    el.className = `modal hidden ${cls || ''}`.trim();
    el.innerHTML = html;
    document.body.appendChild(el);
  }
  return el;
}

function memoryModalEl() {
  return ensureModal('memoryModal', 'memory-modal', `
  <div class="dialog glass memory-card">
    <div class="dialog-head">
      <span class="dialog-title" id="memoryTitle">那年今日</span>
      <button class="icon-btn" id="memoryClose" title="关闭">✕</button>
    </div>
    <div class="dialog-body" id="memoryBody"></div>
    <div class="memory-foot">
      <button class="btn-ghost" id="memoryShuffle" type="button">🎲 换一条</button>
      <button class="btn-primary" id="memoryJump" type="button">去看看</button>
    </div>
  </div>`);
}

function pickMemory() {
  const now = new Date();
  const mmdd = `${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const todayPrefix = `${now.getFullYear()}-${mmdd}`;
  const past = state.entries.filter(e => e.name.includes(`-${mmdd}-`) && !e.name.startsWith(todayPrefix));
  let pool = past.length ? past : state.entries.filter(e => !e.name.startsWith(todayPrefix));
  if (!pool.length) pool = state.entries;
  return { entry: pool[Math.floor(Math.random() * pool.length)], isToday: past.length > 0 };
}

function showMemory() {
  const { entry, isToday } = pickMemory();
  if (!entry) return;
  currentMemory = entry;
  const t = typeInfo(entry.type);
  const md = moodInfo(entry.mood);
  const titleEl = $('#memoryTitle');
  if (titleEl) titleEl.textContent = isToday ? '那年今日' : '随机回忆';
  const bodyEl = $('#memoryBody');
  bodyEl.innerHTML = `
    <div class="memory-meta">
      ${isToday ? '<span class="memory-tag">那年今日</span>' : ''}
      <span>${escapeHtml(dayKeyOf(entry.name))}</span>
      <span style="color:${t.color}">${t.icon} ${t.label}</span>
      ${md ? `<span class="entry-mood">${md.emoji} ${md.label}</span>` : ''}
    </div>
    <div class="memory-content entry-body">${renderMarkdown(entry.body || '', entry.path)}</div>
    ${entry.tags.length ? `<div class="entry-tags">${entry.tags.map(tg => `<span class="tag">#${escapeHtml(tg)}</span>`).join('')}</div>` : ''}`;
  if (!memSavedSeq) memSavedSeq = { seq: state.imageSequence, lbIndex: state.lbIndex };
  state.imageSequence = buildImageSequence([entry]);
  state.lbIndex = 0;
  lazyLoadImages(bodyEl);
}

function openMemory() {
  if (!state.entries.length) { toast('先记录几条，才有回忆可翻'); return; }
  memoryModalEl().classList.remove('hidden');
  showMemory();
}
function closeMemory() {
  const m = $('#memoryModal');
  if (m) m.classList.add('hidden');
  if (memSavedSeq) {
    state.imageSequence = memSavedSeq.seq;
    state.lbIndex = memSavedSeq.lbIndex;
    memSavedSeq = null;
  }
  currentMemory = null;
}

/* ---------------- 日历热力 + 统计 ---------------- */
function computeStats(entries, ym) {
  const today = new Date();
  const todayKey = cutoffDay();
  const daySet = new Set(entries.map(e => dayKeyOf(e.name)).filter(Boolean));
  const days = [...daySet].sort();
  let streak = 0;
  if (days.length) {
    const last = parseDayKey(days[days.length - 1]);
    const diff = Math.round((parseDayKey(todayKey) - last) / 86400000);
    if (diff <= 1) {                 // 最近一次记录是今天或昨天，连续才算还活着
      streak = 1;
      let cur = last;
      for (;;) {
        const prev = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() - 1);
        if (!daySet.has(fmtDayKey(prev))) break;
        streak++;
        cur = prev;
      }
    }
  }
  const monthCount = ym ? entries.filter(e => e.name.startsWith(ym)).length : 0;
  return { totalDays: daySet.size, streak, monthCount };
}

function calendarModalEl() {
  return ensureModal('calendarModal', 'calendar-modal', `
  <div class="dialog glass calendar-card">
    <div class="dialog-head">
      <span class="dialog-title">日历 · 记录足迹</span>
      <button class="icon-btn" id="calendarClose" title="关闭">✕</button>
    </div>
    <div class="dialog-body">
      <div class="cal-stats" id="calStats"></div>
      <div class="cal-nav">
        <button class="icon-btn" id="calPrev" title="上个月" type="button">‹</button>
        <span class="cal-month" id="calMonth"></span>
        <button class="icon-btn" id="calNext" title="下个月" type="button">›</button>
      </div>
      <div class="cal-grid" id="calGrid"></div>
      <p class="cal-tip">颜色越深表示当天记录越多，点日期跳转到当天</p>
    </div>
  </div>`);
}

function addMonths(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function openCalendar() {
  const el = calendarModalEl();
  if (!state.calMonth) {
    const now = new Date();
    state.calMonth = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  }
  el.classList.remove('hidden');
  renderCalendar();
}
function closeCalendar() {
  const el = $('#calendarModal');
  if (el) el.classList.add('hidden');
}

function renderCalendar() {
  const ym = state.calMonth;
  const [y, m] = ym.split('-').map(Number);
  const monthEl = $('#calMonth');
  if (monthEl) monthEl.textContent = `${y} 年 ${m} 月`;
  const st = computeStats(state.entries, ym);
  const statsEl = $('#calStats');
  if (statsEl) statsEl.innerHTML = `<span><b>${st.totalDays}</b> 天有记录</span><span>连续 <b>${st.streak}</b> 天</span><span>本月 <b>${st.monthCount}</b> 条</span><span>共 <b>${state.entries.length}</b> 条</span>`;
  const grid = $('#calGrid');
  if (!grid) return;
  const counts = new Map();
  for (const e of state.entries) {
    const dk = dayKeyOf(e.name);
    counts.set(dk, (counts.get(dk) || 0) + 1);
  }
  const startDow = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const todayKey = cutoffDay();
  let html = ['日', '一', '二', '三', '四', '五', '六'].map(w => `<span class="cal-wd">${w}</span>`).join('');
  for (let i = 0; i < startDow; i++) html += '<span class="cal-cell blank"></span>';
  for (let d = 1; d <= daysInMonth; d++) {
    const dk = `${y}-${pad2(m)}-${pad2(d)}`;
    const cnt = counts.get(dk) || 0;
    const lvl = cnt >= 3 ? ' l3' : cnt === 2 ? ' l2' : cnt === 1 ? ' l1' : '';
    html += `<button class="cal-cell${lvl}${dk === todayKey ? ' today' : ''}" data-day="${dk}" type="button" ${cnt ? '' : 'disabled'}>
      <em>${d}</em>${cnt ? `<i>${cnt}</i>` : ''}</button>`;
  }
  grid.innerHTML = html;
}

/* ---------------- 导出备份（zip，零依赖） ---------------- */
async function exportBackup() {
  if (!DiaryAPI.getToken()) { toast('请先登录'); return; }
  toast('正在收集数据…', false, true);
  try {
    const files = (await DiaryAPI.listAll()).slice().sort((a, b) => a.path.localeCompare(b.path));
    const enc = new TextEncoder();
    const out = new Map();
    let done = 0;
    await mapPool(files, 3, async f => {
      const raw = await DiaryAPI.readRaw(f.path);
      const data = raw.kind === 'image'
        ? new Uint8Array(await raw.blob.arrayBuffer())
        : enc.encode(raw.text);
      out.set(f.path, data);
      done++;
      if (files.length > 8 && (done % 5 === 0 || done === files.length)) toast(`正在打包 ${done}/${files.length}…`, false, true);
    });
    const zipBlob = buildZip(files.map(f => ({ name: f.path, data: out.get(f.path) })));
    const d = new Date();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zipBlob);
    a.download = `diary-backup-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`已导出 ${files.length} 个文件（${fmtBytes(zipBlob.size)}）✓`, true);
  } catch (e) {
    toast('导出失败：' + e.message);
  }
}

/* ---------------- 设置/登录通用 ---------------- */
function clearSettings() {
  DiaryAPI.clearToken();
  closeSettings();
  $('#loginScreen').classList.remove('hidden');
  $('#app').classList.add('hidden');
}
function setLoginMsg(m, ok = false) {
  const el = $('#loginMsg');
  if (!el) return;
  el.textContent = m;
  el.classList.toggle('ok', ok);
}

/* 当前目录下的视图地址（兼容 /diary/ 这种省略文件名的访问） */
function viewUrl(file) {
  const u = new URL(location.href);
  let p = u.pathname.replace(/index(-mobile)?\.html?$/i, '');
  if (!/\/$/.test(p)) p += '/';
  u.pathname = p + file;
  return u.href;
}

function closeAllMenus() {
  $$('.entry-menu-pop').forEach(p => p.classList.add('hidden'));
}

/* ---------------- 时间线点击委托（两端共用） ---------------- */
function handleTimelineClick(e) {
  const loadMore = e.target.closest('#loadMoreBtn');
  if (loadMore) {
    state.limit = state.limit + PAGE_SIZE;
    render();
    return;
  }
  const fclear = e.target.closest('[data-fclear]');
  if (fclear) { state.filterTags.clear(); render(); return; }
  const fchip = e.target.closest('.fchip[data-ftag]');
  if (fchip) { toggleTagFilter(fchip.dataset.ftag); return; }

  const menuBtn = e.target.closest('.entry-menu-btn');
  if (menuBtn) {
    const card = menuBtn.closest('.entry-card');
    const entry = state.entries.find(x => x.name === (card && card.dataset.id));
    const pop = menuBtn.nextElementSibling;
    if (pop && pop.classList.contains('entry-menu-pop')) {   // 桌面端下拉菜单
      const wasOpen = !pop.classList.contains('hidden');
      closeAllMenus();
      if (!wasOpen) pop.classList.remove('hidden');
    } else if (entry && typeof showActions === 'function') { // 移动端操作面板
      showActions(entry);
    }
    return;
  }
  const menuItem = e.target.closest('.entry-menu-item');
  if (menuItem) {
    const card = menuItem.closest('.entry-card');
    const entry = state.entries.find(x => x.name === (card && card.dataset.id));
    if (!entry) return;
    closeAllMenus();
    const act = menuItem.dataset.act;
    if (act === 'edit') openEditor(entry);
    else if (act === 'delete') deleteEntry(entry);
    else if (act === 'pin') togglePin(entry);
    return;
  }

  // 纯文字卡片：点击任意位置展开/收起（菜单/标签/图片/链接除外）
  const cardEl = e.target.closest('.entry-card');
  if (cardEl && !e.target.closest('.tag') && !e.target.closest('.md-img') && !e.target.closest('a') && !e.target.closest('.entry-menu')) {
    const bodyEl = cardEl.querySelector('.entry-body');
    const tgBtn = cardEl.querySelector('.entry-toggle');
    if (bodyEl && tgBtn) {
      const expanding = bodyEl.classList.contains('entry-body-collapsed');
      bodyEl.classList.toggle('entry-body-collapsed', !expanding);
      tgBtn.textContent = expanding ? '收起' : '展开';
      tgBtn.dataset.toggle = expanding ? 'collapse' : 'expand';
      if (expanding) state.expandedIds.add(cardEl.dataset.id);
      else state.expandedIds.delete(cardEl.dataset.id);
      return;
    }
  }
  const tag = e.target.closest('.tag');
  if (tag) { toggleTagFilter(tag.dataset.tag); return; }
  const img = e.target.closest('.md-img');
  if (img) { openLightbox(img); return; }
}

/* ---------------- 事件绑定（共享部分；各端 bindEvents 仍需调用） ---------------- */
function bindCoreEvents() {
  // 搜索 + 历史/标签联想
  let searchTimer = null;
  const searchInput = $('#searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', e => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.search = e.target.value; render(); }, 200);
      updateSuggestions(e.target.value);
    });
    searchInput.addEventListener('focus', e => updateSuggestions(e.target.value));
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        state.search = searchInput.value;
        pushSearchHistory(searchInput.value);
        closeSuggestions();
        render();
        searchInput.blur();
      }
    });
  }
  const suggest = $('#searchSuggest');
  if (suggest) {
    suggest.addEventListener('click', e => {
      const hist = e.target.closest('.history-item');
      if (hist) {
        const q = hist.dataset.q || '';
        state.search = q;
        if (searchInput) searchInput.value = q;
        closeSuggestions();
        render();
        return;
      }
      const item = e.target.closest('.suggest-item');
      if (item && item.dataset.tag) {
        state.search = '';
        if (searchInput) searchInput.value = '';
        state.filterTags.add(item.dataset.tag);
        closeSuggestions();
        render();
      }
    });
  }

  // 类型 tab
  const tabs = $('#typeTabs');
  if (tabs) {
    tabs.addEventListener('click', e => {
      const btn = e.target.closest('.type-tab');
      if (!btn) return;
      state.filterType = btn.dataset.type;
      state.filterTags.clear();          // 切分类时清掉标签筛选，避免叠加残留
      $$('.type-tab', tabs).forEach(b => b.classList.toggle('active', b === btn));
      render();
    });
  }
  const monthSel = $('#monthSelect');
  if (monthSel) monthSel.addEventListener('change', e => jumpToMonth(e.target.value));

  // 编辑器
  const on = (sel, ev, fn, opts) => { const el = $(sel); if (el) el.addEventListener(ev, fn, opts); };
  on('#fabBtn', 'click', () => openEditor(null));
  on('#editorClose', 'click', () => closeEditor());
  on('#saveBtn', 'click', saveEntry);
  on('#previewBtn', 'click', togglePreview);
  // 配图入口：桌面「配图」/ 移动「拍照」「相册」都只是触发对应隐藏 file input
  on('#imgBtn', 'click', () => { const fi = $('#fileInput'); if (fi) fi.click(); });
  on('#cameraBtn', 'click', () => { const ci = $('#cameraInput'); if (ci) ci.click(); });
  on('#albumBtn', 'click', () => { const ai = $('#albumInput'); if (ai) ai.click(); });
  on('#typePicker', 'click', e => { const opt = e.target.closest('.type-opt'); if (opt) setType(opt.dataset.type); });
  on('#moodRow', 'click', e => { const b = e.target.closest('.mood-opt'); if (b) setMood(state.mood === b.dataset.mood ? '' : b.dataset.mood); });
  on('#tagInput', 'keydown', e => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(e.target.value);
      e.target.value = '';
    }
  });
  on('#tagChips', 'click', e => {
    const x = e.target.closest('.chip-x');
    if (x) { state.tags.delete(x.dataset.tag); renderTagChips(); }
  });
  on('#autoBtn', 'click', () => {
    const text = $('#editorBody').value.trim();
    if (!text) { toast('先写点内容，再自动排版'); return; }
    const { formattedText, suggestedTags } = autoFormat(text);
    $('#editorBody').value = formattedText;
    state.cursor = formattedText.length;      // 排版后光标回到末尾，免得之后配图插错位置
    suggestedTags.forEach(tg => state.tags.add(tg));
    renderTagChips();
    toast('已自动排版 ✨', true);
  });
  /* 文件选择：先把 FileList 快照成数组再清空 value。
     value='' 会让 live FileList 变空，异步压缩循环只能读到第一张（一次只能加一张图的元凶） */
  ['#fileInput', '#cameraInput', '#albumInput'].forEach(sel => on(sel, 'change', e => {
    const input = e.currentTarget;
    const picked = Array.from(input.files || []);
    input.value = '';
    if (picked.length) onFilesPicked(picked);
  }));
  bindImgStripEvents();
  on('#capInput', 'input', e => {
    const img = state.newImages.find(i => i.uid === state.selectedImgUid);
    if (img) img.cap = e.target.value;
  });
  on('#capInput', 'blur', () => {
    const img = state.newImages.find(i => i.uid === state.selectedImgUid);
    if (img) { img.cap = cleanCaption(img.cap); renderImgStrip(); }
  });

  // 粘贴截图直接配图（编辑器任意位置 Ctrl+V）
  on('#editor', 'paste', e => {
    const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
    const files = items.filter(it => it.kind === 'file' && /^image\//.test(it.type))
      .map(it => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    onFilesPicked(files);
  });

  // 光标位置（配图插到光标处）+ 自动存草稿
  const bodyEl = $('#editorBody');
  if (bodyEl) {
    const trackCursor = () => { state.cursor = bodyEl.selectionStart ?? bodyEl.value.length; };
    ['keyup', 'click', 'select', 'focus'].forEach(ev => bodyEl.addEventListener(ev, trackCursor));
    let draftTimer = null;
    const queueDraft = () => {
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => {
        const ed = $('#editor');
        if (ed && !ed.classList.contains('hidden')) saveDraft();
      }, 800);
    };
    bodyEl.addEventListener('input', () => { trackCursor(); queueDraft(); });
    const srcInput = $('#sourceInput');
    if (srcInput) srcInput.addEventListener('input', queueDraft);
    window.addEventListener('pagehide', () => {
      const ed = $('#editor');
      if (ed && !ed.classList.contains('hidden')) saveDraft();
    });
  }

  // 时间线
  on('#timeline', 'click', handleTimelineClick);

  // 灯箱
  on('#lightboxClose', 'click', () => $('#lightbox').classList.add('hidden'));
  on('#lightboxPrev', 'click', e => { e.stopPropagation(); moveLightbox(-1); });
  on('#lightboxNext', 'click', e => { e.stopPropagation(); moveLightbox(1); });
  on('#lightbox', 'click', e => {
    const lb = $('#lightbox');
    if (e.target === lb && !lb._justSwiped) lb.classList.add('hidden');   // 移动端刚滑完那一下不算关闭
    lb._justSwiped = false;
  });
  on('#lbStrip', 'click', e => {
    const th = e.target.closest('.lb-thumb');
    if (th) { state.lbIndex = Number(th.dataset.idx); updateLightbox(); }
  });
  on('#lbDownload', 'click', e => { e.stopPropagation(); downloadLightboxImage(); });

  // 图片墙
  on('#wallBtn', 'click', openWall);
  on('#wallClose', 'click', closeWall);
  on('#imageWall', 'click', e => { if (e.target.id === 'imageWall') closeWall(); });
  on('#wallGrid', 'click', e => { const img = e.target.closest('.md-img'); if (img) openLightbox(img); });

  // 那年今日 / 日历 / 导出 / 弹层按钮（动态生成的弹层用 document 委托）
  on('#memoryBtn', 'click', openMemory);
  on('#calendarBtn', 'click', openCalendar);
  on('#exportBtn', 'click', exportBackup);
  on('#settingsClear', 'click', () => clearSettings());
  document.addEventListener('click', e => {
    const t = e.target instanceof Element ? e.target : null;   // 事件目标可能是 document / text
    if (!t) return;
    // 点击外部关闭菜单（桌面端下拉）；搜索联想由下面分支 / 输入框事件关闭
    if (!t.closest('.entry-menu')) closeAllMenus();
    if (t.closest('#memoryShuffle')) showMemory();
    else if (t.closest('#memoryJump')) {
      const en = currentMemory;
      closeMemory();
      if (en) goToDay(dayKeyOf(en.name));
    }
    else if (t.closest('#memoryClose') || t.id === 'memoryModal') closeMemory();
    else if (t.closest('#calendarClose') || t.id === 'calendarModal') closeCalendar();
    else if (t.closest('#calPrev')) { state.calMonth = addMonths(state.calMonth, -1); renderCalendar(); }
    else if (t.closest('#calNext')) { state.calMonth = addMonths(state.calMonth, 1); renderCalendar(); }
    else if (t.closest('.cal-cell[data-day]')) {
      const cell = t.closest('.cal-cell[data-day]');
      if (!cell.disabled) { const dk = cell.dataset.day; closeCalendar(); goToDay(dk); }
    }
    else if (t.closest('#memoryBody .md-img')) openLightbox(t.closest('#memoryBody .md-img'));
    else if (t.closest('#emptyStartBtn')) openEditor(null);
    else if (t.closest('#emptySampleBtn')) startSample();
    else if (t.closest('#emptyClearBtn')) clearAllFilters();
    else if (!t.closest('.search-wrap2')) closeSuggestions();
  });

  // 键盘快捷键：Esc 逐层关闭；N 新建；/ 搜索；Ctrl/⌘+Enter 保存；←→ 只在灯箱打开时翻图
  document.addEventListener('keydown', e => {
    const t = e.target;
    const tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || !!(t && t.isContentEditable);
    const visible = sel => { const el = $(sel); return !!(el && !el.classList.contains('hidden')); };
    if (e.key === 'Escape') {
      if (visible('#lightbox')) { $('#lightbox').classList.add('hidden'); return; }
      if (visible('#imageWall')) { closeWall(); return; }
      if (visible('#calendarModal')) { closeCalendar(); return; }
      if (visible('#memoryModal')) { closeMemory(); return; }
      if (visible('#editor')) { closeEditor(); return; }
      if (visible('#settings')) { closeSettings(); return; }
      closeAllMenus();
      closeSuggestions();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (visible('#editor')) { e.preventDefault(); saveEntry(); }
      return;
    }
    if (typing) return;
    if (e.key === 'ArrowLeft') { if (visible('#lightbox')) moveLightbox(-1); return; }
    if (e.key === 'ArrowRight') { if (visible('#lightbox')) moveLightbox(1); return; }
    if ((e.key === 'n' || e.key === 'N') && visible('#app') && !document.querySelector('.modal:not(.hidden)')
        && !visible('#lightbox') && !visible('#imageWall')) {
      e.preventDefault();
      openEditor(null);
      return;
    }
    if (e.key === '/' && visible('#app') && !visible('#editor')) {
      e.preventDefault();
      const si = $('#searchInput');
      if (si) si.focus();
    }
  });
}

bindCoreEvents();

/* PWA：仅 https 下注册（本地测试 / file:// 不注册） */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
