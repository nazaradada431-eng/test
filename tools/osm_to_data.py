#!/usr/bin/env python3
"""Конвертер OpenStreetMap (.osm XML) -> js/data-vinnytsia.js для прототипу SafePoint.

Використання:
  curl -o area.osm "https://api.openstreetmap.org/api/0.6/map?bbox=28.4166,49.2196,28.4356,49.2306"
  python3 tools/osm_to_data.py area.osm js/data-vinnytsia.js

Будує пішохідний граф (перехрестя = вузли, відрізки вулиць з геометрією = ребра),
фон карти (будівлі, зелені зони, вода), тестові укриття на реальних будівлях і орієнтири.
Дані карти: © OpenStreetMap contributors, ODbL. Статуси укриттів — ВИГАДАНІ (тестовий сценарій).
"""
import sys, json, math, collections
import xml.etree.ElementTree as ET

SRC, DST = sys.argv[1], sys.argv[2]
LON0, LAT0, LON1, LAT1 = 28.4166, 49.2196, 28.4356, 49.2306
START = (49.22512, 28.42612)  # перехрестя вул. 600-річчя × вул. Келецька
KX = 111320 * math.cos(math.radians((LAT0 + LAT1) / 2)); KY = 110540
W, H = round((LON1 - LON0) * KX), round((LAT1 - LAT0) * KY)

def proj(lat, lon): return ((lon - LON0) * KX, (LAT1 - lat) * KY)
def inside(lat, lon): return LAT0 <= lat <= LAT1 and LON0 <= lon <= LON1

root = ET.parse(SRC).getroot()
tags = lambda e: {t.get('k'): t.get('v') for t in e.findall('tag')}
NODES = {n.get('id'): (float(n.get('lat')), float(n.get('lon'))) for n in root.findall('node')}
WAYS = [(w.get('id'), tags(w), [nd.get('ref') for nd in w.findall('nd')]) for w in root.findall('way')]

WALK = {'secondary', 'tertiary', 'residential', 'living_street', 'service', 'footway', 'path', 'steps', 'pedestrian', 'unclassified', 'primary', 'track'}
MAJOR = {'primary', 'secondary', 'tertiary'}

def short(name):
    if not name: return ''
    n = name
    for a, b in [('вулиця ', ''), (' вулиця', ''), ('проспект ', 'просп. '), ('провулок ', 'пров. '), (' провулок', ' пров.')]:
        n = n.replace(a, b)
    return n.strip()

def street_label(t):
    nm = t.get('name')
    if nm:
        if nm.startswith('проспект'): return 'просп. ' + nm.replace('проспект ', '')
        if 'провулок' in nm: return 'пров. ' + nm.replace('провулок', '').strip()
        return 'вул. ' + short(nm)
    hw = t.get('highway')
    return {'footway': 'пішохідна доріжка', 'path': 'стежка', 'steps': 'сходи', 'service': 'внутрішньоквартальний проїзд',
            'pedestrian': 'пішохідна зона', 'track': 'ґрунтова дорога'}.get(hw, 'проїзд')

# ---------- пішохідний граф ----------
walk_ways = [(i, t, nds) for i, t, nds in WAYS if t.get('highway') in WALK and t.get('service') != 'parking_aisle'
             and t.get('access') not in ('private', 'no') and t.get('foot') != 'no']
use = collections.Counter()
for _, _, nds in walk_ways:
    for k, n in enumerate(nds):
        use[n] += 2 if k in (0, len(nds) - 1) else 1
edges, gnodes = [], set()
for wid, t, nds in walk_ways:
    seg = []
    for n in nds:
        if n not in NODES or not inside(*NODES[n]):
            if len(seg) > 1: edges.append((t, seg))
            seg = []; continue
        seg.append(n)
        if len(seg) > 1 and use[n] > 1:
            edges.append((t, seg)); seg = [n]
    if len(seg) > 1: edges.append((t, seg))
# об'єднати: кінці відрізків — вузли графа
for t, seg in edges: gnodes.add(seg[0]); gnodes.add(seg[-1])
adj = collections.defaultdict(set)
for t, seg in edges: adj[seg[0]].add(seg[-1]); adj[seg[-1]].add(seg[0])
# найбільша зв'язна компонента
comp, best = {}, None
for s in gnodes:
    if s in comp: continue
    stack, cur = [s], []
    comp[s] = s
    while stack:
        u = stack.pop(); cur.append(u)
        for v in adj[u]:
            if v not in comp: comp[v] = s; stack.append(v)
    if best is None or len(cur) > len(best): best = cur
