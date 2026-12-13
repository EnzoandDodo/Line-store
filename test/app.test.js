// 端對端測試：用 wrangler dev 在本機跑 Worker + 本機 D1
// 開發模式（假會員 + 模擬 LINE Pay），不需要任何 LINE / Claude / Cloudflare 憑證
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { parseKeepingBigIds } from '../src/services/linepay.js';
import { mergeHistory } from '../src/services/ai.js';
import { validateSignature } from '../src/line/api.js';
import { dateStatus } from '../src/services/booking.js';
import { DEFAULT_SETTINGS } from '../src/db.js';

const PORT = 8787 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'line-store-'));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };
let proc;
let cookie = '';

// 測試用設定：拿掉 [ai]（Workers AI 只能遠端執行，本機測試不需要）
const testConfig = path.join(process.cwd(), '.wrangler-test.toml');
fs.writeFileSync(testConfig, fs.readFileSync('wrangler.toml', 'utf8')
  .replace(/\[ai\]\s*\nbinding = "AI"\s*\n/, '')
  .replace(/# D\.STUDIO[^\n]*\n\[\[d1_databases\]\]\nbinding = "DSTUDIO_DB"[\s\S]*?database_id = "[^"]*"\n/, '')); // 測試只用本系統資料

before(async () => {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'line-store', '--local', '--persist-to', persist, '-c', testConfig], { env, stdio: 'ignore' });
  const vars = { DEV_MODE: 'true', ADMIN_PASSWORD: 'pw', SESSION_SECRET: 'test-secret', LINE_LOGIN_CHANNEL_ID: '', LIFF_ID: '', BOOKING_URL: '' };
  proc = spawn('npx', ['wrangler', 'dev', '-c', testConfig, '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist,
    ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { env, stdio: 'ignore', detached: true });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) return; } catch { /* 尚未啟動 */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev 未啟動');
});

after(() => {
  try { process.kill(-proc.pid); } catch { /* ignore */ }
  fs.rmSync(testConfig, { force: true });
});

async function call(p, { method = 'GET', body, user = 'alice', admin = false, redirect = 'follow' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers['X-Dev-User'] = user;
  if (admin) headers.Cookie = cookie;
  const res = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, res };
}

// 台灣時間的日期，跳過週一（預設公休）
function nextOpenDate(skip = 1) {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() + skip);
  while (d.getUTCDay() === 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };

test('公開 API 與靜態頁', async () => {
  const c = await call('/api/config');
  assert.equal(c.data.devMode, true);
  assert.ok((await call('/api/services')).data.length >= 5);
  assert.ok((await call('/api/products')).data.length >= 5);
  const page = await call('/liff/booking.html');
  assert.match(page.data, /線上預約/);
  const adm = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(adm.headers.get('location'), '/admin/');
});

test('會員需登入', async () => {
  assert.equal((await call('/api/me', { user: null })).status, 401);
  assert.equal((await call('/api/me')).data.member.line_user_id, 'dev-alice');
});

