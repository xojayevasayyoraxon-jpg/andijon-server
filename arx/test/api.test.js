'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-'));
process.env.ADMIN_KEY = 'test-admin-key';
const { server } = require('../server.js');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const good = (o = {}) => ({
  title: 'Markazda 2 xonali kvartira', district: 'Andijon shahri', mahalla: 'Bog‘ishamol', address: 'Bobur shoh ko‘chasi, 24',
  price: 3200000, rooms: 2, area: 58, floor: '3/9', furnished: 'Mebelli', deposit: '1 oylik', utilities: 'Ijarachi to‘laydi',
  term: '6 oydan', amenities: ['Internet'], rules: ['Bolali oilaga mumkin'], description: 'Yangi ta’mirlangan, tinch hudud.',
  phone: '+998 93 000 00 00', telegram: '@owner_1', images: [PNG], ...o,
});

let base;
test.before(async () => { await new Promise(r => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
const call = (p, method = 'GET', body, headers = {}) =>
  fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });

let id, token;
test('health', async () => { const r = await call('/api/health'); assert.equal(r.status, 200); });

test('e’lon yaratish', async () => {
  const r = await call('/api/listings', 'POST', good());
  assert.equal(r.status, 201);
  const j = await r.json(); id = j.id; token = j.manageToken;
  assert.match(id, /^[a-f0-9]{12}$/); assert.ok(token.length > 20);
  assert.equal(j.listing.images.length, 1);
  const img = await fetch(base + new URL(j.listing.images[0], base).pathname);
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
});

test('ro‘yxatda telefon yo‘q, batafsilda bor', async () => {
  const l = await (await call('/api/listings')).json();
  assert.equal(l.total, 1); assert.equal(l.items[0].phone, undefined);
  const d = await (await call('/api/listings/' + id)).json();
  assert.equal(d.phone, '+998 93 000 00 00'); assert.equal(d.telegram, 'owner_1');
});

test('filtrlar', async () => {
  assert.equal((await (await call('/api/listings?district=Asaka')).json()).total, 0);
  assert.equal((await (await call('/api/listings?rooms=2&maxPrice=4000000')).json()).total, 1);
  assert.equal((await (await call('/api/listings?minPrice=5000000')).json()).total, 0);
  assert.equal((await (await call('/api/listings?q=bog‘ishamol')).json()).total, 1);
  assert.equal((await (await call('/api/listings?q=%25')).json()).total, 0);
});

test('noto‘g‘ri ma’lumot rad etiladi', async () => {
  for (const bodyObj of [good({ price: 5 }), good({ district: 'Yo‘q joy' }), good({ phone: 'abc' }), good({ images: ['data:image/png;base64,AAAA'] }), good({ title: '' }), good({ images: [PNG, PNG, PNG, PNG, PNG] })]) {
    const r = await call('/api/listings', 'POST', bodyObj); assert.equal(r.status, 400, JSON.stringify(await r.json()));
  }
});

test('ruxsat: token kerak', async () => {
  assert.equal((await call('/api/listings/' + id, 'DELETE')).status, 403);
  assert.equal((await call('/api/listings/' + id, 'PATCH', { rented: true }, { 'X-Manage-Token': 'xato' })).status, 403);
  const r = await call('/api/listings/' + id, 'PATCH', { rented: true, featured: true }, { 'X-Manage-Token': token });
  const j = await r.json(); assert.equal(j.rented, true); assert.equal(j.featured, false);
});

test('admin reklama belgisini qo‘ya oladi', async () => {
  const r = await call('/api/listings/' + id, 'PATCH', { featured: true }, { 'X-Admin-Key': 'test-admin-key' });
  assert.equal((await r.json()).featured, true);
});

test('shikoyat va admin ro‘yxati', async () => {
  assert.equal((await call('/api/reports', 'POST', { listingId: id, reason: 'Soxta' })).status, 201);
  assert.equal((await call('/api/reports', 'POST', { listingId: 'aaaaaaaaaaaa' })).status, 404);
  assert.equal((await call('/api/admin/reports')).status, 403);
  const j = await (await call('/api/admin/reports', 'GET', null, { 'X-Admin-Key': 'test-admin-key' })).json();
  assert.equal(j.items.length, 1); assert.equal(j.items[0].reason, 'Soxta');
});

test('o‘chirish', async () => {
  assert.equal((await call('/api/listings/' + id, 'DELETE', null, { 'X-Manage-Token': token })).status, 200);
  assert.equal((await call('/api/listings/' + id)).status, 404);
});
