/* ============================================================
 * 剪影 · 灵感收藏站 — 桌面版视图逻辑
 * 时间线 / 筛选 / 编辑器 / 设置
 * ============================================================ */

'use strict';

const state = {
  entries: [],
  mdPaths: new Set(),
  filterType: 'all',
  filterTag: '',
  search: '',
  editing: null,          // 正在编辑的条目（null = 新建）
  currentType: 'note',
  tags: new Set(),
  newImages: [],          // [{ uid, blob, ext, url }]，uid 对应正文里的 img://uid 占位
  imgSeq: 0,              // 配图占位序号
  cursor: 0,              // 正文最近一次光标位置（配图插到这里）
  isLoading: false,
  expandedIds: new Set(), // 已手动展开的文字卡片 id，render 后恢复
  snapshot: null,         // 打开编辑器时的内容快照，用于未保存检测
  imageSequence: [],      // 当前过滤状态下全部图片序列（跨卡片灯箱/图墙）
  lbIndex: 0,             // 灯箱当前图在序列中的位置
};

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

/* ---------------- 工具 ---------------- */
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function dayKeyOf(name) { return (name.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || ''; }
function monthKeyOf(name) { return (name.match(/^(\d{4}-\d{2})/) || [])[1] || ''; }

let toastTimer = null;
function toast(msg, ok = false, persist = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('ok', ok);
  el.classList.remove('has-act');
  el.classList.add('show');
  clearTimeout(toastTimer);
  if (persist) return;                    // 持久提示：由后续调用覆盖
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* 带动作按钮的提示（用于「删除可撤销」这类需要即时反悔的操作） */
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
    if (err.status === 401 || err.status === 403) {
      $('#loginScreen').classList.remove('hidden');
      $('#app').classList.add('hidden');
      setLoginMsg('Token 无效或无权限，请检查');
    } else {
      toast('连接失败：' + err.message);
    }
  } finally {
    setLoading(false);
  }
}

function setLoading(on) {
  const btn = $('#loginBtn');
  btn.disabled = on;
  btn.textContent = on ? '连接中…' : '进入 · 连接数据仓库';
}

/* ---------------- 数据加载 ---------------- */
/* 加载中骨架卡片 */
function renderSkeleton() {
  const empty = $('#emptyState');
  empty.classList.add('hidden');
  const t = $('#timeline');
  const cards = Array.from({ length: 6 }, (_, i) =>
    `<div class="skeleton-card" style="animation-delay:${i * 80}ms">
      <div class="sk sk-head"></div>
      <div class="sk sk-line w90"></div>
      <div class="sk sk-line w100"></div>
      <div class="sk sk-line w60"></div>
    </div>`).join('');
  t.innerHTML = cards;
}

async function loadData() {
  if (!state.entries.length) renderSkeleton();   // 仅首次加载显示骨架，刷新时保留旧列表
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

/* ---------------- 月份导航 ---------------- */
function buildMonthSelect() {
  const sel = $('#monthSelect');
  const months = [...new Set(state.entries.map(e => monthKeyOf(e.name)))]
    .filter(Boolean).sort().reverse();
  sel.innerHTML = '<option value="">全部月份</option>' +
    months.map(m => `<option value="${m}">${m.replace('-', '年')}月</option>`).join('');
}

function jumpToMonth(m) {
  if (!m) return;
  const card = [...$$('.entry-card')].find(c => c.dataset.month === m);
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    card.classList.add('flash');
    setTimeout(() => card.classList.remove('flash'), 1200);
  }
}

