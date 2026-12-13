// LINE Pay 付款回呼
const express = require('express');
const config = require('../config');
const orders = require('../services/orders');
const booking = require('../services/booking');
const notify = require('../line/notify');

const router = express.Router();

function afterPaid(order) {
  notify.orderPaid(order);
  if (order.booking_id) notify.bookingConfirmed(booking.getBooking(order.booking_id));
}

const result = (res, status, order) =>
  res.redirect(`/pay/result.html?status=${status}${order ? `&orderNo=${encodeURIComponent(order.order_no)}` : ''}`);

// LINE Pay 使用者授權後導回此網址：?transactionId=...&orderId=...
router.get('/linepay/confirm', async (req, res) => {
  const { transactionId, orderId } = req.query;
  if (!/^\d+$/.test(String(transactionId || '')) || !orderId) return result(res, 'error');
  try {
    const { order, changed } = await orders.confirmLinePay(String(orderId), String(transactionId));
    if (changed) afterPaid(order);
    result(res, 'success', order);
  } catch (err) {
    console.error('[LINE Pay confirm]', err.message);
    result(res, 'error', orders.getOrderByNo(String(orderId)));
  }
});

router.get('/linepay/cancel', (req, res) => {
  const order = orders.getOrderByNo(String(req.query.orderId || ''));
  // 不立即取消：使用者可在會員中心重新付款，逾時後自動取消
  result(res, 'cancel', order);
});

// 開發模式的模擬付款（未設定 LINE Pay 時）
router.get('/mock', (req, res) => {
  if (!config.devMode) return res.sendStatus(404);
  const order = orders.getOrderByNo(String(req.query.orderNo || ''));
  if (!order) return result(res, 'error');
  try {
    const { order: paid, changed } = orders.markPaid(order.id, `MOCK-${Date.now()}`);
    if (changed) afterPaid(paid);
    result(res, 'success', paid);
  } catch (err) {
    result(res, 'error', order);
  }
});

module.exports = router;
