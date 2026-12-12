/* SafePoint PostgreSQL integration */
(() => {
  const A = window.SP_APP;
  if (!A || window.SP_MAP !== 'vin') return;
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const api = async (url, options = {}) => {
    const r = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Помилка запиту');
    return data;
  };
  const bounds = { lon0: 28.4166, lat0: 49.2196, lon1: 28.4356, lat1: 49.2306 };
  const toXY = o => ({
    x: (Number(o.longitude) - bounds.lon0) / (bounds.lon1 - bounds.lon0) * A.D.W,
    y: (bounds.lat1 - Number(o.latitude)) / (bounds.lat1 - bounds.lat0) * A.D.H
  });
  const toGeo = (x, y) => ({
    latitude: bounds.lat1 - y / A.D.H * (bounds.lat1 - bounds.lat0),
    longitude: bounds.lon0 + x / A.D.W * (bounds.lon1 - bounds.lon0)
  });
  let user = null, objects = [], reportMode = false, createType = null;
  const dbBlocked = new Set();
  const markerLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  markerLayer.setAttribute('class', 'db-objects');
  A.map.svg.appendChild(markerLayer);

  const style = document.createElement('style');
  style.textContent = `
    .db-objects{pointer-events:auto}.db-marker{cursor:pointer;stroke:#fff;stroke-width:2}
    .db-shelter{fill:#16a34a}.db-shelter.low{fill:#dc2626}.db-shelter.medium{fill:#d97706}
    .db-sign{fill:#2563eb}.db-obstacle{fill:#dc2626}.db-pending{fill:#d97706}
    .sp-dbbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0}
    .sp-dbbar button,.sp-dbbar select{font:inherit}.sp-dbpanel{position:fixed;z-index:10010;right:16px;top:76px;width:min(390px,calc(100vw - 32px));max-height:75vh;overflow:auto;background:#fff;color:#172033;border:1px solid #dbe2ec;border-radius:14px;padding:14px;box-shadow:0 12px 40px #0003}
    .sp-dbpanel[hidden],.sp-auth[hidden]{display:none}.sp-dbpanel h3{margin:0 0 10px}.sp-dbrow{padding:10px 0;border-top:1px solid #e5e7eb;font-size:13px}
    .sp-dbrow button,.sp-dbbar button{border:0;border-radius:8px;padding:7px 10px;background:#e8eef8;cursor:pointer;margin:3px}
    .sp-dbbar .primary,.sp-dbrow .primary{background:#183b72;color:white}
    .sp-auth{position:fixed;inset:0;z-index:10020;background:#07132999;display:grid;place-items:center;padding:16px}
    .sp-authbox{width:min(380px,100%);background:white;color:#172033;border-radius:16px;padding:20px}
    .sp-authbox input{display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:11px;border:1px solid #ccd5e2;border-radius:8px}
    .sp-authbox button{margin:5px 5px 0 0;padding:9px 12px;border:0;border-radius:8px;cursor:pointer}
    .sp-dbstatus{font-size:12px;color:#64748b}
  `;
  document.head.appendChild(style);

  const bar = document.createElement('div');
  bar.className = 'sp-dbbar';
  bar.innerHTML = `<span class="sp-dbstatus" id="spDbStatus">База даних: підключення…</span>
    <button id="spAuthBtn">Увійти</button><button id="spReportBtn" class="primary">Повідомити про перешкоду</button>
    <button id="spCreateBtn" hidden>Додати укриття / знак</button><button id="spAdminBtn" hidden>Адмін-панель</button>`;
  document.querySelector('main').prepend(bar);

  const panel = document.createElement('aside');
  panel.className = 'sp-dbpanel'; panel.hidden = true;
  panel.innerHTML = `<h3>Модерація перешкод</h3><div id="spPendingList"></div><p class="sp-dbstatus">Щоб змінити довіру до укриття, натисніть його маркер на карті.</p><button id="spPanelClose">Закрити</button>`;
  document.body.appendChild(panel);

  const authBox = document.createElement('div');
  authBox.className = 'sp-auth'; authBox.hidden = true;
  authBox.innerHTML = `<div class="sp-authbox"><h3 id="spAuthTitle">Вхід у SafePoint</h3>
    <input id="spEmail" type="email" autocomplete="email" placeholder="Email">
    <input id="spPassword" type="password" autocomplete="current-password" placeholder="Пароль (від 8 символів)">
    <div id="spAuthError" role="alert" style="color:#b91c1c;font-size:13px"></div>
    <button class="primary" id="spAuthSubmit">Увійти</button><button id="spAuthSwitch">Створити акаунт</button><button id="spAuthClose">Скасувати</button>
  </div>`;
  document.body.appendChild(authBox);
  let registerMode = false;

  const setStatus = t => { $('#spDbStatus').textContent = t; };
  function authUI() {
    $('#spAuthBtn').textContent = user ? `${user.email} · Вийти` : 'Увійти';
    $('#spAdminBtn').hidden = user?.role !== 'admin';
    $('#spCreateBtn').hidden = user?.role !== 'admin';
    $('#spReportBtn').textContent = user ? 'Повідомити про перешкоду' : 'Увійти, щоб повідомити';
  }
  async function refreshObjects() {
    const data = await api('/api/objects');
    objects = data.objects || [];
    renderObjects();
    renderPending();
  }
  function closestNode(x, y) {
    return Object.values(A.N).reduce((best, n) =>
      Math.hypot(n.x-x,n.y-y) < Math.hypot(best.x-x,best.y-y) ? n : best);
  }
  function nearestEdge(x, y) {
    let best = null, dist = Infinity;
    A.D.edges.forEach(e => {
      const pts = e.geom || [[A.N[e.a].x,A.N[e.a].y],[A.N[e.b].x,A.N[e.b].y]];
      for (let i=1;i<pts.length;i++) {
        const [ax,ay]=pts[i-1], [bx,by]=pts[i], dx=bx-ax,dy=by-ay;
        const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1)));
        const d=Math.hypot(x-ax-t*dx,y-ay-t*dy);
        if(d<dist){dist=d;best=e;}
      }
    });
    return { edge: best, distance: dist };
  }
  function applyDbShelters() {
    const template = A.S().shelters[0];
    objects.filter(o => o.type === 'shelter').forEach(o => {
      let s=A.S().shelters.find(x=>x.dbId===o.id);
      if(!s){
        const p=toXY(o), n=closestNode(p.x,p.y);
        s=JSON.parse(JSON.stringify(template));
        s.id='db-'+o.id; s.dbId=o.id; s.code='DB-'+o.id.slice(0,6);
        s.name='Укриття '+o.id.slice(0,8); s.address='Додано до бази даних';
        s.node=n.id; s.dx=p.x-n.x; s.dy=p.y-n.y; s.signage=false;
        A.S().shelters.push(s);
      }
      s.reports=[];
      if(o.trust_level==='low'){
        s.fitness.status='unknown'; s.fitness.daysAgo=0;
      } else {
        s.fitness.status='fit'; s.fitness.daysAgo=0;
        s.ops={status:'open',hoursAgo:o.trust_level==='medium'?1:0,by:'inspector'};
        if(o.trust_level==='medium'){
          s.reports=Array.from({length:5},()=>({hoursAgo:0.1,source:'resident',claim:'closed',text:'Рівень довіри medium з бази даних'}));
        }
      }
    });
  }
  function renderObjects() {
    dbBlocked.forEach(id => A.S().blocked.delete(id));
    dbBlocked.clear();
    applyDbShelters();
    let html='';
    objects.forEach(o=>{
      if(o.type==='obstacle' && o.rejected) return;
      const p=toXY(o);
      if(!Number.isFinite(p.x)||!Number.isFinite(p.y)) return;
      if(o.type==='shelter'){
        const level=o.trust_level||'low';
        html+=`<g data-db-id="${esc(o.id)}"><circle class="db-marker db-shelter ${level}" cx="${p.x}" cy="${p.y}" r="9"><title>Укриття · ${level}</title></circle><text x="${p.x+10}" y="${p.y-9}" font-size="12" fill="#172033">У</text></g>`;
      } else if(o.type==='sign'){
        html+=`<g data-db-id="${esc(o.id)}"><rect class="db-marker db-sign" x="${p.x-6}" y="${p.y-6}" width="12" height="12" rx="2"><title>Знак</title></rect></g>`;
      } else if(o.type==='obstacle'){
        const approved=!!o.approved;
        html+=`<g data-db-id="${esc(o.id)}"><path class="db-marker ${approved?'db-obstacle':'db-pending'}" d="M ${p.x} ${p.y-9} L ${p.x+8} ${p.y+7} L ${p.x-8} ${p.y+7} Z"><title>${approved?'Підтверджена перешкода':'Очікує підтвердження'}</title></path></g>`;
        if(approved){
          const hit=nearestEdge(p.x,p.y);
          if(hit.edge && hit.distance<38) { A.S().blocked.add(hit.edge.id); dbBlocked.add(hit.edge.id); }
        }
      }
    });
    markerLayer.innerHTML=html;
    A.refresh();
  }
  function renderPending() {
    const pending=objects.filter(o=>o.type==='obstacle' && !o.approved && !o.rejected);
    $('#spPendingList').innerHTML = pending.length ? pending.map(o=>`<div class="sp-dbrow">
      <b>${esc(o.street)}, ${esc(o.city)}</b><br><span class="sp-dbstatus">${esc(o.id)} · ${new Date(o.created_at).toLocaleString('uk-UA')}</span><br>
      ${o.submitted_by===user?.id?'Ваше повідомлення':'Повідомлення мешканця'}
      ${user?.role==='admin'?`<div><button class="primary" data-approve="${esc(o.id)}">Схвалити</button><button data-reject="${esc(o.id)}">Видалити</button></div>`:''}
    </div>`).join('') : '<p>Немає повідомлень, що очікують перевірки.</p>';
  }

  $('#spAuthBtn').onclick = async () => {
    if(user){
      await api('/api/auth/logout',{method:'POST'});
      user=null; await refreshObjects(); authUI(); setStatus('База даних: підключено · гість');
    } else { authBox.hidden=false; $('#spAuthError').textContent=''; }
  };
  $('#spAuthSwitch').onclick=()=>{
    registerMode=!registerMode;
    $('#spAuthTitle').textContent=registerMode?'Реєстрація':'Вхід у SafePoint';
    $('#spAuthSubmit').textContent=registerMode?'Зареєструватися':'Увійти';
    $('#spAuthSwitch').textContent=registerMode?'У мене вже є акаунт':'Створити акаунт';
  };
  $('#spAuthClose').onclick=()=>authBox.hidden=true;
  $('#spAuthSubmit').onclick=async()=>{
    try{
      const email=$('#spEmail').value.trim(),password=$('#spPassword').value;
      const result=await api(registerMode?'/api/auth/register':'/api/auth/login',{method:'POST',body:JSON.stringify({email,password})});
      user=result.user; authBox.hidden=true; authUI(); await refreshObjects();
      setStatus(`База даних: підключено · ${user.role==='admin'?'адміністратор':'користувач'}`);
    }catch(e){$('#spAuthError').textContent=e.message;}
  };
  $('#spAdminBtn').onclick=()=>{ window.location.href='/admin'; };
  $('#spCreateBtn').onclick=()=>{
    const kind=prompt('Що додати? Введіть shelter або sign','shelter');
    if(!['shelter','sign'].includes(kind))return;
    createType=kind;
    A.toast('Натисніть на карту, щоб поставити об’єкт');
  };
  $('#spPanelClose').onclick=()=>panel.hidden=true;
  panel.addEventListener('click',async e=>{
    const id=e.target.dataset.approve||e.target.dataset.reject;
    if(!id)return;
    try{
      if(e.target.dataset.reject){
        await api(`/api/objects/${encodeURIComponent(id)}/approval`,{method:'PATCH',body:JSON.stringify({decision:'rejected'})});
      } else {
        await api(`/api/objects/${encodeURIComponent(id)}/approval`,{method:'PATCH',body:JSON.stringify({decision:'approved'})});
      }
      await refreshObjects(); setStatus('Статус повідомлення оновлено');
    }catch(err){A.toast(err.message);}
  });
  $('#spReportBtn').onclick=()=>{
    if(!user){authBox.hidden=false;return;}
    if(reportMode){reportMode=false;$('#spReportBtn').textContent='Повідомити про перешкоду';A.toast('Режим повідомлення вимкнено');}
    else{reportMode=true;$('#spReportBtn').textContent='Оберіть місце на карті…';A.toast('Натисніть на місце перешкоди на карті');}
  };
  A.map.svg.addEventListener('click',async e=>{
    const marker=e.target.closest('[data-db-id]');
    if(marker && user?.role==='admin'){
      const obj=objects.find(o=>o.id===marker.dataset.dbId);
      if(obj?.type==='shelter'){
        const level=prompt('Рівень довіри: low, medium або high',obj.trust_level||'low');
        if(['low','medium','high'].includes(level)){
          try{await api(`/api/objects/${encodeURIComponent(obj.id)}/trust`,{method:'PATCH',body:JSON.stringify({trust_level:level})});await refreshObjects();}
          catch(err){A.toast(err.message);}
        }
      }
      return;
    }
    if(!reportMode && !createType)return;
    if(marker)return;
    const pt=A.map.svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;
    const p=pt.matrixTransform(A.map.svg.getScreenCTM().inverse());
    const geo=toGeo(p.x,p.y);
    try{
      if(createType){
        const payload={...geo,type:createType};
        if(createType==='shelter'){
          const level=prompt('Рівень довіри: low, medium або high','low');
          if(!['low','medium','high'].includes(level)){createType=null;return;}
          payload.trust_level=level;
        }
        await api('/api/objects',{method:'POST',body:JSON.stringify(payload)});
        createType=null;A.toast('Об’єкт додано до бази даних');
      } else {
        const city=prompt('Місто','Вінниця'); if(!city){reportMode=false;return;}
        const street=prompt('Вулиця або найближчий орієнтир'); if(!street){reportMode=false;return;}
        await api('/api/objects/obstacles',{method:'POST',body:JSON.stringify({...geo,city,street})});
        A.toast('Повідомлення надіслано. Воно з’явиться на карті після перевірки адміністратором.');
        reportMode=false;$('#spReportBtn').textContent='Повідомити про перешкоду';
      }
      await refreshObjects();
    }catch(err){A.toast(err.message);reportMode=false;createType=null;$('#spReportBtn').textContent='Повідомити про перешкоду';}
  });
  async function init(){
    try{
      const me=await api('/api/auth/me');
      user=me.user;
      await refreshObjects();
      authUI();setStatus(`База даних: підключено · ${user?(user.role==='admin'?'адміністратор':'користувач'):'гість'}`);
    }catch(e){setStatus('База даних: немає з’єднання з API');A.toast('Не вдалося підключитися до бази даних');}
  }
  init();
})();