keep = set(best)

nid = {}
def node_id(osm):
    if osm not in nid: nid[osm] = 'v' + str(len(nid))
    return nid[osm]

out_nodes, out_edges, seen = {}, [], set()
names_at = collections.defaultdict(set)
for t, seg in edges:
    a, b = seg[0], seg[-1]
    if a not in keep or a == b: continue
    pts = [proj(*NODES[n]) for n in seg]
    length = sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    if length < 1: continue
    ia, ib = node_id(a), node_id(b)
    key = (min(ia, ib), max(ia, ib), round(length))
    if key in seen: continue
    seen.add(key)
    hw = t.get('highway')
    acc = hw != 'steps' and t.get('wheelchair') != 'no' and t.get('surface') not in ('ground', 'dirt', 'grass', 'sand', 'mud', 'gravel')
    note = 'сходи' if hw == 'steps' else ('ґрунтове покриття' if not acc else '')
    eid = ia + '|' + ib
    if any(e['id'] == eid for e in out_edges): eid += '_' + str(len(out_edges))
    cls = 'major' if hw in MAJOR else 'minor' if hw in ('residential', 'living_street', 'unclassified') else 'serv' if hw == 'service' else 'steps' if hw == 'steps' else 'foot'
    out_edges.append({'id': eid, 'a': ia, 'b': ib, 'street': street_label(t), 'len': round(length), 'accessible': acc,
                      'lit': t.get('lit') != 'no' and hw not in ('path', 'track'), 'blocked': False, 'note': note, 'cls': cls,
                      'geom': [[round(x), round(y)] for x, y in pts]})
    for n in (a, b):
        if t.get('name'): names_at[n].add(short(t['name']))
for osm, i in nid.items():
    x, y = proj(*NODES[osm])
    nm = sorted(names_at[osm])
    pre = lambda q: q if q.startswith(('просп.', 'пров.')) or q.endswith('пров.') else 'вул. ' + q
    name = ' × '.join(nm[:2]) if len(nm) >= 2 else (pre(nm[0]) if nm else '')
    out_nodes[i] = {'id': i, 'x': round(x), 'y': round(y), 'name': name, 'street': bool(nm)}

def nearest_node(x, y, pred=lambda n: True):
    return min((n for n in out_nodes.values() if pred(n)), key=lambda n: (n['x'] - x) ** 2 + (n['y'] - y) ** 2)
# безіменні вузли: «двір біля <найближче назване перехрестя>»
named = [n for n in out_nodes.values() if n['name']]
for n in out_nodes.values():
    if not n['name']:
        m = min(named, key=lambda q: (q['x'] - n['x']) ** 2 + (q['y'] - n['y']) ** 2)
        d = math.dist((m['x'], m['y']), (n['x'], n['y']))
        n['name'] = 'двір, ' + str(int(round(d / 10) * 10)) + ' м від ' + m['name']

deg = collections.Counter()
for e in out_edges: deg[e['a']] += 1; deg[e['b']] += 1

# ---------- фон карти ----------
def poly(nds):
    pts = [NODES[n] for n in nds if n in NODES]
    if len(pts) < 3: return None
    if not any(inside(*p) for p in pts): return None
    return [[round(proj(*p)[0]), round(proj(*p)[1])] for p in pts]
buildings, green, water = [], [], []
by_id = {}
for wid, t, nds in WAYS:
    if 'building' in t:
        p = poly(nds)
        if p: buildings.append(p); by_id[wid] = (p, t)
    elif t.get('landuse') in ('grass', 'forest', 'meadow', 'recreation_ground', 'village_green') or t.get('natural') in ('wood', 'scrub', 'grassland') or t.get('leisure') in ('park', 'garden', 'pitch', 'playground'):
        p = poly(nds)
        if p: green.append(p)
    elif t.get('natural') == 'water' or t.get('landuse') == 'basin' or t.get('water'):
        p = poly(nds)
        if p: water.append(p)
    elif t.get('amenity') in ('school', 'kindergarten', 'university') or t.get('shop') == 'mall':
        p = poly(nds)
        if p: by_id[wid] = (p, t)

def centroid(p): return sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p)

