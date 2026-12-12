/* SafePoint — тестові дані пілотної громади (синтетичні).
 * Умовне місто ~1.4 × 0.8 км. 1 одиниця карти = 1 метр.
 * УВАГА: усі дані вигадані для симуляції; на пілоті замінюються даними громади/INTITA.
 */
(function (G) {
  const COLS = 11, ROWS = 7, DX = 128, DY = 118, OX = 70, OY = 60;
  const colStreets = ['вул. Козацька', 'вул. Мазепи', 'вул. Липова', 'вул. Шкільна', 'вул. Центральна',
    'вул. Франка', 'вул. Набережна', 'вул. Заріччя', 'вул. Польова', 'вул. Вишнева', 'вул. Лугова'];
  const rowStreets = ['вул. Шевченка', 'вул. Соборна', 'вул. Незалежності', 'вул. Миру', 'вул. Садова',
    'вул. Лесі Українки', 'вул. Вокзальна'];

  function jit(c, r, k) {
    const s = Math.sin(c * 12.9898 + r * 78.233 + k * 37.719) * 43758.5453;
    return (s - Math.floor(s) - 0.5) * 28;
  }
  const id = (c, r) => 'n' + c + '_' + r;

  const nodes = {};
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
    nodes[id(c, r)] = {
      id: id(c, r), c, r,
      x: Math.round(OX + c * DX + jit(c, r, 1)),
      y: Math.round(OY + r * DY + jit(c, r, 2)),
      name: colStreets[c].replace('вул. ', '') + ' × ' + rowStreets[r].replace('вул. ', '')
    };
  }

  const edges = [];
  function addE(a, b, street, extra) {
    const A = nodes[a], B = nodes[b];
    edges.push(Object.assign({
      id: a + '|' + b, a, b, street,
      len: Math.round(Math.hypot(A.x - B.x, A.y - B.y)),
      accessible: true, lit: true, blocked: false, note: ''
    }, extra || {}));
  }
  // річка між колонками 6 і 7: мости лише в рядках 1 і 4
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS - 1; c++) {
    if (c === 6 && r !== 1 && r !== 4) continue;
    if (c === 6 && r === 1) addE(id(c, r), id(c + 1, r), 'Соборний міст', { bridge: true });
    else if (c === 6 && r === 4) addE(id(c, r), id(c + 1, r), 'пішохідний міст', { bridge: true });
    else addE(id(c, r), id(c + 1, r), rowStreets[r]);
  }
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS - 1; r++) addE(id(c, r), id(c, r + 1), colStreets[c]);
  addE('n2_4', 'n3_5', 'алея парку', { lit: false });

  const E = (a, b) => edges.find(e => e.id === a + '|' + b || e.id === b + '|' + a);
  Object.assign(E('n2_1', 'n2_2'), { accessible: false, note: 'сходи (14 сходинок)' });
  Object.assign(E('n8_3', 'n8_4'), { accessible: false, note: 'крутий схил 12%, без поручнів' });
  Object.assign(E('n6_4', 'n7_4'), { accessible: false, note: 'пішохідний міст зі сходами' });
  Object.assign(E('n4_5', 'n5_5'), { accessible: false, note: 'розбитий тротуар, без пониження бордюру' });
  Object.assign(E('n4_2', 'n4_3'), { blocked: true, note: 'Завали після удару — прохід закрито' });

  const shelters = [
    {
      id: 'S1', code: 'А', name: 'Укриття ЗОШ №3', address: 'вул. Шкільна, 4', node: 'n3_1', dx: 20, dy: -18,
      type: 'Найпростіше укриття (підвал)', capacity: 400, accessible: true,
      entrance: { kind: 'ramp', label: 'Пандус', steps: 0, widthM: 1.4, notes: 'Вхід з подвір’я школи, зелені двері, пандус ліворуч' },
      responsible: { org: 'Управління освіти', role: 'Черговий завгосп', phone: '+380 00 000 01 01' },
      facilities: ['Вода', 'Туалет', 'Автономне освітлення', 'Генератор'],
      fitness: { status: 'fit', daysAgo: 21, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 2, by: 'responsible' }, reports: [], signage: true
    },
    {
      id: 'S2', code: 'Б', name: 'Паркінг ТЦ «Центр»', address: 'вул. Франка, 10', node: 'n5_3', dx: 20, dy: 18,
      type: 'Підземний паркінг (сховище)', capacity: 600, accessible: true,
      entrance: { kind: 'lift', label: 'Ліфт + пандус', steps: 0, widthM: 3, notes: 'З’їзд з вул. Миру або ліфт у холі ТЦ' },
      responsible: { org: 'ТОВ «Центр-Інвест»', role: 'Начальник охорони', phone: '+380 00 000 02 02' },
      facilities: ['Вода', 'Туалет', 'Генератор', 'Wi-Fi (Starlink)', 'Пункт незламності'],
      fitness: { status: 'fit', daysAgo: 40, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 1, by: 'responsible' }, reports: [], signage: true
    },
    {
      id: 'S3', code: 'В', name: 'Укриття ЦНАП', address: 'вул. Центральна, 1', node: 'n4_0', dx: 20, dy: 16,
      type: 'Найпростіше укриття (підвал)', capacity: 150, accessible: false,
      entrance: { kind: 'stairs', label: 'Сходи (18)', steps: 18, widthM: 1.0, notes: 'Сходи в торці будівлі, ліфта немає' },
      responsible: { org: 'ЦНАП', role: 'Адміністратор', phone: '+380 00 000 03 03' },
      facilities: ['Вода', 'Освітлення'],
      fitness: { status: 'fit', daysAgo: 60, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 5, by: 'operator' }, reports: [], signage: true
    },
    {
      id: 'S4', code: 'Г', name: 'Підвал ОСББ «Садова 12»', address: 'вул. Садова, 12', node: 'n1_4', dx: -20, dy: 18,
      type: 'Найпростіше укриття (підвал житлового будинку)', capacity: 80, accessible: false,
      entrance: { kind: 'stairs', label: 'Сходи (9)', steps: 9, widthM: 0.9, notes: 'Через під’їзд №2, двері відчиняє старший будинку' },
      responsible: { org: 'ОСББ «Садова 12»', role: 'Голова ОСББ', phone: '+380 00 000 04 04' },
      facilities: ['Вода'],
      fitness: { status: 'fit', daysAgo: 120, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 40, by: 'responsible' }, reports: [], signage: false
    },
    {
      id: 'S5', code: 'Д', name: 'Укриття міської лікарні', address: 'вул. Польова, 3', node: 'n8_1', dx: 20, dy: -18,
      type: 'Протирадіаційне укриття', capacity: 200, accessible: true,
      entrance: { kind: 'ramp', label: 'Пандус', steps: 0, widthM: 1.6, notes: 'Через приймальне відділення, пандус' },
      responsible: { org: 'КНП «Міська лікарня»', role: 'Черговий адміністратор', phone: '+380 00 000 05 05' },
      facilities: ['Вода', 'Туалет', 'Генератор', 'Медична допомога'],
      fitness: { status: 'fit', daysAgo: 30, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 3, by: 'responsible' }, reports: [], signage: true
    },
    {
      id: 'S6', code: 'Е', name: 'Укриття Будинку культури', address: 'вул. Вишнева, 20', node: 'n9_4', dx: 20, dy: 18,
      type: 'Найпростіше укриття (цокольний поверх)', capacity: 250, accessible: true,
      entrance: { kind: 'ramp', label: 'Пандус', steps: 0, widthM: 1.2, notes: 'Бічний вхід з боку парку' },
      responsible: { org: 'Відділ культури', role: 'Директор БК', phone: '+380 00 000 06 06' },
      facilities: ['Вода', 'Туалет'],
      fitness: { status: 'fit', daysAgo: 90, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 6, by: 'inspector' },
      reports: [
        { hoursAgo: 0.8, source: 'resident', claim: 'closed', text: 'Двері зачинені, ніхто не відчиняє' },
        { hoursAgo: 0.5, source: 'resident', claim: 'closed', text: 'Зачинено, люди стоять біля входу' },
        { hoursAgo: 0.3, source: 'resident', claim: 'closed', text: 'Досі зачинено' }
      ],
      truthOpen: false, // «істина» для симуляції: скарги мешканців правдиві
      signage: true
    },
    {
      id: 'S7', code: 'Ж', name: 'Підвал гуртожитку', address: 'вул. Заріччя, 15', node: 'n7_5', dx: -20, dy: 18,
      type: 'Невідомо (додано мешканцями)', capacity: 120, accessible: false,
      entrance: { kind: 'stairs', label: 'Сходи', steps: 12, widthM: 0.9, notes: 'Вхід з двору' },
      responsible: { org: 'не визначено', role: '—', phone: '—' },
      facilities: [],
      fitness: { status: 'unknown', daysAgo: null, by: null },
      ops: { status: 'unknown', hoursAgo: null, by: null }, reports: [], signage: false
    },
    {
      id: 'S8', code: 'И', name: 'Укриття Ліцею №1', address: 'вул. Козацька, 7', node: 'n0_2', dx: 20, dy: 18,
      type: 'Найпростіше укриття (підвал)', capacity: 300, accessible: true,
      entrance: { kind: 'ramp', label: 'Пандус', steps: 0, widthM: 1.3, notes: 'Головний вхід ліцею, пандус праворуч' },
      responsible: { org: 'Управління освіти', role: 'Черговий', phone: '+380 00 000 08 08' },
      facilities: ['Вода', 'Туалет', 'Автономне освітлення'],
      fitness: { status: 'fit', daysAgo: 15, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 8, by: 'responsible' }, reports: [], signage: true
    },
    {
      id: 'S9', code: 'К', name: 'ПРУ заводу «Агромаш»', address: 'вул. Лугова, 2', node: 'n10_6', dx: -22, dy: -18,
      type: 'Протирадіаційне укриття', capacity: 500, accessible: true,
      entrance: { kind: 'ramp', label: 'Пандус', steps: 0, widthM: 2, notes: 'Прохідна №1, черговий охоронець' },
      responsible: { org: 'ПрАТ «Агромаш»', role: 'Служба охорони', phone: '+380 00 000 09 09' },
      facilities: ['Вода', 'Туалет', 'Генератор'],
      fitness: { status: 'fit', daysAgo: 200, by: 'inspector' },
      ops: { status: 'open', hoursAgo: 20, by: 'responsible' }, reports: [], signage: true
    }
  ];

  const landmarks = [
    { name: 'Ринок', node: 'n5_4' }, { name: 'Вокзал', node: 'n5_6' }, { name: 'Церква', node: 'n1_1' },
    { name: 'Стадіон', node: 'n9_6' }, { name: 'Парк', node: 'n2_4' }, { name: 'Пошта', node: 'n7_2' }
  ];

  G.SP_DATA_GRID = { COLS, ROWS, nodes, edges, shelters, landmarks, colStreets, rowStreets, town: 'Умовна громада (синтетична сітка)', start: 'n4_4', demoClosed: 'S2', closedLabel: 'Паркінг ТЦ', signRadius: 800 };
})(typeof window !== 'undefined' ? window : globalThis);
