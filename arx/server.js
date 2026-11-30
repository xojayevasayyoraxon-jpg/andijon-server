'use strict';
/**
 * Andijon Kvartira — server (API).
 * Hech qanday tashqi kutubxona kerak emas: faqat Node.js >= 22.13.
 * Ma’lumotlar: SQLite (DATA_DIR/app.db), rasmlar: DATA_DIR/uploads.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const DISTRICTS = ['Andijon shahri', 'Xonobod shahri', 'Andijon tumani', 'Asaka', 'Baliqchi', 'Bo‘z', 'Buloqboshi', 'Izboskan', 'Jalaquduq', 'Xo‘jaobod', 'Qo‘rg‘ontepa', 'Marhamat', 'Oltinko‘l', 'Paxtaobod', 'Shahrixon', 'Ulug‘nor'];
const FURN = ['Mebelli', 'Qisman mebelli', 'Mebelsiz'];
const DEP = ['Yo‘q', '1 oylik', '2 oylik', 'Kelishiladi'];
const UT = ['Ijarachi to‘laydi', 'Egasi to‘laydi', 'Kelishiladi'];
const TM = ['Qisqa muddat (1–3 oy)', '6 oydan', '1 yildan', 'Kelishiladi'];
const AM = ['Konditsioner', 'Internet', 'Avto turargoh', 'Kir yuvish mashinasi', 'Muzlatgich', 'Balkon'];
const RL = ['Bolali oilaga mumkin', 'Uy hayvonlari mumkin'];
const MAX_IMG = 700 * 1024;

fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS listings(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, district TEXT NOT NULL, mahalla TEXT, address TEXT NOT NULL,
  price INTEGER NOT NULL, rooms INTEGER NOT NULL, area INTEGER NOT NULL, floor TEXT NOT NULL,
  furnished TEXT, deposit TEXT, utilities TEXT, term TEXT, amenities TEXT, rules TEXT,
  description TEXT NOT NULL, phone TEXT NOT NULL, telegram TEXT, images TEXT,
  featured INTEGER DEFAULT 0, rented INTEGER DEFAULT 0, status TEXT DEFAULT 'active',
  token_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_listings ON listings(status, created_at);
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL);
`);

/* ---------- yordamchilar ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = msg => new HttpError(400, msg);

function clientIp(req) {
  if (TRUST_PROXY) { const f = (req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f; }
  return req.socket.remoteAddress || '?';
}
const hits = new Map();
function limited(req, key, max, ms) {
  const k = key + clientIp(req), now = Date.now();
  let h = hits.get(k);
  if (!h || h.r < now) { h = { n: 0, r: now + ms }; hits.set(k, h); }
  return ++h.n > max;
}
setInterval(() => { const n = Date.now(); for (const [k, h] of hits) if (h.r < n) hits.delete(k); }, 60000).unref();

function cors(req, res) {
  const o = req.headers.origin;
  if (ORIGINS.includes('*')) res.setHeader('Access-Control-Allow-Origin', '*');
  else if (o && ORIGINS.includes(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Manage-Token,X-Admin-Key');
  res.setHeader('Access-Control-Max-Age', '86400');
}
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req, limit) {
  return new Promise((ok, no) => {
    let n = 0, over = false; const c = [];
    req.on('data', d => { n += d.length; if (n > limit) over = true; else c.push(d); });
    req.on('end', () => {
      if (over) return no(new HttpError(413, 'So‘rov hajmi juda katta'));
      try { ok(c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}); } catch { no(bad('Noto‘g‘ri JSON')); }
    });
    req.on('error', no);
  });
}

/* ---------- tekshiruv ---------- */
const str = (v, name, min, max, req = true) => {
  if (v === undefined || v === null || v === '') { if (req) throw bad(`“${name}” to‘ldirilishi shart`); return ''; }
  if (typeof v !== 'string') throw bad(`“${name}” noto‘g‘ri`);
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (s.length < min || s.length > max) throw bad(`“${name}” uzunligi ${min}–${max} belgi bo‘lishi kerak`);
  return s;
};
const num = (v, name, min, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`“${name}” ${min} dan ${max} gacha butun son bo‘lishi kerak`);
  return n;
};
const pick = (v, list, name, def) => {
  if (v === undefined || v === '') return def;
  if (!list.includes(v)) throw bad(`“${name}” qiymati noto‘g‘ri`);
  return v;
};
const pickMany = (v, list, name) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some(x => !list.includes(x))) throw bad(`“${name}” qiymati noto‘g‘ri`);
  return [...new Set(v)];
};
const phone = v => {
  const s = str(v, 'Telefon', 9, 20);
  if (!/^\+?[0-9 ()-]{9,20}$/.test(s)) throw bad('Telefon raqam noto‘g‘ri');
  return s;
};
const tg = v => (typeof v === 'string' ? v : '').replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32);

