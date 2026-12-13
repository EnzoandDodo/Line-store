// LIFF 前端使用的 API（預約、購物、會員）
import { Hono } from 'hono';
import { all, first, getSettings } from '../db.js';
import { requireMember } from '../auth.js';
import * as booking from '../services/booking.js';
import * as orders from '../services/orders.js';
import * as members from '../services/members.js';
import * as notify from '../line/notify.js';

const api = new Hono();

const body = (c) => c.req.json().catch(() => ({}));

const publicSettings = (s) => ({
  store_name: s.store_name, store_address: s.store_address, store_phone: s.store_phone,
  open_time: s.open_time, close_time: s.close_time, closed_weekdays: s.closed_weekdays,
  booking_days_ahead: Number(s.booking_days_ahead), cancel_hours: Number(s.cancel_hours),
  shipping_fee: Number(s.shipping_fee), free_shipping_over: Number(s.free_shipping_over),
});

// ---------- 公開資料 ----------
api.get('/config', async (c) => {
  const { config, db } = c.get('cx');
  return c.json({
    liffId: config.line.liffId,
    bookingUrl: config.bookingUrl,
    devMode: config.devMode && !config.line.loginChannelId,
    today: booking.todayStr(),
    store: publicSettings(await getSettings(db)),
  });
});

api.get('/services', async (c) => c.json(await all(c.get('cx').db,
  'SELECT id, name, description, duration_min, price, deposit FROM services WHERE is_active = 1 ORDER BY sort, id')));

api.get('/staff', async (c) => c.json(await all(c.get('cx').db, 'SELECT id, name, title FROM staff WHERE is_active = 1 ORDER BY sort, id')));

api.get('/slots', async (c) => {
  const { db } = c.get('cx');
  await orders.expireStale(db);
  const { serviceId, date, staffId } = c.req.query();
  const { slots, reason } = await booking.getAvailableSlots(db, { serviceId: Number(serviceId), date, staffId: staffId ? Number(staffId) : null });
  return c.json({ slots: slots.map((s) => ({ start: s.start, end: s.end })), reason: slots.length ? null : reason || '這天已額滿' });
});

api.get('/products', async (c) => c.json(await all(c.get('cx').db,
  'SELECT id, name, description, price, stock, image_url, category FROM products WHERE is_active = 1 ORDER BY sort, id')));

// ---------- 會員 ----------
api.get('/me', requireMember, async (c) => {
  const { db } = c.get('cx');
  const member = c.get('member');
  const settings = await getSettings(db);
  const [bookings, orderList, pointLogs] = await Promise.all([
    booking.listMemberBookings(db, member.id),
    orders.listMemberOrders(db, member.id),
    all(db, 'SELECT * FROM point_logs WHERE member_id = ? ORDER BY id DESC LIMIT 30', member.id),
  ]);
  return c.json({
    member,
    bookings: bookings.map((b) => ({ ...b, can_cancel: booking.canMemberCancel(b, settings) })),
    orders: orderList,
    pointLogs,
  });
});

api.put('/me', requireMember, async (c) => {
  const { name, phone, email, birthday } = await body(c);
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) return c.json({ error: '電話格式錯誤' }, 400);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: 'Email 格式錯誤' }, 400);
  if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return c.json({ error: '生日格式錯誤' }, 400);
  return c.json({ member: await members.updateProfile(c.get('cx').db, c.get('member').id, { name, phone, email, birthday }) });
});

// ---------- 預約 ----------
api.post('/bookings', requireMember, async (c) => {
  const cx = c.get('cx');
  const { db } = cx;
  const me = c.get('member');
  await orders.expireStale(db);
  const { serviceId, staffId, date, startTime, note, name, phone } = await body(c);
  if (!me.phone && !phone) return c.json({ error: '請填寫聯絡電話' }, 400);
  if (name || phone) await members.updateProfile(db, me.id, { ...me, name: name || me.name, phone: phone || me.phone });

  let b;
  try {
    b = await booking.createBooking(db, { memberId: me.id, serviceId: Number(serviceId), staffId: staffId ? Number(staffId) : null, date, startTime, note });
  } catch (err) {
    if (err instanceof booking.BookingError) return c.json({ error: err.message }, 409);
    throw err;
  }

  if (b.status === 'awaiting_payment') {
    const order = await orders.createDepositOrder(db, b);
    try {
      const paymentUrl = await orders.startPayment(cx, order);
      return c.json({ booking: b, order, paymentUrl, paymentTimeoutMin: orders.PAYMENT_TIMEOUT_MIN });
    } catch (err) {
      await orders.cancelOrder(db, order.id, '付款建立失敗');
      return c.json({ error: err.message }, 502);
    }
  }
  notify.bookingConfirmed(cx, b);
  return c.json({ booking: b });
});

api.post('/bookings/:id/cancel', requireMember, async (c) => {
  const cx = c.get('cx');
  const { db } = cx;
  const b = await booking.getBooking(db, Number(c.req.param('id')));
  if (!b || b.member_id !== c.get('member').id) return c.json({ error: '找不到預約' }, 404);
  const settings = await getSettings(db);
  if (!booking.canMemberCancel(b, settings)) {
    return c.json({ error: `預約前 ${settings.cancel_hours} 小時內無法線上取消，請致電店家` }, 400);
  }
  const pending = await first(db, `SELECT id FROM orders WHERE booking_id = ? AND status = 'pending'`, b.id);
  if (pending) await orders.cancelOrder(db, pending.id, '會員取消預約');
  const updated = await booking.setBookingStatus(db, b.id, 'cancelled');
  notify.bookingCancelled(cx, updated);
  return c.json({ booking: updated });
});

// ---------- 購物 ----------
api.post('/orders', requireMember, async (c) => {
  const cx = c.get('cx');
  await orders.expireStale(cx.db);
  let order;
  try {
    order = await orders.createProductOrder(cx.db, { ...(await body(c)), memberId: c.get('member').id });
  } catch (err) {
    if (err instanceof orders.OrderError) return c.json({ error: err.message }, 400);
    throw err;
  }
  try {
    const paymentUrl = await orders.startPayment(cx, order);
    return c.json({ order, paymentUrl, paymentTimeoutMin: orders.PAYMENT_TIMEOUT_MIN });
  } catch (err) {
    await orders.cancelOrder(cx.db, order.id, '付款建立失敗');
    return c.json({ error: err.message }, 502);
  }
});

// 重新付款（尚未逾時的待付款訂單）
api.post('/orders/:id/pay', requireMember, async (c) => {
  const cx = c.get('cx');
  await orders.expireStale(cx.db);
  const order = await orders.getOrder(cx.db, Number(c.req.param('id')));
  if (!order || order.member_id !== c.get('member').id) return c.json({ error: '找不到訂單' }, 404);
  try {
    return c.json({ paymentUrl: await orders.startPayment(cx, order) });
  } catch (err) {
    return c.json({ error: err.message }, 400);
  }
});

api.post('/orders/:id/cancel', requireMember, async (c) => {
  const { db } = c.get('cx');
  const order = await orders.getOrder(db, Number(c.req.param('id')));
  if (!order || order.member_id !== c.get('member').id) return c.json({ error: '找不到訂單' }, 404);
  if (order.status !== 'pending') return c.json({ error: '已付款訂單請聯繫店家辦理退款' }, 400);
  return c.json({ order: await orders.cancelOrder(db, order.id, '會員取消') });
});

export default api;
