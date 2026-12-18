/* ============================================================
 * 剪影 · 灵感收藏站 — 共用层
 * 类型表 / frontmatter / markdown 渲染 / 图片压缩 / 设备分流
 * 界面层（桌面 + 移动）只依赖这里导出的对象，便于未来扩展
 * ============================================================ */

'use strict';

/* ---------- 内容类型表（未来加类型只需在此加一行） ---------- */
const TYPES = {
  note:       { label: '杂思', icon: '✦', color: '#7dd3fc', desc: '随手记、日记、情绪' },
  quote:      { label: '名句', icon: '❝', color: '#fcd34d', desc: '读到的好句子、名言' },
  idea:       { label: '奇思', icon: '✧', color: '#c4b5fd', desc: '灵感、脑洞、计划' },
  collection: { label: '美图', icon: '◉', color: '#fb7185', desc: '剪影、截图、好看的图' },
};
const TYPE_ORDER = ['note', 'quote', 'idea', 'collection'];

function typeInfo(t) { return TYPES[t] || TYPES.note; }

/* ---------- 心情（frontmatter 里的 mood 字段存 key） ---------- */
const MOODS = [
  { key: 'happy', emoji: '😊', label: '开心' },
  { key: 'calm', emoji: '😌', label: '平静' },
  { key: 'excited', emoji: '🤩', label: '兴奋' },
  { key: 'tired', emoji: '😴', label: '疲惫' },
  { key: 'down', emoji: '😔', label: '低落' },
  { key: 'angry', emoji: '😤', label: '烦躁' },
];
function moodInfo(key) { return MOODS.find(m => m.key === key) || null; }

/* ---------- frontmatter 解析 / 构建 ---------- */
function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.trimStart());
  if (!m) return { meta: { type: 'note', tags: [] }, body: text.trim() };
  const meta = { type: 'note', tags: [] };
  for (const line of m[1].split('\n')) {
    const kv = /^([a-zA-Z][a-zA-Z0-9]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    let v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) {
      v = v.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean);
    } else if (v === 'true') v = true;
    else if (v === 'false') v = false;
    meta[key] = v;
  }
  return { meta, body: (m[2] || '').trim() };
}

function buildFrontmatter(meta, body) {
  const lines = ['---'];
  lines.push(`type: ${meta.type || 'note'}`);
  if (Array.isArray(meta.tags) && meta.tags.length) lines.push(`tags: [${meta.tags.join(', ')}]`);
  if (meta.source) lines.push(`source: ${meta.source}`);
  if (meta.mood) lines.push(`mood: ${meta.mood}`);
  if (meta.pinned) lines.push('pinned: true');
  // 未来扩展字段从这里加，向前兼容
  lines.push('---', '');
  return lines.join('\n') + (body || '').trim() + '\n';
}

