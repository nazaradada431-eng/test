/* Пошук, меню на карті, перешкоди, картка укриття, фільтр МГН, список, поділитися */
(function () {
  const A = window.SP_APP; if (!A) return;
  const { SP, D, N, graph, map } = A, $ = s => document.querySelector(s);
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const el = (tag, cls, html) => { const e = document.createElement(tag); e.className = cls; e.innerHTML = html || ''; return e; };
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const host = map.host, layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  map.svg.appendChild(layer);
  let target = null;
  const filters = new Set();
  const FILTERS = { wheel: ['♿ Крісло колісне', s => s.accessible], ramp: ['Пандус', s => s.entrance.kind === 'ramp'], flat: ['Вхід без сходів', s => s.entrance.steps === 0] };
  const xy = s => [N[s.node].x + s.dx, N[s.node].y + s.dy];
  const here = () => A.R().pin || N[A.R().node];
  const nearest = (x, y) => Object.values(N).reduce((a, b) => Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a).id;
  const stateOf = s => SP.STATES[SP.assess(s, 0).state].label;

  function route() {
    if (!target) return null;
    const s = A.shById(target), d = graph.dijkstra([{ node: s.node }], { blocked: A.S().blocked, accessible: SP.PROFILES[A.R().profile].access });
    let k = A.R().node, len = 0; const pts = [[here().x, here().y], [N[k].x, N[k].y]];
    while (k !== s.node) {
      const next = d.prev[k]; if (!next) return { s, none: true };
      len += graph.edge(k, next).len; SP.edgeGeom(graph, k, next).forEach(p => pts.push(p)); k = next;
    }
    return { s, pts, len };
  }
  function draw() {
    let h = '';
    const r = route();
    if (r && !r.none) h += '<polyline class="direct" points="' + r.pts.map(p => p.join(',')).join(' ') + '"/>';
    if (filters.size) matched().forEach(s => { const [x, y] = xy(s); h += '<circle class="mgn" cx="' + x + '" cy="' + y + '" r="48"/>'; });
    layer.innerHTML = h;
    routeInfo.hidden = !r;
    if (r) routeInfo.innerHTML = (r.none ? 'Шляху в обхід немає' : 'До «' + esc(r.s.name) + '»: ' + Math.round(r.len) + ' м') + ' <button data-x>✕</button>';
  }
  function goTo(id) { target = id; card.hidden = true; draw(); const r = route(); if (r && !r.none) map.focus(here().x, here().y, 1.6); }

  /* --- модальне вікно --- */
  const modal = el('div', 'sp-modal'); modal.hidden = true; document.body.appendChild(modal);
  function dialog(html, buttons) {
    modal.innerHTML = '<div>' + html + '<p></p></div>'; modal.hidden = false;
    buttons.concat([['Закрити']]).forEach(([t, fn]) => { const b = el('button', 'btn', t); b.onclick = () => { modal.hidden = true; fn && fn(); }; modal.querySelector('p').appendChild(b); });
  }

  /* --- перешкоди (зберігаються на цьому пристрої) --- */
  const obst = load('sp_obstacles', { add: [], skip: [] });
  const applyObst = () => { obst.add.forEach(i => A.S().blocked.add(i)); obst.skip.forEach(i => A.S().blocked.delete(i)); };
  function edgeAt(x, y, list) {
    let best = null, bd = Infinity;
    list.forEach(e => {
      const a = N[e.a], b = N[e.b], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(x - a.x - t * dx, y - a.y - t * dy); if (d < bd) { bd = d; best = e; }
    });
    return { e: best, d: bd };
  }
  function changed() {
    save('sp_obstacles', obst); applyObst();
    if (A.R().screen !== 'home') A.moveTo(A.R().node, A.R().loc); else A.refresh();
    draw();
  }

  /* --- меню по утриманню / ПКМ --- */
  const menu = el('div', 'sp-menu'); menu.hidden = true; document.body.appendChild(menu);
  let cursor = { x: 0, y: 0 }, armed = false;
  // відпускання пальця після утримання не повинно одразу натискати пункт меню
  menu.addEventListener('pointerdown', () => { armed = true; });
  ['pointerdown', 'contextmenu'].forEach(t => host.addEventListener(t, e => { cursor = { x: e.clientX, y: e.clientY }; }, true));
  document.addEventListener('pointerdown', e => { if (!menu.contains(e.target)) menu.hidden = true; });
  A.onHold = (n, x, y) => {
    menu.innerHTML = ''; armed = false;
    const item = (t, fn) => { const b = el('button', '', t); b.onclick = () => { if (!armed) return; menu.hidden = true; fn(); }; menu.appendChild(b); };
    item('📍 Я тут', () => { A.setPin(n, x, y); draw(); });
    if (A.R().pin) item('Прибрати точку', () => { A.unpin(); draw(); });
    const near = edgeAt(x, y, D.edges.filter(e => A.S().blocked.has(e.id)));
    if (near.e && near.d < 25) item('Ігнорувати перешкоду', () => dialog('<h3>Перешкоди тут немає?</h3>Я беру всю відповідальність за безпеку руху на себе.', [['Підтверджую', () => {
      const id = near.e.id; obst.add = obst.add.filter(i => i !== id); obst.skip.push(id); A.S().blocked.delete(id); changed(); }]]));
    else item('⛔ Перешкода', () => { const id = edgeAt(x, y, D.edges).e.id; obst.skip = obst.skip.filter(i => i !== id); obst.add.push(id); changed(); A.toast('Перешкоду збережено на цьому пристрої'); });
    menu.hidden = false;
    menu.style.left = Math.min(cursor.x, innerWidth - 200) + 'px'; menu.style.top = Math.min(cursor.y, innerHeight - 140) + 'px';
  };

  /* --- картка та деталі укриття --- */
  const card = el('div', 'sp-card'); card.hidden = true; host.after(card);
  const statuses = load('sp_status', {});
  const applyStatus = () => Object.entries(statuses).forEach(([id, v]) => { const s = A.shById(id); if (s) { s.ops.status = v.status; s.ops.hoursAgo = (Date.now() - v.at) / 36e5; } });
  function openCard(id) {
    const s = A.shById(id);
    card.innerHTML = '<b>' + esc(s.name) + '</b><small>' + esc(s.address) + ' · ' + stateOf(s) + '</small><div><button class="btn sm" data-a="here">Я тут</button><button class="btn sm pri" data-a="go">Маршрут</button><button class="btn sm" data-a="more">Детальніше</button><button class="btn sm" data-a="x">✕</button></div>';
    card.hidden = false;
    card.onclick = e => {
      const a = e.target.dataset.a;
      if (a === 'here') { const [x, y] = xy(s); A.setPin(s.node, x, y); card.hidden = true; draw(); }
      if (a === 'go') goTo(id);
      if (a === 'x') card.hidden = true;
      if (a === 'more') details(s);
    };
  }
  function details(s) {
    const closed = s.ops.status === 'closed';
    const rows = [['Розташування', s.address], ['Статус', stateOf(s)], ['Доступність', s.accessible ? 'доступне' : 'не доступне'], ['Вхід', s.entrance.label + ', сходів: ' + s.entrance.steps + ', ширина ' + s.entrance.widthM + ' м. ' + (s.entrance.notes || '')], ['Відповідальні', s.responsible.org + ', ' + s.responsible.role + ', ' + s.responsible.phone], ['Оновлено', s.ops.hoursAgo == null ? '—' : SP.fmtAge(s.ops.hoursAgo) + ' тому']];
    dialog('<h3>' + esc(s.name) + '</h3>' + rows.map(([k, v]) => '<div><b>' + k + ':</b> ' + esc(v) + '</div>').join(''),
      [[closed ? 'Позначити вільним' : 'Позначити зачиненим', () => { statuses[s.id] = { status: closed ? 'open' : 'closed', at: Date.now() }; save('sp_status', statuses); applyStatus(); A.refresh(); openCard(s.id); }]]);
  }
  A.onShelter = openCard;

  /* --- квадратні знаки: кути перехресть + кожні ~60 м уздовж головних вулиць --- */
  const squares = [];
  const far = (x, y, d) => squares.every(q => Math.hypot(q.x - x, q.y - y) >= d);
  const add = (x, y, node) => squares.push({ id: 'S-' + String(squares.length + 1).padStart(2, '0'), x: Math.round(x), y: Math.round(y), node });
  const main = D.edges.filter(e => e.cls === 'major' || e.cls === 'minor');
  [...new Set(main.flatMap(e => [e.a, e.b]))].filter(n => graph.adj[n].filter(a => a.e.cls !== 'foot' && a.e.cls !== 'steps').length >= 3)
    .forEach(n => { const x = N[n].x + 14, y = N[n].y - 14; if (far(x, y, 40)) add(x, y, n); });
  main.forEach(e => {
    const g = e.geom || [[N[e.a].x, N[e.a].y], [N[e.b].x, N[e.b].y]];
    for (let i = 1; i < g.length; i++) {
      const [ax, ay] = g[i - 1], [bx, by] = g[i], len = Math.hypot(bx - ax, by - ay) || 1;
      for (let t = 0; t <= len; t += 4) {
        const x = ax + (bx - ax) * t / len - (by - ay) / len * 12, y = ay + (by - ay) * t / len + (bx - ax) / len * 12;
        if (far(x, y, 55)) add(x, y, nearest(x, y));
      }
    }
  });
  const sq = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  sq.setAttribute('class', 'L-sq');
  sq.innerHTML = squares.map(q => '<g data-sq="' + q.id + '" transform="translate(' + q.x + ',' + q.y + ')"><g class="sq"><rect x="-20" y="-20" width="40" height="40" rx="5"/><path class="ar" d="M-14,-5H1V-14L16,0L1,14V5H-14Z"/><text y="33">' + q.id + '</text></g></g>').join('');
  map.svg.insertBefore(sq, map.L.shelters);
  const findSquare = t => { const k = norm(t).replace('С', 'S').replace(/^S0*/, ''); return norm(t).match(/^[SС]\d+$/) && squares.find(q => q.id.slice(2).replace(/^0*/, '') === k); };
  const useSquare = q => { A.setPin(q.node, q.x, q.y); draw(); };
  sq.addEventListener('click', e => {
    const g = e.target.closest('[data-sq]');
    const hit = g || document.elementFromPoint(e.clientX, e.clientY).closest('[data-sq]');
    if (hit) { const q = squares.find(s => s.id === hit.dataset.sq); dialog('<h3>Знак ' + q.id + '</h3>', [['Я тут', () => useSquare(q)]]); }
  });
  map.svg.addEventListener('click', e => {
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const g = hit && hit.closest('[data-sq]'); if (!g || sq.contains(e.target)) return;
    const q = squares.find(s => s.id === g.dataset.sq); dialog('<h3>Знак ' + q.id + '</h3>', [['Я тут', () => useSquare(q)]]);
  });
  /* --- стрілка на квадраті: куди йти до найближчого відкритого укриття --- */
  function arrows() {
    const acc = SP.PROFILES[A.R().profile].access;
    const open = A.S().shelters.filter(s => SP.assess(s, 0).state !== 'closed' && s.fitness.status === 'fit' && (!acc || s.accessible));
    const d = open.length ? graph.dijkstra(open.map(s => ({ node: s.node })), { blocked: A.S().blocked, accessible: acc }) : { prev: {} };
    squares.forEach(q => {
      const arrow = sq.querySelector('[data-sq="' + q.id + '"] .ar');
      let to = null, k = q.node;
      const here = open.find(s => s.node === k);
      if (here) to = xy(here);
      else while (d.prev[k]) {
        const next = d.prev[k], pts = SP.edgeGeom(graph, k, next);
        to = pts.find(p => Math.hypot(p[0] - N[q.node].x, p[1] - N[q.node].y) >= 15);
        if (to) break;
        to = pts[pts.length - 1]; k = next;
      }
      arrow.style.display = to ? '' : 'none';
      if (to) arrow.setAttribute('transform', 'rotate(' + Math.round(Math.atan2(to[1] - N[q.node].y, to[0] - N[q.node].x) * 180 / Math.PI) + ')');
    });
  }
  A.onRefresh = arrows;
  A.square = t => { const q = findSquare(t); if (q) useSquare(q); return !!q; };

  /* --- пошук: код знака або адреса --- */
  const search = el('div', 'sp-search', '<input placeholder="Вулиця, адреса або код знака" enterkeyhint="search"><button class="btn">Знайти</button><div></div>');
  A.onPhone = focused => {
    const slot = $('#spSlot'); if (!slot) return;
    slot.appendChild(search);
    if (search.contains(focused)) focused.focus({ preventScroll: true });
  };
  const input = search.querySelector('input'), found = search.querySelector('div');
  function norm(t) { return t.toUpperCase().replace(/[\s\-–—]/g, ''); }
  function place(x, y) { A.setPin(nearest(x, y), x, y); map.focus(x, y, 2); found.innerHTML = ''; draw(); }
  async function find() {
    const q = input.value.trim(); if (!q) return;
    const square = findSquare(q);
    if (square) { useSquare(square); map.focus(square.x, square.y, 2.5); return; }
    const sign = A.S().signs.signs.find(g => norm(g.code) === norm(q));
    if (sign) return place(N[sign.node].x, N[sign.node].y);
    found.textContent = 'Шукаю…';
    const B = A.BOX;
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&bounded=1&accept-language=uk&viewbox=' + [B.lon0, B.lat1, B.lon1, B.lat0] + '&q=' + encodeURIComponent(q));
      if (!res.ok) throw 0;
      const list = await res.json();
      found.textContent = list.length ? '' : 'У межах карти нічого не знайдено';
      list.forEach(p => { const b = el('button', '', esc(p.display_name)); b.onclick = () => place((p.lon - B.lon0) / (B.lon1 - B.lon0) * D.W, (B.lat1 - p.lat) / (B.lat1 - B.lat0) * D.H); found.appendChild(b); });
    } catch (_) { found.textContent = 'Пошук адрес потребує інтернету'; }
  }
  search.querySelector('.btn').onclick = find;
  input.onkeydown = e => { if (e.key === 'Enter') find(); };

  /* --- кнопки праворуч, поділитися --- */
  const tools = el('div', 'sp-tools', '<button title="До моєї точки">◎</button><button title="Побудувати маршрут">➤</button><button title="Поділитися">↗</button>');
  host.appendChild(tools);
  const [bHere, bRoute, bShare] = tools.children;
  bHere.onclick = () => map.focus(here().x, here().y, 2);
  bRoute.onclick = () => {
    if (target) return goTo(target);
    const open = A.S().shelters.filter(s => s.ops.status !== 'closed' && (!SP.PROFILES[A.R().profile].access || s.accessible));
    const best = open.map(s => [s, Math.hypot(xy(s)[0] - here().x, xy(s)[1] - here().y)]).sort((a, b) => a[1] - b[1])[0];
    if (best) goTo(best[0].id);
  };
  bShare.onclick = async () => {
    const url = location.origin + location.pathname + '?pt=' + Math.round(here().x) + ',' + Math.round(here().y) + (target ? '&to=' + target : '');
    try { if (navigator.share) await navigator.share({ title: 'SafePoint', url }); else { await navigator.clipboard.writeText(url); A.toast('Посилання скопійовано'); } } catch (_) {}
  };
  const routeInfo = el('div', 'sp-route'); routeInfo.hidden = true; host.after(routeInfo);
  routeInfo.onclick = e => { if (e.target.dataset.x !== undefined) { target = null; draw(); } };

  /* --- фільтр МГН і список --- */
  const chips = el('div', 'sp-chips', Object.entries(FILTERS).map(([k, f]) => '<button class="btn sm" data-k="' + k + '">' + f[0] + '</button>').join(''));
  const sheet = el('div', 'sp-sheet'); sheet.hidden = true;
  card.after(chips, sheet);
  const matched = () => A.S().shelters.filter(s => [...filters].every(k => FILTERS[k][1](s)));
  function list() {
    sheet.hidden = !filters.size;
    sheet.innerHTML = '<button class="grip">▬ Список (' + matched().length + ')</button>' + matched().map(s => '<button data-id="' + s.id + '"><b>' + esc(s.name) + '</b><small>' + stateOf(s) + ' · ' + esc(s.entrance.label) + '</small></button>').join('');
  }
  chips.onclick = e => { const k = e.target.dataset.k; if (!k) return; filters.has(k) ? filters.delete(k) : filters.add(k); e.target.classList.toggle('pri'); list(); draw(); };
  let startY = null, dragged = false;
  sheet.onpointerdown = e => { dragged = false; startY = e.target.classList.contains('grip') ? e.clientY : null; if (startY !== null) e.target.setPointerCapture(e.pointerId); };
  sheet.onpointerup = e => { if (startY !== null && Math.abs(e.clientY - startY) > 30) { dragged = true; sheet.classList.toggle('full', e.clientY < startY); } startY = null; };
  sheet.onclick = e => {
    if (e.target.classList.contains('grip')) { if (!dragged) sheet.classList.toggle('full'); return; }
    const b = e.target.closest('[data-id]'); if (!b) return;
    sheet.classList.remove('full'); const s = A.shById(b.dataset.id); openCard(s.id); map.focus(...xy(s), 2);
  };

  /* --- базовий вигляд: точка користувача, зум x2 --- */
  const home = () => map.focus(here().x, here().y, 2);
  let moved = false, shown = '';
  // поки користувач сам не рухав карту, камера йде за його позицією (напр. коли прийшов GPS)
  ['pointerdown', 'wheel'].forEach(t => host.addEventListener(t, () => { moved = true; }, { capture: true, passive: true }));
  host.addEventListener('click', e => { if (e.target.closest('[data-zoom="reset"]')) home(); });
  A.onRefresh = () => {
    arrows();
    const key = here().x + ',' + here().y;
    if (!moved && key !== shown) { shown = key; home(); }
  };

  applyObst(); applyStatus(); A.refresh();
  const q = new URLSearchParams(location.search), pt = (q.get('pt') || '').split(',').map(Number);
  if (pt.length === 2 && pt.every(Number.isFinite)) { place(...pt); if (A.shById(q.get('to'))) goTo(q.get('to')); }
})();
