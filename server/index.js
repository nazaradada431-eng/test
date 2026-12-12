import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' || process.env.DATABASE_URL.includes('sslmode=require')
    ? { rejectUnauthorized: false } : undefined
});

app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000
};
const signToken = user => jwt.sign(
  { sub: user.id, email: user.email, role: user.role },
  JWT_SECRET,
  { expiresIn: '7d' }
);
function auth(req, res, next) {
  const token = req.cookies.sp_session;
  if (!token) return res.status(401).json({ error: 'Потрібна авторизація' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.clearCookie('sp_session', { path: '/' });
    return res.status(401).json({ error: 'Сесія завершилася. Увійдіть знову.' });
  }
}
const admin = (req, res, next) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Доступ лише для адміністратора' });
  next();
};
const validCoords = (lat, lon) =>
  Number.isFinite(Number(lat)) && Number(lat) >= -90 && Number(lat) <= 90 &&
  Number.isFinite(Number(lon)) && Number(lon) >= -180 && Number(lon) <= 180;
const safeUser = u => ({ id: u.id, email: u.email, role: u.role });

app.post('/api/auth/register', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Некоректна email-адреса' });
    if (password.length < 8) return res.status(400).json({ error: 'Пароль має містити щонайменше 8 символів' });
    const role = 'resident';
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      'INSERT INTO app_users(email,password_hash,role) VALUES($1,$2,$3) RETURNING id,email,role',
      [email, hash, role]
    );
    res.cookie('sp_session', signToken(rows[0]), cookieOptions).json({ user: safeUser(rows[0]) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ця email-адреса вже зареєстрована' });
    console.error(e); res.status(500).json({ error: 'Не вдалося створити обліковий запис' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const { rows } = await pool.query('SELECT id,email,password_hash,role FROM app_users WHERE email=$1', [email]);
    if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash)))
      return res.status(401).json({ error: 'Неправильна email-адреса або пароль' });
    res.cookie('sp_session', signToken(rows[0]), cookieOptions).json({ user: safeUser(rows[0]) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Помилка входу' }); }
});

app.get('/api/auth/me', (req, res) => {
  try {
    const token = req.cookies.sp_session;
    if (!token) return res.json({ user: null });
    const u = jwt.verify(token, JWT_SECRET);
    res.json({ user: { id: u.sub, email: u.email, role: u.role } });
  } catch { res.clearCookie('sp_session', { path: '/' }); res.json({ user: null }); }
});
app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('sp_session', { path: '/' }).json({ ok: true });
});

