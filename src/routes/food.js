// 外送平台 API：/api/food/*
import { Hono } from 'hono';
import { requireMember } from '../auth.js';
import * as food from '../services/food.js';
import * as fn from '../line/foodNotify.js';

const r = new Hono();
const body = (c) => c.req.json().catch(() => ({}));

r.onError((err, c) => {
  if (err instanceof food.FoodError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: '系統錯誤，請稍後再試' }, 500);
});

// ---------- 公開：商家、菜單、圖片 ----------
r.get('/rules', (c) => c.json(food.RULES));

r.get('/merchants', async (c) => {
  const loc = food.parseLatLng(c.req.query('lat'), c.req.query('lng'));
  return c.json(await food.listMerchants(c.get('cx').db, loc));
});

r.get('/merchants/:id', async (c) => {
  const { db } = c.get('cx');
  const m = await food.getMerchant(db, Number(c.req.param('id')));
  if (!m || m.status !== 'active') return c.json({ error: '找不到商家' }, 404);
  const loc = food.parseLatLng(c.req.query('lat'), c.req.query('lng'));
  const extra = loc ? { distance_m: food.distanceM(loc, m), delivery_fee: food.deliveryFee(food.distanceM(loc, m)) } : {};
  return c.json({ merchant: { ...m, ...extra }, menu: await food.listMenu(db, m.id, { onlyAvailable: true }) });
});

r.get('/images/:kind/:id', async (c) => {
  const kind = c.req.param('kind');
  if (!['merchant', 'menu'].includes(kind)) return c.notFound();
  const img = await food.getImage(c.get('cx').db, kind, Number(c.req.param('id')));
  if (!img) return c.notFound();
  return new Response(img.bytes, { headers: { 'Content-Type': img.type, 'Cache-Control': 'public, max-age=86400' } });
});

// 以下都需要 LINE 登入
r.use('/*', requireMember);

const mid = (c) => c.get('member').id;

// ---------- 用戶：下單、付款、追蹤 ----------
r.post('/orders', async (c) => {
  const cx = c.get('cx');
  const order = await food.createOrder(cx.db, mid(c), await body(c));
  const paymentUrl = await food.startPayment(cx, order);
  return c.json({ order: food.publicOrder(order), paymentUrl });
});

r.get('/orders', async (c) => c.json((await food.listMemberOrders(c.get('cx').db, mid(c))).map(food.publicOrder)));

async function myOrder(c) {
  const o = await food.getOrderByNo(c.get('cx').db, c.req.param('no'));
  if (!o || o.member_id !== mid(c)) throw new food.FoodError('找不到訂單', 404);
  return o;
}

r.get('/orders/:no', async (c) => c.json(await food.trackingView(c.get('cx').db, await myOrder(c))));

r.post('/orders/:no/pay', async (c) => c.json({ paymentUrl: await food.startPayment(c.get('cx'), await myOrder(c)) }));

r.post('/orders/:no/cancel', async (c) => {
  const cx = c.get('cx');
  const o = await myOrder(c);
  if (o.status === 'pending') {
    await food.cancelUnpaid(cx.db, o.id, '用戶取消');
  } else if (o.status === 'paid') { // 尚無外送員接單才能自行取消
    fn.refunded(cx, await food.refundOrder(cx, o, '用戶取消'));
  } else {
    throw new food.FoodError('外送員已接單，請聯絡商家取消');
  }
  return c.json(await food.trackingView(cx.db, await food.getOrderByNo(cx.db, o.order_no)));
});

// ---------- 商家 ----------
async function myMerchant(c) {
  const m = await food.getMerchantByMember(c.get('cx').db, mid(c));
  if (!m) throw new food.FoodError('請先註冊商家', 403);
  if (m.status !== 'active') throw new food.FoodError('商家帳號已停用', 403);
  return m;
}

r.get('/merchant', async (c) => {
  const { db } = c.get('cx');
  const m = await food.getMerchantByMember(db, mid(c));
  return c.json({ merchant: m, menu: m ? await food.listMenu(db, m.id) : [] });
});

// 註冊或修改商家資料
r.put('/merchant', async (c) => c.json({ merchant: await food.saveMerchant(c.get('cx').db, mid(c), await body(c)) }));

r.put('/merchant/open', async (c) => {
  const m = await myMerchant(c);
  await food.setMerchantOpen(c.get('cx').db, m.id, Boolean((await body(c)).open));
  return c.json({ merchant: await food.getMerchant(c.get('cx').db, m.id) });
});

