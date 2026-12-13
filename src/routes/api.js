// LIFF 前端使用的 API（預約、購物、會員）
const express = require('express');
const config = require('../config');
const { db, getSettings } = require('../db');
const { requireMember } = require('../auth');
const booking = require('../services/booking');
const orders = require('../services/orders');
const members = require('../services/members');
const notify = require('../line/notify');

const router = express.Router();

const publicSettings = (s) => ({
  store_name: s.store_name, store_address: s.store_address, store_phone: s.store_phone,
  open_time: s.open_time, close_time: s.close_time, closed_weekdays: s.closed_weekdays,
  booking_days_ahead: Number(s.booking_days_ahead), cancel_hours: Number(s.cancel_hours),
  shipping_fee: Number(s.shipping_fee), free_shipping_over: Number(s.free_shipping_over),
});

// ---------- 公開資料 ----------
router.get('/config', (req, res) => {
  res.json({
    liffId: config.line.liffId,
    devMode: config.devMode && !config.line.loginChannelId,
    store: publicSettings(getSettings()),
  });
});

router.get('/services', (req, res) => {
  res.json(db.prepare('SELECT id, name, description, duration_min, price, deposit FROM services WHERE is_active = 1 ORDER BY sort, id').all());
});

router.get('/staff', (req, res) => {
  res.json(db.prepare('SELECT id, name, title FROM staff WHERE is_active = 1 ORDER BY sort, id').all());
});

router.get('/slots', (req, res) => {
  orders.expireStale();
  const { serviceId, date, staffId } = req.query;
  const { slots, reason } = booking.getAvailableSlots({ serviceId: Number(serviceId), date, staffId: staffId ? Number(staffId) : null });
  res.json({ slots: slots.map((s) => ({ start: s.start, end: s.end })), reason: slots.length ? null : reason || '這天已額滿' });
});

router.get('/products', (req, res) => {
  res.json(db.prepare('SELECT id, name, description, price, stock, image_url, category FROM products WHERE is_active = 1 ORDER BY sort, id').all());
});

// ---------- 會員 ----------
router.get('/me', requireMember, (req, res) => {
  res.json({
    member: req.member,
    bookings: booking.listMemberBookings(req.member.id).map((b) => ({ ...b, can_cancel: booking.canMemberCancel(b) })),
    orders: orders.listMemberOrders(req.member.id),
    pointLogs: db.prepare('SELECT * FROM point_logs WHERE member_id = ? ORDER BY id DESC LIMIT 30').all(req.member.id),
  });
});

router.put('/me', requireMember, (req, res) => {
  const { name, phone, email, birthday } = req.body || {};
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) return res.status(400).json({ error: '電話格式錯誤' });
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Email 格式錯誤' });
  if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return res.status(400).json({ error: '生日格式錯誤' });
  res.json({ member: members.updateProfile(req.member.id, { name, phone, email, birthday }) });
});

// ---------- 預約 ----------
router.post('/bookings', requireMember, async (req, res) => {
  orders.expireStale();
  const { serviceId, staffId, date, startTime, note, name, phone } = req.body || {};
  if (!req.member.phone && !phone) return res.status(400).json({ error: '請填寫聯絡電話' });
  if (name || phone) {
    members.updateProfile(req.member.id, { ...req.member, name: name || req.member.name, phone: phone || req.member.phone });
  }
  let b;
  try {
    b = booking.createBooking({ memberId: req.member.id, serviceId: Number(serviceId), staffId: staffId ? Number(staffId) : null, date, startTime, note });
  } catch (err) {
    if (err instanceof booking.BookingError) return res.status(409).json({ error: err.message });
    throw err;
  }

  if (b.status === 'awaiting_payment') {
    const order = orders.createDepositOrder(b);
    try {
      const paymentUrl = await orders.startPayment(order);
      return res.json({ booking: b, order, paymentUrl, paymentTimeoutMin: orders.PAYMENT_TIMEOUT_MIN });
    } catch (err) {
      orders.cancelOrder(order.id, '付款建立失敗');
      return res.status(502).json({ error: err.message });
    }
  }
  notify.bookingConfirmed(b);
  res.json({ booking: b });
});

router.post('/bookings/:id/cancel', requireMember, (req, res) => {
  const b = booking.getBooking(Number(req.params.id));
  if (!b || b.member_id !== req.member.id) return res.status(404).json({ error: '找不到預約' });
  if (!booking.canMemberCancel(b)) {
    return res.status(400).json({ error: `預約前 ${getSettings().cancel_hours} 小時內無法線上取消，請致電店家` });
  }
  const pending = db.prepare(`SELECT id FROM orders WHERE booking_id = ? AND status = 'pending'`).get(b.id);
  if (pending) orders.cancelOrder(pending.id, '會員取消預約');
  const updated = booking.setBookingStatus(b.id, 'cancelled');
  notify.bookingCancelled(updated);
  res.json({ booking: updated });
});

// ---------- 購物 ----------
router.post('/orders', requireMember, async (req, res) => {
  orders.expireStale();
  let order;
  try {
    order = orders.createProductOrder({ memberId: req.member.id, ...req.body });
  } catch (err) {
    if (err instanceof orders.OrderError) return res.status(400).json({ error: err.message });
    throw err;
  }
  try {
    const paymentUrl = await orders.startPayment(order);
    res.json({ order, paymentUrl, paymentTimeoutMin: orders.PAYMENT_TIMEOUT_MIN });
  } catch (err) {
    orders.cancelOrder(order.id, '付款建立失敗');
    res.status(502).json({ error: err.message });
  }
});

// 重新付款（尚未逾時的待付款訂單）
router.post('/orders/:id/pay', requireMember, async (req, res) => {
  orders.expireStale();
  const order = orders.getOrder(Number(req.params.id));
  if (!order || order.member_id !== req.member.id) return res.status(404).json({ error: '找不到訂單' });
  try {
    res.json({ paymentUrl: await orders.startPayment(order) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/orders/:id/cancel', requireMember, (req, res) => {
  const order = orders.getOrder(Number(req.params.id));
  if (!order || order.member_id !== req.member.id) return res.status(404).json({ error: '找不到訂單' });
  if (order.status !== 'pending') return res.status(400).json({ error: '已付款訂單請聯繫店家辦理退款' });
  res.json({ order: orders.cancelOrder(order.id, '會員取消') });
});

module.exports = router;
