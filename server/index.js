import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
if (JWT_SECRET.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
if (ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must contain at least 12 characters');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' || process.env.DATABASE_URL.includes('sslmode=require')
    ? { rejectUnauthorized: false } : undefined
});
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

const adminCookie = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: 8 * 60 * 60 * 1000 };
const reporterCookie = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 365 * 24 * 60 * 60 * 1000 };
const hashToken = value => crypto.createHash('sha256').update(value).digest('hex');
const validCoords = (lat, lon) => Number.isFinite(Number(lat)) && Number(lat) >= -90 && Number(lat) <= 90 && Number.isFinite(Number(lon)) && Number(lon) >= -180 && Number(lon) <= 180;

function adminAuth(req, res, next) {
  try {
    const payload = jwt.verify(req.cookies.sp_admin || '', JWT_SECRET);
    if (payload.role !== 'admin') throw new Error('Not admin');
    req.admin = true;
    next();
  } catch {
    res.clearCookie('sp_admin', { path: '/' });
    return res.status(401).json({ error: 'Потрібен пароль адміністратора' });
  }
}

app.post('/api/admin/login', (req, res) => {
  const password = String(req.body.password || '');
  const a = Buffer.from(password), b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Неправильний пароль адміністратора' });
  const token = jwt.sign({ role: 'admin' }, JWT_SECRET, { expiresIn: '8h' });
  res.cookie('sp_admin', token, adminCookie).json({ ok: true });
});
app.get('/api/admin/session', adminAuth, (_req, res) => res.json({ authenticated: true }));
app.post('/api/admin/logout', (_req, res) => res.clearCookie('sp_admin', { path: '/' }).json({ ok: true }));

app.get('/api/objects', async (req, res) => {
  try {
    const reporterToken = req.cookies.sp_reporter;
    const reporterHash = reporterToken && /^[a-f0-9]{64}$/.test(reporterToken) ? hashToken(reporterToken) : null;
    let isAdmin = false;
    try { isAdmin = jwt.verify(req.cookies.sp_admin || '', JWT_SECRET).role === 'admin'; } catch {}
    const { rows } = await pool.query(
      `SELECT id,type,trust_level,latitude,longitude,city,street,approved,rejected,created_at
       FROM map_objects
       WHERE (approved=TRUE AND rejected=FALSE) OR ($1::text IS NOT NULL AND reporter_token_hash=$1) OR $2::boolean=TRUE
       ORDER BY created_at DESC`, [reporterHash, isAdmin]
    );
    res.json({ objects: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося завантажити об’єкти' }); }
});

// Anonymous submissions use a private browser cookie, not an account.
app.post('/api/objects/obstacles', async (req, res) => {
  const { latitude, longitude, city, street } = req.body;
  if (!validCoords(latitude, longitude) || !String(city || '').trim() || !String(street || '').trim()) return res.status(400).json({ error: 'Потрібні координати, місто та вулиця' });
  try {
    let reporterToken = req.cookies.sp_reporter;
    if (!reporterToken || !/^[a-f0-9]{64}$/.test(reporterToken)) {
      reporterToken = crypto.randomBytes(32).toString('hex');
      res.cookie('sp_reporter', reporterToken, reporterCookie);
    }
    const { rows } = await pool.query(
      `INSERT INTO map_objects(type,latitude,longitude,city,street,approved,submitted_by,reporter_token_hash)
       VALUES('obstacle',$1,$2,$3,$4,FALSE,NULL,$5)
       RETURNING id,type,latitude,longitude,city,street,approved,created_at`,
      [latitude, longitude, String(city).trim(), String(street).trim(), hashToken(reporterToken)]
    );
    res.status(201).json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося надіслати повідомлення' }); }
});

app.post('/api/objects', adminAuth, async (req, res) => {
  const { type, latitude, longitude, trust_level } = req.body;
  if (!['shelter', 'sign'].includes(type) || !validCoords(latitude, longitude)) return res.status(400).json({ error: 'Некоректний тип або координати' });
  if (type === 'shelter' && !['low', 'medium', 'high'].includes(trust_level)) return res.status(400).json({ error: 'Для укриття вкажіть low, medium або high' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO map_objects(type,trust_level,latitude,longitude,approved,submitted_by)
       VALUES($1,$2,$3,$4,TRUE,NULL) RETURNING id,type,trust_level,latitude,longitude,approved,created_at`,
      [type, type === 'shelter' ? trust_level : null, latitude, longitude]
    );
    res.status(201).json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося створити об’єкт' }); }
});

app.get('/api/admin/obstacles', adminAuth, async (_req, res) => {
  try {
    const { rows } = await pool.query(`SELECT id,latitude,longitude,city,street,created_at FROM map_objects WHERE type='obstacle' AND approved=FALSE AND rejected=FALSE ORDER BY created_at ASC`);
    res.json({ applications: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося завантажити заявки' }); }
});
app.patch('/api/objects/:id/approval', adminAuth, async (req, res) => {
  const decision = req.body.decision;
  if (!['approved', 'rejected'].includes(decision)) return res.status(400).json({ error: 'Некоректне рішення' });
  const approved = decision === 'approved';
  try {
    const { rows } = await pool.query(`UPDATE map_objects SET approved=$1,rejected=$2 WHERE id=$3 AND type='obstacle' RETURNING id,type,latitude,longitude,city,street,approved,rejected,created_at`, [approved, !approved, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Заявку не знайдено' });
    res.json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося змінити статус' }); }
});
app.patch('/api/objects/:id/trust', adminAuth, async (req, res) => {
  const level = req.body.trust_level;
  if (!['low', 'medium', 'high'].includes(level)) return res.status(400).json({ error: 'Некоректний рівень довіри' });
  try {
    const { rows } = await pool.query(`UPDATE map_objects SET trust_level=$1 WHERE id=$2 AND type='shelter' RETURNING id,type,trust_level,latitude,longitude`, [level, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Укриття не знайдено' });
    res.json({ object: rows[0] });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося оновити рівень довіри' }); }
});
app.delete('/api/objects/:id', adminAuth, async (req, res) => {
  try {
    const { rowCount } = await pool.query("DELETE FROM map_objects WHERE id=$1 AND type='obstacle'", [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Заявку не знайдено' });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Не вдалося видалити заявку' }); }
});

app.get('/admin', (_req, res) => res.sendFile(path.join(root, 'admin.html')));
app.use(express.static(root, { index: 'index.html' }));
app.get('*', (_req, res) => res.sendFile(path.join(root, 'index.html')));
app.listen(PORT, () => console.log(`SafePoint API запущено: http://localhost:${PORT}`));
