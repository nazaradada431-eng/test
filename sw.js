/* SafePoint service worker: офлайн-робота після першого відкриття.
 * Оболонка застосунку і карта кешуються; при наявності мережі файли тихо оновлюються у фоні.
 * Змініть VERSION після оновлення файлів, щоб примусово оновити кеш. */
const VERSION = 'safepoint-v26';
const CORE = ['./', 'index.html', 'manifest.json', 'css/base.css', 'css/header.css', 'css/map.css', 'css/navigator.css', 'css/center.css', 'css/research.css', 'css/controls.css', 'js/config.js', 'js/install.js', 'js/research-text.js',
  'js/data.js', 'js/data-vinnytsia.js', 'js/engine.js', 'js/sim.js', 'js/voice.js', 'js/app.js', 'js/features.js', 'js/database.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'Logo/Logo.jpg'];
const OPTIONAL = ['js/voice-pack.js'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(CORE);
    // офлайн-аудіо (якщо згенеровано): маніфест + усі фрази
    for (const u of OPTIONAL) {
      try {
        const r = await fetch(u, { cache: 'no-cache' });
        if (!r.ok) continue;
        await c.put(u, r.clone());
        const m = (await r.text()).match(/SP_VOICE_PACK\s*=\s*(\{[\s\S]*\})\s*;/);
        if (m) { const p = JSON.parse(m[1]); await Promise.all(Object.values(p.files).map(f => c.add(p.base + f).catch(() => {}))); }
      } catch (_) { /* пакета немає — не страшно */ }
    }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// cache-first з фоновим оновленням (stale-while-revalidate) для своїх файлів
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin || new URL(req.url).pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    const r = await net;
    return r || (req.mode === 'navigate' ? c.match('index.html') : new Response('', { status: 504 }));
  })());
});
