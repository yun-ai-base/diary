/* ============================================================
 * 剪影 · 灵感收藏站 — 数据层
 * 统一封装 GitHub API 读写私有仓库 diary-data
 * 界面层只调用这些方法，不直接碰 fetch —— 未来换存储后端只改这里
 * ============================================================ */

'use strict';

const DiaryAPI = {
  OWNER: 'yun-ai-base',
  REPO: 'diary-data',
  BRANCH: 'main',
  BASE: 'https://api.github.com',
  _imgCache: new Map(), // path -> objectURL

  /* ---- token 管理（localStorage，共用域名两版互通） ---- */
  getToken() { return localStorage.getItem('diary_token') || ''; },
  setToken(t) { localStorage.setItem('diary_token', (t || '').trim()); },
  clearToken() {
    localStorage.removeItem('diary_token');
    // 清掉 md 文本缓存（key 前缀 diary_md:）
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('diary_md:')) localStorage.removeItem(k);
    }
    this._imgCache.clear();
    idbClear();
  },

  _authHeaders(extra = {}) {
    const h = {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'diary-app',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
    const t = this.getToken();
    if (t) h['Authorization'] = 'Bearer ' + t;
    return h;
  },

  async _req(method, path, { body, raw } = {}) {
    // cache:'no-store' 必须加：GitHub API 响应头是 Cache-Control: private, max-age=60，
    // 浏览器会缓存 GET（ref/树）60 秒 —— 保存后立刻读回旧 ref 会 422 "not a fast forward"，
    // 保存后 loadData() 也会读到旧目录树，新条目/新图“看不见”。
    const res = await fetch(this.BASE + path, { method, headers: this._authHeaders(), body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Token 无效或无权限'), { status: res.status });
    if (!res.ok) {
      let msg = res.statusText;
      try { const j = await res.json(); msg = j.message || msg; } catch {}
      throw Object.assign(new Error(msg), { status: res.status });
    }
    return raw ? res : res.json();
  },

  /* ---- 连接测试：能列出仓库树即通过 ---- */
  async test() {
    await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/git/trees/${this.BRANCH}?recursive=1`);
    return true;
  },

  /* ---- 列出 data/ 下全部文件（含 sha） ---- */
  async listAll() {
    const data = await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/git/trees/${this.BRANCH}?recursive=1`);
    return (data.tree || []).filter(f => f.type === 'blob' && f.path.startsWith('data/'));
  },

  /* ---- 读原始内容：md 文本 或 图片 blob ---- */
  // 注意：GitHub raw 接口对图片返回的 Content-Type 是 application/vnd.github.raw
  // 而不是 image/*，所以必须按文件扩展名判断图片类型
  async readRaw(path) {
    const enc = encodeURIComponent(path);
    const res = await fetch(`${this.BASE}/repos/${this.OWNER}/${this.REPO}/contents/${enc}`, {
      headers: this._authHeaders({ Accept: 'application/vnd.github.raw' }),
      cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Token 无效或无权限'), { status: res.status });
    if (!res.ok) throw new Error('读取失败: ' + res.status);
    if (/\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(path)) {
      const blob = await res.blob();
      return { kind: 'image', blob, path };
    }
    return { kind: 'text', text: await res.text(), path };
  },

  /* 带缓存读取 md 文本：sha 匹配则直接走 localStorage，省一次请求 */
  async readMdCached(path, sha) {
    const key = 'diary_md:' + path;
    try {
      const cached = JSON.parse(localStorage.getItem(key) || 'null');
      if (cached && cached.sha === sha) return cached.text;
    } catch { /* 缓存损坏则忽略 */ }
    const r = await this.readRaw(path);
    if (r.kind !== 'text') throw new Error('非文本文件: ' + path);
    try { localStorage.setItem(key, JSON.stringify({ sha, text: r.text })); }
    catch { /* 容量满时跳过缓存 */ }
    return r.text;
  },

  /* 图片 objectURL：内存 → IndexedDB → 网络，拉取后写入两级缓存 */
  async getImageURL(path) {
    if (this._imgCache.has(path)) return this._imgCache.get(path);
    const cached = await idbGet(path);
    if (cached) {
      const url = URL.createObjectURL(cached);
      this._imgCache.set(path, url);
      return url;
    }
    const r = await this.readRaw(path);
    if (r.kind !== 'image') throw new Error('非图片文件: ' + path);
    const url = URL.createObjectURL(r.blob);
    this._imgCache.set(path, url);
    idbSet(path, r.blob).catch(() => {});   // 落盘失败不阻塞
    return url;
  },

  /* 图片被覆盖后失效两级缓存，避免编辑替换后读到旧图 */
  invalidateImages(paths) {
    for (const p of paths) {
      const u = this._imgCache.get(p);
      if (u) { URL.revokeObjectURL(u); this._imgCache.delete(p); }
      idbDelete(p);
    }
  },

  /* ---- 读取单文件元信息（sha）：保存冲突检测用 ---- */
  async getFileMeta(path) {
    const meta = await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/contents/${encodeURIComponent(path)}?ref=${this.BRANCH}`);
    return { sha: meta.sha, size: meta.size };
  },

  /* ---- 写文件：新建（无 sha） / 更新（带 sha） ---- */
  async writeFile(path, contentBase64, sha, message) {
    const body = { message: message || `✎ ${path}`, content: contentBase64 };
    if (sha) body.sha = sha;
    const r = await this._req('PUT', `/repos/${this.OWNER}/${this.REPO}/contents/${encodeURIComponent(path)}`, { body });
    return r.content || {};
  },

  /* ---- 原子批量提交：Blob 并发上传 → 一次 tree + commit + ref ----
   * 为什么不用 Contents API 并发写：多个 PUT/DELETE /contents 同时发会互相
   * 409（"is at <sha> but expected <sha>"），多图保存/多图删除必挂一半。
   * 这里把 N 张图 + md（可选若干删除）合并成同一个 commit：
   *   - 全部成功才推进分支；中途失败分支纹丝不动，不留孤儿文件
   *   - 分支被别的会话抢先推进时，重读 head 自动重试
   *   - files: [{ path, contentBase64 }]  deletes: [path] */
  async writeBatch({ files = [], deletes = [], message, onProgress } = {}) {
    const total = files.length;
    let done = 0;
    const tick = () => { done++; if (onProgress) { try { onProgress(done, total); } catch {} } };
    // 1) 上传 blob（无 sha 竞争，可并发）
    let written;
    try {
      written = await mapPool(files, 3, async f => {
        const b = await this._req('POST', `/repos/${this.OWNER}/${this.REPO}/git/blobs`, {
          body: { content: f.contentBase64, encoding: 'base64' },
        });
        tick();
        return { path: f.path, sha: b.sha };
      });
    } catch (e) {
      if (e.status === 403 || e.status === 404) return this._writeBatchFallback({ files, deletes, message, onProgress });
      throw e;
    }
    // 2) 基于最新 head 生成 tree/commit，再 CAS 推进 ref
    const entries = [
      ...written.map(f => ({ path: f.path, mode: '100644', type: 'blob', sha: f.sha })),
      ...deletes.map(p => ({ path: p, mode: '100644', type: 'blob', sha: null })),
    ];
    for (let attempt = 0; attempt < 5; attempt++) {
      const head = (await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/git/ref/heads/${this.BRANCH}`)).object.sha;
      const headCommit = await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/git/commits/${head}`);
      const tree = await this._req('POST', `/repos/${this.OWNER}/${this.REPO}/git/trees`, {
        body: { base_tree: headCommit.tree.sha, tree: entries },
      });
      const commit = await this._req('POST', `/repos/${this.OWNER}/${this.REPO}/git/commits`, {
        body: { message: message || '✎ diary update', tree: tree.sha, parents: [head] },
      });
      try {
        await this._req('PATCH', `/repos/${this.OWNER}/${this.REPO}/git/refs/heads/${this.BRANCH}`, {
          body: { sha: commit.sha, force: false },
        });
        return { commit: commit.sha, files: written };
      } catch (e) {
        // 422/409：非快进（分支被别的会话推进）→ 重读 head 重试
        if (e.status !== 422 && e.status !== 409) throw e;
        await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
      }
    }
    throw new Error('保存冲突，请再点一次保存');
  },

  /* 仅当 token 不支持 Git Data API（403/404）时的降级：串行写 Contents API（串行不会 409） */
  async _writeBatchFallback({ files, deletes, message, onProgress }) {
    const out = [];
    try {
      for (let i = 0; i < files.length; i++) {
        await this.writeFile(files[i].path, files[i].contentBase64, undefined, message);
        out.push({ path: files[i].path });
        if (onProgress) { try { onProgress(i + 1, files.length); } catch {} }
      }
    } catch (e) {
      for (const f of out) { try { await this._deleteByPath(f.path, message); } catch {} }
      throw e;
    }
    for (const p of deletes) { try { await this._deleteByPath(p, message); } catch {} }
    return { commit: '', files: out };
  },

  async _deleteByPath(path, message) {
    const meta = await this._req('GET', `/repos/${this.OWNER}/${this.REPO}/contents/${encodeURIComponent(path)}?ref=${this.BRANCH}`);
    await this.deleteFile(path, meta.sha, message);
  },

  /* ---- 删除文件 ---- */
  async deleteFile(path, sha, message) {
    const body = { message: message || `🗑 ${path}`, sha };
    await this._req('DELETE', `/repos/${this.OWNER}/${this.REPO}/contents/${encodeURIComponent(path)}`, { body });
  },

  /* ---- 相对图片路径 → 仓库绝对路径（md 在 data/2026/x.md，图在 data/2026/images/） ---- */
  resolveImagePath(mdPath, rel) {
    const dir = mdPath.replace(/\/[^/]+$/, '');
    return (dir + '/' + rel).replace(/\/+/g, '/');
  },
};

/* ---------- IndexedDB 图片缓存（跨会话持久） ---------- */
const _IDB_NAME = 'diary-img-cache';
const _IDB_STORE = 'blobs';
let _idbPromise = null;

function _idbOpen() {
  if (_idbPromise) return _idbPromise;
  _idbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(_IDB_STORE)) req.result.createObjectStore(_IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { _idbPromise = null; reject(req.error); };
  });
  return _idbPromise;
}

function idbGet(key) {
  return _idbOpen().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(_IDB_STORE, 'readonly');
    const req = tx.objectStore(_IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  })).catch(() => null);
}

function idbSet(key, blob) {
  return _idbOpen().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(_IDB_STORE, 'readwrite');
    tx.objectStore(_IDB_STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

function idbDelete(key) {
  return _idbOpen().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(_IDB_STORE, 'readwrite');
    tx.objectStore(_IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  })).catch(() => {});
}

function idbClear() {
  if (!_idbPromise) return Promise.resolve();
  return _idbPromise.then(db => new Promise(resolve => {
    const tx = db.transaction(_IDB_STORE, 'readwrite');
    tx.objectStore(_IDB_STORE).clear();
    tx.oncomplete = () => resolve();
  })).catch(() => {});
}

/* ---------- 条目模型：把 md 文本 + 文件信息合成条目对象 ---------- */
function buildEntry(file, text) {
  const { meta, body } = parseFrontmatter(text);
  return {
    path: file.path,
    sha: file.sha,
    name: file.path.split('/').pop(),
    year: (file.path.match(/data\/(\d{4})\//) || [])[1] || '',
    meta,
    body,
    type: meta.type || 'note',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    source: meta.source || '',
    mood: typeof meta.mood === 'string' ? meta.mood : '',
    pinned: meta.pinned === true,
    time: fmtStamp(file.path),
  };
}