// Residents see approved records and their own pending obstacle reports.
// Administrators see every record, including pending submissions.
app.get('/api/objects', async (req, res) => {
  try {
    let user = null;
    try { if (req.cookies.sp_session) user = jwt.verify(req.cookies.sp_session, JWT_SECRET); } catch {}
    const { rows } = await pool.query(
      `SELECT id,type,trust_level,latitude,longitude,city,street,approved,rejected,submitted_by,created_at
       FROM map_objects
       WHERE (approved=TRUE AND rejected=FALSE) OR ($1::uuid IS NOT NULL AND submitted_by=$1)
          OR $2::boolean=TRUE
       ORDER BY created_at DESC`,
      [user?.sub || null, user?.role === 'admin']
    );
    res.json({ objects: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося завантажити об’єкти' }); }
});

// A resident may submit an obstacle. It remains private until admin approval.
app.post('/api/objects/obstacles', auth, async (req, res) => {
  const { latitude, longitude, city, street } = req.body;
  if (!validCoords(latitude, longitude) || !String(city || '').trim() || !String(street || '').trim())
    return res.status(400).json({ error: 'Потрібні координати, місто та вулиця' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO map_objects(type,latitude,longitude,city,street,approved,submitted_by)
       VALUES('obstacle',$1,$2,$3,$4,FALSE,$5)
       RETURNING id,type,latitude,longitude,city,street,approved,submitted_by,created_at`,
      [latitude, longitude, String(city).trim(), String(street).trim(), req.user.sub]
    );
    res.status(201).json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося надіслати повідомлення' }); }
});

// Shelter and sign records are created/maintained by administrators.
app.post('/api/objects', auth, admin, async (req, res) => {
  const { type, latitude, longitude, trust_level, city, street } = req.body;
  if (!['shelter', 'sign'].includes(type) || !validCoords(latitude, longitude))
    return res.status(400).json({ error: 'Некоректний тип або координати' });
  if (type === 'shelter' && !['low', 'medium', 'high'].includes(trust_level))
    return res.status(400).json({ error: 'Для укриття вкажіть low, medium або high' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO map_objects(type,trust_level,latitude,longitude,approved,submitted_by)
       VALUES($1,$2,$3,$4,TRUE,$5)
       RETURNING id,type,trust_level,latitude,longitude,approved,created_at`,
      [type, type === 'shelter' ? trust_level : null, latitude, longitude, req.user.sub]
    );
    res.status(201).json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося створити об’єкт' }); }
});

app.get('/api/admin/obstacles', auth, admin, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT o.id,o.latitude,o.longitude,o.city,o.street,o.created_at,o.submitted_by,u.email AS submitter_email
       FROM map_objects o LEFT JOIN app_users u ON u.id=o.submitted_by
       WHERE o.type='obstacle' AND o.approved=FALSE AND o.rejected=FALSE
       ORDER BY o.created_at ASC`
    );
    res.json({ applications: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося завантажити заявки' }); }
});

app.patch('/api/objects/:id/approval', auth, admin, async (req, res) => {
  const approved = req.body.approved === true;
  try {
    const { rows } = await pool.query(
      `UPDATE map_objects SET approved=$1, rejected=NOT $1 WHERE id=$2 AND type='obstacle'
       RETURNING id,type,latitude,longitude,city,street,approved,rejected,submitted_by,created_at`,
      [approved, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Повідомлення не знайдено' });
    res.json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося змінити статус' }); }
});

app.patch('/api/objects/:id/trust', auth, admin, async (req, res) => {
  const level = req.body.trust_level;
  if (!['low', 'medium', 'high'].includes(level)) return res.status(400).json({ error: 'Некоректний рівень довіри' });
  try {
    const { rows } = await pool.query(
      `UPDATE map_objects SET trust_level=$1 WHERE id=$2 AND type='shelter'
       RETURNING id,type,trust_level,latitude,longitude`,
      [level, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Укриття не знайдено' });
    res.json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося оновити рівень довіри' }); }
});

app.delete('/api/objects/:id', auth, admin, async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM map_objects WHERE id=$1 AND type=\'obstacle\'', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Повідомлення не знайдено' });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося видалити повідомлення' }); }
});

app.get('/admin', (req, res) => {
  try {
    const token = req.cookies.sp_session;
    if (!token) return res.status(401).send('Потрібно увійти в акаунт адміністратора. <a href="/">На головну</a>');
    const u = jwt.verify(token, JWT_SECRET);
    if (u.role !== 'admin') return res.status(403).send('Доступ заборонено. <a href="/">На головну</a>');
    return res.sendFile(path.join(root, 'admin.html'));
  } catch { return res.status(401).send('Сесія завершилася. <a href="/">На головну</a>'); }
});
app.use(express.static(root, { index: 'index.html' }));
app.get('*', (_req, res) => res.sendFile(path.join(root, 'index.html')));
async function start() {
  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = String(process.env.ADMIN_PASSWORD || '');
  if (adminEmail && adminPassword) {
    if (adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must contain at least 12 characters');
    const hash = await bcrypt.hash(adminPassword, 12);
    await pool.query(
      `INSERT INTO app_users(email,password_hash,role) VALUES($1,$2,'admin')
       ON CONFLICT(email) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin'`,
      [adminEmail, hash]
    );
    console.log(`Адміністратор налаштований: ${adminEmail}`);
  } else {
    console.warn('ADMIN_EMAIL / ADMIN_PASSWORD не задані: адмін-акаунт не створено');
  }
  app.listen(PORT, () => console.log(`SafePoint API запущено: http://localhost:${PORT}`));
}
start().catch(error => { console.error('Не вдалося запустити SafePoint API', error); process.exit(1); });