# ---------- тестові укриття на реальних будівлях (статуси вигадані!) ----------
SH = [
    ('S1', 'А', '51981975', 'Укриття ДНЗ №45 «Калинка»', 'Найпростіше укриття (підвал)', 150, True, 'ramp', 'Пандус', 'Вхід з боку господарського двору, пандус', 'Управління освіти', 'Черговий', {'daysAgo': 25}, {'status': 'open', 'hoursAgo': 2, 'by': 'responsible'}, [], True),
    ('S2', 'Б', '44638434', 'Паркінг ТРЦ «Мегамолл»', 'Підземний паркінг (сховище)', 900, True, 'lift', 'Ліфт + пандус', 'З’їзд на підземний паркінг або ліфт у холі', 'Адміністрація ТРЦ', 'Служба охорони', {'daysAgo': 40}, {'status': 'open', 'hoursAgo': 1, 'by': 'responsible'}, [], True),
    ('S3', 'В', '385814002', 'Укриття ДонНУ ім. Стуса', 'Найпростіше укриття (підвал)', 300, False, 'stairs', 'Сходи (16)', 'Сходи з торця головного корпусу', 'ДонНУ ім. В. Стуса', 'Черговий корпусу', {'daysAgo': 60}, {'status': 'open', 'hoursAgo': 4, 'by': 'operator'}, [], True),
    ('S4', 'Г', '51982016', 'Укриття ДНЗ №75 «Бджілка»', 'Найпростіше укриття (підвал)', 90, False, 'stairs', 'Сходи (8)', 'Вхід через двір садка', 'Управління освіти', 'Завгосп', {'daysAgo': 120}, {'status': 'open', 'hoursAgo': 40, 'by': 'responsible'}, [], False),
    ('S5', 'Д', '107531679', 'ПРУ заводу «Кристал»', 'Протирадіаційне укриття', 400, True, 'ramp', 'Пандус', 'Прохідна з вул. Келецької, черговий охоронець', 'Підприємство «Кристал»', 'Служба охорони', {'daysAgo': 30}, {'status': 'open', 'hoursAgo': 3, 'by': 'responsible'}, [], True),
    ('S6', 'Е', '523638033', 'Укриття ТРЦ «Мир»', 'Найпростіше укриття (цокольний поверх)', 250, True, 'ramp', 'Пандус', 'Бічний вхід з боку паркінгу', 'Адміністрація ТРЦ', 'Черговий адміністратор', {'daysAgo': 90}, {'status': 'open', 'hoursAgo': 6, 'by': 'inspector'},
     [{'hoursAgo': 0.8, 'source': 'resident', 'claim': 'closed', 'text': 'Двері зачинені, ніхто не відчиняє'},
      {'hoursAgo': 0.5, 'source': 'resident', 'claim': 'closed', 'text': 'Зачинено, люди стоять біля входу'},
      {'hoursAgo': 0.3, 'source': 'resident', 'claim': 'closed', 'text': 'Досі зачинено'}], True),
    ('S7', 'Ж', None, 'Підвал житлового будинку', 'Невідомо (додано мешканцями)', 100, False, 'stairs', 'Сходи', 'Вхід з двору', 'не визначено', '—', None, {'status': 'unknown', 'hoursAgo': None, 'by': None}, [], False),
    ('S8', 'И', '1284961260', 'Укриття школи-гімназії №23', 'Найпростіше укриття (підвал)', 450, True, 'ramp', 'Пандус', 'Головний вхід школи, пандус праворуч', 'Управління освіти', 'Черговий', {'daysAgo': 15}, {'status': 'open', 'hoursAgo': 8, 'by': 'responsible'}, [], True),
    ('S9', 'К', '816109220', 'Укриття ДНЗ №11 «Країна мрій»', 'Найпростіше укриття (підвал)', 120, True, 'ramp', 'Пандус', 'Вхід з боку спортмайданчика', 'Управління освіти', 'Черговий', {'daysAgo': 200}, {'status': 'open', 'hoursAgo': 20, 'by': 'responsible'}, [], True),
]
shelters = []
sx, sy = proj(*START)
for sid, code, wid, name, typ, cap, acc, kind, label, notes, org, role, fit, ops, reps, sign in SH:
    if wid and wid in by_id: cx, cy = centroid(by_id[wid][0])
    else:  # житловий будинок ~250 м на північний захід від перехрестя
        cands = [centroid(p) for p, t in by_id.values() if t.get('building') in ('apartments', 'yes', 'residential')]
        cx, cy = min(cands, key=lambda c: (c[0] - (sx - 180)) ** 2 + (c[1] - (sy - 160)) ** 2)
    n = nearest_node(cx, cy, lambda q: deg[q['id']] >= 1)
    ns = nearest_node(cx, cy, lambda q: q['street'])
    rec = {'id': sid, 'code': code, 'name': name, 'address': 'поруч ' + ns['name'].split(' × ')[0], 'node': n['id'],
           'dx': round(cx - n['x']), 'dy': round(cy - n['y']), 'type': typ, 'capacity': cap, 'accessible': acc,
           'entrance': {'kind': kind, 'label': label, 'steps': 0 if acc else 12, 'widthM': 1.3 if acc else 0.9, 'notes': notes},
           'responsible': {'org': org, 'role': role, 'phone': '+380 00 000 00 ' + sid[1:].zfill(2)},
           'facilities': ['Вода', 'Освітлення'] + (['Туалет', 'Генератор'] if cap >= 200 else []),
           'fitness': {'status': 'fit', 'daysAgo': fit['daysAgo'], 'by': 'inspector'} if fit else {'status': 'unknown', 'daysAgo': None, 'by': None},
           'ops': ops, 'reports': reps, 'signage': sign}
    if sid == 'S6': rec['truthOpen'] = False
    # маркер не далі 70 м від вузла
    d = math.hypot(rec['dx'], rec['dy'])
    if d > 70: rec['dx'] = round(rec['dx'] * 70 / d); rec['dy'] = round(rec['dy'] * 70 / d)
    if d < 14: rec['dx'], rec['dy'] = 18, -18
    shelters.append(rec)

