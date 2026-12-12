(() => {
  const list = document.querySelector('#list');
  const count = document.querySelector('#count');
  const login = document.querySelector('#login');
  const content = document.querySelector('#adminContent');
  const loginForm = document.querySelector('#loginForm');
  const loginError = document.querySelector('#loginError');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Помилка запиту');
    return data;
  }
  function showAdmin() { login.classList.add('hidden'); content.classList.remove('hidden'); load(); }
  async function checkSession() {
    try { await api('/api/admin/session'); showAdmin(); } catch { login.classList.remove('hidden'); content.classList.add('hidden'); }
  }
  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = loginForm.querySelector('button'); button.disabled = true;
    loginError.classList.add('hidden');
    try {
      await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: document.querySelector('#adminPassword').value }) });
      document.querySelector('#adminPassword').value = '';
      showAdmin();
    } catch (error) { loginError.textContent = error.message; loginError.classList.remove('hidden'); }
    finally { button.disabled = false; }
  });
  async function load() {
    try {
      const { applications } = await api('/api/admin/obstacles');
      count.textContent = `Очікують перевірки: ${applications.length}`;
      if (!applications.length) { list.innerHTML = '<div class="empty">Нових заявок немає.</div>'; return; }
      list.innerHTML = applications.map(item => `<article class="item" data-id="${esc(item.id)}">
        <h2>${esc(item.street)}, ${esc(item.city)}</h2>
        <div class="meta">Надіслано: ${new Date(item.created_at).toLocaleString('uk-UA')}</div>
        <div class="meta coords">Координати: ${Number(item.latitude).toFixed(6)}, ${Number(item.longitude).toFixed(6)}</div>
        <div class="actions"><button class="approve" data-decision="approved">Підтвердити перешкоду</button><button class="reject" data-decision="rejected">Відхилити заявку</button></div>
      </article>`).join('');
    } catch (error) { list.innerHTML = `<div class="error">${esc(error.message)}</div>`; }
  }
  list.addEventListener('click', async event => {
    const button = event.target.closest('button[data-decision]');
    if (!button) return;
    const item = button.closest('[data-id]');
    const decision = button.dataset.decision;
    const question = decision === 'approved' ? 'Підтвердити, що за вказаними координатами справді є перешкода? Після цього вона стане видимою всім.' : 'Відхилити цю заявку?';
    if (!confirm(question)) return;
    button.disabled = true;
    try { await api(`/api/objects/${encodeURIComponent(item.dataset.id)}/approval`, { method: 'PATCH', body: JSON.stringify({ decision }) }); await load(); }
    catch (error) { alert(error.message); button.disabled = false; }
  });
  checkSession();
})();
