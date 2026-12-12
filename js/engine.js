/* SafePoint — рушій: модель довіри до даних, граф, маршрути, фізична розмітка, проблеми. */
(function (G) {
  const SP = G.SP = G.SP || {};

  /* ---------- Політика перевірки даних ---------- */
  SP.POLICY = {
    opsTTL: 12,          // год: операційний статус «відкрито» вважається підтвердженим
    opsMaxStale: 48,     // год: після цього укриття лише резервне
    fitnessTTLDays: 365, // дні: термін дії обстеження придатності
    conflictW: 0.55,     // сумарна вага скарг «зачинено», що переводить у «суперечливі»
    signRadius: 800,     // м: радіус розмітки навколо укриття
    dupFlow: 4,          // перехрестя, через які йдуть ≥ N маршрутів, отримують дублюючий знак
    gapStd: 500, gapAcc: 600 // м: поріг «зони без покриття»
  };
  SP.SOURCES = {
    inspector: { label: 'Інспектор ЦЗ громади', w: 1 },
    responsible: { label: 'Відповідальна особа укриття', w: 0.9 },
    operator: { label: 'Оператор центру управління', w: 0.7 },
    resident: { label: 'Мешканець (застосунок)', w: 0.35 }
  };
  SP.STATES = {
    confirmed: { label: 'Підтверджено', color: '#15803d' },
    stale: { label: 'Потребує підтвердження', color: '#ca8a04' },
    conflict: { label: 'Суперечливі дані', color: '#ea580c' },
    closed: { label: 'Зачинено', color: '#dc2626' },
    unverified: { label: 'Не перевірено', color: '#6b7280' }
  };
  SP.PROFILES = {
    standard: { label: 'Без обмежень', speed: 1.3, access: false, share: 0.68 },
    elderly: { label: 'Літня людина', speed: 0.9, access: false, share: 0.14 },
    wheelchair: { label: 'Крісло колісне', speed: 0.8, access: true, share: 0.05 },
    stroller: { label: 'З дитячим візком', speed: 1.0, access: true, share: 0.06 },
    lowvision: { label: 'Порушення зору', speed: 0.8, access: false, voice: true, share: 0.07 }
  };

  SP.fmtAge = function (h) {
    if (h == null) return '—';
    if (h < 1) return Math.max(1, Math.round(h * 60)) + ' хв';
    if (h < 48) return Math.round(h) + ' год';
    return Math.round(h / 24) + ' дн';
  };

  /* Оцінка довіри до запису про укриття.
   * extra — скільки годин минуло з моменту знімка даних (офлайн-кеш). */
  SP.assess = function (sh, extra) {
    extra = extra || 0;
    const P = SP.POLICY, reasons = [];
    if (sh.fitness.status !== 'fit')
      return { state: 'unverified', route: 'never', conf: 0, reasons: ['Придатність приміщення не підтверджена обстеженням — система не веде сюди людей'] };
    const fitDays = sh.fitness.daysAgo + extra / 24;
    if (fitDays > P.fitnessTTLDays)
      return { state: 'unverified', route: 'never', conf: 0, reasons: ['Обстеження придатності прострочене (' + Math.round(fitDays) + ' дн)'] };
    if (sh.ops.status === 'closed')
      return { state: 'closed', route: 'never', conf: 1, reasons: ['Зачинено' + (sh.ops.reason ? ' (' + sh.ops.reason + ')' : '') + ' — ' + SP.fmtAge(sh.ops.hoursAgo + extra) + ' тому (' + SP.SOURCES[sh.ops.by].label + ')'] };
    if (sh.ops.status !== 'open')
      return { state: 'unverified', route: 'never', conf: 0, reasons: ['Операційний статус невідомий'] };
    const age = sh.ops.hoursAgo + extra;
    const contra = (sh.reports || []).filter(r => r.claim === 'closed' && r.hoursAgo < sh.ops.hoursAgo);
    let keep = 1; contra.forEach(r => { keep *= 1 - SP.SOURCES[r.source].w; });
    const w = 1 - keep;
    reasons.push('Відкрито — підтверджено ' + SP.fmtAge(age) + ' тому (' + SP.SOURCES[sh.ops.by].label + ')');
    if (extra > 0) reasons.push('Дані з офлайн-кешу (' + SP.fmtAge(extra) + ' без оновлень)');
    const conf = Math.max(0, Math.min(1, Math.exp(-age / 36) * (1 - w)));
    if (w >= P.conflictW) {
      reasons.push('Після цього надійшло повідомлень «зачинено»: ' + contra.length);
      return { state: 'conflict', route: 'backup', conf, reasons };
    }
    if (contra.length) reasons.push('Є неперевірене повідомлення «зачинено»');
    if (age <= P.opsTTL) return { state: 'confirmed', route: 'primary', conf, reasons };
    if (age <= P.opsMaxStale) {
      reasons.push('Статус старший за ' + P.opsTTL + ' год — може бути неактуальним');
      return { state: 'stale', route: 'primary', conf, reasons };
    }
    reasons.push('Статус не підтверджувався понад ' + P.opsMaxStale + ' год — лише як резерв');
    return { state: 'stale', route: 'backup', conf, reasons };
  };

  /* ---------- Граф ---------- */
  SP.Graph = class {
    constructor(nodes, edges) {
      this.nodes = nodes; this.edges = edges; this.adj = {}; this.eById = {};
      Object.keys(nodes).forEach(n => { this.adj[n] = []; });
      edges.forEach(e => { this.adj[e.a].push({ to: e.b, e }); this.adj[e.b].push({ to: e.a, e }); this.eById[e.id] = e; });
    }
    edge(a, b) { const x = this.adj[a].find(x => x.to === b); return x ? x.e : null; }
    usable(e, o) {
      if (o.accessible && !e.accessible) return false;
      if (o.blocked && o.blocked.has(e.id)) return false;
      return true;
    }
    dijkstra(sources, o) {
      o = o || {};
      const dist = {}, prev = {}, src = {};
      for (const n in this.nodes) dist[n] = Infinity;
      // бінарна купа
      const hk = [], hn = [];
      const push = (k, n) => { hk.push(k); hn.push(n); let i = hk.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= hk[i]) break; [hk[p], hk[i]] = [hk[i], hk[p]]; [hn[p], hn[i]] = [hn[i], hn[p]]; i = p; } };
      const pop = () => { const k = hk[0], n = hn[0], lk = hk.pop(), ln = hn.pop(); if (hk.length) { hk[0] = lk; hn[0] = ln; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hk.length && hk[l] < hk[m]) m = l; if (r < hk.length && hk[r] < hk[m]) m = r; if (m === i) break; [hk[m], hk[i]] = [hk[i], hk[m]]; [hn[m], hn[i]] = [hn[i], hn[m]]; i = m; } } return [k, n]; };
      sources.forEach(s => { dist[s.node] = s.d || 0; src[s.node] = s.src; push(dist[s.node], s.node); });
      while (hk.length) {
        const [d, u] = pop();
        if (d > dist[u]) continue;
        for (const { to, e } of this.adj[u]) {
          if (!this.usable(e, o)) continue;
          const nd = d + e.len;
          if (nd < dist[to]) { dist[to] = nd; prev[to] = u; src[to] = src[u]; push(nd, to); }
        }
      }
      return { dist, prev, src };
    }
    path(prev, start, end) {
      const p = [end];
      while (p[0] !== start) { const q = prev[p[0]]; if (q == null) return null; p.unshift(q); }
      return p;
    }
  };

  /* ---------- Маршрутизація з урахуванням довіри ---------- */
  // view: {shelters, blocked:Set, extraAge, exclude:Set, naive}
  SP.route = function (graph, view, start, profKey) {
    const prof = SP.PROFILES[profKey] || SP.PROFILES.standard, acc = prof.access;
    const d = graph.dijkstra([{ node: start }], { accessible: acc, blocked: view.blocked });
    const ex = view.exclude || new Set();
    const all = view.shelters.map(s => {
      const a = view.naive ? { state: 'confirmed', route: 'primary', conf: 1, reasons: ['Наївний режим: статус ігнорується'] } : SP.assess(s, view.extraAge || 0);
      return { s, a, fits: !acc || s.accessible, d: d.dist[s.node] };
    });
    const ok = all.filter(x => isFinite(x.d) && x.fits && !ex.has(x.s.id) && x.a.route !== 'never');
    const F = { confirmed: 1, stale: 1.6, conflict: 3 };
    const score = x => x.d * (F[x.a.state] || 2) * (x.a.route === 'backup' ? 1.5 : 1);
    const prim = ok.filter(x => x.a.route === 'primary').sort((a, b) => score(a) - score(b));
    const back = ok.filter(x => x.a.route === 'backup').sort((a, b) => score(a) - score(b));
    const list = prim.concat(back);
    const mk = x => x && Object.assign({}, x, { path: graph.path(d.prev, start, x.s.node) });
    const hidden = all.filter(x => !ok.includes(x)).sort((a, b) => a.d - b.d);
    return {
      go: mk(list[0]), alt: mk(list[1]), fallbackOnly: !!list[0] && list[0].a.route !== 'primary',
      hidden, candidates: list, dist: d.dist
    };
  };

  /* ---------- Покрокові інструкції ---------- */
  const card = (dx, dy) => {
    const a = Math.atan2(-dy, dx) * 180 / Math.PI;
    if (a > -45 && a <= 45) return 'на схід';
    if (a > 45 && a <= 135) return 'на північ';
    if (a > -135 && a <= -45) return 'на південь';
    return 'на захід';
  };
  SP.turnOf = function (dx1, dy1, dx2, dy2) {
    const cross = dx1 * dy2 - dy1 * dx2, dot = dx1 * dx2 + dy1 * dy2;
    const ang = Math.atan2(cross, dot) * 180 / Math.PI;
    if (Math.abs(ang) < 35) return 'straight';
    return ang > 0 ? 'right' : 'left';
  };
  SP.bearing = function (A, B) { return Math.atan2(B.x - A.x, -(B.y - A.y)) * 180 / Math.PI; };

  /* ---------- Мовлення: числа й назви словами (для голосових підказок) ---------- */
  const ONES_M = ['', 'один', 'два', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];
  const ONES_F = ['', 'одна', 'дві', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];
  const TEENS = ['десять', 'одинадцять', 'дванадцять', 'тринадцять', 'чотирнадцять', "п'ятнадцять", 'шістнадцять', 'сімнадцять', 'вісімнадцять', "дев'ятнадцять"];
  const TENS = ['', '', 'двадцять', 'тридцять', 'сорок', "п'ятдесят", 'шістдесят', 'сімдесят', 'вісімдесят', "дев'яносто"];
  const HUND = ['', 'сто', 'двісті', 'триста', 'чотириста', "п'ятсот", 'шістсот', 'сімсот', 'вісімсот', "дев'ятсот"];
  SP.numWords = function (n, fem) {
    n = Math.round(n); if (n === 0) return 'нуль';
    const w = [], th = Math.floor(n / 1000), r = n % 1000;
    if (th) { w.push(th === 1 ? 'одна тисяча' : SP.numWords(th, true) + ' ' + (th % 10 >= 2 && th % 10 <= 4 && (th % 100 < 10 || th % 100 > 20) ? 'тисячі' : 'тисяч')); }
    const h = Math.floor(r / 100), t = r % 100;
    if (h) w.push(HUND[h]);
    if (t >= 10 && t < 20) w.push(TEENS[t - 10]);
    else { if (TENS[Math.floor(t / 10)]) w.push(TENS[Math.floor(t / 10)]); if (t % 10) w.push((fem ? ONES_F : ONES_M)[t % 10]); }
    return w.join(' ');
  };
  const plural = (n, one, few, many) => { const t = n % 100, d = n % 10; if (t >= 11 && t <= 14) return many; if (d === 1) return one; if (d >= 2 && d <= 4) return few; return many; };
  SP.sayDist = function (m) { m = Math.max(10, Math.round(m / 10) * 10); return SP.numWords(m) + ' ' + plural(m, 'метр', 'метри', 'метрів'); };
  SP.sayMin = function (x) { x = Math.max(1, Math.round(x)); return SP.numWords(x, true) + ' ' + plural(x, 'хвилина', 'хвилини', 'хвилин'); };
  // нормалізація тексту для синтезатора мовлення
  SP.spoken = function (t) {
    return String(t)
      .replace(/600-річчя/g, 'Шестисотріччя')
      .replace(/(\d+)\s*м(?![а-яіїєґʼ'])/gi, (_, n) => SP.sayDist(+n))
      .replace(/(\d+)\s*хв(?![а-яіїєґ])/gi, (_, n) => SP.sayMin(+n))
      .replace(/Укриття ДНЗ/g, 'Укриття дитячого садка').replace(/Укриття ДонНУ/g, 'Укриття Донецького національного університету')
      .replace(/Укриття ТРЦ/g, 'Укриття торгового центру').replace(/Паркінг ТРЦ/g, 'Паркінг торгового центру').replace(/Паркінг ТЦ/g, 'Паркінг торгового центру')
      .replace(/(^|\s)на вул\.\s*/g, '$1на вулицю ').replace(/(^|\s)по вул\.\s*/g, '$1по вулиці ')
      .replace(/(^|\s)на просп\.\s*/g, '$1на проспект ').replace(/(^|\s)по просп\.\s*/g, '$1по проспекту ')
      .replace(/(^|\s)на пров\.\s*/g, '$1на провулок ').replace(/(^|\s)по пров\.\s*/g, '$1по провулку ')
      .replace(/вул\.\s*/g, 'вулиця ').replace(/просп\.\s*/g, 'проспект ').replace(/пров\.\s*/g, 'провулок ')
      .replace(/ДНЗ/g, 'дитячий садок').replace(/ТРЦ/g, 'торговий центр').replace(/ДонНУ/g, 'Донецький національний університет')
      .replace(/ПРУ/g, 'протирадіаційне укриття').replace(/ЦНАП/g, 'Цеенап').replace(/ЗОШ/g, 'школа').replace(/ОСББ/g, 'осбеебе')
      .replace(/№\s*(\d+)/g, (_, n) => 'номер ' + SP.numWords(+n))
      .replace(/~/g, 'приблизно ').replace(/×/g, 'і').replace(/[«»"()]/g, '').replace(/\s—\s/g, ', ').replace(/\s+/g, ' ').trim();
  };

  const named = st => /^(вул\.|просп\.|пров\.)/.test(st) || / (міст|алея)/.test(st) || st === 'Соборний міст';
  const edgeGeom = (graph, a, b) => {
    const e = graph.edge(a, b), N = graph.nodes;
    if (!e.geom) return [[N[a].x, N[a].y], [N[b].x, N[b].y]];
    return e.a === a ? e.geom : e.geom.slice().reverse();
  };
  SP.edgeGeom = edgeGeom;
  SP.instructions = function (graph, path, sh, landmarks) {
    const N = graph.nodes, steps = [];
    const lm = {}; (landmarks || []).forEach(l => { lm[l.node] = l.name; });
    const segs = [];
    for (let i = 0; i < path.length - 1; i++) {
      const e = graph.edge(path[i], path[i + 1]), g = edgeGeom(graph, path[i], path[i + 1]), k = g.length;
      const st = named(e.street) ? e.street : 'двори';
      segs.push({ i, street: st, len: e.len, sdx: g[1][0] - g[0][0], sdy: g[1][1] - g[0][1], edx: g[k - 1][0] - g[k - 2][0], edy: g[k - 1][1] - g[k - 2][1],
        from: path[i], to: path[i + 1], bridge: e.bridge, unlit: !e.lit });
    }
    const groups = [];
    segs.forEach(s => {
      const g = groups[groups.length - 1];
      if (g && (g.street === s.street || s.len < 15 && s.street === 'двори')) { g.len += s.len; g.edx = s.edx; g.edy = s.edy; g.to = s.to; g.unlit = g.unlit || s.unlit; g.bridge = g.bridge || s.bridge; }
      else groups.push(Object.assign({}, s));
    });
    groups.forEach((g, i) => {
      const len = Math.round(g.len / 10) * 10, yard = g.street === 'двори';
      const extra = (g.bridge ? ' Перейдіть міст.' : '') + (g.unlit && !yard ? ' Ділянка без освітлення.' : '');
      const sayExtra = (g.bridge ? ['Перейдіть міст.'] : []).concat(g.unlit && !yard ? ['Ділянка без освітлення.'] : []);
      const lmk = lm[g.from], near = lmk ? ' (біля орієнтира «' + lmk + '»)' : '', sayNear = lmk ? ['біля орієнтира', SP.spoken(lmk)] : [];
      if (i === 0) {
        const c = card(g.sdx, g.sdy);
        steps.push({ kind: 'start', turn: 'straight', node: g.from, to: g.to, dist: g.len, bearing: Math.atan2(g.sdx, -g.sdy) * 180 / Math.PI,
          text: (yard ? 'Вийдіть дворами ' + c + ' — ' : 'Рухайтесь ' + c + ' по ' + g.street + ' — ') + len + ' м' + near + '.' + extra,
          say: (yard ? ['Вийдіть дворами', c] : ['Рухайтесь', c, SP.spoken('по ' + g.street)]).concat([SP.sayDist(len)], sayNear, sayExtra) });
      } else {
        const p = groups[i - 1], t = SP.turnOf(p.edx, p.edy, g.sdx, g.sdy);
        const dir = t === 'right' ? 'праворуч' : 'ліворуч';
        const head = yard ? (t === 'straight' ? 'Продовжуйте прямо дворами' : 'Поверніть ' + dir + ' у двір')
          : (t === 'straight' ? 'Продовжуйте прямо' : 'Поверніть ' + dir);
        steps.push({ kind: 'turn', turn: t, node: g.from, to: g.to, dist: g.len, bearing: Math.atan2(g.sdx, -g.sdy) * 180 / Math.PI,
          text: head + (yard ? '' : ' на ' + g.street) + near + ', далі ' + len + ' м.' + extra,
          say: [head].concat(yard ? [] : [SP.spoken('на ' + g.street)], sayNear, ['далі', SP.sayDist(len)], sayExtra) });
      }
    });
    const addr = /^тестов/.test(sh.address) ? '' : ' (' + sh.address + ')';
    steps.push({ kind: 'arrive', turn: 'arrive', node: path[path.length - 1], dist: 0,
      text: 'Ви на місці: «' + sh.name + '»' + addr + '. Вхід: ' + sh.entrance.notes + '.',
      say: ['Ви на місці:', SP.spoken(sh.name), 'Вхід:', SP.spoken(sh.entrance.notes)] });
    return steps;
  };

  /* ---------- Фізична розмітка ---------- */
  SP.buildSigns = function (graph, shelters) {
    const P = SP.POLICY, N = graph.nodes;
    const plan = shelters.filter(s => s.signage && s.fitness.status === 'fit');
    const planNodes = new Set(plan.map(s => s.node));
    const byId = {}; shelters.forEach(s => { byId[s.id] = s; });
    const std = graph.dijkstra(plan.map(s => ({ node: s.node, src: s.id })), {});
    const acc = graph.dijkstra(plan.filter(s => s.accessible).map(s => ({ node: s.node, src: s.id })), { accessible: true });
    const flow = {};
    Object.keys(N).forEach(n => {
      if (!(std.dist[n] <= P.signRadius)) return;
      let k = n; while (std.prev[k]) { k = std.prev[k]; flow[k] = (flow[k] || 0) + 1; }
    });
    const minDeg = SP.signMinDegree || 0;
    const signable = n => !minDeg || (graph.adj[n].length >= minDeg && N[n].street !== false) || (std.dist[n] <= 200 && graph.adj[n].length >= 3);
    const nodesSorted = Object.keys(N).filter(n => std.dist[n] <= P.signRadius && !planNodes.has(n) && signable(n))
      .sort((a, b) => (std.src[a] + '').localeCompare(std.src[b] + '') || std.dist[a] - std.dist[b]);
    const seq = {}, signs = [], byNode = {};
    nodesSorted.forEach((n, i) => {
      const t = std.src[n]; seq[t] = (seq[t] || 0) + 1;
      const accOk = acc.dist[n] <= P.signRadius * 1.3;
      const sg = {
        id: 'G' + (i + 1), code: byId[t].code + '-' + String(seq[t]).padStart(2, '0'), node: n,
        base: {
          std: { target: t, next: std.prev[n], dist: std.dist[n] },
          acc: accOk ? { target: acc.src[n], next: acc.prev[n], dist: acc.dist[n] } : null
        },
        overlay: null, cond: 'ok', dup: (flow[n] || 0) >= P.dupFlow, dupCond: 'ok', flow: flow[n] || 0,
        inspectedDaysAgo: 5 + (i * 7) % 40
      };
      signs.push(sg); byNode[n] = sg;
    });
    // Таблички на дверях: «Якщо зачинено → найближче інше укриття»
    const plates = {};
    plan.forEach(s => {
      const mk = (o, filt) => {
        const d = graph.dijkstra([{ node: s.node }], o);
        const c = plan.filter(x => x.id !== s.id && filt(x) && isFinite(d.dist[x.node])).sort((a, b) => d.dist[a.node] - d.dist[b.node])[0];
        return c ? { target: c.id, dist: d.dist[c.node], path: graph.path(d.prev, s.node, c.node) } : null;
      };
      plates[s.id] = { std: mk({}, () => true), acc: mk({ accessible: true }, x => x.accessible) };
    });
    return { signs, byNode, plates };
  };

  // знаки з реальних звернень (детерміновано) — для демо центру управління
  SP.initialDamage = function (signs) {
    signs.forEach((g, i) => { if (i % 17 === 5) g.cond = 'damaged'; });
  };
  SP.pointer = function (sg, acc) { const s = sg.overlay || sg.base; return acc ? s.acc : s.std; };
  SP.signReadable = function (sg) { return sg.cond === 'ok' || (sg.dup && sg.dupCond === 'ok'); };

  // Куди мають вказувати знаки з урахуванням поточного стану (зачинені/суперечливі укриття, перекриті ділянки)
  SP.desiredPointers = function (graph, shelters, signsData, blocked) {
    const plan = shelters.filter(s => s.signage && SP.assess(s, 0).route === 'primary');
    const std = graph.dijkstra(plan.map(s => ({ node: s.node, src: s.id })), { blocked });
    const acc = graph.dijkstra(plan.filter(s => s.accessible).map(s => ({ node: s.node, src: s.id })), { accessible: true, blocked });
    const R = SP.POLICY.signRadius * 1.5, out = {};
    signsData.signs.forEach(sg => {
      out[sg.id] = {
        std: isFinite(std.dist[sg.node]) ? { target: std.src[sg.node], next: std.prev[sg.node], dist: std.dist[sg.node] } : null,
        acc: acc.dist[sg.node] <= R ? { target: acc.src[sg.node], next: acc.prev[sg.node], dist: acc.dist[sg.node] } : null
      };
    });
    return out;
  };
  const samePtr = (p, q) => (!p && !q) || (!!p && !!q && p.target === q.target && p.next === q.next);
  SP.overlayDiff = function (graph, shelters, signsData, blocked) {
    const want = SP.desiredPointers(graph, shelters, signsData, blocked);
    return signsData.signs.filter(sg => {
      const cur = sg.overlay || sg.base;
      return !samePtr(cur.std, want[sg.id].std) || !samePtr(cur.acc, want[sg.id].acc);
    });
  };
  SP.retarget = function (graph, shelters, signsData, blocked) {
    const want = SP.desiredPointers(graph, shelters, signsData, blocked);
    let n = 0;
    signsData.signs.forEach(sg => {
      const w = want[sg.id];
      const isBase = samePtr(w.std, sg.base.std) && samePtr(w.acc, sg.base.acc);
      if (isBase) { if (sg.overlay) { sg.overlay = null; n++; } }
      else if (!sg.overlay || !samePtr(sg.overlay.std, w.std) || !samePtr(sg.overlay.acc, w.acc)) { sg.overlay = w; n++; }
    });
    return n;
  };

  /* ---------- Покриття ---------- */
  SP.coverage = function (graph, shelters, blocked, acc) {
    const src = shelters.filter(s => SP.assess(s, 0).route === 'primary' && (!acc || s.accessible)).map(s => ({ node: s.node, src: s.id }));
    const d = graph.dijkstra(src, { accessible: acc, blocked });
    const lim = acc ? SP.POLICY.gapAcc : SP.POLICY.gapStd;
    return { dist: d.dist, gaps: Object.keys(graph.nodes).filter(n => !(d.dist[n] <= lim)) };
  };

  /* ---------- Виявлення проблем для центру управління ---------- */
  SP.problems = function (ctx) {
    const out = [], { graph, shelters, signsData, blocked } = ctx;
    shelters.forEach(s => {
      const a = SP.assess(s, 0);
      const pointing = signsData.signs.filter(g => { const p = SP.pointer(g, false); return p && p.target === s.id; }).length;
      if (a.state === 'closed') out.push({ sev: pointing ? 'critical' : 'warning', kind: 'shelter', ref: s.id,
        title: s.name + ': зачинено' + (pointing ? ', але ' + pointing + ' знаків досі ведуть сюди' : ''),
        detail: a.reasons.join('. '), acts: (pointing ? [['retarget_all', 'Створити накладки на знаки']] : []).concat([['confirm_open', 'Відкрито знову']]) });
      if (a.state === 'conflict') out.push({ sev: 'critical', kind: 'shelter', ref: s.id, title: s.name + ': суперечливі дані',
        detail: a.reasons.join('. ') + '. Навігатор не веде сюди як в основне укриття.', acts: [['ping', 'Запит відповідальному'], ['confirm_open', 'Підтвердити: відкрито'], ['close', 'Підтвердити: зачинено']] });
      if (a.state === 'stale') out.push({ sev: 'warning', kind: 'shelter', ref: s.id, title: s.name + ': статус не підтверджено ' + SP.fmtAge(s.ops.hoursAgo),
        detail: a.reasons.join('. '), acts: [['ping', 'Запит відповідальному'], ['confirm_open', 'Підтвердити: відкрито']] });
      if (a.state === 'unverified') out.push({ sev: 'info', kind: 'shelter', ref: s.id, title: s.name + ': не обстежено — прихована з навігації',
        detail: a.reasons.join('. '), acts: [['inspect', 'Провести обстеження']] });
    });
    const diff = SP.overlayDiff(graph, shelters, signsData, blocked);
    if (diff.length) out.push({ sev: 'critical', kind: 'signs', ref: null,
      title: diff.length + ' знаків ведуть до непідтвердженого/зачиненого укриття або через перекриту ділянку',
      detail: 'Фізична розмітка не знає про зміну статусу. Потрібні накладки (перенаправлення) — список у шарі «Знаки».', acts: [['retarget_all', 'Створити накладки']] });
    signsData.signs.filter(g => g.cond !== 'ok' || (g.dup && g.dupCond !== 'ok')).forEach(g => {
      const covered = SP.signReadable(g);
      out.push({ sev: covered ? 'info' : 'warning', kind: 'sign', ref: g.id,
        title: 'Знак ' + g.code + ' пошкоджено' + (covered ? ' (працює дублюючий)' : ' — дубля немає'),
        detail: 'Перехрестя ' + graph.nodes[g.node].name, acts: [['fix_sign', 'Позначити: замінено']] });
    });
    graph.edges.filter(e => blocked.has(e.id)).forEach(e => out.push({ sev: 'warning', kind: 'edge', ref: e.id,
      title: 'Перекрито: ' + e.street + ' (' + graph.nodes[e.a].name + ' → ' + graph.nodes[e.b].name + ')', detail: e.note || '', acts: [['unblock', 'Відкрити ділянку']] }));
    const cs = SP.coverage(graph, shelters, blocked, false), ca = SP.coverage(graph, shelters, blocked, true);
    if (cs.gaps.length) out.push({ sev: 'info', kind: 'gaps', ref: 'std', title: cs.gaps.length + ' перехресть без підтвердженого укриття ≤ ' + SP.POLICY.gapStd + ' м', detail: 'Показано червоними зонами на карті (шар «Покриття»).', acts: [] });
    if (ca.gaps.length) out.push({ sev: 'info', kind: 'gaps', ref: 'acc', title: ca.gaps.length + ' перехресть без доступного (♿) укриття ≤ ' + SP.POLICY.gapAcc + ' м', detail: 'Маршрути без сходів і з доступним входом.', acts: [] });
    const rank = { critical: 0, warning: 1, info: 2 };
    return out.sort((a, b) => rank[a.sev] - rank[b.sev]);
  };
})(typeof window !== 'undefined' ? window : globalThis);