test('預約：無訂金服務直接成功，且同設計師同時段不可重複預約', async () => {
  const date = nextOpenDate(2);
  const slots = await call(`/api/slots?serviceId=1&date=${date}&staffId=1`);
  assert.ok(slots.data.slots.length > 0, JSON.stringify(slots.data));
  const start = slots.data.slots[0].start;
  const r = await call('/api/bookings', { method: 'POST', body: { serviceId: 1, staffId: 1, date, startTime: start, phone: '0912345678' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.booking.status, 'confirmed');
  const dup = await call('/api/bookings', { method: 'POST', user: 'bob', body: { serviceId: 1, staffId: 1, date, startTime: start, phone: '0911111111' } });
  assert.equal(dup.status, 409);
  const later = await call(`/api/slots?serviceId=1&date=${date}&staffId=1`);
  assert.ok(!later.data.slots.find((s) => s.start === start));
});

test('預約：同時搶同一時段只有一人成功', async () => {
  const date = nextOpenDate(4);
  const { data } = await call(`/api/slots?serviceId=4&date=${date}&staffId=2`);
  const start = data.slots[0].start;
  const results = await Promise.all(['p1', 'p2', 'p3'].map((u) =>
    call('/api/bookings', { method: 'POST', user: u, body: { serviceId: 4, staffId: 2, date, startTime: start, phone: '0900000000' } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
});

test('預約：公休日不可預約', () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  assert.match(dateStatus(d.toISOString().slice(0, 10), DEFAULT_SETTINGS).reason, /公休/);
});

test('預約訂金：導向 LINE Pay（模擬）→ 付款後預約確認、發點數', async () => {
  const date = nextOpenDate(3);
  const slots = await call(`/api/slots?serviceId=2&date=${date}`);
  const r = await call('/api/bookings', { method: 'POST', body: { serviceId: 2, date, startTime: slots.data.slots[0].start, phone: '0912345678' } });
  assert.equal(r.data.booking.status, 'awaiting_payment');
  assert.match(r.data.paymentUrl.web, /\/pay\/mock\?orderNo=/);
  const pay = await call(pathOf(r.data.paymentUrl.web), { redirect: 'manual' });
  assert.equal(pay.status, 302);
  assert.match(pay.res.headers.get('location'), /status=success/);
  await call(pathOf(r.data.paymentUrl.web), { redirect: 'manual' }); // 重複回呼不會重複發點
  const me = await call('/api/me');
  assert.equal(me.data.bookings.find((x) => x.id === r.data.booking.id).status, 'confirmed');
  assert.equal(me.data.member.points, 5); // 訂金 500 / 100
});

test('購物：扣庫存、運費、付款後加點數；取消未付款訂單回補庫存', async () => {
  const stock = async () => (await call('/api/products')).data.find((p) => p.id === 1).stock;
  const before0 = await stock();
  const r = await call('/api/orders', { method: 'POST', user: 'carol', body: {
    items: [{ productId: 1, quantity: 2 }], delivery: 'delivery', recipient: 'Carol', phone: '0922222222', address: '台北市',
  } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.order.amount, 680 * 2 + 80);
  assert.equal(await stock(), before0 - 2);
  await call(pathOf(r.data.paymentUrl.web), { redirect: 'manual' });
  const me = await call('/api/me', { user: 'carol' });
  assert.equal(me.data.orders[0].status, 'paid');
  assert.equal(me.data.member.points, 14);

  const r2 = await call('/api/orders', { method: 'POST', user: 'carol', body: { items: [{ productId: 1, quantity: 1 }] } });
  assert.equal(await stock(), before0 - 3);
  await call(`/api/orders/${r2.data.order.id}/cancel`, { method: 'POST', user: 'carol' });
  assert.equal(await stock(), before0 - 2);
});

test('購物：超過庫存會被拒絕', async () => {
  const r = await call('/api/orders', { method: 'POST', body: { items: [{ productId: 4, quantity: 99 }] } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /庫存不足/);
});

test('後台：需登入、登入後可看儀表板與管理', async () => {
  assert.equal((await call('/api/admin/dashboard', { user: null })).status, 401);
  assert.equal((await call('/api/admin/login', { method: 'POST', user: null, body: { username: 'admin', password: 'x' } })).status, 401);
  const ok = await call('/api/admin/login', { method: 'POST', user: null, body: { username: 'admin', password: 'pw' } });
  assert.equal(ok.status, 200);
  cookie = ok.res.headers.get('set-cookie').split(';')[0];
  const opt = { admin: true, user: null };

  const d = await call('/api/admin/dashboard', opt);
  assert.ok(d.data.members >= 2, JSON.stringify(d.data));
  const paid = await call('/api/admin/orders?status=paid', opt);
  assert.ok(paid.data.length >= 2);
  const prod = await call('/api/admin/products', { ...opt, method: 'POST', body: { name: '新商品', price: 100, stock: 3 } });
  assert.equal(prod.data.name, '新商品');
  const refund = await call(`/api/admin/orders/${paid.data[0].id}/refund`, { ...opt, method: 'POST' });
  assert.equal(refund.data.status, 'refunded');
  const s = await call('/api/admin/settings', { ...opt, method: 'PUT', body: { store_name: '測試沙龍', evil_key: 'x' } });
  assert.equal(s.data.store_name, '測試沙龍');
  assert.equal(s.data.evil_key, undefined);
  const del = await call('/api/admin/services/1', { ...opt, method: 'DELETE' });
  assert.equal(del.status, 400); // 已有預約，不可刪除
  const prompt = await call('/api/admin/ai/prompt', opt);
  assert.match(prompt.data.prompt, /測試沙龍/);
  const chats = await call('/api/admin/chats', opt);
  assert.equal(chats.status, 200);
  assert.ok(Array.isArray(chats.data));
  const pause = await call('/api/admin/chats/1/ai', { ...opt, method: 'PUT', body: { paused: true } });
  assert.equal(pause.data.ai_paused, 1);
  assert.equal((await call('/api/admin/chats/1', { ...opt, method: 'POST', body: { text: '' } })).status, 400);
  const sent = await call('/api/admin/chats/1', { ...opt, method: 'POST', body: { text: '您好，這是店員' } });
  assert.equal(sent.status, 200);
  const conv = await call('/api/admin/chats/1', opt);
  assert.equal(conv.data.messages.at(-1).role, 'staff');
});

test('後台：修改密碼後舊密碼與舊登入失效', async () => {
  const login = async (password) => call('/api/admin/login', { method: 'POST', user: null, body: { username: 'admin', password } });
  const first = await login('pw');
  const other = first.res.headers.get('set-cookie').split(';')[0]; // 模擬另一台裝置的登入
  const opt = { admin: true, user: null };
  const pw = (body) => call('/api/admin/password', { ...opt, method: 'POST', body });
  assert.equal((await pw({ current: 'wrong', next: 'newpass123' })).status, 400);
  assert.equal((await pw({ current: 'pw', next: 'short' })).status, 400);
  const ch = await pw({ current: 'pw', next: 'newpass123' });
  assert.equal(ch.status, 200);
  cookie = ch.res.headers.get('set-cookie').split(';')[0]; // 目前這個瀏覽器拿到新的登入
  assert.equal((await call('/api/admin/me', opt)).status, 200);
  const saved = cookie;
  cookie = other;
  assert.equal((await call('/api/admin/me', opt)).status, 401); // 其他裝置被登出
  cookie = saved;
  assert.equal((await login('pw')).status, 401);
  assert.equal((await login('newpass123')).status, 200);
  const s = await call('/api/admin/settings', opt);
  assert.equal(Object.keys(s.data).some((k) => k.startsWith('_')), false); // 密碼雜湊不會外流
  assert.equal((await pw({ current: 'newpass123', next: 'pw-restored' })).status, 200);
});

test('Webhook：未設定 LINE 時回 503', async () => {
  assert.equal((await call('/webhook', { method: 'POST', body: {} })).status, 503);
});

test('LINE Pay transactionId 大數字解析、LINE 簽章驗證', () => {
  assert.equal(parseKeepingBigIds('{"info":{"transactionId":2023042201206549310}}').info.transactionId, '2023042201206549310');
  const sig = crypto.createHmac('sha256', 'secret').update('{"events":[]}').digest('base64');
  assert.equal(validateSignature('{"events":[]}', 'secret', sig), true);
  assert.equal(validateSignature('{"events":[]}', 'secret', 'bad'), false);
});

test('AI 客服：對話紀錄整理為 user/assistant 交替', () => {
  const h = mergeHistory([
    { role: 'assistant', content: '歡迎' }, { role: 'user', content: '你好' }, { role: 'user', content: '請問營業時間' },
    { role: 'staff', content: '10 點到 20 點' }, { role: 'user', content: '謝謝' },
  ]);
  assert.deepEqual(h.map((x) => x.role), ['user', 'assistant', 'user']);
  assert.equal(h[0].content, '你好\n請問營業時間');
});

test('AI 回覆清理：移除思考過程與 Markdown', async () => {
  const { cleanReply } = await import('../src/services/ai.js');
  assert.equal(cleanReply('<think>想一下</think>\n**有的**，附近有停車場'), '有的，附近有停車場');
  assert.equal(cleanReply('## 營業時間\n10:00–20:00'), '營業時間\n10:00–20:00');
});

test('AI 供應商順序與自動備援', async () => {
  const { providerChain } = await import('../src/services/ai.js');
  const cx = (k) => ({ env: { AI: {} }, config: { ai: { apiKey: '', geminiKey: k.gemini || '', groqKey: k.groq || '' } } });
  assert.deepEqual(providerChain(cx({})), ['workers-ai']);
  assert.deepEqual(providerChain(cx({ gemini: 'g', groq: 'q' })), ['groq', 'gemini', 'workers-ai']);
  assert.deepEqual(providerChain(cx({ gemini: 'g', groq: 'q' }), 'gemini'), ['gemini', 'groq', 'workers-ai']);
  assert.deepEqual(providerChain(cx({ groq: 'q' }), 'gemini'), ['groq', 'workers-ai']); // 選了未設定的 → 依自動順序
});

test('AI 客服：會員資料包含購物訂單與 D.STUDIO 預約', async () => {
  const { dstudioBookings, buildMemberContext } = await import('../src/services/ai.js');
  assert.deepEqual(await dstudioBookings(null, 'U1'), []);
  const broken = { prepare: () => { throw new Error('no table'); } };
  assert.deepEqual(await dstudioBookings(broken, 'U1'), []); // 查詢失敗不影響 AI 回覆
  const rows = [{ date: '2099-01-05', time: '12:00', status: 'confirmed', items: JSON.stringify([{ title: '睫毛管理' }, { title: '修眉' }]) }];
  const studio = { prepare: () => ({ bind: () => ({ all: async () => ({ results: rows }) }) }) };
  // 用假的 D1 模擬本店資料庫：沒有預約、一筆已出貨訂單
  const db = { prepare: (sql) => ({ bind: () => ({ all: async () => ({ results: /FROM orders/.test(sql)
    ? [{ order_no: 'A001', amount: 680, status: 'shipped', delivery: 'delivery', created_at: '2026-12-10 10:00:00', items: '護髮油 x1' }] : [] }) }) }) };
  const ctx = await buildMemberContext(db, { id: 1, line_user_id: 'U1', display_name: '小美', tier: '一般', points: 0 }, studio);
  assert.match(ctx, /- 1\/5（週一） 12:00 睫毛管理、修眉（D\.STUDIO），狀態：已確認/);
  assert.doesNotMatch(ctx, /A001/); // D.STUDIO 模式不顯示本系統的購物訂單
  const shop = await buildMemberContext(db, { id: 1, line_user_id: 'U1', tier: '一般', points: 0 }, null);
  assert.match(shop, /- 訂單 A001（2026-12-10 下單）護髮油 x1，NT\$680，狀態：已出貨，宅配/);
  const empty = await buildMemberContext(db, { id: 1, line_user_id: '', tier: '一般', points: 0 }, null);
  assert.match(empty, /這位客人目前沒有即將到來的預約/);
});

test('D.STUDIO 模式：AI 使用 dstudio 的服務價格、預約須知與空檔', async () => {
  const { buildStoreKnowledge, buildMemberContext } = await import('../src/services/ai.js');
  const { keywordReply } = await import('../src/line/webhook.js');
  const services = [
    { kind: 'main', cat: '睫毛管理', title: 'LASH LIFT', descr: '韓式翹睫', minutes: 90, price: 1580, price_from: 0 },
    { kind: 'addon', cat: '', title: '修眉', descr: '', minutes: 10, price: 100, price_from: 0 },
  ];
  const sdb = { prepare: (sql) => ({
    all: async () => ({ results: /FROM services/.test(sql) ? services : [] }),
    bind: () => ({ all: async () => ({ results: /FROM slots/.test(sql) ? [{ date: '2099-01-05', time: '14:30' }] : [] }) }),
  }) };
  const settings = { store_name: 'D.STUDIO', store_address: '臺北市大安區安和路一段21巷18號1樓', store_phone: '', store_policy: '每週日固定公休', ai_extra_prompt: '' };
  const db = { prepare: (sql) => ({ bind: () => ({ all: async () => ({ results: /FROM settings/.test(sql) ? Object.entries(settings).map(([key, value]) => ({ key, value })) : [] }) }) }) };
  const k = await buildStoreKnowledge(db, sdb);
  assert.match(k, /D\.STUDIO/);
  assert.match(k, /- LASH LIFT：NT\$1,580，約 90 分鐘（韓式翹睫）/);
  assert.match(k, /- 修眉：NT\$100/);
  assert.match(k, /每週日固定公休/);
  assert.doesNotMatch(k, /02-1234-5678|購物運費/);
  const m = await buildMemberContext(db, { id: 1, line_user_id: 'U1', tier: '一般', points: 0 }, sdb);
  assert.match(m, /最近可預約時段[\s\S]*- 1\/5（週一） 14:30/);
  // 關鍵字
  const config = { studio: true, bookingUrl: 'https://liff.line.me/B', myBookingsUrl: 'https://liff.line.me/B?view=mine', line: { liffId: 'L' } };
  const info = keywordReply(config, '營業資訊', settings);
  assert.match(info.text, /安和路[\s\S]*週日公休[\s\S]*https:\/\/liff\.line\.me\/B/);
  const mine = keywordReply(config, '我的訂單', settings);
  assert.equal(mine.contents.footer.contents[0].action.uri, 'https://liff.line.me/B?view=mine');
  assert.equal(keywordReply(config, '線上購物', settings), null); // 交給 AI
});
