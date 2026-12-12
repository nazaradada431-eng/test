/* SafePoint — інтерфейс прототипу: мешканець, фізична розмітка, центр управління, симуляція. */
(function () {
  const D = SP_DATA, N = D.nodes, graph = new SP.Graph(D.nodes, D.edges), OSM = !!D.osm;
  SP.signMinDegree = D.signMinDegree || 0; if (D.signRadius) SP.POLICY.signRadius = D.signRadius; if (D.dupFlow) SP.POLICY.dupFlow = D.dupFlow;
  SP.SCENARIOS.forEach(sc => { if (sc.closed) sc.closed = sc.closed.map(id => id === 'S2' ? D.demoClosed : id); });
  SP.SCENARIOS.forEach(sc => { sc.name = sc.name.replace('Паркінг ТЦ', D.closedLabel); sc.desc = sc.desc.replace('Паркінг ТЦ', D.closedLabel); });
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const m = x => Math.round(x / 10) * 10 + ' м';
  const nowStr = (hAgo) => { const d = new Date(Date.now() - (hAgo || 0) * 3600e3); return d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }); };
  let toastT;
  function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 3200); }

  /* ======================= Стан ======================= */
  let S;
  function reset() {
    S = {
      shelters: clone(D.shelters),
      blocked: new Set(D.edges.filter(e => e.blocked).map(e => e.id)),
      signs: SP.buildSigns(graph, D.shelters),
      net: { internet: true, power: true, gps: 'ok' },
      snapshot: null, offlineHours: 3,
      inbox: [], outbox: [], log: [],
      res: { node: D.start, profile: 'standard', loc: 'gps', screen: 'home', route: null, step: 0, dead: false, battery: 64, showHidden: false, phys: null, exclude: [], codeMsg: '', speak: false },
      ctr: { sel: null, layers: { signs: true, gaps: true, access: false, flow: false } }
    };
    SP.initialDamage(S.signs.signs);
    S.signs.signs.filter(g => g.cond === 'damaged').forEach((g, i) => S.inbox.push({ id: 'R' + i, kind: 'sign', ref: g.id, text: 'Знак ' + g.code + ' зірваний / нечитабельний', hoursAgo: 2 + i * 3, done: false }));
    addLog('Система', 'Завантажено тестові дані громади: ' + S.shelters.length + ' укриттів, ' + S.signs.signs.length + ' знаків');
  }
  function addLog(who, what) { S.log.push({ t: nowStr(), who, what }); }
  const shById = id => S.shelters.find(s => s.id === id);
  const shAtNode = n => S.shelters.find(s => s.node === n);
  const truthOpen = s => s.ops.status !== 'closed' && s.truthOpen !== false && s.fitness.status === 'fit';
  const nodeName = n => N[n].name;

  function appView() {
    if (S.net.internet) return { shelters: S.shelters, blocked: S.blocked, extraAge: 0, online: true };
    return { shelters: S.snapshot.shelters, blocked: S.snapshot.blocked, extraAge: S.offlineHours, online: false };
  }
  function setInternet(on) {
    if (on === S.net.internet) return;
    if (!on) { S.snapshot = { shelters: clone(S.shelters), blocked: new Set(S.blocked), at: Date.now() }; addLog('Мережа', 'Мобільний інтернет зник — навігатор перейшов на офлайн-кеш'); }
    else {
      S.snapshot = null; addLog('Мережа', 'Зв’язок відновлено');
      if (S.outbox.length) { S.outbox.forEach(deliverReport); toast('Надіслано ' + S.outbox.length + ' повідомлень з черги'); S.outbox = []; }
    }
    S.net.internet = on;
  }
  function setPower(on) {
    S.net.power = on;
    if (!on) { setInternet(false); S.res.battery = Math.min(S.res.battery, 18); addLog('Мережа', 'Блекаут: немає світла, базові станції без живлення'); }
    else { setInternet(true); addLog('Мережа', 'Електропостачання відновлено'); }
  }
  function deliverReport(r) {
    const s = shById(r.ref);
    if (r.kind === 'shelter' && s) {
      s.reports.push({ hoursAgo: 0, source: 'resident', claim: 'closed', text: r.text });
      if (s.truthOpen === undefined) s.truthOpen = truthOpen(s);
    }
    S.inbox.unshift(Object.assign({ id: 'R' + Date.now() + Math.random(), hoursAgo: 0, done: false }, r));
    addLog('Мешканець', r.text);
  }
  function advanceTime(h) {
    S.shelters.forEach(s => { if (s.ops.hoursAgo != null) s.ops.hoursAgo += h; if (s.fitness.daysAgo != null) s.fitness.daysAgo += h / 24; s.reports.forEach(r => r.hoursAgo += h); });
    if (S.snapshot) { S.offlineHours += h; }
    S.inbox.forEach(r => r.hoursAgo += h);
    addLog('Час', 'Минуло ' + h + ' год — статуси старіють');
    toast('+' + h + ' год: подивіться, як змінюються статуси довіри');
  }

  /* ======================= Карта ======================= */
  const NS = 'http://www.w3.org/2000/svg';
  function buildMap(host, h) {
    h = h || {};
    const W = OSM ? D.W : 1420, H = OSM ? D.H : 830;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'map' + (OSM ? ' osm' : ''));
    let s = '';
    if (OSM) {
      const pts = p => p.map(q => q[0] + ',' + q[1]).join(' ');
      s += '<g class="L-bg"><rect class="ground" width="' + W + '" height="' + H + '"/>';
      D.geo.green.forEach(p => { s += '<polygon class="park" points="' + pts(p) + '"/>'; });
      D.geo.water.forEach(p => { s += '<polygon class="water" points="' + pts(p) + '"/>'; });
      D.geo.buildings.forEach(p => { s += '<polygon class="bld" points="' + pts(p) + '"/>'; });
      s += '</g><g class="L-gaps"></g><g class="L-flow"></g><g class="L-streets">';
      const order = { foot: 0, steps: 1, serv: 2, minor: 3, major: 4 };
      D.edges.slice().sort((x, y) => order[x.cls] - order[y.cls]).forEach(e => {
        s += '<polyline class="street ' + e.cls + (!e.lit ? ' unlit' : '') + '" data-e="' + e.id + '" points="' + pts(e.geom) + '"><title>' + esc(e.street + (e.note ? ' — ' + e.note : '')) + '</title></polyline>';
      });
      s += '</g><g class="L-access"></g><g class="L-blocked"></g><g class="L-route"></g><g class="L-labels">';
      D.geo.labels.forEach(l => {
        const g = l.geom, i = Math.floor((g.length - 1) / 2), A = g[i], B = g[Math.min(g.length - 1, i + 1)];
        let ang = Math.atan2(B[1] - A[1], B[0] - A[0]) * 180 / Math.PI; if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
        const x = (A[0] + B[0]) / 2, y = (A[1] + B[1]) / 2;
        s += '<text class="slabel osm" transform="translate(' + x.toFixed(0) + ',' + y.toFixed(0) + ') rotate(' + ang.toFixed(0) + ')" dy="-7" text-anchor="middle">' + esc(l.text) + '</text>';
      });
    } else {
      const id = (c, r) => 'n' + c + '_' + r;
      s += '<g class="L-bg">';
      for (let c = 0; c < D.COLS - 1; c++) for (let r = 0; r < D.ROWS - 1; r++) {
        if (c === 6) continue;
        const q = [N[id(c, r)], N[id(c + 1, r)], N[id(c + 1, r + 1)], N[id(c, r + 1)]];
        const cx = q.reduce((a, p) => a + p.x, 0) / 4, cy = q.reduce((a, p) => a + p.y, 0) / 4;
        const pts = q.map(p => (p.x + (cx - p.x) * 0.17).toFixed(1) + ',' + (p.y + (cy - p.y) * 0.17).toFixed(1)).join(' ');
        s += '<polygon class="' + ((c === 2 && r === 4) ? 'park' : 'block') + '" points="' + pts + '"/>';
      }
      const rv = [];
      for (let r = -1; r <= D.ROWS; r++) {
        const rr = Math.max(0, Math.min(D.ROWS - 1, r));
        const x = (N[id(6, rr)].x + N[id(7, rr)].x) / 2 + (r < 0 ? -10 : r >= D.ROWS ? 12 : 0);
        const y = r < 0 ? -30 : r >= D.ROWS ? H + 30 : (N[id(6, rr)].y + N[id(7, rr)].y) / 2;
        rv.push(x.toFixed(0) + ',' + y.toFixed(0));
      }
      s += '<polyline class="river" points="' + rv.join(' ') + '"/></g>';
      s += '<g class="L-gaps"></g><g class="L-flow"></g><g class="L-streets">';
      D.edges.forEach(e => {
        const A = N[e.a], B = N[e.b];
        s += '<line class="street' + (e.bridge ? ' bridge' : '') + (!e.lit ? ' unlit' : '') + '" data-e="' + e.id + '" x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '"><title>' + esc(e.street + (e.note ? ' — ' + e.note : '')) + '</title></line>';
      });
      s += '</g><g class="L-access"></g><g class="L-blocked"></g><g class="L-route"></g><g class="L-labels">';
      for (let r = 0; r < D.ROWS; r++) { const A = N[id(0, r)], B = N[id(1, r)]; s += '<text class="slabel" x="' + ((A.x + B.x) / 2 - 30) + '" y="' + ((A.y + B.y) / 2 - 8) + '">' + esc(D.rowStreets[r].replace('вул. ', '')) + '</text>'; }
      for (let c = 0; c < D.COLS; c++) { const A = N[id(c, 0)], B = N[id(c, 1)], x = (A.x + B.x) / 2 + 9, y = (A.y + B.y) / 2 + 26; s += '<text class="slabel" transform="translate(' + x + ',' + y + ') rotate(-90)">' + esc(D.colStreets[c].replace('вул. ', '')) + '</text>'; }
      s += '<text class="slabel" x="' + ((N.n6_3.x + N.n7_3.x) / 2 - 4) + '" y="' + (N.n6_3.y + 40) + '" transform="rotate(-90 ' + ((N.n6_3.x + N.n7_3.x) / 2 - 4) + ' ' + (N.n6_3.y + 40) + ')" style="fill:#5f8fb3">р. Тиха</text>';
    }
    s += '</g><g class="L-lm">';
    D.landmarks.forEach(l => { const p = N[l.node], w = l.name.length * 6.6 + 12; if (OSM) { s += '<g class="lm"><circle cx="' + p.x + '" cy="' + p.y + '" r="4" fill="#8a6d2b"/><text x="' + (p.x + 7) + '" y="' + (p.y - 6) + '">' + esc(l.name) + '</text></g>'; return; } s += '<g class="lm"><rect x="' + (p.x - w - 14) + '" y="' + (p.y + 12) + '" width="' + w + '" height="18" rx="4"/><text x="' + (p.x - w / 2 - 14) + '" y="' + (p.y + 25) + '" text-anchor="middle">' + esc(l.name) + '</text></g>'; });
    s += '</g><g class="L-signs"></g><g class="L-shelters"></g><g class="L-marks"></g><g class="L-agents"></g>';
    svg.innerHTML = s;
    host.innerHTML = ''; host.appendChild(svg);
    const zoom = document.createElement('div');
    zoom.className = 'map-zoom';
    zoom.innerHTML = '<button type="button" data-zoom="in" aria-label="Приблизить карту">+</button><button type="button" data-zoom="out" aria-label="Отдалить карту">−</button><button type="button" data-zoom="reset" aria-label="Сбросить масштаб">⟲</button>';
    host.appendChild(zoom);
    const filter = document.createElement('div');
    filter.className = 'map-filter';
    filter.innerHTML = [['signs', 'Знаки'], ['shelters', 'Укриття'], ['obstacles', 'Перешкоди'], ['lm', 'Орієнтири'], ['blocked', 'Перекриття'], ['names', 'Вулиці']]
      .map(([k, t]) => '<label><input type="checkbox" data-layer="' + k + '" checked>' + t + '</label>').join('');
    filter.addEventListener('change', ev => host.classList.toggle('hide-' + ev.target.dataset.layer, !ev.target.checked));
    host.appendChild(filter);
    const toggle = document.createElement('button');
    toggle.type = 'button'; toggle.className = 'map-filter-btn'; toggle.textContent = '☰'; toggle.setAttribute('aria-label', 'Фільтр карти');
    toggle.onclick = () => filter.classList.toggle('open');
    host.appendChild(toggle);
    svg.addEventListener('pointerdown', () => filter.classList.remove('open'));
    let scale = 1, panX = 0, panY = 0, drag = null, pinch = null, suppressMapClick = false, longPressTimer = null, longPressFired = false;
    const setMapPoint = (clientX, clientY, handler) => {
      if (!handler) return;
      const pt = svg.createSVGPoint(); pt.x = clientX; pt.y = clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      let best = null, bd = 1e9;
      Object.values(N).forEach(n => { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < bd) { bd = d; best = n.id; } });
      handler(best, p.x, p.y);
    };
    const scaleMarkers = () => svg.querySelectorAll('.sh,.sg').forEach(marker => {
      const base = marker.dataset.baseTransform === undefined ? (marker.getAttribute('transform') || '') : marker.dataset.baseTransform;
      marker.dataset.baseTransform = base;
      // укрытия: max отдаление (0.65) = 4.3, обычный вид (1) = 3.2, max приближение (4) = 2.85; стрелки всегда 4.3
      const visibleSize = scale <= 1 ? 3.2 + ((1 - scale) / 0.35) * 1.1 : 3.2 - ((scale - 1) / 3) * 0.35;
      svg.style.setProperty('--lk', 1 / visibleSize); // подписи укрытий не растут вместе со значками
      const inverse = (marker.classList.contains('sg') ? 4.3 : visibleSize) / scale, x = +(marker.dataset.zoomX || 0), y = +(marker.dataset.zoomY || 0);
      const markerTransform = base ? base + ' scale(' + inverse + ')' : 'translate(' + x + ' ' + y + ') scale(' + inverse + ') translate(' + -x + ' ' + -y + ')';
      if (markerTransform) marker.setAttribute('transform', markerTransform); else marker.removeAttribute('transform');
    });
    const applyZoom = () => { svg.style.setProperty('--zk', (scale >= 2 ? 1.8 : 1) / scale); host.classList.toggle('near', scale >= 2); svg.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + scale + ')'; scaleMarkers(); };
    const clampScale = next => Math.max(0.65, Math.min(4, next));
    const setZoomAt = (next, clientX, clientY) => {
      const rect = host.getBoundingClientRect(), ratio = clampScale(next) / scale;
      const x = clientX - rect.left - rect.width / 2, y = clientY - rect.top - rect.height / 2;
      panX += (1 - ratio) * (x - panX); panY += (1 - ratio) * (y - panY);
      scale = clampScale(next);
      if (scale <= 1) panX = panY = 0;
      applyZoom();
    };
    const setZoom = next => { const rect = host.getBoundingClientRect(); setZoomAt(next, rect.left + rect.width / 2, rect.top + rect.height / 2); };
    zoom.addEventListener('click', ev => {
      const button = ev.target.closest('[data-zoom]'); if (!button) return;
      if (button.dataset.zoom === 'in') setZoom(scale * 1.35);
      else if (button.dataset.zoom === 'out') setZoom(scale / 1.35);
      else { scale = 1; panX = 0; panY = 0; applyZoom(); }
    });
    host.addEventListener('wheel', ev => { ev.preventDefault(); setZoomAt(scale * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), ev.clientX, ev.clientY); }, { passive: false });
    let lastPointer = 'mouse';
    // ПКМ мышью; на телефоне меню браузера только гасим, там работает таймер зажатия
    if (h.pin) svg.addEventListener('contextmenu', ev => { ev.preventDefault(); if (lastPointer !== 'touch') setMapPoint(ev.clientX, ev.clientY, h.pin); });
    const pointers = new Map();
    const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    svg.addEventListener('pointerdown', ev => {
      lastPointer = ev.pointerType;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      svg.setPointerCapture(ev.pointerId);
      if (pointers.size === 1) {
        drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, px: panX, py: panY, moved: false };
        if (ev.pointerType === 'touch' && h.pin) {
          longPressFired = false;
          longPressTimer = setTimeout(() => {
            if (pointers.size === 1 && drag && drag.id === ev.pointerId && !drag.moved) {
              longPressFired = true; suppressMapClick = true; setMapPoint(ev.clientX, ev.clientY, h.pin);
            }
          }, 500);
        }
      }
      if (pointers.size === 2) {
        clearTimeout(longPressTimer); longPressTimer = null;
        const [a, b] = [...pointers.values()], mid = midpoint(a, b);
        pinch = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale, panX, panY, mid };
        drag = null; suppressMapClick = true;
      }
    });
    svg.addEventListener('pointermove', ev => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (drag && drag.id === ev.pointerId && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) > (ev.pointerType === 'touch' ? 14 : 8)) { clearTimeout(longPressTimer); longPressTimer = null; }
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()], mid = midpoint(a, b), rect = host.getBoundingClientRect();
        const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), next = clampScale(pinch.scale * distance / pinch.distance);
        const ratio = next / pinch.scale, oldX = pinch.mid.x - rect.left - rect.width / 2, oldY = pinch.mid.y - rect.top - rect.height / 2;
        panX = pinch.panX + (1 - ratio) * (oldX - pinch.panX) + mid.x - pinch.mid.x;
        panY = pinch.panY + (1 - ratio) * (oldY - pinch.panY) + mid.y - pinch.mid.y;
        scale = next; if (scale <= 1) panX = panY = 0; applyZoom();
        return;
      }
      if (drag && drag.id === ev.pointerId) {
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
        if (Math.hypot(dx, dy) > (ev.pointerType === 'touch' ? 14 : 4)) drag.moved = true;
        if (drag.moved && scale > 1) { panX = drag.px + dx; panY = drag.py + dy; applyZoom(); }
      }
    });
    const endPointer = ev => {
      const wasPinching = !!pinch, wasDragging = !!(drag && drag.id === ev.pointerId && drag.moved);
      clearTimeout(longPressTimer); longPressTimer = null;
      pointers.delete(ev.pointerId);
      if (pointers.size < 2) pinch = null;
      if (longPressFired) { longPressFired = false; setTimeout(() => { suppressMapClick = false; }, 500); }
      else if (wasPinching || wasDragging) { suppressMapClick = true; setTimeout(() => { suppressMapClick = false; }, 0); }
      const remain = pointers.entries().next();
      if (remain.done) drag = null;
      else { const [id, point] = remain.value; drag = { id, x: point.x, y: point.y, px: panX, py: panY, moved: false }; }
    };
    svg.addEventListener('pointerup', endPointer); svg.addEventListener('pointercancel', endPointer);
    const L = {}; ['gaps', 'flow', 'access', 'blocked', 'route', 'signs', 'shelters', 'marks', 'agents'].forEach(k => { L[k] = svg.querySelector('.L-' + k); });
    svg.addEventListener('click', ev => {
      if (suppressMapClick) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
      const t = document.elementFromPoint(ev.clientX, ev.clientY) || ev.target;
      const sh = t.closest('[data-sh]'); if (sh && h.shelter) return h.shelter(sh.getAttribute('data-sh'));
      const sg = t.closest('[data-sg]'); if (sg && h.sign) return h.sign(sg.getAttribute('data-sg'));
      const e = t.closest('[data-e]'); if (e && h.edge) return h.edge(e.getAttribute('data-e'));
      if (h.point) setMapPoint(ev.clientX, ev.clientY, h.point);
    });
    const focus = (x, y, s) => {
      scale = clampScale(s); panX = panY = 0; applyZoom();
      const p = svg.createSVGPoint(); p.x = x; p.y = y;
      const q = p.matrixTransform(svg.getScreenCTM()), rect = host.getBoundingClientRect();
      panX = rect.left + rect.width / 2 - q.x; panY = rect.top + rect.height / 2 - q.y; applyZoom();
    };
    return { svg, L, host, scaleMarkers, focus };
  }
  function drawShelters(map, shelters, extra, o) {
    o = o || {};
    let s = '';
    shelters.forEach(sh => {
      const a = SP.assess(sh, extra), p = N[sh.node], x = p.x + sh.dx, y = p.y + sh.dy;
      const col = SP.STATES[a.state].color;
      s += '<g class="sh" data-sh="' + sh.id + '" data-zoom-x="' + x + '" data-zoom-y="' + y + '"><line x1="' + p.x + '" y1="' + p.y + '" x2="' + x + '" y2="' + y + '" stroke="' + col + '" stroke-width="2"/>' +
        (o.sel === sh.id || o.hl === sh.id ? '<circle class="ring" cx="' + x + '" cy="' + y + '" r="20"/>' : '') +
        '<circle class="c" cx="' + x + '" cy="' + y + '" r="14" fill="' + col + '"/><text x="' + x + '" y="' + y + '">' + sh.code + '</text>' +
        (o.labels !== false ? '<text class="lbl" x="' + (x + (sh.dx > 0 ? 18 : -18)) + '" y="' + (y + 4) + '" style="text-anchor:' + (sh.dx > 0 ? 'start' : 'end') + '">' + esc(sh.name) + (sh.accessible ? ' ♿' : '') + '</text>' : '') +
        '<title>' + esc(sh.name + ' — ' + SP.STATES[a.state].label + '\n' + a.reasons.join('\n')) + '</title></g>';
    });
    map.L.shelters.innerHTML = s;
    map.scaleMarkers();
  }
  function drawSigns(map, o) {
    o = o || {};
    if (!o.show) { map.L.signs.innerHTML = ''; return; }
    let s = '', shown = 0, shownBad = 0;
    S.signs.signs.forEach(g => {
      const p = SP.pointer(g, !!o.acc), n = N[g.node];
      if (!p || !p.next) return;
      const q = dirPt(g.node, p.next), ang = Math.atan2(q.y - n.y, q.x - n.x), R0 = OSM ? 11 : 17, x = n.x + Math.cos(ang) * R0, y = n.y + Math.sin(ang) * R0;
      const cls = g.cond !== 'ok' ? (SP.signReadable(g) ? 'half' : 'dmg') : (g.overlay ? 'ovl' : 'ok');
      // красные — каждая вторая, зелёные и жёлтые — каждая третья
      const skip = cls === 'dmg' ? shownBad++ % 2 : shown++ % 3;
      if (skip && o.sel !== g.id) return;
      s += '<g class="sg ' + cls + (o.sel === g.id ? ' sel' : '') + '" data-sg="' + g.id + '" transform="translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ') rotate(' + (ang * 180 / Math.PI).toFixed(0) + ')"><path d="M-7,-6 L8,0 L-7,6 Z"/>' + (g.dup ? '<circle r="2.4" cx="-10" cy="0" fill="#0f172a"/>' : '') + '<title>' + esc('Знак ' + g.code + ' → ' + shById(p.target).name + ', ' + m(p.dist) + (g.cond !== 'ok' ? ' (пошкоджено)' : '') + (g.overlay ? ' (накладка)' : '') + (g.dup ? ' · дубль' : '')) + '</title></g>';
    });
    s = s.replace(/data-sg="([^"]+)" transform="([^"]+)"/g, 'data-sg="$1" data-zoom-x="0" data-zoom-y="0" transform="$2"');
    s = s.replace(/(<g class="sg[^"]*" data-sg="([^"]+)"[^>]*>)/g, (tag, id) => {
      const sign = S.signs.signs.find(item => item.id === id);
      return tag + (sign ? '<text class="sg-code" x="10" y="-9">' + esc(sign.code) + '</text>' : '');
    });
    map.L.signs.innerHTML = s;
    map.scaleMarkers();
  }
  function drawBlocked(map, blocked) {
    let s = '';
    D.edges.filter(e => blocked.has(e.id)).forEach(e => { const A = N[e.a], B = N[e.b]; s += '<line class="blk" x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '"/><text class="blk-x" x="' + ((A.x + B.x) / 2 - 6) + '" y="' + ((A.y + B.y) / 2 + 6) + '">✕</text>'; });
    map.L.blocked.innerHTML = s;
  }
  function drawAccess(map, show) {
    map.L.access.innerHTML = show ? D.edges.filter(e => !e.accessible).map(e => { const A = N[e.a], B = N[e.b]; return '<line class="acc-x" x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '"><title>' + esc(e.note) + '</title></line>'; }).join('') : '';
  }
  const dirPt = (a, b) => { const g = SP.edgeGeom(graph, a, b); return { x: g[1][0], y: g[1][1] }; };
  const pathD = p => {
    if (!p || !p.length) return '';
    let d = 'M' + N[p[0]].x + ',' + N[p[0]].y;
    for (let i = 0; i < p.length - 1; i++) { const g = graph.edge(p[i], p[i + 1]) ? SP.edgeGeom(graph, p[i], p[i + 1]) : [[N[p[i + 1]].x, N[p[i + 1]].y]]; g.slice(1).forEach(q => { d += 'L' + q[0] + ',' + q[1]; }); if (g.length === 1) d += 'L' + g[0][0] + ',' + g[0][1]; }
    return d;
  };

  /* ======================= Хедер (стан інфраструктури) ======================= */
  function renderWorld() {
    const n = S.net;
    $('#world').innerHTML =
      '<button class="tg ' + (n.internet ? '' : 'off') + '" data-w="net">' + (n.internet ? 'Інтернет є' : 'Немає інтернету') + '</button>' +
      '<button class="tg ' + (n.power ? '' : 'off') + '" data-w="power">' + (n.power ? 'Світло є' : 'Блекаут') + '</button>' +
      '<button class="tg ' + (n.gps === 'ok' ? '' : 'warn') + '" data-w="gps">' + (n.gps === 'ok' ? 'GPS точний' : 'GPS нестабільний') + '</button>' +
      (!n.internet ? '<label>без зв’язку <input type="range" min="0" max="60" step="1" value="' + S.offlineHours + '" data-w="hours"> <b>' + SP.fmtAge(S.offlineHours) + '</b></label>' : '') +
      '<button class="tg plain" data-w="time" title="Прокрутити час: статуси старіють">+6 год</button>' +
      '<button class="tg plain" data-w="reset">Скинути</button>';
  }
  $('#world').addEventListener('click', e => {
    const b = e.target.closest('[data-w]'); if (!b) return;
    const w = b.dataset.w;
    if (w === 'net') { if (!S.net.power && !S.net.internet) return toast('Під час блекауту мережі немає — спершу увімкніть світло'); setInternet(!S.net.internet); }
    if (w === 'power') setPower(!S.net.power);
    if (w === 'gps') S.net.gps = S.net.gps === 'ok' ? 'bad' : 'ok';
    if (w === 'time') advanceTime(6);
    if (w === 'reset') { reset(); toast('Демо скинуто до початкового стану'); }
    if (w === 'hours') return;
    refresh();
  });
  $('#world').addEventListener('input', e => { if (e.target.dataset.w === 'hours') { S.offlineHours = +e.target.value; refresh(); } });

  /* ======================= Мешканець ======================= */
  let resMap;
  const R = () => S.res;
  function appNode() {
    const r = R();
    if (S.net.gps === 'bad' && r.loc === 'gps') { const nb = graph.adj[r.node].map(x => x.to).sort(); return nb[0]; }
    return r.node;
  }
  function computeRoute() {
    const r = R();
    const v = Object.assign({}, appView(), { exclude: new Set(r.exclude) });
    const start = r.navNode || appNode();
    r.route = SP.route(graph, v, start, r.profile);
    r.route.start = start;
    r.route.steps = r.route.go && r.route.go.path ? SP.instructions(graph, r.route.go.path, r.route.go.s, D.landmarks) : [];
    r.step = 0;
  }
  function speak(parts) {
    const mode = SP.say(parts);
    if (mode === 'none') toast('Український голос недоступний. Підказки будуть текстом.');
  }
  function trustBadge(a) { return '<span class="badge" style="background:' + SP.STATES[a.state].color + '">' + SP.STATES[a.state].label + '</span>'; }
  function dataBanner() {
    const v = appView();
    if (v.online) return '<div class="banner ok">Онлайн · оновлено ' + nowStr() + '</div>';
    return '<div class="banner warn">Офлайн · дані від ' + nowStr(S.offlineHours) + ' (' + SP.fmtAge(S.offlineHours) + '). Статуси могли змінитися.' + (S.outbox.length ? '<br>Очікують надсилання: ' + S.outbox.length : '') + '</div>';
  }
  function renderPhone() {
    const r = R(), el = $('#phone'), n = S.net;
    const bat = r.dead ? 0 : r.battery;
    let h = '<div class="ph-st"><span>' + nowStr() + '</span><span>' + (n.internet ? '4G' : '✕ немає мережі') + ' · ' + (n.gps === 'ok' ? 'GPS' : 'GPS?') + ' · заряд ' + bat + '%</span></div><div class="ph-body">';
    if (r.screen === 'home') h += phoneHome();
    else if (r.screen === 'result') h += phoneResult();
    else if (r.screen === 'nav') h += phoneNav();
    h += '</div>';
    if (r.dead) h += '<div class="dead"><div style="color:#aaa;font-size:16px;font-weight:700">Телефон розряджений</div><div>Скористайтеся вуличними знаками «УКРИТТЯ». Вигляд з вулиці — під картою.</div><button class="btn" data-a="charge" style="margin-top:14px">Повернути заряд</button></div>';
    const focused = document.activeElement;
    el.innerHTML = h;
    if (app.onPhone) app.onPhone(focused);
  }
  function phoneHome() {
    const r = R();
    const gpsBad = S.net.gps === 'bad' && r.loc === 'gps';
    let h = '<div class="ph-h">Знайти укриття</div>' + dataBanner();
    h += '<div class="loc"><b>Місце:</b> ' + esc(nodeName(appNode())) + '<br><small>' +
      (r.loc === 'pin' ? 'Зафіксована точка' : r.loc === 'sign' ? 'За кодом знака' : gpsBad ? '<span style="color:#b45309">GPS неточний · похибка до 120 м</span>' : r.geoAcc ? 'GPS, точність ±' + r.geoAcc + ' м' : 'Приклад позиції: геолокацію ще не отримано') + '</small>' +
      (gpsBad ? '<div class="banner warn" style="margin:6px 0 0">Введіть код найближчого знака (напр. ' + esc((S.signs.byNode[r.node] || S.signs.signs[0]).code) + ').</div>' : '') +
      '<div id="spSlot"></div></div>';
    h += '<div style="font-size:12.5px;font-weight:600;margin-top:6px">Маршрут для</div><div class="chips">' +
      Object.entries(SP.PROFILES).map(([k, p]) => '<button class="chip ' + (r.profile === k ? 'on' : '') + '" data-a="prof" data-v="' + k + '">' + p.label + '</button>').join('') + '</div>';
    h += '<button class="bigbtn" data-a="find">Знайти укриття</button>';
    const vs = SP.voiceStatus();
    h += '<div class="voice"><button class="btn sm" data-a="testVoice">Тест голосу</button></div>';
    h += '<div class="disc">Не сповіщає про тривогу. Стежте за офіційними каналами.</div>';
    return h;
  }
  function shelterCard(x, main) {
    const sp = SP.PROFILES[R().profile].speed, s = x.s;
    return '<div class="card ' + (main ? 'main' : '') + '" style="' + (main ? 'border-color:' + SP.STATES[x.a.state].color : '') + '">' + trustBadge(x.a) +
      '<h3>' + esc(s.name) + '</h3><div class="kv"><b>Відстань</b><span>' + m(x.d) + ' · ~' + Math.max(1, Math.round(x.d / sp / 60)) + ' хв пішки</span>' +
      '<b>Вхід</b><span>' + esc(s.entrance.label) + (s.accessible ? ' · доступний' : '') + '</span>' +
      (main ? '<b>Місткість</b><span>' + s.capacity + ' осіб</span><b>Є</b><span>' + esc(s.facilities.join(', ') || '—') + '</span>' : '') + '</div>' +
      (main ? '<div class="reasons">' + esc(x.a.reasons[0] || '') + '</div>' : '') + '</div>';
  }
  function phoneResult() {
    const r = R(), rt = r.route;
    let h = '<button class="btn sm" data-a="home">← Назад</button>' + dataBanner();
    if (S.net.gps === 'bad' && r.loc === 'gps') h += '<div class="banner warn">GPS неточний. Маршрут від приблизної позиції (' + esc(nodeName(appNode())) + '). <a href="#" data-a="home">Введіть код знака</a>.</div>';
    if (!rt.go) {
      h += '<div class="banner bad"><b>Немає перевіреного доступного укриття.</b><br>Оберіть внутрішнє приміщення без вікон, за двома стінами від вулиці.</div>';
    } else {
      if (rt.fallbackOnly) h += '<div class="banner bad"><b>Немає підтверджених укриттів поруч.</b> Перевірте запасний варіант.</div>';
      else if (rt.go.a.state === 'stale') h += '<div class="banner warn">Статус застарів · є запасний варіант.</div>';
      h += shelterCard(rt.go, true);
      if (rt.alt) h += '<div style="font-size:12px;font-weight:700;margin-top:6px">Запасне — якщо основне зачинене:</div>' + shelterCard(rt.alt, false);
      h += '<button class="bigbtn" data-a="nav">Почати маршрут</button><div class="row"><button class="btn" data-a="say">Озвучити</button><button class="btn" data-a="hidden">' + (r.showHidden ? 'Сховати' : 'Інші локації') + '</button></div>';
    }
    if (r.showHidden && rt.hidden.length) {
      h += '<div class="card"><b>Не рекомендовано системою</b><ul class="hidden-list">' + rt.hidden.map(x => '<li><b>' + esc(x.s.name) + '</b> ' + (isFinite(x.d) ? m(x.d) : 'недосяжно') + ' — ' + (r.exclude.includes(x.s.id) ? 'ви повідомили, що зачинено' : !x.fits ? 'вхід недоступний для вашого профілю (' + esc(x.s.entrance.label) + ')' : !isFinite(x.d) ? 'немає доступного маршруту' : esc(x.a.reasons[0])) + '</li>').join('') + '</ul></div>';
    }
    return h;
  }
  const ARW = { straight: '↑', left: '←', right: '→', arrive: '✓' };
  function phoneNav() {
    const r = R(), rt = r.route, st = rt.steps[r.step];
    const remain = rt.steps.slice(r.step).reduce((a, s) => a + (s.dist || 0), 0);
    let h = dataBanner();
    h += '<div class="navarrow">' + ARW[st.turn] + '</div><div class="navtext">' + esc(st.text) + '</div><div class="navmeta">Крок ' + (r.step + 1) + ' з ' + rt.steps.length + ' · залишилось ' + m(remain) + '</div>';
    if (st.kind === 'arrive') {
      h += '<button class="bigbtn" data-a="inside">✓ Я в укритті</button><button class="bigbtn red" data-a="closedhere">✕ Двері зачинені</button>';
      if (rt.alt) h += '<div class="muted" style="font-size:12px;text-align:center">Запасне: ' + esc(rt.alt.s.name) + ', ' + m(rt.alt.d) + ' від старту</div>';
    } else h += '<button class="bigbtn" data-a="next">Далі ▸</button>';
    h += '<div class="row" style="justify-content:center"><button class="btn" data-a="sayStep">Повторити</button><label class="row" style="font-size:12px"><input type="checkbox" data-a="autospeak" ' + (r.speak ? 'checked' : '') + '> автоголос</label></div>';
    h += '<details class="route-steps"><summary>Усі кроки · ' + rt.steps.length + '</summary><ol style="font-size:12px;padding-left:18px;margin-top:10px">' + rt.steps.map((s, i) => '<li style="' + (i === r.step ? 'font-weight:700' : i < r.step ? 'color:#999' : '') + '">' + esc(s.text) + '</li>').join('') + '</ol></details>';
    h += '<div class="row" style="margin-top:8px"><button class="btn sm" data-a="stop">Завершити</button><button class="btn sm danger" data-a="die">Розрядився телефон</button></div>';
    return h;
  }
  $('#phone').addEventListener('click', e => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const r = R(), a = b.dataset.a;
    if (a === 'testVoice') { speak(['Рухайтесь на північ', SP.spoken('по вул. 600-річчя'), SP.sayDist(150)]); return; }
    if (a === 'prof') { r.profile = b.dataset.v; if (r.profile === 'lowvision') r.speak = true; }
    if (a === 'code') {
      const v = ($('#codeIn').value || '').trim().toUpperCase().replace(/\s/g, '').replace(/^([А-ЯІЇЄҐ])(\d)/, '$1-$2');
      const sg = S.signs.signs.find(g => g.code.toUpperCase() === v);
      if (sg && r.pin) { r.codeMsg = 'Спочатку приберіть зафіксовану точку'; }
      else if (sg) { r.node = sg.node; r.loc = 'sign'; r.codeMsg = 'Знак ' + sg.code + ': ' + nodeName(sg.node); r.navNode = null; }
      else if (!(app.square && app.square(v))) r.codeMsg = 'Код не знайдено. Він надрукований унизу знака «УКРИТТЯ».';
    }
    if (a === 'find') { r.exclude = []; r.navNode = null; computeRoute(); r.screen = 'result'; r.showHidden = false; if (r.speak && r.route.go) speak(['Найближче перевірене укриття:', SP.spoken(r.route.go.s.name), SP.sayDist(r.route.go.d)]); }
    if (a === 'home') { r.screen = 'home'; r.route = null; r.navNode = null; }
    if (a === 'hidden') r.showHidden = !r.showHidden;
    if (a === 'say') speak([].concat(...r.route.steps.map(s => s.say)));
    if (a === 'nav') { r.screen = 'nav'; r.step = 0; if (r.speak) speak(r.route.steps[0].say); }
    if (a === 'next') { r.step = Math.min(r.step + 1, r.route.steps.length - 1); if (r.speak) speak(r.route.steps[r.step].say); }
    if (a === 'sayStep') speak(r.route.steps[r.step].say);
    if (a === 'autospeak') { r.speak = b.checked; return; }
    if (a === 'stop') { r.screen = 'home'; r.route = null; r.navNode = null; }
    if (a === 'inside') {
      const s = r.route.go.s;
      if (!truthOpen(shById(s.id))) { toast('У симуляції ці двері насправді зачинені — натисніть «Двері зачинені»'); return; }
      toast('✓ Ви в укритті «' + s.name + '». Залишайтеся до відбою за офіційними каналами.'); r.screen = 'home'; r.route = null; r.navNode = null;
    }
    if (a === 'closedhere') {
      const s = r.route.go.s, rep = { kind: 'shelter', ref: s.id, text: 'Укриття «' + s.name + '» зачинене (з навігатора)' };
      if (S.net.internet) { deliverReport(rep); toast('Повідомлення надіслано в центр управління'); } else { S.outbox.push(rep); toast('Немає зв’язку — повідомлення в черзі, надішлеться автоматично'); }
      r.exclude.push(s.id); r.navNode = s.node; computeRoute(); r.screen = r.route.go ? 'nav' : 'result';
      if (r.route.go) speak(['Укриття зачинене. Прямуйте до запасного:', SP.spoken(r.route.go.s.name)]);
    }
    if (a === 'die') { r.dead = true; startPhys(currentNavNode()); }
    if (a === 'charge') { r.dead = false; r.battery = 64; r.phys = null; }
    refresh();
  });
  function currentNavNode() { const r = R(); if (r.route && r.screen === 'nav') return r.route.steps[r.step].node; return r.node; }

  function renderMapInfo() {
    const other = (window.SP_MAP === 'grid' ? '?' : '?map=grid') + (window.SP_FULL ? (window.SP_MAP === 'grid' ? 'full=1' : '&full=1') : '');
    $('#mapInfo').innerHTML = '<span><b>' + esc(D.town) + '</b>' + (OSM ? ' · <span class="testflag">укриття та їхні статуси — тестові, не офіційний перелік</span>' : '') + '</span><span>' + (D.attribution ? esc(D.attribution.split('.')[0]) + ' · ' : '') + '<a href="' + other + '">' + (window.SP_MAP === 'grid' ? 'Карта Вінниці (OSM)' : 'Умовна громада') + '</a></span>';
  }
  function renderResMap() {
    const r = R(), v = appView();
    $('#resMap').classList.toggle('night', !S.net.power);
    drawShelters(resMap, v.shelters, v.extraAge, { hl: r.route && r.route.go ? r.route.go.s.id : null });
    drawBlocked(resMap, v.blocked);
    drawSigns(resMap, { show: true, acc: SP.PROFILES[r.profile].access });
    let s = '';
    if (r.route && r.route.go && r.screen !== 'home' && !r.phys) {
      if (r.route.alt && r.route.alt.path) s += '<path class="route alt" d="' + pathD(r.route.alt.path) + '"/>';
      s += '<path class="route" d="' + pathD(r.route.go.path) + '"/>';
    }
    if (r.phys && r.phys.trail.length > 1) s += '<path class="route phys" d="' + pathD(r.phys.trail) + '"/>';
    if (r.phys && r.phys.plan) s += '<path class="route phys plate" d="' + pathD([r.phys.node].concat(r.phys.plan)) + '"/>';
    // пунктир от зафиксированной точки до ближайшего узла, откуда считается маршрут
    if (r.pin && !r.phys && r.screen === 'result' && r.route && r.route.go) s += '<line class="pin-link" x1="' + r.pin.x + '" y1="' + r.pin.y + '" x2="' + N[r.node].x + '" y2="' + N[r.node].y + '"/>';
    resMap.L.route.innerHTML = s;
    let mk = '';
    const me = r.phys ? r.phys.node : (r.route && r.screen === 'nav' ? r.route.steps[r.step].node : r.node);
    const p = r.pin && !r.phys && r.screen !== 'nav' ? r.pin : N[me];
    if (!r.pin) mk += '<circle class="you-pulse" cx="' + p.x + '" cy="' + p.y + '" r="10"/>';
    mk += '<circle class="you" cx="' + p.x + '" cy="' + p.y + '" r="9"/>';
    if (!r.phys && S.net.gps === 'bad' && r.loc === 'gps') { const g = N[appNode()]; mk += '<circle class="guess" cx="' + g.x + '" cy="' + g.y + '" r="40"/><text x="' + (g.x + 44) + '" y="' + g.y + '" font-size="12" fill="#ea580c" font-weight="700">GPS думає, що ви тут</text>'; }
    resMap.L.marks.innerHTML = mk;
    $('#resLegend').innerHTML = Object.entries(SP.STATES).map(([k, v]) => '<span><i class="dot" style="background:' + v.color + '"></i>' + v.label + '</span>').join('') +
      '<span><i class="dot" style="background:#2563eb"></i>Маршрут</span><span><i class="dot" style="background:#64748b"></i>Запасний</span><span style="color:#dc2626">✕ перекрито</span>' +
      (r.phys || !S.net.power ? '<span>▶ знак (зелений — ціл., червоний — пошкодж., фіолет. — накладка)</span>' : '') +
      '<span class="muted">Карта показує те, що «знає» телефон' + (S.net.internet ? '' : ' (офлайн-кеш)') + '. Клік — змінити місце.</span>';
  }

  /* ---------- Фізична навігація (без телефону) ---------- */
  function startPhys(node) {
    R().phys = { node, prev: null, plan: null, goal: null, rejected: [], trail: [node], wrong: 0, dist: 0, log: ['Старт: ' + nodeName(node)], done: false };
  }
  function straightOf(p, opts) {
    if (!p.prev) return null;
    const A = N[p.prev], B = N[p.node]; let best = null, bd = 40;
    opts.forEach(o => { const C = N[o]; let d = Math.abs(Math.atan2(B.y - A.y, B.x - A.x) - Math.atan2(C.y - B.y, C.x - B.x)) * 180 / Math.PI; if (d > 180) d = 360 - d; if (d < bd) { bd = d; best = o; } });
    return best;
  }
  function physState() {
    const p = R().phys, acc = SP.PROFILES[R().profile].access;
    const sh = shAtNode(p.node);
    if (sh && (sh.signage || sh.id === p.goal) && !p.rejected.includes(sh.id)) {
      const open = truthOpen(sh) && (!acc || sh.accessible);
      const pl = S.signs.plates[sh.id]; const plate = pl ? (acc ? pl.acc : pl.std) : null;
      return { type: 'shelter', sh, open, plate };
    }
    const opts = graph.adj[p.node].filter(x => !S.blocked.has(x.e.id) && (!acc || x.e.accessible)).map(x => x.to);
    if (p.plan && p.plan.length) {
      if (opts.includes(p.plan[0])) return { type: 'plate', next: p.plan[0], opts };
      // маршрут таблички перекрито — обхід до цільового укриття
      const d = graph.dijkstra([{ node: shById(p.goal).node }], { blocked: S.blocked, accessible: acc });
      const nx = opts.filter(o => o !== p.prev).sort((a, b) => d.dist[a] - d.dist[b])[0] || opts[0];
      return { type: 'plate', next: nx, opts, detour: true };
    }
    const sg = S.signs.byNode[p.node];
    if (!sg) return { type: 'nosign', opts, next: straightOf(p, opts) || opts.find(o => o !== p.prev) || opts[0] };
    const ptr = SP.pointer(sg, acc);
    const readable = SP.signReadable(sg);
    let blockedNext = false, next = null, correct = ptr ? ptr.next : null;
    if (ptr && ptr.next && !opts.includes(ptr.next)) {
      blockedNext = true;
      const d = graph.dijkstra([{ node: shById(ptr.target).node }], { blocked: S.blocked, accessible: acc });
      next = opts.filter(o => o !== p.prev).sort((a, b) => d.dist[a] - d.dist[b])[0] || opts[0];
    } else if (ptr && readable) next = ptr.next;
    else next = straightOf(p, opts) || opts.find(o => o !== p.prev) || opts[0];
    return { type: 'sign', sg, ptr, readable, usingDup: sg.cond !== 'ok' && readable, blockedNext, next, correct, opts };
  }
  function plateHTML(sg, ptr, o) {
    o = o || {};
    const t = ptr ? shById(ptr.target) : null, n = N[sg.node];
    const nx = ptr && ptr.next ? N[ptr.next] : null;
    const e = nx ? graph.edge(sg.node, ptr.next) : null;
    const accP = SP.pointer(sg, true), stdP = SP.pointer(sg, false);
    const accLine = accP && stdP && accP.target !== stdP.target ? 'Доступний: ' + esc(shById(accP.target).name) + ' · ' + m(accP.dist) : (accP ? 'Доступний маршрут' : 'Немає доступного маршруту');
    return '<div class="plate ' + (o.damaged ? 'damaged' : '') + '">' + (sg.overlay && !o.damaged ? '<span class="stk">НАКЛАДКА</span>' : '') +
      '<div class="pt"><span>⛨ УКРИТТЯ</span><span>' + esc(sg.code) + (o.dup ? ' · дубль' : '') + '</span></div>' +
      (t ? '<div class="pm"><span class="arr" style="transform:rotate(' + SP.bearing(n, dirPt(sg.node, ptr.next)).toFixed(0) + 'deg)">↑</span><div><b style="font-size:16px">' + esc(t.name) + '</b><br>' + m(ptr.dist) + ' · по ' + esc(e.street) + '</div></div>' : '<div class="pm">Знак закрито накладкою: укриття поруч недоступні</div>') +
      '<div class="pf">' + accLine + '<br>Знака немає — йдіть прямо до наступного перехрестя · код ' + esc(sg.code) + '</div></div>';
  }
  function renderStreet() {
    const el = $('#street'), r = R();
    if (!r.phys) {
      el.innerHTML = '<h3>Вуличні знаки</h3><p class="muted">Як дістатися без смартфона.</p><button class="btn" data-p="start">Почати звідси</button>';
      return;
    }
    const p = r.phys, st = physState(), night = !S.net.power;
    let scene = '', info = '', btn = '';
    if (p.done) {
      scene = '<div class="plate ok-door"><div class="pt"><span>⛨ УКРИТТЯ</span></div><div class="pm" style="font-size:18px;font-weight:800">✓ Ви в укритті</div></div>';
      info = 'Дійшли без телефону: ' + m(p.dist) + ', помилкових поворотів: ' + p.wrong + '.';
      btn = '<button class="btn" data-p="restart">Ще раз з початку</button>';
    } else if (st.type === 'shelter') {
      if (st.open) {
        scene = '<div class="plate ok-door"><div class="pt"><span>⛨ ' + esc(st.sh.name) + '</span></div><div class="pm">Вхід: ' + esc(st.sh.entrance.notes) + '</div></div>';
        btn = '<button class="btn pri" data-p="enter">Увійти</button>';
      } else {
        const t = st.plate ? shById(st.plate.target) : null;
        const ins = st.plate ? SP.instructions(graph, st.plate.path, t, D.landmarks).slice(0, -1).map(s => s.text.replace(/\.$/, '')).join(' → ') : '';
        scene = '<div class="rule" style="background:#fde8e8;border-color:#dc2626;color:#8a1c1c">Двері зачинені' + (st.sh.accessible || !SP.PROFILES[r.profile].access ? '' : ' / вхід недоступний для крісла') + '</div>' +
          (st.plate ? '<div class="plate door"><div class="pt"><span>ЯКЩО ЗАЧИНЕНО →</span><span>' + esc(st.sh.code) + '</span></div><div class="pm"><div><b style="font-size:16px">' + esc(t.name) + '</b><br>' + m(st.plate.dist) + '</div></div><div class="pf">' + esc(ins) + '</div></div>' : '<div class="rule">Таблички «якщо зачинено» немає — це укриття не входить до плану розмітки</div>');
        btn = st.plate ? '<button class="btn pri" data-p="plate">Йти за табличкою</button>' : '<button class="btn" data-p="go">Шукати далі</button>';
      }
    } else if (st.type === 'plate') {
      scene = '<div class="rule">Ідете за маршрутом із таблички на дверях: ' + p.plan.length + ' відрізків до «' + esc(shById(p.goal).name) + '»</div>' + (st.detour ? '<div class="rule" style="background:#fde8e8;border-color:#dc2626;color:#8a1c1c">Перекрито — обхід сусідньою вулицею</div>' : '');
      btn = '<button class="btn pri" data-p="go">Далі ▸</button>';
    } else if (st.type === 'nosign') {
      scene = '<div class="rule">Тут знака немає (поза зоною розмітки). Правило: йдіть прямо до наступного перехрестя і шукайте зелений знак.</div>';
      btn = '<button class="btn pri" data-p="go">Йти прямо ▸</button>';
    } else {
      const sg = st.sg;
      if (sg.cond !== 'ok') scene += plateHTML(sg, st.ptr, { damaged: true });
      if (st.readable) scene += (st.usingDup ? '<div class="muted" style="font-size:12px">На протилежному розі — дублюючий знак:</div>' : '') + plateHTML(sg, st.ptr, { dup: st.usingDup });
      else scene += '<div class="rule">Знак пошкоджено, дубля немає. Правило з інших знаків: <b>йдіть прямо до наступного перехрестя</b>.</div>';
      if (!st.ptr) scene += '<div class="rule">Немає маршруту для вашого профілю. Йдіть прямо до наступного знака.</div>';
      if (st.blockedNext) scene += '<div class="rule" style="background:#fde8e8;border-color:#dc2626;color:#8a1c1c">Прохід перекрито. Потрібна зміна знака в центрі.</div>';
      btn = '<button class="btn pri" data-p="go">' + (st.readable && !st.blockedNext ? 'Йти за знаком ▸' : 'Йти ▸') + '</button>';
    }
    el.innerHTML = '<div class="row" style="justify-content:space-between"><h3 style="margin:0">Без телефону — вигляд з вулиці ' + (night ? '<small>(ніч · знаки світяться)</small>' : '') + '</h3><button class="btn sm" data-p="exit">Закрити</button></div>' +
      '<div class="sv" style="margin-top:10px"><div class="scene ' + (night ? 'night' : '') + '"><div class="where">' + esc(nodeName(p.node)) + '</div>' + scene + '<div class="row">' + btn + '</div></div>' +
      '<div><div class="stat3"><div><b>' + m(p.dist) + '</b><small>пройдено</small></div><div><b>' + p.wrong + '</b><small>помилк. поворотів</small></div><div><b>' + (p.trail.length - 1) + '</b><small>перехресть</small></div></div>' +
      (info ? '<p>' + info + '</p>' : '') + '<b style="font-size:12px">Хронологія</b><ol class="physlog">' + p.log.map(l => '<li>' + esc(l) + '</li>').join('') + '</ol></div></div>';
  }
  $('#street').addEventListener('click', e => {
    const b = e.target.closest('[data-p]'); if (!b) return;
    const r = R(), a = b.dataset.p;
    if (a === 'start' || a === 'restart') startPhys(a === 'restart' ? r.phys.trail[0] : currentNavNode());
    if (a === 'exit') r.phys = null;
    if (r.phys && !r.phys.done) {
      const p = r.phys, st = physState();
      if (a === 'enter') { p.done = true; p.log.push('✓ Увійшли до «' + st.sh.name + '»'); }
      if (a === 'plate') { p.rejected.push(st.sh.id); p.plan = st.plate.path.slice(1); p.goal = st.plate.target; p.log.push('Двері зачинені → табличка веде до «' + shById(p.goal).name + '»'); }
      if (a === 'go') {
        let next = st.next;
        if (st.type === 'shelter') { p.rejected.push(st.sh.id); next = graph.adj[p.node].map(x => x.to).find(o => o !== p.prev); }
        if (st.type === 'plate') {
          if (st.detour) { p.log.push('Перекрито — обхід до «' + shById(p.goal).name + '»'); const d = graph.dijkstra([{ node: shById(p.goal).node }], { blocked: S.blocked, accessible: SP.PROFILES[r.profile].access }); const q = []; let k = st.next; while (k && k !== shById(p.goal).node) { k = d.prev[k]; if (k) q.push(k); } p.plan = q; }
          else p.plan.shift();
        }
        if (st.type === 'sign') {
          if (st.blockedNext) p.log.push('' + st.sg.code + ': знак веде через завали — обхід');
          else if (!st.readable) { if (next !== st.correct) { p.wrong++; p.log.push('✕ ' + st.sg.code + ' пошкоджено — пішли прямо, це помилковий поворот'); } else p.log.push(st.sg.code + ' пошкоджено — пішли прямо (вгадали)'); }
          else p.log.push((st.usingDup ? 'Дубль ' : 'Знак ') + st.sg.code + ' → ' + shById(st.ptr.target).name + ', ' + m(st.ptr.dist));
        }
        if (st.type === 'nosign') p.log.push('Знака немає — прямо');
        if (next) { const ed = graph.edge(p.node, next); p.dist += ed ? ed.len : 0; p.prev = p.node; p.node = next; p.trail.push(next); }
        if (p.trail.length > 80) { p.log.push('Забагато кроків — людина заблукала'); p.done = true; }
      }
    }
    refresh();
  });

  /* ---------- Демо-кроки ---------- */
  function renderDemo() {
    $('#demoSteps').innerHTML = '<b style="margin-right:4px">Демо-сценарії:</b>' +
      '<button class="btn" data-d="1">1 · Звичайна робота</button>' +
      '<button class="btn" data-d="2">2 · Немає інтернету</button>' +
      '<button class="btn" data-d="3">3 · «' + esc(D.closedLabel) + '» недоступне</button>' +
      '<button class="btn" data-d="4">4 · Блекаут: телефон розрядився</button>' +
      '<button class="btn" data-d="5">5 · Без сходів</button>' +
      '<span class="muted" style="font-size:12px">Кожен сценарій будує маршрут від перехрестя ' + esc(N[D.start].name) + '</span>';
  }
  $('#demoSteps').addEventListener('click', e => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    const d = +b.dataset.d, r = R();
    const s2 = shById(D.demoClosed);
    if (!S.net.power) setPower(true);
    setInternet(true); S.net.gps = 'ok';
    r.node = D.start; r.loc = 'gps'; r.profile = 'standard'; r.dead = false; r.battery = 64; r.phys = null; r.pin = null; r.exclude = []; r.navNode = null;
    if (d !== 3 && s2.ops.status === 'closed') { s2.ops = { status: 'open', hoursAgo: 1, by: 'responsible' }; delete s2.truthOpen; }
    if (d === 2) { setInternet(false); S.offlineHours = 3; }
    if (d === 3 && s2.ops.status !== 'closed') { s2.ops = { status: 'closed', hoursAgo: 0, by: 'responsible', reason: 'затоплення' }; addLog('Відповідальна особа', s2.name + ': зачинено (затоплення)'); }
    if (d === 4) {
      setPower(false); // кеш телефона зафіксовано, поки «Паркінг» ще відкритий
      s2.ops = { status: 'closed', hoursAgo: 0, by: 'responsible', reason: 'затоплення' };
      addLog('Відповідальна особа', s2.name + ': зачинено (затоплення) — вже після втрати зв’язку, телефони про це не знають');
    }
    if (d === 5) r.profile = 'wheelchair';
    computeRoute(); r.screen = 'result';
    if (d === 4) { r.screen = 'nav'; r.dead = true; startPhys(r.node); }
    toast(['', 'Онлайн, актуальні дані', 'Офлайн-кеш 3-годинної давнини: статуси старіють', 'Укриття зачинене: навігатор оминає, а знаки ще ведуть туди → перевірте центр управління', 'Немає світла й мережі. Кеш телефона не знає, що «' + D.closedLabel + '» щойно зачинили. Пройдіть за знаками під картою', 'Профіль ♿: лише маршрути без сходів і доступні входи'][d]);
    refresh();
  });

  /* ======================= Центр управління ======================= */
  let ctrMap;
  function ctrSelect(kind, id) { S.ctr.sel = { kind, id }; refresh(); }
  function renderCtr() {
    const sh = S.shelters, A = sh.map(s => SP.assess(s, 0));
    const cnt = k => A.filter(a => a.state === k).length;
    const signs = S.signs.signs, dmg = signs.filter(g => !SP.signReadable(g)).length, dmgAny = signs.filter(g => g.cond !== 'ok').length;
    const diff = SP.overlayDiff(graph, sh, S.signs, S.blocked);
    const cs = SP.coverage(graph, sh, S.blocked, false), ca = SP.coverage(graph, sh, S.blocked, true), tot = Object.keys(N).length;
    $('#kpis').innerHTML =
      '<div class="kpi"><b style="color:#15803d">' + cnt('confirmed') + ' / ' + sh.length + '</b><small>укриттів підтверджено</small></div>' +
      '<div class="kpi"><b style="color:#ea580c">' + (cnt('stale') + cnt('conflict')) + '</b><small>потребують перевірки</small></div>' +
      '<div class="kpi"><b>' + signs.length + '</b><small>знаків · ' + dmgAny + ' пошкоджено (' + dmg + ' без дубля)</small></div>' +
      '<div class="kpi"><b style="color:' + (diff.length ? '#7c3aed' : '#15803d') + '">' + diff.length + '</b><small>знаків потребують накладки</small></div>' +
      '<div class="kpi"><b>' + Math.round(100 * (tot - cs.gaps.length) / tot) + '%</b><small>території ≤ 500 м до підтвердж. укриття</small></div>' +
      '<div class="kpi"><b>' + Math.round(100 * (tot - ca.gaps.length) / tot) + '%</b><small>території ≤ 600 м до ♿-укриття</small></div>';
    const probs = SP.problems({ graph, shelters: sh, signsData: S.signs, blocked: S.blocked });
    $('#probCount').textContent = '(' + probs.length + ')';
    $('#probs').innerHTML = probs.map((p, i) => '<div class="prob ' + p.sev + '"><div class="t" data-sel="' + p.kind + ':' + (p.ref || '') + '">' + esc(p.title) + '</div><details class="prob-more"><summary>Деталі</summary><div class="d">' + esc(p.detail) + '</div></details><div class="row">' +
      p.acts.map(a => '<button class="btn sm" data-act="' + a[0] + '" data-ref="' + (p.ref || '') + '">' + esc(a[1]) + '</button>').join('') + '</div></div>').join('') || '<p class="muted">Проблем немає</p>';
    // layers
    const Ly = S.ctr.layers;
    $('#layers').innerHTML = '<b>Шари:</b>' + [['signs', 'Знаки'], ['gaps', 'Прогалини покриття'], ['access', 'Бар’єри доступності'], ['flow', 'Потоки (де дублювати)']].map(([k, l]) => '<label><input type="checkbox" data-ly="' + k + '" ' + (Ly[k] ? 'checked' : '') + '>' + l + '</label>').join('') + '<span class="muted">Натисніть вулицю, щоб змінити прохід</span>';
    const sel = S.ctr.sel || {};
    drawShelters(ctrMap, sh, 0, { sel: sel.kind === 'shelter' ? sel.id : null });
    drawSigns(ctrMap, { show: Ly.signs, sel: sel.kind === 'sign' ? sel.id : null });
    drawBlocked(ctrMap, S.blocked); drawAccess(ctrMap, Ly.access);
    ctrMap.L.gaps.innerHTML = Ly.gaps ? cs.gaps.map(n => '<circle class="gap" cx="' + N[n].x + '" cy="' + N[n].y + '" r="' + (OSM ? 26 : 58) + '"/>').join('') + ca.gaps.filter(n => !cs.gaps.includes(n)).map(n => '<circle class="gap acc" cx="' + N[n].x + '" cy="' + N[n].y + '" r="' + (OSM ? 22 : 50) + '"/>').join('') : '';
    ctrMap.L.flow.innerHTML = Ly.flow ? signs.map(g => '<circle class="flow" cx="' + N[g.node].x + '" cy="' + N[g.node].y + '" r="' + (OSM ? 4 + g.flow * 1.5 : 6 + g.flow * 4) + '"/>').join('') : '';
    // підсвітити знаки з різницею
    ctrMap.L.marks.innerHTML = Ly.signs ? diff.map(g => '<circle cx="' + N[g.node].x + '" cy="' + N[g.node].y + '" r="22" fill="none" stroke="#7c3aed" stroke-width="2" stroke-dasharray="3 3"/>').join('') : '';
    if (sel.kind === 'edge') { const e = graph.eById[sel.id]; ctrMap.L.route.innerHTML = '<path class="route alt" d="' + pathD([e.a, e.b]) + '"/>'; } else ctrMap.L.route.innerHTML = '';
    $('#ctrLegend').innerHTML = Object.entries(SP.STATES).map(([k, v]) => '<span><i class="dot" style="background:' + v.color + '"></i>' + v.label + '</span>').join('') +
      '<span>Знак: <b style="color:#15803d">цілий</b> / <b style="color:#f59e0b">пошкодж., є дубль</b> / <b style="color:#dc2626">пошкодж.</b> / <b style="color:#7c3aed">накладка</b>; ⦿ — потрібна накладка</span><span style="color:#dc2626">● прогалина ≤500 м</span><span style="color:#9333ea">● прогалина ♿</span>';
    renderDetail(); renderTable(); renderPlan(diff, cs, ca); renderInbox();
    $('#log').innerHTML = S.log.slice().reverse().map(l => '<li><b>' + l.t + '</b> · ' + esc(l.who) + ': ' + esc(l.what) + '</li>').join('');
  }
  function renderDetail() {
    const sel = S.ctr.sel, el = $('#detail');
    if (!sel) { el.innerHTML = '<h3>Деталі</h3><p class="muted">Оберіть укриття, знак або проблему на карті чи в черзі.</p><p class="muted" style="font-size:12.5px"></p>'; return; }
    if (sel.kind === 'shelter') {
      const s = shById(sel.id), a = SP.assess(s, 0);
      const pointing = S.signs.signs.filter(g => { const p = SP.pointer(g, false); return p && p.target === s.id; }).length;
      el.innerHTML = '<h3>' + esc(s.code + ' · ' + s.name) + '</h3>' + trustBadge(a) + ' <small>довіра ' + Math.round(a.conf * 100) + '%</small>' +
        '<ul class="reasons">' + a.reasons.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>' +
        '<div class="sec kv"><b>Адреса</b><span>' + esc(s.address) + '</span><b>Тип</b><span>' + esc(s.type) + '</span><b>Місткість</b><span>' + s.capacity + '</span>' +
        '<b>Вхід</b><span>' + esc(s.entrance.label) + ', ширина ' + s.entrance.widthM + ' м' + (s.accessible ? ' ♿' : '') + '<br>' + esc(s.entrance.notes) + '</span>' +
        '<b>Відповідальні</b><span>' + esc(s.responsible.org + ', ' + s.responsible.role) + '<br>' + esc(s.responsible.phone) + '</span>' +
        '<b>Придатність</b><span>' + (s.fitness.status === 'fit' ? 'придатне, обстеження ' + Math.round(s.fitness.daysAgo) + ' дн тому' : s.fitness.status === 'unfit' ? 'НЕПРИДАТНЕ' : 'не обстежено') + '</span>' +
        '<b>Оперативний</b><span>' + esc(s.ops.status) + (s.ops.hoursAgo != null ? ', ' + SP.fmtAge(s.ops.hoursAgo) + ' тому, ' + esc((SP.SOURCES[s.ops.by] || {}).label || '') : '') + '</span>' +
        '<b>Знаки</b><span>' + (s.signage ? pointing + ' знаків ведуть сюди' : 'не в плані розмітки') + '</span></div>' +
        (s.reports.length ? '<div class="sec"><b>Повідомлення</b><ul class="reasons">' + s.reports.map(r => '<li>' + SP.fmtAge(r.hoursAgo) + ' тому · ' + esc(SP.SOURCES[r.source].label) + ': ' + esc(r.text) + '</li>').join('') + '</ul></div>' : '') +
        '<div class="row sec"><button class="btn pri sm" data-act="confirm_open" data-ref="' + s.id + '">Підтвердити: відкрито</button><button class="btn danger sm" data-act="close" data-ref="' + s.id + '">Зачинити</button><button class="btn sm" data-act="ping" data-ref="' + s.id + '">Запит відповідальному</button>' +
        (s.fitness.status !== 'fit' ? '<button class="btn sm" data-act="inspect" data-ref="' + s.id + '">Обстеження</button>' : '') + '</div>';
    } else if (sel.kind === 'sign') {
      const g = S.signs.signs.find(x => x.id === sel.id), p = SP.pointer(g, false), pa = SP.pointer(g, true);
      el.innerHTML = '<h3>Знак ' + esc(g.code) + '</h3><div class="' + (!S.net.power ? 'night' : '') + '" style="padding:8px;border-radius:10px;' + (!S.net.power ? 'background:#0e1319' : '') + '">' + plateHTML(g, p) + '</div>' +
        '<div class="sec kv"><b>Перехрестя</b><span>' + esc(nodeName(g.node)) + '</span><b>Веде до</b><span>' + (p ? esc(shById(p.target).name) + ', ' + m(p.dist) : '—') + '</span><b>♿ веде до</b><span>' + (pa ? esc(shById(pa.target).name) + ', ' + m(pa.dist) : 'немає доступного маршруту') + '</span>' +
        '<b>Стан</b><span>' + (g.cond === 'ok' ? 'цілий' : 'пошкоджено') + (g.dup ? '; дубль: ' + (g.dupCond === 'ok' ? 'цілий' : 'пошкоджено') : '; без дубля') + '</span><b>Накладка</b><span>' + (g.overlay ? 'так (база вела до ' + esc(shById(g.base.std.target).name) + ')' : 'ні') + '</span>' +
        '<b>Потік</b><span>' + g.flow + ' маршрутів через вузол</span><b>Огляд</b><span>' + g.inspectedDaysAgo + ' дн тому</span></div>' +
        '<div class="row sec">' + (g.cond !== 'ok' || g.dupCond !== 'ok' ? '<button class="btn pri sm" data-act="fix_sign" data-ref="' + g.id + '">Замінено</button>' : '<button class="btn danger sm" data-act="damage_sign" data-ref="' + g.id + '">Позначити пошкодженим</button>') +
        (!g.dup ? '<button class="btn sm" data-act="add_dup" data-ref="' + g.id + '">Додати дубль</button>' : '') + '</div>';
    } else if (sel.kind === 'edge') {
      const e = graph.eById[sel.id];
      el.innerHTML = '<h3>' + esc(e.street) + '</h3><div class="kv"><b>Ділянка</b><span>' + esc(nodeName(e.a)) + ' → ' + esc(nodeName(e.b)) + '</span><b>Довжина</b><span>' + e.len + ' м</span><b>Доступність</b><span>' + (e.accessible ? 'так' : 'ні — ' + esc(e.note)) + '</span><b>Освітлення</b><span>' + (e.lit ? 'так' : 'ні') + '</span><b>Стан</b><span>' + (S.blocked.has(e.id) ? '⛔ перекрито' + (e.note ? ' — ' + esc(e.note) : '') : 'прохідна') + '</span></div>' +
        '<div class="row sec">' + (S.blocked.has(e.id) ? '<button class="btn pri sm" data-act="unblock" data-ref="' + e.id + '">Відкрити ділянку</button>' : '<button class="btn danger sm" data-act="block" data-ref="' + e.id + '">Перекрити (завали, ремонт)</button>') + '</div>';
    } else el.innerHTML = '<h3>Деталі</h3><p class="muted">Оберіть об’єкт.</p>';
  }
  function renderTable() {
    const sel = S.ctr.sel || {};
    $('#shTable').innerHTML = '<tr><th>Код</th><th>Укриття</th><th>Стан</th><th class="num">Статус, вік</th><th>Вхід</th><th class="num">Місць</th><th>Відповідальні</th></tr>' +
      S.shelters.map(s => { const a = SP.assess(s, 0); return '<tr data-sel="shelter:' + s.id + '" class="' + (sel.id === s.id ? 'sel' : '') + '" style="cursor:pointer"><td><b>' + s.code + '</b></td><td>' + esc(s.name) + '</td><td>' + trustBadge(a) + '</td><td class="num">' + (s.ops.hoursAgo != null ? SP.fmtAge(s.ops.hoursAgo) : '—') + '</td><td>' + esc(s.entrance.label) + (s.accessible ? ' ♿' : '') + '</td><td class="num">' + s.capacity + '</td><td>' + esc(s.responsible.org) + '</td></tr>'; }).join('');
  }
  function renderPlan(diff, cs, ca) {
    const signs = S.signs.signs;
    const replace = signs.filter(g => g.cond !== 'ok' || (g.dup && g.dupCond !== 'ok'));
    const dupNeed = signs.filter(g => !g.dup && g.flow >= 3);
    const items = [];
    if (diff.length) items.push('<li><b>Накладки-перенаправлення: ' + diff.length + '</b> — ' + diff.map(g => g.code).join(', ') + ' <button class="btn sm" data-act="retarget_all">Створити</button></li>');
    if (replace.length) items.push('<li><b>Замінити знаки: ' + replace.length + '</b> — ' + replace.map(g => g.code + (SP.signReadable(g) ? ' (є дубль)' : '')).join(', ') + '</li>');
    if (dupNeed.length) items.push('<li><b>Додати дублюючі знаки (потік ≥3 маршрутів):</b> ' + dupNeed.map(g => '<a href="#" data-sel="sign:' + g.id + '">' + g.code + '</a>').join(', ') + '</li>');
    if (cs.gaps.length) items.push('<li><b>Прогалини покриття:</b> ' + cs.gaps.length + ' перехресть далі 500 м від підтвердженого укриття — ' + cs.gaps.slice(0, 6).map(nodeName).join('; ') + (cs.gaps.length > 6 ? '…' : '') + '. Варіанти: підтвердити статус найближчого укриття, відкрити ділянку, обстежити нове приміщення.</li>');
    if (ca.gaps.length) items.push('<li><b>Прогалини ♿:</b> ' + ca.gaps.length + ' перехресть без доступного укриття ≤600 м — ' + ca.gaps.slice(0, 6).map(nodeName).join('; ') + '. Варіант: пандус для найближчого укриття або пониження бордюрів.</li>');
    const old = signs.filter(g => g.inspectedDaysAgo > 30);
    if (old.length) items.push('<li><b>Плановий огляд:</b> ' + old.length + ' знаків не оглядались понад 30 днів.</li>');
    $('#plan').innerHTML = '<ol style="padding-left:18px;font-size:13px">' + items.join('') + '</ol><p class="muted" style="font-size:12px">Пріоритет: спершу накладки (знаки активно ведуть людей не туди), потім пошкоджені знаки без дубля, потім дублі на вузлах з найбільшим потоком.</p>';
  }
  function renderInbox() {
    const open = S.inbox.filter(r => !r.done);
    $('#inbox').innerHTML = open.length ? '<table class="t"><tr><th>Коли</th><th>Повідомлення</th><th></th></tr>' + open.map(r => '<tr><td>' + SP.fmtAge(r.hoursAgo) + ' тому</td><td>' + esc(r.text) + '</td><td><button class="btn sm" data-sel="' + r.kind + ':' + r.ref + '">Показати</button> <button class="btn sm" data-act="ack" data-ref="' + r.id + '">Опрацьовано</button></td></tr>').join('') + '</table>' : '<p class="muted">Нових повідомлень немає.</p>';
  }
  function act(a, ref) {
    const s = shById(ref);
    if (a === 'confirm_open') { s.ops = { status: 'open', hoursAgo: 0, by: 'inspector' }; s.reports = []; s.truthOpen = true; addLog('Інспектор', s.name + ': підтверджено відкрито (конфлікти закрито)'); toast('Статус підтверджено — навігатор вже веде сюди'); }
    if (a === 'close') { const why = prompt('Причина закриття', 'пошкодження / недоступно'); if (why == null) return; s.ops = { status: 'closed', hoursAgo: 0, by: 'operator', reason: why }; addLog('Оператор', s.name + ': зачинено (' + why + ')'); toast('Навігатор більше не веде сюди. Перевірте знаки, що ведуть до укриття.'); }
    if (a === 'ping') {
      addLog('Центр', 'Запит на підтвердження → ' + s.responsible.org + ' (' + s.responsible.role + ')'); toast('Запит надіслано відповідальній особі…');
      setTimeout(() => {
        if (s.truthOpen === false) { s.ops = { status: 'closed', hoursAgo: 0, by: 'responsible', reason: 'ключі відсутні, відповідальний не на місці' }; addLog('Відповідальна особа', s.name + ': підтверджено ЗАЧИНЕНО'); }
        else { s.ops = { status: 'open', hoursAgo: 0, by: 'responsible' }; s.reports = []; addLog('Відповідальна особа', s.name + ': підтверджено відкрито'); }
        toast('Відповідь від «' + s.responsible.org + '» отримано'); refresh();
      }, 1800);
    }
    if (a === 'inspect') {
      const fit = confirm('Результат обстеження «' + s.name + '»: приміщення придатне як укриття?\nOK — придатне, Скасувати — непридатне');
      s.fitness = { status: fit ? 'fit' : 'unfit', daysAgo: 0, by: 'inspector' };
      if (fit) { s.ops = { status: 'open', hoursAgo: 0, by: 'inspector' }; s.responsible = { org: 'Гуртожиток (призначено)', role: 'Комендант', phone: '+380 00 000 07 07' }; }
      addLog('Інспектор', s.name + ': обстеження — ' + (fit ? 'придатне' : 'непридатне'));
    }
    if (a === 'retarget' || a === 'retarget_all') { const n = SP.retarget(graph, S.shelters, S.signs, S.blocked); addLog('Центр', 'Створено ' + n + ' завдань на накладки (знаки перенаправлено)'); toast(n + ' знаків отримали накладки — фізична розмітка узгоджена з даними'); }
    if (a === 'fix_sign') { const g = S.signs.signs.find(x => x.id === ref); g.cond = 'ok'; g.dupCond = 'ok'; g.inspectedDaysAgo = 0; S.inbox.filter(r => r.ref === ref).forEach(r => r.done = true); addLog('Благоустрій', 'Знак ' + g.code + ' замінено'); }
    if (a === 'damage_sign') { const g = S.signs.signs.find(x => x.id === ref); g.cond = 'damaged'; addLog('Оператор', 'Знак ' + g.code + ' позначено пошкодженим'); }
    if (a === 'add_dup') { const g = S.signs.signs.find(x => x.id === ref); g.dup = true; g.dupCond = 'ok'; addLog('Благоустрій', 'Знак ' + g.code + ': встановлено дубль'); }
    if (a === 'unblock') { S.blocked.delete(ref); addLog('Оператор', 'Ділянку відкрито: ' + graph.eById[ref].street); }
    if (a === 'block') { const why = prompt('Причина', 'завали після удару'); if (why == null) return; graph.eById[ref].note = why; S.blocked.add(ref); addLog('Оператор', 'Ділянку перекрито: ' + graph.eById[ref].street + ' (' + why + ')'); }
    if (a === 'ack') { const r = S.inbox.find(x => x.id === ref); if (r) r.done = true; }
    refresh();
  }
  $('#v-ctr').addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (b) { e.preventDefault(); return act(b.dataset.act, b.dataset.ref); }
    const s = e.target.closest('[data-sel]');
    if (s) { e.preventDefault(); const [k, id] = s.dataset.sel.split(':'); if (k === 'signs' || k === 'gaps' || !id) { S.ctr.layers.signs = true; S.ctr.layers.gaps = true; refresh(); return; } ctrSelect(k === 'report' ? 'shelter' : k, id); }
  });
  $('#layers').addEventListener('change', e => { const k = e.target.dataset.ly; if (k) { S.ctr.layers[k] = e.target.checked; refresh(); } });

  /* ======================= Симуляція ======================= */
  let simMap, sim = null, simRAF = null, simSel = 'normal', RESULTS = null;
  const simCtx = () => ({ graph, shelters: D.shelters, blocked: new Set(D.edges.filter(e => e.blocked).map(e => e.id)) });
  function renderSimList() {
    $('#scList').innerHTML = SP.SCENARIOS.map(s => '<label class="' + (s.id === simSel ? 'on' : '') + '"><input type="radio" name="sc" value="' + s.id + '" ' + (s.id === simSel ? 'checked' : '') + '> <b>' + esc(s.name) + '</b><small>' + esc(s.desc) + '</small></label>').join('');
    const A = SP.SIM_ASSUMPTIONS;
    $('#assume').innerHTML = '<table class="t">' + [
      ['Частка з навігатором', Math.round(A.appShare * 100) + '% (решта — розмітка)'], ['Профілі населення', Object.values(SP.PROFILES).map(p => p.label + ' ' + Math.round(p.share * 100) + '%').join(', ')],
      ['Швидкість', Object.values(SP.PROFILES).map(p => p.speed).join(' / ') + ' м/с; у темряві ×' + A.darkSpeed],
      ['Отримати маршрут у навігаторі', A.locateOnline.join('–') + ' с (+' + A.locateOfflineExtra + ' с офлайн, +' + A.gpsCodeEntry.join('–') + ' с ввести код знака)'],
      ['Прочитати перший знак', A.signRead + ' с; невдало: ' + A.readFail * 100 + '% (зір: ' + A.readFailLowVision * 100 + '%, темрява +' + A.readFailDark * 100 + '%)'],
      ['Помилковий поворот', 'навігатор ' + A.wrongAppGps * 100 + '% (без GPS ' + A.wrongAppNoGps * 100 + '%), табличка ' + A.wrongPlate * 100 + '%'],
      ['Правило «знака немає — прямо»', 'дотримуються ' + A.damagedStraightRule * 100 + '%'],
      ['Без системи', 'знають «своє» укриття ' + A.knowShelterNoSystem * 100 + '%, інші шукають навмання'],
      ['Ліміт', A.Tmax / 60 + ' хв']
    ].map(r => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>').join('') + '</table>';
  }
  $('#scList').addEventListener('change', e => { simSel = e.target.value; renderSimList(); });
  const COLORS = { app: '#2563eb', signs: '#16a34a', none: '#78716c', died: '#a855f7' };
  function drawAgents() {
    const sc = sim.sc;
    $('#simMap').classList.toggle('night', !sc.power);
    drawShelters(simMap, sim.view.shelters.map(s => sc.closed.includes(s.id) && sc.internet ? Object.assign({}, s, { ops: { status: 'closed', hoursAgo: 0.3, by: 'responsible' } }) : s), sc.internet ? 0 : sc.snapshotAge, { labels: true });
    S_signsSim();
    let s = '';
    sim.agents.forEach(a => {
      const col = a.done ? (a.ok ? '#9ca3af' : '#dc2626') : a.died ? COLORS.died : COLORS[a.mode];
      s += '<circle class="agent" cx="' + a.x.toFixed(1) + '" cy="' + a.y.toFixed(1) + '" r="' + (a.done ? 3 : 5) + '" fill="' + col + '"/>';
    });
    simMap.L.agents.innerHTML = s;
    const A = sim.agents, ok = A.filter(a => a.ok).length, fail = A.filter(a => a.done && !a.ok).length;
    $('#simCounters').innerHTML = '<div><b>' + Math.floor(sim.t / 60) + ':' + String(Math.floor(sim.t % 60)).padStart(2, '0') + '</b><small>час симуляції</small></div><div><b style="color:#15803d">' + ok + '</b><small>в укритті</small></div><div><b>' + (A.length - ok - fail) + '</b><small>в дорозі</small></div><div><b style="color:#dc2626">' + fail + '</b><small>не дійшли / неперевірене</small></div><div><b>' + A.reduce((s, a) => s + a.closedHits, 0) + '</b><small>зачинених дверей</small></div>';
  }
  function S_signsSim() {
    let s = '';
    sim.signs.signs.forEach(g => { const p = SP.pointer(g, false); if (!p || !p.next) return; const n = N[g.node], q = dirPt(g.node, p.next), ang = Math.atan2(q.y - n.y, q.x - n.x); const cls = g.cond !== 'ok' ? (SP.signReadable(g) ? 'half' : 'dmg') : (g.overlay ? 'ovl' : 'ok'); s += '<g class="sg ' + cls + '" transform="translate(' + (n.x + Math.cos(ang) * (OSM ? 11 : 17)).toFixed(1) + ',' + (n.y + Math.sin(ang) * (OSM ? 11 : 17)).toFixed(1) + ') rotate(' + (ang * 180 / Math.PI).toFixed(0) + ')"><path d="M-6,-5 L7,0 L-6,5 Z"/></g>'; });
    simMap.L.signs.innerHTML = s;
    drawBlocked(simMap, sim.blocked);
  }
  $('#simRun').addEventListener('click', () => {
    cancelAnimationFrame(simRAF);
    const sc = SP.SCENARIOS.find(s => s.id === simSel);
    sim = new SP.Sim(simCtx(), sc, { n: +$('#simN').value, seed: 20261212 });
    let last = performance.now(), simT = 0;
    const loop = now => {
      const sp = +$('#simSpeed').value; simT += Math.min(0.1, (now - last) / 1000) * sp; last = now;
      let go = true; while (sim.t < simT && go) go = sim.step(1);
      drawAgents();
      if (go) simRAF = requestAnimationFrame(loop);
      else { const mt = sim.metrics(); toast(sc.name + ': дійшли ' + mt.reached.toFixed(0) + '%, за ≤10 хв ' + mt.under10.toFixed(0) + '%'); }
    };
    simRAF = requestAnimationFrame(loop);
  });
  $('#simAll').addEventListener('click', () => computeResults(true));
  let computing = false;
  function computeResults(manual) {
    if (computing) return; computing = true;
    const btn = $('#simAll'), list = SP.SCENARIOS.concat(SP.ABLATIONS);
    SP.runAllAsync(simCtx(), list, { runs: OSM ? 2 : 3, n: 300 }, (i, n, partial) => {
      btn.textContent = 'Рахую… ' + i + '/' + n;
      RESULTS = Object.assign({}, RESULTS || {}, partial);
    }).then(res => {
      RESULTS = res; computing = false; btn.textContent = 'Порахувати всі сценарії';
      renderResults(); fillDoc();
      if (manual) toast('Пораховано ' + SP.SCENARIOS.length + ' сценаріїв і ' + SP.ABLATIONS.length + ' абляцій');
    });
  }
  const f1 = (v, d) => v == null ? '—' : v.toFixed(d == null ? 0 : d);
  function renderResults() {
    if (!RESULTS) return;
    const base = RESULTS.normal;
    const cols = [['under10', '≤10 хв, %', 0, 1], ['reached', 'Дійшли за 30 хв, %', 0, 1], ['tRoute', 'Час до маршруту, с (мед.)', 0, -1], ['tArrive', 'Час до укриття, хв (мед.)', 1, -1], ['wrong', 'Помилк. повороти / особу', 2, -1], ['closedHits', 'Біля зачинених дверей, %', 0, -1], ['misdirected', 'Скеровано до неперевір., %', 1, -1], ['unsafe', 'Опинились у неперевір., %', 1, -1], ['vuln', 'Вразливі групи дійшли, %', 0, 1], ['app', 'Навігатор, %', 0, 1], ['signs', 'Розмітка, %', 0, 1]];
    $('#resTable').innerHTML = '<tr><th>Сценарій</th>' + cols.map(c => '<th class="num">' + c[1] + '</th>').join('') + '<th class="num">Стійкість*</th></tr>' +
      SP.SCENARIOS.map(sc => { const r = RESULTS[sc.id]; return '<tr><td><b>' + esc(sc.name) + '</b></td>' + cols.map(c => '<td class="num">' + (sc.noSystem && ['misdirected', 'app', 'signs'].includes(c[0]) ? '—' : f1(r[c[0]], c[2])) + '</td>').join('') + '<td class="num">' + (sc.noSystem ? '—' : (r.under10 / base.under10).toFixed(2)) + '</td></tr>'; }).join('') +
      '<tr><td colspan="13" class="muted">* Стійкість = частка за ≤10 хв у сценарії ÷ у звичайному режимі. «Розмітка/Навігатор» — частка тих, хто почав цим каналом і дійшов.</td></tr>';
    const mx = 100;
    $('#resBars').innerHTML = SP.SCENARIOS.map(sc => { const v = RESULTS[sc.id].under10; const c = sc.noSystem ? '#a8a29e' : v >= 85 ? '#16a34a' : v >= 70 ? '#ca8a04' : '#dc2626'; return '<div class="bar"><span>' + esc(sc.name) + '</span><div class="tr"><i style="width:' + (v / mx * 100) + '%;background:' + c + '"></i></div><b>' + v.toFixed(0) + '%</b></div>'; }).join('');
    $('#ablTable').innerHTML = '<tr><th>Варіант</th><th class="num">≤10 хв, %</th><th class="num">Дійшли, %</th><th class="num">Вразливі дійшли, %</th><th class="num">Біля зачинених, %</th><th class="num">Скеровано до неперевір., %</th></tr>' +
      SP.ABLATIONS.map(a => { const r = RESULTS[a.id]; return '<tr><td>' + esc(a.name) + ' <small class="muted">(' + esc(SP.SCENARIOS.find(s => s.id === a.base).name) + ')</small></td><td class="num">' + f1(r.under10) + '</td><td class="num">' + f1(r.reached, 1) + '</td><td class="num">' + f1(r.vuln, 1) + '</td><td class="num">' + f1(r.closedHits, 1) + '</td><td class="num">' + f1(r.misdirected, 1) + '</td></tr>'; }).join('');
  }
  function fillDoc() {
    if (!RESULTS) return;
    document.querySelectorAll('[data-m]').forEach(el => {
      const [k, f] = el.dataset.m.split('.'), v = RESULTS[k] && RESULTS[k][f];
      el.textContent = v == null ? '—' : el.dataset.f === 'pct' ? v.toFixed(v < 10 && v > 0 ? 1 : 0) + '%' : el.dataset.f === 's' ? v.toFixed(0) + ' с' : v.toFixed(1);
    });
    const sc = $('#signCount'); if (sc) sc.textContent = S.signs.signs.length + ' знаків';
  }

  /* ======================= Вкладки та оновлення ======================= */
  let tab = 'res';
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    if (b.dataset.tab === 'ctr' && window.matchMedia('(max-width: 1000px)').matches) return;
    tab = b.dataset.tab;
    document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + tab));
    if (tab === 'sim' && !sim) { sim = new SP.Sim(simCtx(), SP.SCENARIOS.find(s => s.id === simSel), { n: 300 }); drawAgents(); }
    refresh();
  });
  function refresh() { if (app.onRefresh) app.onRefresh();
    renderWorld();
    const r = R();
    if (r.route && r.screen !== 'home') {
      // перерахувати маршрут, якщо змінились дані (крім активної навігації)
      if (r.screen === 'result') { const keep = r.showHidden; computeRoute(); r.showHidden = keep; }
    }
    renderPhone(); renderMapInfo(); renderResMap(); renderStreet();
    if (tab === 'ctr') renderCtr();
  }

  function moveTo(n, loc) {
    const r = R(); r.node = n; r.loc = loc; r.codeMsg = ''; r.navNode = null;
    if (r.screen !== 'home') { r.exclude = []; computeRoute(); r.screen = 'result'; }
    refresh();
  }

  /* ---------- Геопозиция: обновляется по GPS и без интернета ---------- */
  const GEO_KEY = 'sp_last_geo';
  // границы карты — те же, что в tools/osm_to_data.py
  const BOX = { lon0: 28.4166, lat0: 49.2196, lon1: 28.4356, lat1: 49.2306 };
  let lastGeo = null, rawGeo = null, outsideShown = false;
  function useGeo() {
    const r = R();
    if (!lastGeo || r.pin || r.phys || r.loc === 'sign' || r.screen === 'nav') return;
    r.geoAcc = lastGeo.acc;
    if (r.node !== lastGeo.node) moveTo(lastGeo.node, 'gps'); else refresh();
  }
  function syncGeo() {
    if (!rawGeo) return;
    const { latitude: lat, longitude: lon, accuracy } = rawGeo;
    if (lat < BOX.lat0 || lat > BOX.lat1 || lon < BOX.lon0 || lon > BOX.lon1) {
      if (!outsideShown) { outsideShown = true; toast('Ви за межами карти — позицію не оновлено'); }
      return;
    }
    const x = (lon - BOX.lon0) / (BOX.lon1 - BOX.lon0) * D.W, y = (BOX.lat1 - lat) / (BOX.lat1 - BOX.lat0) * D.H;
    let best = null, bd = Infinity;
    Object.values(N).forEach(n => { const d = Math.hypot(n.x - x, n.y - y); if (d < bd) { bd = d; best = n.id; } });
    lastGeo = { node: best, loc: 'gps', acc: Math.round(accuracy) };
    try { localStorage.setItem(GEO_KEY, JSON.stringify(lastGeo)); } catch (_) {}
    useGeo();
  }
  function startGeo() {
    if (window.SP_MAP !== 'vin') return;
    try { const saved = JSON.parse(localStorage.getItem(GEO_KEY)); if (saved && N[saved.node]) { lastGeo = saved; useGeo(); } } catch (_) {}
    if (!navigator.geolocation) return;
    navigator.geolocation.watchPosition(
      pos => { rawGeo = pos.coords; syncGeo(); },
      err => { if (err.code === 1) toast('Доступ до геолокації заборонено'); },
      { enableHighAccuracy: true, maximumAge: 10000 });
  }

  function setPin(n, x, y) {
    const r = R(); if (r.phys) return;
    const prev = r.pin || { node: r.node, loc: r.loc };
    r.pin = { node: prev.node, loc: prev.loc, x, y }; moveTo(n, 'pin');
  }
  function unpin() {
    const r = R(); if (!r.pin) return;
    const prev = lastGeo || r.pin; r.pin = null; moveTo(prev.node, prev.loc);
  }
  let app = {};

  reset();
  resMap = buildMap($('#resMap'), {
    pin: (n, x, y) => { if (!R().phys && app.onHold) app.onHold(n, x, y); },
    sign: id => { const g = S.signs.signs.find(item => item.id === id), ptr = g && SP.pointer(g, SP.PROFILES[R().profile].access); if (g && ptr) toast('Знак ' + g.code + ' → ' + shById(ptr.target).name); },
    shelter: id => { if (app.onShelter) app.onShelter(id); }
  });
  ctrMap = buildMap($('#ctrMap'), {
    shelter: id => ctrSelect('shelter', id), sign: id => ctrSelect('sign', id), edge: id => ctrSelect('edge', id)
  });
  simMap = buildMap($('#simMap'), {});
  renderDemo(); renderSimList();
  refresh();
  startGeo();
  if (window.SP_MAP === 'vin') app = window.SP_APP = { SP, D, N, graph, BOX, map: resMap, R, S: () => S, shById, moveTo, setPin, unpin, refresh, toast };
  if (window.SP_FULL) { document.querySelectorAll('#tabs .extra').forEach(b => { b.hidden = false; }); setTimeout(() => computeResults(false), 300); }
  window.SP_onVoices = () => renderPhone();
})();