/* ---------------- 渲染 ---------------- */
function render() {
  const { filterType, filterTag, search } = state;
  const q = search.toLowerCase().trim();

  let list = state.entries.filter(e => {
    if (filterType !== 'all' && e.type !== filterType) return false;
    if (filterTag && !e.tags.includes(filterTag)) return false;
    if (q) {
      const hay = `${e.body} ${e.tags.join(' ')} ${e.source}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const timeline = $('#timeline');
  const empty = $('#emptyState');
  if (!list.length) {
    timeline.innerHTML = '';
    empty.classList.remove('hidden');
  } else {
    empty.classList.add('hidden');
    timeline.innerHTML = list.map((e, i) => renderCard(e, i * 50)).join('');
  }
  state.imageSequence = buildImageSequence(list);   // 跟随过滤条件
  updateStats();
  autoUncollapseShortNotes($('#timeline'));
  lazyLoadImages($('#timeline'));
}

function renderCard(entry, delay) {
  const t = typeInfo(entry.type);
  const tags = entry.tags.map(tg =>
    `<span class="tag${tg === state.filterTag ? ' active' : ''}" data-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</span>`
  ).join('');
  const source = entry.type === 'quote' && entry.source
    ? `<div class="entry-source">${escapeHtml(entry.source)}</div>` : '';
  const bodyHtml = renderMarkdown(entry.body || '', entry.path);
  const time = (entry.name.match(/(\d{4})-(\d{2})-(\d{2})-(\d{6})\.md/) || []).slice(1, 5).join('');
  const timeStr = time ? `${time.slice(4, 6)}-${time.slice(6, 8)} ${time.slice(8, 10)}:${time.slice(10, 12)}` : '';

  // 纯文字笔记：默认收起（限高 + 展开按钮），手动展开过的保持展开；带图笔记保持完整
  const hasImg = /!\[[^\]]*\]\([^)]+\)/.test(entry.body || '');
  const expanded = !hasImg && state.expandedIds.has(entry.name);
  const bodyHtmlFinal = hasImg
    ? `<div class="entry-body">${bodyHtml}</div>`
    : `<div class="entry-body${expanded ? '' : ' entry-body-collapsed'}">${bodyHtml}</div><button class="entry-toggle" data-toggle="${expanded ? 'collapse' : 'expand'}">${expanded ? '收起' : '展开'}</button>`;

  return `<article class="entry-card" data-id="${escapeHtml(entry.name)}" data-month="${monthKeyOf(entry.name)}" style="animation-delay:${Math.min(delay, 500)}ms">
    <div class="entry-head">
      <span class="entry-type" style="color:${t.color}"><i>${t.icon}</i>${t.label}</span>
      <span class="entry-time">${timeStr}</span>
      <div class="entry-menu">
        <button class="entry-menu-btn" title="操作">⋯</button>
        <div class="entry-menu-pop hidden">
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

/* 搜索标签联想：输入前缀匹配已有标签 */
function allTags() { return [...new Set(state.entries.flatMap(e => e.tags))].sort(); }
function updateSuggestions(q) {
  const box = $('#searchSuggest');
  const t = (q || '').trim().toLowerCase();
  const tags = allTags().filter(tg => tg.toLowerCase().includes(t));
  if (!t || !tags.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = tags.slice(0, 8).map(tg =>
    `<button class="suggest-item" data-tag="${escapeHtml(tg)}">#${escapeHtml(tg)}</button>`).join('');
  box.classList.remove('hidden');
}
function closeSuggestions() { $('#searchSuggest').classList.add('hidden'); $('#searchSuggest').innerHTML = ''; }

/* 折叠卡片渲染后：内容未超出折叠高度（短笔记）则去掉折叠态和按钮 */
function autoUncollapseShortNotes(container) {
  container.querySelectorAll('.entry-body-collapsed').forEach(body => {
    if (body.scrollHeight <= body.clientHeight + 1) {
      body.classList.remove('entry-body-collapsed');
      const btn = body.nextElementSibling;
      if (btn && btn.classList.contains('entry-toggle')) btn.remove();
    }
  });
}

function updateStats() {
  $('#statCount').textContent = state.entries.length;
  $('#statTag').textContent = new Set(state.entries.flatMap(e => e.tags)).size;
  const imgCount = state.entries.reduce((n, e) =>
    n + ((e.body.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length), 0);
  $('#statImg').textContent = imgCount;
  $('#stats').classList.remove('hidden');
}

/* ---------------- 编辑器 ---------------- */
/* ---- 草稿：写一半关页面/接电话/误刷新都不丢 ---- */
const DRAFT_KEY = 'diary_draft';
const IMG_TOKEN_RE = /!\[[^\]]*\]\(img:\/\/(\d+)\)/g;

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
  if (state.editing) return;                       // 编辑已有条目不留草稿，避免和原文混淆
  const raw = $('#editorBody').value;
  const hadImages = /!\[[^\]]*\]\(img:\/\/\d+\)/.test(raw);   // 图片没法进 localStorage，恢复时要提醒
  const body = raw.replace(IMG_TOKEN_RE, '').trim();
  const tags = [...state.tags];
  const source = $('#sourceInput').value.trim();
  if (!body && !tags.length) { clearDraft(); return; }
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ body, tags, type: state.currentType, source, at: Date.now(), hadImages }));
  } catch {}
}
function fmtDraftWhen(at) {
  const d = new Date(at || Date.now());
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* 在正文光标处插入文本（配图占位用） */
function insertIntoBody(text) {
  const el = $('#editorBody');
  const cur = el.value;
  let pos = (typeof state.cursor === 'number' && state.cursor >= 0 && state.cursor <= cur.length)
    ? state.cursor : cur.length;
  const before = cur.slice(0, pos);
  const after = cur.slice(pos);
  const lead = before && !/\n$/.test(before) ? '\n\n' : '';
  const ins = lead + text + '\n';
  el.value = before + ins + after;
  const np = (before + ins).length;
  state.cursor = np;
  el.selectionStart = el.selectionEnd = np;
  if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  if (!isMobileDevice()) el.focus();
}

/* 删掉某张图在正文里的占位（配图缩略图点 ✕ 时同步） */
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
  state.tags = new Set(entry ? entry.tags : []);
  state.currentType = entry ? entry.type : 'note';

  let initBody = entry ? entry.body : '';
  let initSource = entry ? entry.source : '';
  let restored = null;
  if (!entry) {
    const d = readDraft();
    if (d && (d.body || (d.tags && d.tags.length))) {
      if (confirm(`继续上次没写完的内容吗？\n（${fmtDraftWhen(d.at)}）`)) {
        initBody = d.body || '';
        initSource = d.source || '';
        state.currentType = d.type || 'note';
        state.tags = new Set(d.tags || []);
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
  renderTagChips();
  renderImgStrip();
  $('#sourceRow').classList.toggle('hidden', state.currentType !== 'quote');
  state.snapshot = { body: $('#editorBody').value.trim(), source: $('#sourceInput').value.trim(), tags: [...state.tags], imgCount: state.newImages.length, type: state.currentType };
  state.cursor = $('#editorBody').value.length;
  resetPreview();
  $('#editor').classList.remove('hidden');
  const sc = $('#editorScroll');
  if (sc) sc.scrollTop = 0;
  setTimeout(() => $('#editorBody').focus(), 60);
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
    let html = renderMarkdown(body.value.trim() || '*（还没有内容）*', mdPath) || '*（还没有内容）*';
    preview.innerHTML = html;
    // 预览里把图片占位换成真图：本次新配的走 blob，已有图走缓存
    preview.querySelectorAll('.md-img-rel').forEach(ph => {
      const src = ph.dataset.src || '';
      const m = /^img:\/\/(\d+)$/.exec(src);
      if (m) {
        const img = state.newImages.find(n => n.uid === Number(m[1]));
        if (img) {
          const el = document.createElement('img');
          el.className = 'md-img'; el.src = img.url; el.alt = '';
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

/* 是否有未保存改动（对比打开时的快照） */
function hasUnsavedChanges() {
  const snap = state.snapshot;
  if (!snap) return false;
  if ($('#editorBody').value.trim() !== snap.body) return true;
  if ($('#sourceInput').value.trim() !== snap.source) return true;
  if (state.currentType !== snap.type) return true;
  const tags = [...state.tags];
  if (tags.length !== snap.tags.length || tags.some(t => !snap.tags.includes(t))) return true;
  if (state.newImages.length !== snap.imgCount) return true;
  return false;
}

function closeEditor(force = false) {
  if (!force) {
    const had = hasUnsavedChanges();
    if (state.editing) {
      // 编辑已有条目没有草稿兜底，改动未保存要问一句
      if (had && !confirm('改动还没保存，确定关闭吗？')) return;
    } else {
      saveDraft();                       // 新条目关掉就落草稿，下次打开可继续
      if (had) toast('已存为草稿，下次点 ＋ 可继续');
    }
  }
  $('#editor').classList.add('hidden');
  $('#fileInput').value = '';
  state.newImages.forEach(n => URL.revokeObjectURL(n.url));
  state.newImages = [];
  state.editing = null;
  state.snapshot = null;
}

function renderTypePicker() {
  $('#typePicker').innerHTML = TYPE_ORDER.map(t => {
    const info = TYPES[t];
    const on = state.currentType === t;
    return `<button class="type-opt${on ? ' active' : ''}" data-type="${t}" style="${on ? 'color:' + info.color : ''}">
      <i>${info.icon}</i><span>${info.label}</span>
    </button>`;
  }).join('');
}

function setType(t) {
  state.currentType = t;
  renderTypePicker();
  $('#sourceRow').classList.toggle('hidden', t !== 'quote');
}

function renderTagChips() {
  $('#tagChips').innerHTML = [...state.tags].map(tg =>
    `<span class="chip">${escapeHtml(tg)}<button class="chip-x" data-tag="${escapeHtml(tg)}">×</button></span>`
  ).join('');
}

function addTag(tg) {
  tg = tg.trim().replace(/^#/, '');
  if (!tg || state.tags.has(tg)) return;
  state.tags.add(tg);
  renderTagChips();
}

function renderImgStrip() {
  $('#imgStrip').innerHTML = state.newImages.map(img =>
    `<div class="img-preview">
      <img src="${img.url}" alt="预览">
      <button class="img-preview-x" data-uid="${img.uid}">✕</button>
    </div>`
  ).join('');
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
    state.newImages.push({ uid, blob: r.blob, ext: r.ext, url: URL.createObjectURL(r.blob) });
    tokens.push(`![](img://${uid})`);
  }
  if (!tokens.length) { toast('图片处理失败，换张试试'); return; }
  insertIntoBody(tokens.join('\n'));      // 插到正文光标处，而不是永远追加到末尾
  renderImgStrip();
  toast(`已添加 ${tokens.length} 张图片${tokens.length < total ? `（${total - tokens.length} 张失败）` : ''}`, true);
}

async function saveEntry() {
  const body = $('#editorBody').value.trim();
  if (!body && state.newImages.length === 0) { toast('写点内容或加张图吧'); return; }

  const btn = $('#saveBtn');
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = '保存中…';

  try {
    const type = state.currentType;
    const tags = [...state.tags];
    const source = $('#sourceInput').value.trim();

    let stamp, year, sha;
    if (state.editing) {
      const m = state.editing.name.match(/^(\d{4}-\d{2}-\d{2}-\d{6})(?:-(\d+))?\.md$/);
      stamp = m[1] + (m[2] ? '-' + m[2] : '');
      year = state.editing.name.slice(0, 4);
      sha = state.editing.sha;
    } else {
      stamp = await uniqueStamp();
      year = stamp.slice(0, 4);
    }

    const mdDir = `data/${year}`;

    // 正文里的 img://uid 占位 → 只上传被正文引用的图，并按出现顺序编号
    const order = [];
    let mm;
    IMG_TOKEN_RE.lastIndex = 0;
    while ((mm = IMG_TOKEN_RE.exec(body))) {
      const u = Number(mm[1]);
      if (!order.includes(u)) order.push(u);
    }
    const items = order.map(uid => state.newImages.find(n => n.uid === uid)).filter(Boolean);
    const imgStart = nextImageIndex(state.editing ? state.editing.body : '', stamp);
    const relOf = new Map();
    items.forEach((img, i) => relOf.set(img.uid, `images/${stamp}-${imgStart + i}.${img.ext || 'jpg'}`));

    const written = [];
    let uploaded = 0;
    let finalBody;
    let leftover = 0;
    try {
      if (items.length > 1) btn.textContent = `上传 0/${items.length}…`;
      await mapPool(items, 3, async img => {
        const rel = relOf.get(img.uid);
        const path = `${mdDir}/${rel}`;
        const res = await DiaryAPI.writeFile(path, await fileToBase64(img.blob));
        written.push({ path, sha: (res && res.sha) || '' });
        uploaded++;
        if (items.length > 1) btn.textContent = `上传 ${uploaded}/${items.length}…`;
      });
      // 占位替换成真实相对路径；被用户从正文里删掉的占位对应图不会上传
      finalBody = body.replace(IMG_TOKEN_RE, (m0, u) => {
        const rel = relOf.get(Number(u));
        return rel ? `![图](${rel})` : '';
      }).replace(/\n{3,}/g, '\n\n').trim();
      // 兜底：正文里若还残留 img://（标记被别的操作改坏），不能静默丢图
      leftover = (finalBody.match(/img:\/\//g) || []).length;

      const mdText = buildFrontmatter({ type, tags, source }, finalBody);
      await DiaryAPI.writeFile(`${mdDir}/${stamp}.md`, utf8ToBase64(mdText), sha);
    } catch (err) {
      // 写 md 失败 → 回滚刚上传的图片，避免仓库堆孤儿文件
      await Promise.all(written.map(w => (w.sha ? DiaryAPI.deleteFile(w.path, w.sha).catch(() => {}) : null)));
      throw err;
    }
    DiaryAPI.invalidateImages(written.map(w => w.path));

    if (state.editing) await cleanupOrphanImages(stamp, year, finalBody);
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

/* 生成不与现有文件冲突的时间戳文件名 */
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

/* 编辑保存后，清理该条目下不再被引用的图片 */
async function cleanupOrphanImages(stamp, year, body) {
  try {
    const kept = new Set();
    const mdDir = `data/${year}`;
    for (const m of body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      kept.add((mdDir + '/' + m[1]).replace(/\/+/g, '/'));
    }
    const files = await DiaryAPI.listAll();
    const prefix = `data/${year}/images/${stamp}-`;
    await Promise.all(files
      .filter(f => f.path.startsWith(prefix) && !kept.has(f.path))
      .map(f => DiaryAPI.deleteFile(f.path, f.sha).catch(() => {})));
  } catch { /* 清理失败不阻塞主流程 */ }
}

function deleteEntry(entry) {
  const t = typeInfo(entry.type);
  if (!confirm(`删除这条「${t.label}」吗？\n5 秒内可以撤销。`)) return;

  const at = state.entries.indexOf(entry);
  state.entries = state.entries.filter(e => e.path !== entry.path);
  render();

  let cancelled = false;
  toastAction('已删除', '撤销', () => {
    cancelled = true;
    state.entries.splice(at < 0 ? state.entries.length : at, 0, entry);
    state.entries.sort((a, b) => b.name.localeCompare(a.name));
    render();
    toast('已恢复', true);
  }, 5000);

  // 5 秒后才真正删仓库文件，期间撤销零成本
  setTimeout(async () => {
    if (cancelled) return;
    try {
      await DiaryAPI.deleteFile(entry.path, entry.sha);
      state.mdPaths.delete(entry.path);
      const files = await DiaryAPI.listAll();
      const dir = entry.path.replace(/\/[^/]+$/, '');
      const base = entry.name.replace(/\.md$/, '');
      const doomed = files.filter(f => f.path.startsWith(dir + '/images/') && f.path.includes(base + '-'));
      await Promise.all(doomed.map(f => DiaryAPI.deleteFile(f.path, f.sha).catch(() => {})));
      DiaryAPI.invalidateImages(doomed.map(f => f.path));
    } catch (err) {
      toast('删除失败：' + err.message);
      await loadData();                 // 拉回仓库真实状态，界面不留幻觉
    }
  }, 5200);
}

/* ---------------- 图片灯箱（跨卡片全局序列，左右切换） ---------------- */
function openLightbox(img) {
  const abs = img.dataset.abs || img.src;
  let idx = state.imageSequence.findIndex(it => it.abs === abs);
  if (idx < 0) {   // 序列未命中（容错）：单独成序
    state.imageSequence = [{ abs, entry: '' }];
    idx = 0;
  }
  state.lbIndex = idx;
  $('#lightbox').classList.remove('hidden');
  updateLightbox();
}

function updateLightbox() {
  const n = state.imageSequence.length;
  const idx = state.lbIndex;
  const item = state.imageSequence[idx];
  $('#lightboxImg').removeAttribute('src');
  if (item) {
    // 按需加载当前图（走缓存），先清空再显示避免闪旧图
    DiaryAPI.getImageURL(item.abs).then(url => {
      if (state.lbIndex !== idx || $('#lightbox').classList.contains('hidden')) return;
      $('#lightboxImg').src = url;
    }).catch(() => {});
  }
  $('#lightboxCount').textContent = n > 1 ? `${idx + 1} / ${n}` : '';
  $('#lightboxPrev').style.display = n > 1 ? '' : 'none';
  $('#lightboxNext').style.display = n > 1 ? '' : 'none';
}

function moveLightbox(dir) {
  const n = state.imageSequence.length;
  if (n < 2) return;
  state.lbIndex = (state.lbIndex + dir + n) % n;   // 首尾循环
  updateLightbox();
}

/* ---------------- 图片墙（全屏网格浏览全部图片） ---------------- */
function openWall() {
  const grid = $('#wallGrid');
  const seq = state.imageSequence;
  $('#wallCount').textContent = seq.length + ' 张';
  if (!seq.length) {
    grid.innerHTML = '<div class="empty-wall">还没有图片</div>';
  } else {
    grid.innerHTML = seq.map(it =>
      `<span class="md-img-rel wall-cell" data-src="${escapeHtml(it.abs)}" data-alt="图" data-md-path=""></span>`).join('');
    lazyLoadImages(grid);
  }
  $('#imageWall').classList.remove('hidden');
}
function closeWall() { $('#imageWall').classList.add('hidden'); }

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

function clearSettings() {
  DiaryAPI.clearToken();
  closeSettings();
  $('#loginScreen').classList.remove('hidden');
  $('#app').classList.add('hidden');
}

function setLoginMsg(m, ok = false) {
  const el = $('#loginMsg');
  el.textContent = m;
  el.classList.toggle('ok', ok);
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  // 登录
  $('#loginBtn').addEventListener('click', async () => {
    const t = $('#loginToken').value.trim();
    if (!t) { setLoginMsg('请粘贴 Token'); return; }
    DiaryAPI.setToken(t);
    await boot();
  });
  $('#loginGuideBtn').addEventListener('click', () => {
    $('#loginGuide').classList.toggle('hidden');
  });
  $('#loginToken').addEventListener('keydown', e => {
    if (e.key === 'Enter') $('#loginBtn').click();
  });

  // 类型 tabs
  $('#typeTabs').addEventListener('click', e => {
    const btn = e.target.closest('.type-tab');
    if (!btn) return;
    state.filterType = btn.dataset.type;
    state.filterTag = '';          // 切分类时清掉标签过滤，避免叠加残留
    $$('.type-tab', $('#typeTabs')).forEach(b => b.classList.toggle('active', b === btn));
    render();
  });

  // 搜索 + 标签联想
  let searchTimer = null;
  $('#searchInput').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = e.target.value; render(); }, 200);
    updateSuggestions(e.target.value);
  });
  $('#searchInput').addEventListener('focus', e => updateSuggestions(e.target.value));
  $('#searchSuggest').addEventListener('click', e => {
    const item = e.target.closest('.suggest-item');
    if (!item) return;
    state.filterTag = item.dataset.tag;
    state.search = ''; $('#searchInput').value = '';
    closeSuggestions();
    // 清掉搜索命中，切到该标签筛选；同时取消全部分类选中态
    $$('.type-tab', $('#typeTabs')).forEach(b => b.classList.toggle('active', b.dataset.type === 'all' && !state.filterTag));
    render();
  });
  document.addEventListener('click', e => { if (!e.target.closest('.search-wrap2')) closeSuggestions(); });

  // 月份跳转
  $('#monthSelect').addEventListener('change', e => jumpToMonth(e.target.value));

  // 悬浮写 + 关闭
  $('#fabBtn').addEventListener('click', () => openEditor(null));
  $('#editorClose').addEventListener('click', closeEditor);
  $('#saveBtn').addEventListener('click', saveEntry);

  // 类型选择
  $('#typePicker').addEventListener('click', e => {
    const opt = e.target.closest('.type-opt');
    if (opt) setType(opt.dataset.type);
  });

  // 预览切换
  $('#previewBtn').addEventListener('click', togglePreview);

  // 标签输入
  $('#tagInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(e.target.value);
      e.target.value = '';
    }
  });
  $('#tagChips').addEventListener('click', e => {
    const x = e.target.closest('.chip-x');
    if (x) { state.tags.delete(x.dataset.tag); renderTagChips(); }
  });

  // 自动排版
  $('#autoBtn').addEventListener('click', () => {
    const text = $('#editorBody').value.trim();
    if (!text) { toast('先写点内容，再自动排版'); return; }
    const { formattedText, suggestedTags } = autoFormat(text);
    $('#editorBody').value = formattedText;
    state.cursor = formattedText.length;      // 排版后光标回到末尾，免得之后配图插错位置
    suggestedTags.forEach(tg => state.tags.add(tg));
    renderTagChips();
    toast('已自动排版 ✨', true);
  });

  // 图片选择（可多选）
  $('#imgBtn').addEventListener('click', () => $('#fileInput').click());
  const fileInput = $('#fileInput');
  fileInput.addEventListener('change', () => {
    /* 先把 FileList 快照成数组再清空 value：value='' 会让 live FileList 变空，
       异步压缩循环只能读到第一张，表现为「一次只能加一张图」 */
    const picked = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (picked.length) onFilesPicked(picked);
  });
  $('#imgStrip').addEventListener('click', e => {
    const x = e.target.closest('.img-preview-x');
    if (x) {
      const uid = Number(x.dataset.uid);
      const idx = state.newImages.findIndex(n => n.uid === uid);
      if (idx >= 0) {
        URL.revokeObjectURL(state.newImages[idx].url);
        state.newImages.splice(idx, 1);
      }
      removeImgToken(uid);          // 同步清掉正文里的占位，别留死链
      renderImgStrip();
    }
  });

  // 记录光标位置（配图插到这里），并自动存草稿
  const bodyEl = $('#editorBody');
  const trackCursor = () => { state.cursor = bodyEl.selectionStart ?? bodyEl.value.length; };
  ['keyup', 'click', 'select', 'focus'].forEach(ev => bodyEl.addEventListener(ev, trackCursor));
  let draftTimer = null;
  const queueDraft = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => { if (!$('#editor').classList.contains('hidden')) saveDraft(); }, 800);
  };
  bodyEl.addEventListener('input', () => { trackCursor(); queueDraft(); });
  $('#sourceInput').addEventListener('input', queueDraft);
  window.addEventListener('pagehide', () => { if (!$('#editor').classList.contains('hidden')) saveDraft(); });

  // 拖拽上传
  const dropHint = $('#dropHint');
  const editorEl = $('#editor');
  ['dragenter', 'dragover'].forEach(ev => editorEl.addEventListener(ev, e => {
    e.preventDefault();
    dropHint.classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach(ev => editorEl.addEventListener(ev, e => {
    e.preventDefault();
    dropHint.classList.remove('dragover');
  }));
  editorEl.addEventListener('drop', e => {
    if (e.dataTransfer?.files?.length) {
      onFilesPicked(Array.from(e.dataTransfer.files));
    }
  });

  // 时间线事件委托：菜单 / 标签 / 图片
  $('#timeline').addEventListener('click', e => {
    const menuBtn = e.target.closest('.entry-menu-btn');
    if (menuBtn) {
      const pop = menuBtn.nextElementSibling;
      const wasOpen = !pop.classList.contains('hidden');
      closeAllMenus();
      if (!wasOpen) pop.classList.remove('hidden');
      return;
    }
    const menuItem = e.target.closest('.entry-menu-item');
    if (menuItem) {
      const card = menuItem.closest('.entry-card');
      const entry = state.entries.find(x => x.name === card.dataset.id);
      if (!entry) return;
      closeAllMenus();
      if (menuItem.dataset.act === 'edit') openEditor(entry);
      else if (menuItem.dataset.act === 'delete') deleteEntry(entry);
      return;
    }
    // 文字笔记展开/收起：点击卡片任意位置切换（菜单/标签/图片除外）
    const cardEl = e.target.closest('.entry-card');
    const bodyEl = cardEl ? cardEl.querySelector('.entry-body') : null;
    const isInteractEl = e.target.closest('.entry-menu') || e.target.closest('.tag') || e.target.closest('.md-img') || e.target.closest('a');
    if (cardEl && bodyEl && !isInteractEl && cardEl.querySelector('.entry-toggle')) {
      const expanding = bodyEl.classList.contains('entry-body-collapsed');
      bodyEl.classList.toggle('entry-body-collapsed', !expanding);
      const tg = cardEl.querySelector('.entry-toggle');
      if (tg) { tg.textContent = expanding ? '收起' : '展开'; tg.dataset.toggle = expanding ? 'collapse' : 'expand'; }
      const id = cardEl.dataset.id;
      if (expanding) state.expandedIds.add(id);
      else state.expandedIds.delete(id);
      return;
    }
    const tag = e.target.closest('.tag');
    if (tag) {
      const tg = tag.dataset.tag;
      state.filterTag = (state.filterTag === tg) ? '' : tg;
      $$('.type-tab', $('#typeTabs')).forEach(b => b.classList.toggle('active', b.dataset.type === 'all' && !state.filterTag));
      render();
      return;
    }
    const img = e.target.closest('.md-img');
    if (img) { openLightbox(img); return; }
  });

  document.addEventListener('click', e => {
    if (!e.target.closest('.entry-menu')) closeAllMenus();
  });

  // 鼠标光晕跟随
  $('#timeline').addEventListener('mousemove', e => {
    const card = e.target.closest('.entry-card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  });

  // 灯箱（多图左右切换）
  $('#lightboxClose').addEventListener('click', () => $('#lightbox').classList.add('hidden'));
  $('#lightboxPrev').addEventListener('click', e => { e.stopPropagation(); moveLightbox(-1); });
  $('#lightboxNext').addEventListener('click', e => { e.stopPropagation(); moveLightbox(1); });
  $('#lightbox').addEventListener('click', e => {
    if (e.target === $('#lightbox')) $('#lightbox').classList.add('hidden');
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      $('#lightbox').classList.add('hidden');
      closeEditor();
      closeSettings();
      closeWall();
    }
    if (e.key === 'ArrowLeft') moveLightbox(-1);
    else if (e.key === 'ArrowRight') moveLightbox(1);
  });

  // 回到顶部
  const backTop = $('#backTop');
  backTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  window.addEventListener('scroll', () => {
    backTop.classList.toggle('hidden', window.scrollY < 600);
  }, { passive: true });

  // 图片墙
  $('#wallBtn').addEventListener('click', openWall);
  $('#wallClose').addEventListener('click', closeWall);
  $('#imageWall').addEventListener('click', e => {
    if (e.target === $('#imageWall')) closeWall();
  });
  $('#wallGrid').addEventListener('click', e => {
    const img = e.target.closest('.md-img');
    if (img) openLightbox(img);
  });

  // 设置
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', closeSettings);
  $('#settingsSave').addEventListener('click', saveSettings);
  $('#settingsClear').addEventListener('click', clearSettings);
  $('#goMobile').addEventListener('click', e => {
    e.preventDefault();
    try { localStorage.setItem('diary_view', 'mobile'); } catch {}
    location.href = viewUrl('index-mobile.html');
  });
  $('#resetView').addEventListener('click', e => {
    e.preventDefault();
    try { localStorage.removeItem('diary_view'); } catch {}
    location.reload();
  });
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

init();
