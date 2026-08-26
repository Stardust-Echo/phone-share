/* 互传 · 离线缓存（PWA）。只缓存应用外壳，照片/消息走实时网络。 */
const CACHE = 'huchuan-v2';
const SHELL = ['./', './index.html', './style.css', './app.js', './lib/heic2any.min.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  // 网页外壳走缓存优先；其余（含 WebSocket 升级）交网络
  if (SHELL.includes(new URL(req.url).pathname) || req.mode === 'navigate') {
    e.respondWith(caches.match(req).then((cached) => cached || fetch(req)));
  }
});