/* ---------- 极简 markdown 渲染（不引外部库） ---------- */
function renderMarkdown(src, mdPath = '') {
  if (!src) return '';
  let html = escapeHtml(src);
  // 代码块
  html = html.replace(/```([\s\S]*?)```/g, (_, c) => `<pre class="md-code">${c.trim()}</pre>`);
  // 图片网格：连续图片块（≥2 张，可夹空行）打包成网格容器，避免多张全宽大图堆叠
  html = html.replace(/(^|\n)([ \t]*(?:\n[ \t]*)?!\[[^\]]*\]\([^)]+\)[ \t]*(?:\n[ \t]*(?:\n[ \t]*)?!\[[^\]]*\]\([^)]+\)[ \t]*)+)/g, (m, lead, block) => {
    const lines = block.trim().split('\n').filter(l => l.trim());
    const imgs = lines.map(l => {
      const mm = /!\[([^\]]*)\]\(([^)]+)\)/.exec(l);
      const alt = mm[1], url = mm[2];
      if (/^(https?:|data:)/.test(url)) return `<img src="${url}" alt="${alt}" class="md-img" loading="lazy">`;
      return `<span class="md-img-rel" data-src="${url}" data-alt="${alt}" data-md-path="${escapeHtml(mdPath)}"></span>`;
    }).join('');
    // ≥3 张时首图跨全宽（img-grid-many），2 张时两列并排
    return lead + `<div class="img-grid${lines.length >= 3 ? ' img-grid-many' : ''}">${imgs}</div>\n`;
  });
  // 单张图片
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, url) => {
    if (/^(https?:|data:)/.test(url)) return `<img src="${url}" alt="${alt}" class="md-img" loading="lazy">`;
    return `<span class="md-img-rel" data-src="${url}" data-alt="${alt}" data-md-path="${escapeHtml(mdPath)}"></span>`;
  });
  // 行内代码
  html = html.replace(/`([^`]+)`/g, '<code class="md-code-inline">$1</code>');
  // 链接
  html = html.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  // 标题
  html = html.replace(/^######\s*(.+)$/gm, '<h6>$1</h6>');
  html = html.replace(/^#####\s*(.+)$/gm, '<h5>$1</h5>');
  html = html.replace(/^####\s*(.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^###\s*(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^##\s*(.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^#\s*(.+)$/gm, '<h1>$1</h1>');
  // 粗体/斜体/删除线
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|\s)\*([^*\n]+)\*(?=\s|$)/g, '$1<em>$2</em>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // 无序 / 有序列表（按连续行块打包成 ul/ol）
  html = html.replace(/(?:^\s*[-•]\s+(.+)$\n?)+/gm, block => {
    const items = block.trim().split('\n').map(l => `<li>${l.replace(/^\s*[-•]\s+/, '')}</li>`).join('');
    return `<ul>${items}</ul>`;
  });
  html = html.replace(/(?:^\s*\d+\.\s+(.+)$\n?)+/gm, block => {
    const items = block.trim().split('\n').map(l => `<li>${l.replace(/^\s*\d+\.\s+/, '')}</li>`).join('');
    return `<ol>${items}</ol>`;
  });
  // 引用
  html = html.replace(/^&gt;\s?(.+)$/gm, '<blockquote>$1</blockquote>');
  // 段落
  html = html.replace(/^([^<\n][^\n]*)$/gm, (m, line) => {
    if (/^\s*<(h\d|ul|ol|pre|blockquote|li)/.test(m)) return m;
    if (line.trim() === '') return '';
    return `<p>${line}</p>`;
  });
  html = html.replace(/<p>\s*<\/p>/g, '');
  html = html.replace(/\n{2,}/g, '\n');
  html = html.replace(/<p><\/p>/g, '');
  return html.trim();
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ============================================================
 * 自动排版（本地规则版，无 AI）
 * 贴一段文字 → 自动分段 / 金句识别 / 列表识别 / 主题标签建议
 * 返回 { formattedText, suggestedTags }
 * ============================================================ */

/* 内置主题词库（出现即作为标签建议，可自行扩充） */
const TOPIC_LEXICON = [
  '工作', '学习', '读书', '灵感', '创意', '生活', '美食', '旅行', '电影', '音乐',
  '运动', '健康', '家人', '朋友', '爱情', '梦想', '烦恼', '快乐', '悲伤', '成长',
  '哲学', '自然', '艺术', '科技', '编程', '代码', '城市', '孤独', '自由', '时间',
];

/* 把一段文字切成句子（按句末标点）
   注意：半角 ! ? 只有后面跟空白或到结尾才断句，否则会切断 markdown 图片/链接语法
   里的 ![](…) 和 URL 中的 ! ?，导致图片标记残废 */
function splitSentences(text) {
  const norm = text.replace(/\s*\n+\s*/g, '\n');
  return norm.split(/(?<=[。！？…])\s*|(?<=[!?])(?=\s|$)\s*/).map(s => s.trim()).filter(Boolean);
}

/* 句子是否像「金句」：短 且 带引号/感叹/问号 */
function isGoldenLine(s) {
  if (s.length > 40) return false;
  return /["“」』]/.test(s) || /[！？!?]$/.test(s) || s.includes('——');
}

/* 句子是否像列表项：编号开头 或 序数词开头 */
function isListItem(s) {
  return /^(\d+[\.、．)）]|[-•]|\d{1,2}\s)/.test(s) ||
         /^(第一|第二|第三|第四|第五|第六|第七|第八|第九|第十|首先|其次|然后|最后|其一|其二)[，,、]?/.test(s);
}

/* 从句子内部提取多个编号项（如"第一去爬山，第二看电影，第三吃饭"）→ ["第一去爬山","第二看电影","第三吃饭"]，无则 null */
function extractInlineList(line) {
  const marks = '(?:第一|第二|第三|第四|第五|第六|第七|第八|第九|第十|首先|其次|然后|最后|其一|其二|\\d{1,2}[\\.、．)）])';
  const re = new RegExp('[,，、\\s]*((' + marks + ')\\s*[^，,。！？!?]+)', 'g');
  const found = [];
  let m;
  while ((m = re.exec(line))) {
    found.push(m[1].replace(/^[,，、\s]+/, '').trim());
  }
  return found.length >= 2 ? found : null;
}

/* 整行就是 markdown 结构（图片 / 标题 / 引用 / 列表 / 水平线 / 纯链接）→ 自动排版必须原样保留，
   否则 ![](…) 会被当成普通句子改写，图片标记损坏后整张图上传不上去 */
const MD_RAW_LINE = /^\s*(?:!\[[^\]]*\]\([^)]+\)|#{1,6}\s|>|[-*+]\s|\d+[.)]\s|(?:-{3,}|\*{3,}|_{3,})\s*$|\[[^\]]+\]\([^)]+\)\s*$)/;

/* 主函数：文字 → 结构化 markdown + 标签建议 */
function autoFormat(rawText) {
  const input = (rawText || '').trim();
  if (!input) return { formattedText: '', suggestedTags: [] };

  const blocks = [];   // { type:'text'|'quote'|'list'|'raw', text?/items? }
  let cur = [];        // 普通句子缓冲
  let curList = null;  // 当前列表项缓冲

  const flushText = () => { if (cur.length) { blocks.push({ type: 'text', text: cur.join('') }); cur = []; } };
  const flushList = () => { if (curList) { blocks.push({ type: 'list', items: curList }); curList = null; } };
  /* 连续的原样行要拼回同一块：否则一个 3 项列表会被空行拆成 3 个独立列表，代码块也会被拆断 */
  const pushRaw = text => {
    flushText(); flushList();
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'raw') last.text += '\n' + text;
    else blocks.push({ type: 'raw', text });
  };

  /* 一段普通文字 → 句子级的结构化（原来直接跑在整篇上） */
  const runSentences = chunk => {
    for (const sentence of splitSentences(chunk)) {
      /* 句内多个编号 → 拆成列表块 */
      const inline = extractInlineList(sentence);
      if (inline) {
        flushText(); flushList();
        blocks.push({ type: 'list', items: inline });
        continue;
      }
      if (isListItem(sentence)) {
        flushText();
        if (!curList) curList = [];
        curList.push(sentence.replace(/^[-•]\s*/, ''));
        continue;
      }
      if (isGoldenLine(sentence)) {
        flushText(); flushList();
        blocks.push({ type: 'quote', text: sentence });
        continue;
      }
      /* 普通句子：攒 2~3 句成一段 */
      flushList();
      cur.push(sentence);
      if (cur.length >= 3) { blocks.push({ type: 'text', text: cur.join('') }); cur = []; }
    }
  };

  /* 按行拆：markdown 结构行与代码围栏原样保留，其余行攒成普通段落再排版 */
  let plain = [];
  let inCode = false;
  const flushPlain = () => {
    if (!plain.length) return;
    const chunk = plain.join('\n');
    plain = [];
    runSentences(chunk);
  };

  for (const line of input.split('\n')) {
    if (/^\s*```/.test(line)) {          // 代码围栏开/闭，围栏内一律不动
      flushPlain();
      pushRaw(line.trimEnd());
      inCode = !inCode;
      continue;
    }
    if (inCode) { flushPlain(); pushRaw(line); continue; }
    if (MD_RAW_LINE.test(line)) { flushPlain(); pushRaw(line.trimEnd()); continue; }
    plain.push(line);
  }
  flushPlain(); flushText(); flushList();

  if (!blocks.length) blocks.push({ type: 'text', text: input });

  /* 渲染成 markdown */
  const out = blocks.map(b => {
    if (b.type === 'list') return b.items.map(i => '- ' + i).join('\n');
    if (b.type === 'quote') return '> ' + b.text;
    return b.text;
  });
  const formattedText = out.join('\n\n');

  /* 主题标签：词库命中 + 高频词提权 */
  const freq = {};
  for (const w of TOPIC_LEXICON) {
    if (input.includes(w)) freq[w] = (freq[w] || 0) + 1;
  }
  /* 额外：统计非词库词频，超过 2 次也建议（markdown 语法和图片地址不参与，否则会推荐 "```" 之类） */
  const allTokens = input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/[[\]`#>*_~()!]/g, ' ')
    .replace(/[，。！？；：、""''（）《》\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t && /[\u4e00-\u9fa5a-zA-Z0-9]/.test(t));
  const wordCount = {};
  for (const tk of allTokens) {
    if (tk.length >= 2) wordCount[tk] = (wordCount[tk] || 0) + 1;
  }
  const frequent = Object.entries(wordCount).filter(([w, n]) => n >= 2 && !TOPIC_LEXICON.includes(w)).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([w]) => w);
  const suggestedTags = [...new Set([...Object.keys(freq).slice(0, 4), ...frequent.slice(0, 2)])].slice(0, 5);

  return { formattedText, suggestedTags };
}

/* ---------- 图片压缩（手机照片/大图 → 控制仓库体积） ----------
 * 返回 { blob, ext }。带透明通道的图输出 PNG（否则透明区域会被 JPEG 填成黑底），
 * 其余输出 JPEG 控制体积。 */
function compressImage(file, maxSize = 1600, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) return reject(new Error('不是图片文件'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          const scale = maxSize / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const alpha = hasAlphaChannel(img);
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(b => {
          URL.revokeObjectURL(url);
          if (!b) return reject(new Error('图片压缩失败'));
          resolve({ blob: b, ext: alpha ? 'png' : 'jpg' });
        }, alpha ? 'image/png' : 'image/jpeg', quality);
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片无法读取')); };
    img.src = url;
  });
}

/* 采样 24×24 判断图片是否真的带透明像素（整图 PNG 但不透明则仍走 JPEG） */
function hasAlphaChannel(img) {
  try {
    const s = 24;
    const c = document.createElement('canvas');
    c.width = s; c.height = s;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, s, s);          // 透明底，画上去后查 alpha
    ctx.drawImage(img, 0, 0, s, s);
    const d = ctx.getImageData(0, 0, s, s).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
    return false;
  } catch { return false; }             // 取不到像素时按不透明处理，走 JPEG
}

function fileToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsDataURL(blob);
  });
}

/* ============================================================
 * 图片懒加载：只加载进入可视区域的图片，数据增长也不拖慢首屏
 * timeline 容器重建后，需重新调用本函数注册观察器
 * ============================================================ */
let _lazyObserver = null;
function lazyLoadImages(container = document, { onImage } = {}) {
  const phs = container.querySelectorAll('.md-img-rel');
  if (!phs.length) return;
  if (!('IntersectionObserver' in window)) {
    // 旧浏览器不支持：直接全量加载
    phs.forEach(ph => loadLazyImage(ph, onImage));
    return;
  }
  if (!_lazyObserver) {
    _lazyObserver = new IntersectionObserver((entries) => {
      for (const ent of entries) {
        if (ent.isIntersecting) {
          _lazyObserver.unobserve(ent.target);
          loadLazyImage(ent.target, onImage);
        }
      }
    }, { rootMargin: '400px 0px', threshold: 0.01 }); // 提前 400px 预加载
  }
  phs.forEach(ph => _lazyObserver.observe(ph));
}

async function loadLazyImage(ph, onImage) {
  const rel = ph.dataset.src;
  const alt = ph.dataset.alt || '图';
  try {
    const abs = ph.dataset.mdPath
      ? DiaryAPI.resolveImagePath(ph.dataset.mdPath, rel)   // 时间线：相对路径解析
      : rel;                                                // 图墙：data-src 已是绝对路径
    const url = /^(https?:|data:)/.test(abs) ? abs : await DiaryAPI.getImageURL(abs);
    const img = document.createElement('img');
    img.className = 'md-img' + (ph.classList.contains('wall-cell') ? ' wall-cell' : '');
    img.src = url;
    img.alt = alt;
    img.loading = 'lazy';
    img.dataset.abs = abs;   // 供灯箱/图墙定位全局图片序列
    if (onImage) onImage(img);
    ph.replaceWith(img);
  } catch {
    ph.remove();
  }
}

/* 构建图片全局序列：按时间倒序的条目，提取每条图片引用（含相对路径与说明） */
function buildImageSequence(list) {
  const seq = [];
  for (const e of list) {
    const re = /!\[([^\]]*)\]\(([^)]+)\)/g;
    let m;
    while ((m = re.exec(e.body || ''))) {
      seq.push({
        abs: /^(https?:|data:)/.test(m[2]) ? m[2] : DiaryAPI.resolveImagePath(e.path, m[2]),
        entry: e.name,
        cap: m[1] && m[1] !== '图' ? m[1] : '',
      });
    }
  }
  return seq;
}

/* ---------- 轻量 ZIP 打包（仅 store 不压缩；图片本身已压缩，md 很小） ---------- */
const _CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = _CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
/* files: [{ name: 'data/2026/xxx.md', data: Uint8Array }] → Blob(application/zip) */
function buildZip(files) {
  const enc = new TextEncoder();
  const d = new Date();
  const dosTime = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);          // version needed
    lh.setUint16(6, 0x0800, true);      // UTF-8 文件名
    lh.setUint16(8, 0, true);           // method: store
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 0x031E, true);      // made by: unix, v3.0
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(eocd.buffer)], { type: 'application/zip' });
}
function fmtBytes(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

/* ---------- 并发池：限制 N 个任务同时进行，结果按索引返回 ----------
 * 单个任务失败不会让 Promise.all 提前 reject（否则其余 worker 还在跑，
 * 调用方回滚时删不到后完成的文件，仓库里就留下一堆孤儿图）。
 * 全部任务结束后才抛出第一个错误。 */
async function mapPool(items, limit, fn) {
  const list = Array.from(items);
  const results = new Array(list.length);
  const errors = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const i = cursor++;
      try {
        results[i] = await fn(list[i], i);
      } catch (e) {
        errors.push(e);
        results[i] = undefined;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  if (errors.length) throw errors[0];
  return results;
}

/* ---------- 本地时间格式化 ---------- */
function pad2(n) { return String(n).padStart(2, '0'); }

function localTimeParts() {
  const d = new Date();
  return {
    Y: d.getFullYear(),
    M: pad2(d.getMonth() + 1),
    D: pad2(d.getDate()),
    h: pad2(d.getHours()),
    m: pad2(d.getMinutes()),
    s: pad2(d.getSeconds()),
  };
}

/* 计算该条目新图的起始编号：解析正文里已引用的 images/{stamp}-N.(jpg|png) 的最大 N，从 N+1 开始；无则从 1 */
function nextImageIndex(body, stamp) {
  let maxN = 0;
  const re = new RegExp(`images/${stamp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.(?:jpg|jpeg|png|webp)`, 'g');
  let m;
  while ((m = re.exec(body || ''))) maxN = Math.max(maxN, Number(m[1]));
  return maxN + 1;
}

/* 由时间戳文件名 2026-08-01-143502 → 显示时间 */
function fmtStamp(name) {
  const m = /(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return '';
  return `${m[1]}年${m[2]}月${m[3]}日 ${m[4]}:${m[5]}`;
}

function fmtMonth(name) {
  const m = /(\d{4})-(\d{2})/.exec(name);
  return m ? `${m[1]}年${m[2]}月` : '';
}

/* ---------- 设备分流 ---------- */
function isMobileDevice() {
  if (window.innerWidth < 768) return true;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

function redirectToMobile() {
  if (isMobileDevice() && !/index-mobile\.html/.test(location.pathname)) {
    location.replace(location.href.replace(/index\.html?$/, 'index-mobile.html'));
  }
}

function redirectToDesktop() {
  if (!isMobileDevice() && /index-mobile\.html/.test(location.pathname)) {
    location.replace(location.href.replace(/index-mobile\.html$/, 'index.html'));
  }
}
