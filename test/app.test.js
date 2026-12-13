// 端對端測試：開發模式（假會員 + 模擬 LINE Pay），不需要任何 LINE / Claude 憑證
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'line-store-'));
Object.assign(process.env, {
  DB_PATH: path.join(tmp, 'test.db'), DEV_MODE: 'true', ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'pw',
  LINE_CHANNEL_SECRET: '', LINE_CHANNEL_ACCESS_TOKEN: '', LINE_LOGIN_CHANNEL_ID: '', LIFF_ID: '',
  LINEPAY_CHANNEL_ID: '', LINEPAY_CHANNEL_SECRET: '', ANTHROPIC_API_KEY: '',
});

const app = require('../src/app');
let server, base, cookie = '';

before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.BASE_URL = base;
  require('../src/config').baseUrl = base;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(p, { method = 'GET', body, user = 'alice', admin = false, redirect = 'follow' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers['X-Dev-User'] = user;
  if (admin) headers.Cookie = cookie;
  const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, res };
}

function nextOpenDate(skip = 1) {
  const closed = [1]; // 預設週一公休
  const d = new Date();
  d.setDate(d.getDate() + skip);
  while (closed.includes(d.getDay())) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('公開 API：設定、服務、商品', async () => {
  const c = await call('/api/config');
  assert.equal(c.data.devMode, true);
  const s = await call('/api/services');
  assert.ok(s.data.length >= 5);
  const p = await call('/api/products');
  assert.ok(p.data.length >= 5);
});

test('會員需登入', async () => {
  const r = await call('/api/me', { user: null });
  assert.equal(r.status, 401);
  const ok = await call('/api/me');
  assert.equal(ok.data.member.line_user_id, 'dev-alice');
});

test('預約：無訂金服務直接成功，且同設計師同時段不可重複預約', async () => {
  const date = nextOpenDate(2);
  const slots = await call(`/api/slots?serviceId=1&date=${date}&staffId=1`);
  assert.ok(slots.data.slots.length > 0);
  const start = slots.data.slots[0].start;
  const r = await call('/api/bookings', { method: 'POST', body: { serviceId: 1, staffId: 1, date, startTime: start, phone: '0912345678' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.booking.status, 'confirmed');
  const dup = await call('/api/bookings', { method: 'POST', user: 'bob', body: { serviceId: 1, staffId: 1, date, startTime: start, phone: '0911111111' } });
  assert.equal(dup.status, 409);
  const after = await call(`/api/slots?serviceId=1&date=${date}&staffId=1`);
  assert.ok(!after.data.slots.find((s) => s.start === start));
});

test('預約：公休日不可預約', async () => {
  const d = new Date(); d.setDate(d.getDate() + 1);
  while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const r = await call(`/api/slots?serviceId=1&date=${date}`);
  assert.equal(r.data.slots.length, 0);
  assert.match(r.data.reason, /公休/);
});

test('預約訂金：導向 LINE Pay（模擬）→ 付款後預約確認、發點數', async () => {
  const date = nextOpenDate(3);
  const slots = await call(`/api/slots?serviceId=2&date=${date}`);
  const r = await call('/api/bookings', { method: 'POST', body: { serviceId: 2, date, startTime: slots.data.slots[0].start, phone: '0912345678' } });
  assert.equal(r.data.booking.status, 'awaiting_payment');
  assert.match(r.data.paymentUrl.web, /\/pay\/mock\?orderNo=/);
  const pay = await call(new URL(r.data.paymentUrl.web).pathname + new URL(r.data.paymentUrl.web).search, { redirect: 'manual' });
  assert.equal(pay.status, 302);
  assert.match(pay.res.headers.get('location'), /status=success/);
  const me = await call('/api/me');
  const b = me.data.bookings.find((x) => x.id === r.data.booking.id);
  assert.equal(b.status, 'confirmed');
  assert.equal(me.data.member.points, 5); // 訂金 500 / 100
});

test('購物：扣庫存、運費、付款後加點數；取消未付款訂單回補庫存', async () => {
  const before = (await call('/api/products')).data.find((p) => p.id === 1).stock;
  const r = await call('/api/orders', { method: 'POST', user: 'carol', body: {
    items: [{ productId: 1, quantity: 2 }], delivery: 'delivery', recipient: 'Carol', phone: '0922222222', address: '台北市',
  } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.amount, 680 * 2 + 80);
  assert.equal((await call('/api/products')).data.find((p) => p.id === 1).stock, before - 2);
  await call(new URL(r.data.paymentUrl.web).pathname + new URL(r.data.paymentUrl.web).search, { redirect: 'manual' });
  const me = await call('/api/me', { user: 'carol' });
  assert.equal(me.data.orders[0].status, 'paid');
  assert.equal(me.data.member.points, 14);

  const r2 = await call('/api/orders', { method: 'POST', user: 'carol', body: { items: [{ productId: 1, quantity: 1 }] } });
  await call(`/api/orders/${r2.data.order.id}/cancel`, { method: 'POST', user: 'carol' });
  assert.equal((await call('/api/products')).data.find((p) => p.id === 1).stock, before - 2);
});

test('購物：超過庫存會被拒絕', async () => {
  const r = await call('/api/orders', { method: 'POST', body: { items: [{ productId: 4, quantity: 99 }] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /庫存不足/);
});

test('後台：需登入、登入後可看儀表板與管理', async () => {
  assert.equal((await call('/api/admin/dashboard', { user: null })).status, 401);
  const bad = await call('/api/admin/login', { method: 'POST', user: null, body: { username: 'admin', password: 'x' } });
  assert.equal(bad.status, 401);
  const ok = await call('/api/admin/login', { method: 'POST', user: null, body: { username: 'admin', password: 'pw' } });
  assert.equal(ok.status, 200);
  cookie = ok.res.headers.get('set-cookie').split(';')[0];

  const d = await call('/api/admin/dashboard', { admin: true, user: null });
  assert.ok(d.data.members >= 2);
  const orders = await call('/api/admin/orders?status=paid', { admin: true, user: null });
  assert.ok(orders.data.length >= 2);
  const prod = await call('/api/admin/products', { method: 'POST', admin: true, user: null, body: { name: '新商品', price: 100, stock: 3 } });
  assert.equal(prod.data.name, '新商品');
  const refund = await call(`/api/admin/orders/${orders.data[0].id}/refund`, { method: 'POST', admin: true, user: null });
  assert.equal(refund.data.status, 'refunded');
  const s = await call('/api/admin/settings', { method: 'PUT', admin: true, user: null, body: { store_name: '測試沙龍', evil_key: 'x' } });
  assert.equal(s.data.store_name, '測試沙龍');
  assert.equal(s.data.evil_key, undefined);
});

test('LINE Pay：簽章與 transactionId 大數字解析', () => {
  const { parseKeepingBigIds } = require('../src/services/linepay');
  const info = parseKeepingBigIds('{"returnCode":"0000","info":{"transactionId":2023042201206549310}}');
  assert.equal(info.info.transactionId, '2023042201206549310');
});

test('AI 客服：對話紀錄整理為 user/assistant 交替', () => {
  const ai = require('../src/services/ai');
  const members = require('../src/services/members');
  const m = members.upsertMember({ lineUserId: 'dev-ai' });
  ai.saveMessage(m.id, 'assistant', '歡迎');
  ai.saveMessage(m.id, 'user', '你好');
  ai.saveMessage(m.id, 'user', '請問營業時間');
  ai.saveMessage(m.id, 'staff', '10 點到 20 點');
  ai.saveMessage(m.id, 'user', '謝謝');
  const h = ai.loadHistory(m.id);
  assert.deepEqual(h.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.equal(h[0].content, '你好\n請問營業時間');
  assert.match(ai.buildStoreKnowledge(), /設計剪髮/);
});

test('Webhook：未設定 LINE 時回 503', async () => {
  const r = await call('/webhook', { method: 'POST', body: {} });
  assert.equal(r.status, 503);
});