// 新增餐點：{ items: [...] } 可一次上傳整份菜單
r.post('/merchant/menu', async (c) => {
  const m = await myMerchant(c);
  const b = await body(c);
  return c.json(await food.addMenuItems(c.get('cx').db, m.id, Array.isArray(b.items) ? b.items : [b]));
});

r.put('/merchant/menu/:id', async (c) => {
  const m = await myMerchant(c);
  return c.json(await food.updateMenuItem(c.get('cx').db, m.id, Number(c.req.param('id')), await body(c)));
});

r.delete('/merchant/menu/:id', async (c) => {
  const m = await myMerchant(c);
  await food.deleteMenuItem(c.get('cx').db, m.id, Number(c.req.param('id')));
  return c.json({ ok: true });
});

r.get('/merchant/orders', async (c) => {
  const m = await myMerchant(c);
  return c.json((await food.listMerchantOrders(c.get('cx').db, m.id)).map(food.publicOrder));
});

r.post('/merchant/orders/:no/ready', async (c) => {
  const m = await myMerchant(c);
  return c.json(food.publicOrder(await food.markReady(c.get('cx').db, m.id, c.req.param('no'))));
});

// 商家拒單（取餐前）→ 退款
r.post('/merchant/orders/:no/reject', async (c) => {
  const cx = c.get('cx');
  const m = await myMerchant(c);
  const o = await food.getOrderByNo(cx.db, c.req.param('no'));
  if (!o || o.merchant_id !== m.id) throw new food.FoodError('找不到訂單', 404);
  const reason = String((await body(c)).reason || '商家無法接單').slice(0, 100);
  const refunded = await food.refundOrder(cx, o, reason);
  fn.refunded(cx, refunded);
  return c.json(food.publicOrder(refunded));
});

// ---------- 外送員 ----------
async function myCourier(c) {
  const courier = await food.getCourierByMember(c.get('cx').db, mid(c));
  if (!courier) throw new food.FoodError('請先註冊外送員', 403);
  if (courier.status !== 'active') throw new food.FoodError('外送員帳號已停用', 403);
  return courier;
}

r.get('/courier', async (c) => {
  const { db } = c.get('cx');
  const courier = await food.getCourierByMember(db, mid(c));
  if (!courier) return c.json({ courier: null });
  const job = await food.currentJob(db, courier.id);
  return c.json({ courier, job: job && food.publicOrder(job), history: await food.courierHistory(db, courier.id) });
});

r.put('/courier', async (c) => c.json({ courier: await food.saveCourier(c.get('cx').db, mid(c), await body(c)) }));

r.put('/courier/online', async (c) => {
  const courier = await myCourier(c);
  const b = await body(c);
  const { db } = c.get('cx');
  if (b.online && b.lat !== undefined) await food.updateCourierLocation(db, courier.id, b);
  await food.setCourierOnline(db, courier.id, Boolean(b.online));
  return c.json({ courier: await food.getCourierByMember(db, mid(c)) });
});

// 即時 GPS 回報；回傳目前可接的單，前端不必另外輪詢
r.post('/courier/location', async (c) => {
  const courier = await myCourier(c);
  const { db } = c.get('cx');
  await food.updateCourierLocation(db, courier.id, await body(c));
  const fresh = await food.getCourierByMember(db, mid(c));
  const job = await food.currentJob(db, courier.id);
  return c.json({ ok: true, job: job && food.publicOrder(job), jobs: job ? [] : await food.availableJobs(db, fresh) });
});

r.get('/courier/jobs', async (c) => c.json(await food.availableJobs(c.get('cx').db, await myCourier(c))));

r.post('/courier/jobs/:no/accept', async (c) => {
  const cx = c.get('cx');
  const courier = await myCourier(c);
  const o = await food.acceptJob(cx.db, courier, c.req.param('no'));
  fn.accepted(cx, o, courier);
  return c.json(food.publicOrder(o));
});

r.post('/courier/jobs/:no/pickup', async (c) => {
  const cx = c.get('cx');
  const o = await food.pickUp(cx.db, (await myCourier(c)).id, c.req.param('no'));
  fn.pickedUp(cx, o);
  return c.json(food.publicOrder(o));
});

r.post('/courier/jobs/:no/deliver', async (c) => {
  const cx = c.get('cx');
  const o = await food.deliver(cx.db, (await myCourier(c)).id, c.req.param('no'));
  fn.delivered(cx, o);
  return c.json(food.publicOrder(o));
});

export default r;
