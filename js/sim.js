/* SafePoint — агентна симуляція сценаріїв відмови інфраструктури.
 * Кожен агент — мешканець, що шукає укриття: через застосунок (онлайн/офлайн), за фізичною розміткою
 * або (контрольна група) без системи. Модель спрощена; параметри — припущення, що уточнюються на пілоті.
 */
(function (G) {
  const SP = G.SP;

  SP.rng = function (seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  };

  SP.SIM_ASSUMPTIONS = {
    appShare: 0.5,           // частка людей, що користуються навігатором (решта — розмітка)
    locateOnline: [8, 16],   // с: відкрити застосунок і отримати маршрут
    locateOfflineExtra: 3,   // с: кеш, без мережі
    gpsCodeEntry: [15, 25],  // с: ввести код знака замість GPS
    signRead: 8,             // с: прочитати перший знак
    wrongAppGps: 0.02, wrongAppNoGps: 0.10, wrongPlate: 0.03,
    readFail: 0.03, readFailLowVision: 0.40, readFailDark: 0.04,
    damagedStraightRule: 0.6, // ймовірність, що людина дотримається правила «знака немає — прямо»
    darkSpeed: 0.85, knowShelterNoSystem: 0.45, Tmax: 1800
  };

  SP.SCENARIOS = [
    { id: 'baseline', name: '0. Без системи (контроль)', desc: 'Немає перевіреної бази, розмітки й навігатора: люди йдуть до відомого їм «укриття» або шукають навмання.', noSystem: true },
    { id: 'normal', name: '1. Звичайна робота', desc: 'Інтернет є, дані актуальні; є 3 пошкоджені знаки та 1 укриття з суперечливими даними (як у базі на старті).' },
    { id: 'offline', name: '2. Немає мобільного інтернету', desc: 'Навігатор працює з кешу 3-годинної давнини; статуси «старіють».', internet: false, snapshotAge: 3 },
    { id: 'closed', name: '3. Укриття «Паркінг ТЦ» недоступне', desc: 'Ключове укриття біля старту зачинене (затоплення). Знаки ще ведуть туди.', closed: ['S2'] },
    { id: 'closed_fix', name: '3б. …громада оновила розмітку', desc: 'Центр управління створив накладки на знаки, що вели до проблемних укриттів і через завали.', closed: ['S2'], overlays: true },
    { id: 'power', name: '4. Блекаут', desc: 'Немає світла й інтернету (кеш 6 год), у 35% людей телефон розряджається в дорозі.', internet: false, power: false, phoneDie: 0.35, snapshotAge: 6 },
    { id: 'gps', name: '5. Нестабільна геолокація', desc: 'Глушіння GPS: люди уточнюють місце кодом знака, частіше помиляються поворотом.', gps: 'bad' },
    { id: 'signs', name: '6. Пошкоджено 30% знаків', desc: 'Після обстрілу частину табличок зірвано.', damage: 0.3 },
    { id: 'massive', name: '7. Масована атака (усе разом)', desc: 'Немає інтернету й світла, «Паркінг ТЦ» зачинено вже після останнього оновлення кешу, 20% знаків пошкоджено, GPS нестабільний.', internet: false, power: false, closed: ['S2'], damage: 0.2, phoneDie: 0.35, gps: 'bad', snapshotAge: 6 }
  ];
  // Абляції: що дає кожен механізм стійкості (сценарій «Масована атака» без одного механізму)
  SP.ABLATIONS = [
    { id: 'abl_full', name: 'Повна модель', base: 'massive' },
    { id: 'abl_noplates', name: 'без табличок «якщо зачинено → …»', base: 'massive', noPlates: true },
    { id: 'abl_nodup', name: 'без дублюючих знаків', base: 'massive', noDup: true },
    { id: 'abl_naive', name: 'навігатор без моделі довіри', base: 'normal', naive: true },
    { id: 'abl_trust', name: 'навігатор з моделлю довіри', base: 'normal' }
  ];

  const DEF = { internet: true, power: true, gps: 'ok', closed: [], damage: 0, phoneDie: 0, snapshotAge: 3, overlays: false };
  const clone = o => JSON.parse(JSON.stringify(o));

  SP.Sim = class {
    constructor(ctx, sc, o) {
      o = o || {};
      const A = this.A = SP.SIM_ASSUMPTIONS;
      if (sc.base) sc = Object.assign({}, SP.SCENARIOS.find(x => x.id === sc.base), sc);
      this.sc = Object.assign({}, DEF, sc);
      this.n = o.n || 300; this.rng = SP.rng(o.seed || 20261212);
      this.g = ctx.graph; this.N = ctx.graph.nodes; this.t = 0; this.T = A.Tmax;
      const R = this.rng;
      const base = clone(ctx.shelters), live = clone(ctx.shelters);
      this.sc.closed.forEach(id => { const s = live.find(x => x.id === id); s.ops = { status: 'closed', hoursAgo: 0.3, by: 'responsible', reason: 'затоплення' }; });
      this.truth = {}; this.fitOK = {}; this.shelterAt = {};
      live.forEach(s => {
        this.truth[s.id] = s.ops.status !== 'closed' && s.truthOpen !== false;
        this.fitOK[s.id] = s.fitness.status === 'fit';
        this.shelterAt[s.node] = s;
      });
      this.blocked = ctx.blocked;
      this.view = this.sc.internet ? { shelters: live, blocked: this.blocked, extraAge: 0 } : { shelters: base, blocked: this.blocked, extraAge: this.sc.snapshotAge };
      this.view.naive = !!this.sc.naive;
      this.signs = SP.buildSigns(this.g, ctx.shelters);
      SP.initialDamage(this.signs.signs);
      this.signs.signs.forEach(g => {
        if (this.sc.noDup) g.dup = false;
        if (this.sc.damage && R() < this.sc.damage) g.cond = 'damaged';
        if (g.dup && this.sc.damage && R() < this.sc.damage) g.dupCond = 'damaged';
      });
      if (this.sc.overlays) SP.retarget(this.g, live, this.signs, this.blocked);

      const profs = Object.entries(SP.PROFILES), ids = Object.keys(this.N);
      this.agents = [];
      for (let i = 0; i < this.n; i++) {
        let u = R(), pk = profs[0][0];
        for (const [k, p] of profs) { if (u < p.share) { pk = k; break; } u -= p.share; }
        const node = ids[Math.floor(R() * ids.length)];
        const mode = this.sc.noSystem ? 'none' : (R() < A.appShare ? 'app' : 'signs');
        const a = { id: i, prof: pk, P: SP.PROFILES[pk], mode, mode0: mode, node, prev: null, to: null, plan: null, planSrc: null, goal: null,
          black: new Set(), wrong: 0, closedHits: 0, blockHits: 0, tRoute: null, done: false, ok: false, unsafe: false, wait: 0, dieAt: null, died: false, misdirected: false };
        if (mode === 'app') {
          let lt = A.locateOnline[0] + R() * (A.locateOnline[1] - A.locateOnline[0]);
          if (!this.sc.internet) lt += A.locateOfflineExtra;
          if (this.sc.gps === 'bad') lt += A.gpsCodeEntry[0] + R() * (A.gpsCodeEntry[1] - A.gpsCodeEntry[0]);
          a.wait = lt; a.tRoute = lt;
          if (this.sc.phoneDie && R() < this.sc.phoneDie) a.dieAt = lt + R() * 540;
        }
        if (mode === 'none' && R() < A.knowShelterNoSystem) { a.knows = true; a.wait = 15 + R() * 20; a.tRoute = a.wait; }
        const p = this.N[node]; a.x = p.x; a.y = p.y;
        this.agents.push(a);
      }
      this.active = this.n;
    }
    nbrs(node, acc) { return this.g.adj[node].filter(x => !this.blocked.has(x.e.id) && (!acc || x.e.accessible)).map(x => x.to); }
    pick(arr) { return arr[Math.floor(this.rng() * arr.length)]; }
    straight(a, opts) {
      if (!a.prev) return null;
      const A = this.N[a.prev], B = this.N[a.node];
      let best = null, bd = 40;
      opts.forEach(o => {
        const C = this.N[o];
        const a1 = Math.atan2(B.y - A.y, B.x - A.x), a2 = Math.atan2(C.y - B.y, C.x - B.x);
        let d = Math.abs(a1 - a2) * 180 / Math.PI; if (d > 180) d = 360 - d;
        if (d < bd) { bd = d; best = o; }
      });
      return best;
    }
    move(a, next) {
      const e = this.g.edge(a.node, next);
      let v = a.P.speed; if (!this.sc.power) v *= this.A.darkSpeed;
      a.from = a.node; a.to = next; a.t0 = this.t; a.t1 = this.t + e.len / v;
      a.geom = e.geom ? SP.edgeGeom(this.g, a.node, next) : null;
    }
    tryShelter(a) {
      const s = this.shelterAt[a.node];
      if (!s || a.black.has(s.id)) return false;
      const eligible = a.mode === 'none' || s.id === a.goal || (a.mode === 'signs' && s.signage);
      if (!eligible) return false;
      if (a.tRoute == null) a.tRoute = this.t;
      if (this.truth[s.id] && (!a.P.access || s.accessible)) {
        a.done = true; a.ok = this.fitOK[s.id]; a.unsafe = !this.fitOK[s.id]; a.at = this.t; a.shelter = s.id;
        return true;
      }
      a.black.add(s.id); a.closedHits++; a.plan = null; a.goal = null; a.wait = this.t + 20;
      if (a.mode === 'none') a.knows = false;
      const pl = this.signs.plates[s.id];
      if (a.mode === 'signs' && pl && !this.sc.noPlates) {
        const p = a.P.access ? pl.acc : pl.std;
        if (p && !a.black.has(p.target)) { a.plan = p.path.slice(1); a.goal = p.target; a.planSrc = 'plate'; }
      }
      return true;
    }
    decide(a) {
      const A = this.A;
      if (a.dieAt != null && !a.died && this.t >= a.dieAt && a.mode === 'app') { a.died = true; a.mode = 'signs'; a.plan = null; a.goal = null; }
      if (this.tryShelter(a)) return;
      const acc = a.P.access, opts = this.nbrs(a.node, acc);
      if (!opts.length) { a.done = true; return; }
      const fwdAll = opts.filter(o => o !== a.prev), fwd = fwdAll.length ? fwdAll : opts;
      let next = null;
      if (a.plan && a.plan.length) {
        next = a.plan.shift();
        if (!opts.includes(next)) { a.plan = null; a.blockHits++; next = null; }
        else {
          const pw = a.planSrc === 'plate' ? A.wrongPlate : (a.planSrc === 'app' ? (this.sc.gps === 'bad' ? A.wrongAppNoGps : A.wrongAppGps) : 0.02);
          if (this.rng() < pw) {
            const alt = fwd.filter(o => o !== next);
            if (alt.length) { next = this.pick(alt); a.wrong++; a.plan = null; if (a.planSrc === 'plate') a.goal = null; }
          }
        }
      }
      if (!next && a.mode === 'app') {
        this.rc = this.rc || new Map();
        const key = a.node + '|' + a.prof + '|' + [...a.black].sort().join(',');
        let r = this.rc.get(key);
        if (!r) { r = SP.route(this.g, Object.assign({}, this.view, { exclude: a.black }), a.node, a.prof); this.rc.set(key, r); }
        if (r.go && r.go.path) {
          a.goal = r.go.s.id; a.plan = r.go.path.slice(1); a.planSrc = 'app';
          if (!this.fitOK[a.goal]) a.misdirected = true;
          if (!a.plan.length) { if (!this.tryShelter(a)) a.done = true; return; }
          next = a.plan.shift();
        } else { a.mode = 'signs'; a.plan = null; }
      }
      if (!next && a.mode === 'none') {
        if (a.knows && !a.goal) {
          const me = this.N[a.node];
          const cand = Object.values(this.shelterAt).filter(s => !a.black.has(s.id) && (!acc || s.accessible))
            .sort((x, y) => Math.hypot(this.N[x.node].x - me.x, this.N[x.node].y - me.y) - Math.hypot(this.N[y.node].x - me.x, this.N[y.node].y - me.y))[0];
          if (cand) {
            this.dc = this.dc || new Map();
            const dk = a.node + '|' + acc;
            let d = this.dc.get(dk); if (!d) { d = this.g.dijkstra([{ node: a.node }], { accessible: acc, blocked: this.blocked }); this.dc.set(dk, d); }
            const p = this.g.path(d.prev, a.node, cand.node);
            if (p && p.length > 1) { a.goal = cand.id; a.plan = p.slice(2); a.planSrc = 'memory'; next = p[1]; }
          }
        }
        if (!next) { const st = this.straight(a, fwd); next = st && this.rng() < 0.5 ? st : this.pick(fwd); }
      }
      if (!next && a.mode === 'signs') {
        const sg = this.signs.byNode[a.node];
        let correct = null;
        if (sg) { const p = SP.pointer(sg, acc); if (p && p.next && !a.black.has(p.target)) correct = p.next; }
        if (correct && !opts.includes(correct)) { a.blockHits++; correct = null; }
        const rf = (a.prof === 'lowvision' ? A.readFailLowVision : A.readFail) + (this.sc.power ? 0 : A.readFailDark);
        const readable = sg && SP.signReadable(sg) && this.rng() > rf;
        if (correct && readable) {
          if (a.tRoute == null) { a.tRoute = this.t + A.signRead; a.wait = this.t + A.signRead; return; }
          next = correct;
        } else {
          const st = this.straight(a, fwd);
          next = st && this.rng() < A.damagedStraightRule ? st : this.pick(fwd);
          if (correct && next !== correct) a.wrong++;
        }
      }
      this.move(a, next);
    }
    step(dt) {
      this.t += dt; let active = 0;
      for (const a of this.agents) {
        if (a.done) continue;
        active++;
        if (a.to) {
          if (this.t >= a.t1) { a.prev = a.from; a.node = a.to; a.to = null; const p = this.N[a.node]; a.x = p.x; a.y = p.y; }
          else {
            const k = (this.t - a.t0) / (a.t1 - a.t0);
            if (a.geom) {
              const g = a.geom; let tot = 0; for (let i = 1; i < g.length; i++) tot += Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]);
              let want = tot * k;
              for (let i = 1; i < g.length; i++) { const l = Math.hypot(g[i][0] - g[i - 1][0], g[i][1] - g[i - 1][1]); if (want <= l || i === g.length - 1) { const f = l ? Math.min(1, want / l) : 0; a.x = g[i - 1][0] + (g[i][0] - g[i - 1][0]) * f; a.y = g[i - 1][1] + (g[i][1] - g[i - 1][1]) * f; break; } want -= l; }
            } else { const A = this.N[a.from], B = this.N[a.to]; a.x = A.x + (B.x - A.x) * k; a.y = A.y + (B.y - A.y) * k; }
            continue;
          }
        }
        if (this.t < a.wait) continue;
        this.decide(a);
      }
      if (this.t >= this.T) this.agents.forEach(a => { if (!a.done) { a.done = true; a.timeout = true; } });
      this.active = active;
      return active > 0 && this.t < this.T;
    }
    run() { while (this.step(2)); return this.metrics(); }
    metrics() {
      const A = this.agents;
      const med = arr => { if (!arr.length) return null; const s = arr.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
      const pct = (x, n) => n ? 100 * x / n : 0;
      const ok = A.filter(a => a.ok), vuln = A.filter(a => a.prof !== 'standard');
      const byMode = m => { const g = A.filter(a => a.mode0 === m); return g.length ? pct(g.filter(a => a.ok).length, g.length) : null; };
      return {
        n: A.length,
        reached: pct(ok.length, A.length),
        under10: pct(A.filter(a => a.ok && a.at <= 600).length, A.length),
        tRoute: med(A.filter(a => a.tRoute != null).map(a => a.tRoute)),
        tArrive: ok.length ? med(ok.map(a => a.at)) / 60 : null,
        wrong: A.reduce((s, a) => s + a.wrong, 0) / A.length,
        closedHits: pct(A.filter(a => a.closedHits > 0).length, A.length),
        unsafe: pct(A.filter(a => a.unsafe).length, A.length),
        misdirected: pct(A.filter(a => a.misdirected).length, A.length),
        vuln: pct(vuln.filter(a => a.ok).length, vuln.length),
        app: byMode('app'), signs: byMode('signs'),
        died: pct(A.filter(a => a.died).length, A.length),
        blockHits: A.reduce((s, a) => s + a.blockHits, 0)
      };
    }
  };

  // асинхронно, по одному сценарію, щоб не блокувати інтерфейс
  SP.runAllAsync = function (ctx, list, o, onProgress) {
    return new Promise(resolve => {
      const out = {}; let i = 0;
      const next = () => {
        if (i >= list.length) return resolve(out);
        const sc = list[i++];
        Object.assign(out, SP.runAll(ctx, [sc], o));
        if (onProgress) onProgress(i, list.length, out);
        setTimeout(next, 0);
      };
      next();
    });
  };
  SP.runAll = function (ctx, list, o) {
    const out = {};
    list.forEach(sc => {
      // усереднення по кількох прогонах (різні зерна) для стабільності
      const runs = (o && o.runs) || 3, acc = {};
      for (let k = 0; k < runs; k++) {
        const m = new SP.Sim(ctx, sc, { n: (o && o.n) || 300, seed: 1000 + k * 7919 }).run();
        Object.keys(m).forEach(key => { if (m[key] == null) return; acc[key] = (acc[key] || 0) + m[key] / runs; });
      }
      out[sc.id] = acc;
    });
    return out;
  };
})(typeof window !== 'undefined' ? window : globalThis);
