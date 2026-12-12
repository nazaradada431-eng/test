// ---- Встановлення на телефон (PWA) ----
(function () {
  const btn = document.createElement('button');
  btn.className = 'tg install'; btn.hidden = true; btn.textContent = '📲 Встановити';
  const world = document.getElementById('world'), hd = document.querySelector('.hd');
  hd.insertBefore(btn, world);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) btn.remove(); // в установленном приложении кнопка не нужна
  let deferred = null;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; btn.hidden = false; });
  btn.addEventListener('click', async () => {
    if (deferred) { deferred.prompt(); const r = await deferred.userChoice; deferred = null; btn.hidden = true; if (r.outcome === 'accepted') toastMsg('SafePoint встановлено — шукайте іконку на головному екрані'); }
    else document.getElementById('iosHint').hidden = false;
  });
  addEventListener('appinstalled', () => { btn.hidden = true; });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (ios && !standalone) btn.hidden = false;
  document.getElementById('iosHintClose').onclick = () => { document.getElementById('iosHint').hidden = true; };
  function toastMsg(t) { const el = document.getElementById('toast'); el.textContent = t; el.classList.add('on'); setTimeout(() => el.classList.remove('on'), 3500); }
  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(reg => {
      if (!navigator.serviceWorker.controller) reg.addEventListener('updatefound', () => {
        const w = reg.installing; w && w.addEventListener('statechange', () => { if (w.state === 'activated') toastMsg('✓ SafePoint збережено для роботи без інтернету'); });
      });
    }).catch(() => {}));
  }
})();
