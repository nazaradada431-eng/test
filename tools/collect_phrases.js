// Збирає всі фрагменти голосових підказок, які може вимовити прототип -> tools/phrases.json
// node tools/collect_phrases.js
const path = require('path'), fs = require('fs');
const J = f => path.join(__dirname, '..', 'js', f);
require(J('data.js')); require(J('data-vinnytsia.js')); require(J('engine.js'));
const SP = globalThis.SP, set = new Set();
// фіксовані фрази інтерфейсу
['Найближче перевірене укриття:', 'Укриття зачинене. Прямуйте до запасного:', 'Немає підтвердженого доступного укриття.',
  'Скористайтеся правилом двох стін: приміщення без вікон, за двома капітальними стінами.', 'Увага, статус цього укриття давно не підтверджувався.',
  'Ви в укритті. Залишайтеся до відбою за офіційними каналами.', 'Запасне укриття:'].forEach(x => set.add(x));
for (let m = 10; m <= 2500; m += 10) set.add(SP.sayDist(m));
for (const D of [globalThis.SP_DATA_GRID, globalThis.SP_DATA_VIN]) {
  SP.signMinDegree = D.signMinDegree || 0; SP.POLICY.signRadius = D.signRadius || 800; SP.POLICY.dupFlow = D.dupFlow || 4;
  const g = new SP.Graph(D.nodes, D.edges);
  const blocked = new Set(D.edges.filter(e => e.blocked).map(e => e.id));
  D.shelters.forEach(s => set.add(SP.spoken(s.name)));
  D.edges.forEach(e => { set.add(SP.spoken('по ' + e.street)); set.add(SP.spoken('на ' + e.street)); });
  for (const prof of Object.keys(SP.PROFILES)) {
    for (const n of Object.keys(D.nodes)) {
      for (const bl of [blocked, new Set()]) {
        const r = SP.route(g, { shelters: D.shelters, blocked: bl, extraAge: 0 }, n, prof);
        [r.go, r.alt].forEach(x => { if (x && x.path) SP.instructions(g, x.path, x.s, D.landmarks).forEach(st => st.say.forEach(f => set.add(f))); });
      }
    }
  }
}
const list = [...set].filter(Boolean).sort();
fs.writeFileSync(path.join(__dirname, 'phrases.json'), JSON.stringify(list, null, 1));
console.log('фраз:', list.length);
