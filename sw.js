/* 剪影 · Service Worker：外壳离线可用（network-first，失败回退缓存）
 * 只处理同源静态资源；api.github.com 等跨域请求直接放行、不缓存。 */
const CACHE = 'diary-shell-v1';
const SHELL = [
  './',
  './index.html',
  './index-mobile.html',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/css/desktop.css',
  './assets/css/mobile.css',
  './assets/js/common.js',
  './assets/js/api.js',
  './assets/js/app-core.js',
  './assets/js/app-desktop.js',
  './assets/js/app-mobile.js',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // GitHub API 等不拦
  e.respondWith(
    fetch(req).then(res => {
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const idx = await caches.match('./index.html');
        if (idx) return idx;
      }
      return new Response('离线中，暂时无法加载该资源', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    })
  );
});