LM = [('Кристал', 49.22445, 28.42870), ('Зуп. «Вул. 600-річчя»', 49.22507, 28.42672), ('Зуп. «Келецька»', 49.22538, 28.42620),
      ('Сільпо', 49.22800, 28.42818), ('Грош', 49.22445, 28.42800), ('VARUS', 49.22455, 28.41892), ('Зуп. «Мегамолл»', 49.22760, 28.42580)]
landmarks = []
for name, la, lo in LM:
    x, y = proj(la, lo)
    landmarks.append({'name': name, 'node': nearest_node(x, y, lambda q: q['street'] and deg[q['id']] >= 3)['id']})
start = nearest_node(sx, sy, lambda q: '600' in q['name'] and 'Келецька' in q['name'])

# демо-перекриття: відрізок вул. 600-річчя на південь від перехрестя
cand = [e for e in out_edges if '600' in e['street'] and start['id'] not in (e['a'], e['b'])]
cand.sort(key=lambda e: math.dist((out_nodes[e['a']]['x'], out_nodes[e['a']]['y']), (start['x'], start['y'] + 220)))
if cand: cand[0]['blocked'] = True; cand[0]['note'] = 'Пошкодження після удару — прохід закрито'

# назви вулиць для підписів: найдовший відрізок кожної назви
labels = {}
for e in out_edges:
    if e['street'].startswith(('вул.', 'просп.', 'пров.')) and (e['street'] not in labels or e['len'] > labels[e['street']]['len']):
        labels[e['street']] = e
street_labels = [{'text': k, 'geom': v['geom']} for k, v in labels.items()]

data = {'town': 'Вінниця, район вул. 600-річчя × Келецька (дані OSM)', 'osm': True, 'W': W, 'H': H, 'start': start['id'],
        'demoClosed': 'S3', 'closedLabel': 'ДонНУ', 'dupFlow': 8, 'nodes': out_nodes, 'edges': out_edges, 'shelters': shelters, 'landmarks': landmarks,
        'geo': {'buildings': buildings, 'green': green, 'water': water, 'labels': street_labels},
        'signMinDegree': 3, 'signRadius': 600,
        'attribution': '© OpenStreetMap contributors (ODbL). Укриття та їхні статуси — тестові, вигадані для демонстрації.'}
with open(DST, 'w', encoding='utf-8') as f:
    f.write('/* Згенеровано tools/osm_to_data.py з даних OpenStreetMap (© OpenStreetMap contributors, ODbL).\n'
            ' * Укриття розміщено на реальних будівлях, але СТАТУСИ ВИГАДАНІ — це тестовий сценарій, а не офіційний перелік. */\n')
    f.write('(function(G){G.SP_DATA_VIN=' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';})(typeof window!=="undefined"?window:globalThis);\n')
print('nodes', len(out_nodes), 'edges', len(out_edges), 'buildings', len(buildings), 'green', len(green), 'water', len(water), 'W,H', W, H, 'start', start['name'])
print('dec>=3', sum(1 for n in out_nodes if deg[n] >= 3))
for s in shelters: print(s['id'], s['name'], out_nodes[s['node']]['name'])
print([ (l['name'], out_nodes[l['node']]['name']) for l in landmarks])
print('blocked', [ (e['street'], out_nodes[e['a']]['name'], out_nodes[e['b']]['name']) for e in out_edges if e['blocked']])