function decodeImage(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!m) throw bad('Rasm formati noto‘g‘ri (JPEG, PNG yoki WEBP)');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_IMG) throw bad('Rasm hajmi 700 KB dan oshmasligi kerak');
  const ok = (m[1] === 'jpeg' && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (m[1] === 'png' && buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ||
    (m[1] === 'webp' && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP');
  if (!ok) throw bad('Rasm fayli buzilgan yoki noto‘g‘ri');
  return { buf, ext: m[1] === 'jpeg' ? 'jpg' : m[1] };
}

function validateNew(b) {
  if (!b || typeof b !== 'object') throw bad('Ma’lumot yuborilmadi');
  const imgs = b.images === undefined ? [] : b.images;
  if (!Array.isArray(imgs) || imgs.length > 4) throw bad('Rasmlar soni 4 tadan oshmasligi kerak');
  return {
    title: str(b.title, 'Sarlavha', 5, 80),
    district: pick(b.district, DISTRICTS, 'Hudud'),
    mahalla: str(b.mahalla, 'Mahalla', 0, 60, false),
    address: str(b.address, 'Manzil', 3, 120),
    price: num(b.price, 'Narx', 100000, 100000000),
    rooms: num(b.rooms, 'Xonalar soni', 1, 10),
    area: num(b.area, 'Maydon', 10, 1000),
    floor: (() => { const f = str(b.floor, 'Qavat', 1, 8); if (!/^\d{1,2}(\/\d{1,2})?$/.test(f)) throw bad('Qavat formati: 3 yoki 3/9'); return f; })(),
    furnished: pick(b.furnished, FURN, 'Jihoz', 'Mebelsiz'),
    deposit: pick(b.deposit, DEP, 'Depozit', 'Kelishiladi'),
    utilities: pick(b.utilities, UT, 'Kommunal to‘lovlar', 'Kelishiladi'),
    term: pick(b.term, TM, 'Ijara muddati', 'Kelishiladi'),
    amenities: pickMany(b.amenities, AM, 'Qulayliklar'),
    rules: pickMany(b.rules, RL, 'Qoidalar'),
    description: str(b.description, 'Tavsif', 10, 600),
    phone: phone(b.phone),
    telegram: tg(b.telegram),
    images: imgs.map(decodeImage),
  };
}

/* ---------- ko‘rinish ---------- */
const imgUrl = f => `${PUBLIC_URL}/uploads/${f}`;
function view(r, withPhone) {
  const o = {
    id: r.id, title: r.title, district: r.district, mahalla: r.mahalla, address: r.address,
    price: r.price, rooms: r.rooms, area: r.area, floor: r.floor, furnished: r.furnished,
    deposit: r.deposit, utilities: r.utilities, term: r.term,
    amenities: JSON.parse(r.amenities || '[]'), rules: JSON.parse(r.rules || '[]'),
    description: r.description, telegram: r.telegram,
    images: JSON.parse(r.images || '[]').map(imgUrl),
    featured: !!r.featured, rented: !!r.rented, createdAt: r.created_at,
  };
  if (withPhone) o.phone = r.phone;
  return o;
}
const isAdmin = req => ADMIN_KEY && typeof req.headers['x-admin-key'] === 'string' && safeEq(req.headers['x-admin-key'], ADMIN_KEY);
function canManage(req, row) {
  if (isAdmin(req)) return 'admin';
  const t = req.headers['x-manage-token'];
  return typeof t === 'string' && t && safeEq(sha(t), row.token_hash) ? 'owner' : null;
}
const removeFiles = row => { for (const f of JSON.parse(row.images || '[]')) fs.rm(path.join(DATA, 'uploads', f), { force: true }, () => {}); };

/* ---------- yo‘llar ---------- */
const sortSql = { lo: 'price ASC', hi: 'price DESC', big: 'area DESC' };

async function route(req, res, url) {
  const p = url.pathname, m = req.method;

  if (m === 'GET' && p === '/api/health') return send(res, 200, { ok: true });
  if (m === 'GET' && p === '/api/meta') return send(res, 200, { districts: DISTRICTS, furnished: FURN, deposit: DEP, utilities: UT, term: TM, amenities: AM, rules: RL });

  if (m === 'GET' && p === '/api/listings') {
    const q = url.searchParams, where = ["status='active'"], args = [];
    if (q.get('district')) { where.push('district=?'); args.push(q.get('district')); }
    if (q.get('minPrice')) { where.push('price>=?'); args.push(Number(q.get('minPrice')) || 0); }
    if (q.get('maxPrice')) { where.push('price<=?'); args.push(Number(q.get('maxPrice')) || 0); }
    const r = q.get('rooms');
    if (r) { if (r === '4') where.push('rooms>=4'); else { where.push('rooms=?'); args.push(Number(r) || 0); } }
    if (q.get('q')) {
      const like = '%' + q.get('q').toLowerCase().replace(/[\\%_]/g, c => '\\' + c) + '%';
      where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(address) LIKE ? ESCAPE '\\' OR lower(mahalla) LIKE ? ESCAPE '\\' OR lower(description) LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like);
    }
    const order = 'rented ASC, featured DESC, ' + (sortSql[q.get('sort')] ? sortSql[q.get('sort')] + ', ' : '') + 'created_at DESC';
    const limit = Math.min(Math.max(Number(q.get('limit')) || 24, 1), 50), offset = Math.max(Number(q.get('offset')) || 0, 0);
    const W = where.join(' AND ');
    const total = db.prepare(`SELECT COUNT(*) c FROM listings WHERE ${W}`).get(...args).c;
    const rows = db.prepare(`SELECT * FROM listings WHERE ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return send(res, 200, { total, items: rows.map(x => view(x, false)) });
  }

  if (m === 'POST' && p === '/api/listings') {
    const v = validateNew(await readBody(req, 3.5 * 1024 * 1024));
    // Limit faqat to‘g‘ri e’lonlarga qo‘llanadi (umumiy limit esa barcha so‘rovlarga)
    if (limited(req, 'post', 5, 3600e3)) throw new HttpError(429, 'Juda ko‘p e’lon joylashtirildi. Keyinroq urinib ko‘ring.');
    const id = crypto.randomBytes(6).toString('hex'), token = crypto.randomBytes(24).toString('base64url');
    const files = v.images.map((im, i) => { const f = `${id}-${i}.${im.ext}`; fs.writeFileSync(path.join(DATA, 'uploads', f), im.buf); return f; });
    try {
      db.prepare(`INSERT INTO listings(id,title,district,mahalla,address,price,rooms,area,floor,furnished,deposit,utilities,term,amenities,rules,description,phone,telegram,images,token_hash,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, v.title, v.district, v.mahalla, v.address, v.price, v.rooms, v.area, v.floor, v.furnished, v.deposit, v.utilities, v.term,
        JSON.stringify(v.amenities), JSON.stringify(v.rules), v.description, v.phone, v.telegram, JSON.stringify(files), sha(token), Date.now());
    } catch (e) { files.forEach(f => fs.rmSync(path.join(DATA, 'uploads', f), { force: true })); throw e; }
    const row = db.prepare('SELECT * FROM listings WHERE id=?').get(id);
    return send(res, 201, { id, manageToken: token, listing: view(row, true) });
  }

  let mm = /^\/api\/listings\/([a-f0-9]{12})$/.exec(p);
  if (mm) {
    const row = db.prepare('SELECT * FROM listings WHERE id=?').get(mm[1]);
    if (!row || (row.status !== 'active' && !isAdmin(req))) throw new HttpError(404, 'E’lon topilmadi');
    if (m === 'GET') return send(res, 200, view(row, true));
    const who = canManage(req, row);
    if (!who) throw new HttpError(403, 'Ruxsat yo‘q');
    if (m === 'DELETE') { db.prepare('DELETE FROM listings WHERE id=?').run(row.id); removeFiles(row); return send(res, 200, { ok: true }); }
    if (m === 'PATCH') {
      const b = await readBody(req, 20 * 1024), set = {};
      if (b.rented !== undefined) set.rented = b.rented ? 1 : 0;
      if (b.price !== undefined) set.price = num(b.price, 'Narx', 100000, 100000000);
      if (b.description !== undefined) set.description = str(b.description, 'Tavsif', 10, 600);
      if (b.phone !== undefined) set.phone = phone(b.phone);
      if (who === 'admin') {
        if (b.featured !== undefined) set.featured = b.featured ? 1 : 0;
        if (b.status !== undefined) set.status = pick(b.status, ['active', 'hidden'], 'Holat');
      }
      const keys = Object.keys(set);
      if (!keys.length) throw bad('O‘zgartirish uchun maydon yo‘q');
      db.prepare(`UPDATE listings SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...keys.map(k => set[k]), row.id);
      return send(res, 200, view(db.prepare('SELECT * FROM listings WHERE id=?').get(row.id), true));
    }
  }

  if (m === 'POST' && p === '/api/reports') {
    if (limited(req, 'rep', 10, 3600e3)) throw new HttpError(429, 'Juda ko‘p shikoyat yuborildi');
    const b = await readBody(req, 5 * 1024);
    const id = str(b.listingId, 'E’lon ID', 12, 12);
    if (!db.prepare('SELECT 1 FROM listings WHERE id=?').get(id)) throw new HttpError(404, 'E’lon topilmadi');
    db.prepare('INSERT INTO reports(listing_id,reason,created_at) VALUES(?,?,?)').run(id, str(b.reason, 'Sabab', 0, 300, false), Date.now());
    return send(res, 201, { ok: true });
  }

  if (m === 'GET' && p === '/api/admin/reports') {
    if (!isAdmin(req)) throw new HttpError(403, 'Ruxsat yo‘q');
    const rows = db.prepare(`SELECT r.id,r.listing_id listingId,r.reason,r.created_at createdAt,l.title,l.phone,l.status
      FROM reports r LEFT JOIN listings l ON l.id=r.listing_id ORDER BY r.id DESC LIMIT 200`).all();
    return send(res, 200, { items: rows });
  }

  if (m === 'GET' && (mm = /^\/uploads\/([a-f0-9]{12}-\d\.(?:jpg|png|webp))$/.exec(p))) {
    const f = path.join(DATA, 'uploads', mm[1]);
    if (!fs.existsSync(f)) throw new HttpError(404, 'Topilmadi');
    const ext = mm[1].split('.').pop();
    res.writeHead(200, { 'Content-Type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext], 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': fs.statSync(f).size });
    return fs.createReadStream(f).pipe(res);
  }

  throw new HttpError(404, 'Yo‘l topilmadi');
}

const server = http.createServer(async (req, res) => {
  cors(req, res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    if (limited(req, 'all', 300, 60e3)) throw new HttpError(429, 'Juda ko‘p so‘rov. Biroz kuting.');
    await route(req, res, new URL(req.url, 'http://x'));
  } catch (e) {
    if (e instanceof HttpError) { if (!res.headersSent) send(res, e.code, { error: e.message }); }
    else { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Server xatosi' }); }
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;

if (require.main === module) server.listen(PORT, () => console.log(`Andijon Kvartira server: http://localhost:${PORT}  (data: ${DATA})`));
module.exports = { server, db };
