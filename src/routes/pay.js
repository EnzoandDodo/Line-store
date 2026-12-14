// LINE Pay 付款回呼
import { Hono } from 'hono';
import * as orders from '../services/orders.js';
import * as booking from '../services/booking.js';
import * as notify from '../line/notify.js';
import * as food from '../services/food.js';
import * as foodNotify from '../line/foodNotify.js';

const pay = new Hono();

async function afterPaid(cx, order) {
  notify.orderPaid(cx, order);
  if (order.booking_id) notify.bookingConfirmed(cx, await booking.getBooking(cx.db, order.booking_id));
}

const result = (c, status, order) =>
  c.redirect(`/pay/result.html?status=${status}${order ? `&orderNo=${encodeURIComponent(order.order_no)}` : ''}`);

// LINE Pay 使用者授權後導回此網址：?transactionId=...&orderId=...
pay.get('/linepay/confirm', async (c) => {
  const cx = c.get('cx');
  const transactionId = c.req.query('transactionId') || '';
  const orderId = c.req.query('orderId') || '';
  if (!/^\d+$/.test(transactionId) || !orderId) return result(c, 'error');
  try {
    const { order, changed } = await orders.confirmLinePay(cx, orderId, transactionId);
    if (changed) await afterPaid(cx, order);
    return result(c, 'success', order);
  } catch (err) {
    console.error('[LINE Pay confirm]', err.message);
    return result(c, 'error', await orders.getOrderByNo(cx.db, orderId));
  }
});

// 不立即取消：使用者可在會員中心重新付款，逾時後自動取消
pay.get('/linepay/cancel', async (c) => result(c, 'cancel', await orders.getOrderByNo(c.get('cx').db, c.req.query('orderId') || '')));

// 開發模式的模擬付款（未設定 LINE Pay 時）
pay.get('/mock', async (c) => {
  const cx = c.get('cx');
  if (!cx.config.devMode || cx.config.linePayEnabled) return c.notFound();
  const order = await orders.getOrderByNo(cx.db, c.req.query('orderNo') || '');
  if (!order) return result(c, 'error');
  try {
    const { order: paid, changed } = await orders.markPaid(cx.db, order.id, `MOCK-${Date.now()}`);
    if (changed) await afterPaid(cx, paid);
    return result(c, 'success', paid);
  } catch {
    return result(c, 'error', order);
  }
});

// ---------- 外送訂單 ----------
const foodResult = (c, status, orderNo) =>
  c.redirect(orderNo ? `/liff/food/order.html?no=${encodeURIComponent(orderNo)}&pay=${status}` : `/pay/result.html?status=${status}`);

async function foodPaid(c, run) {
  const cx = c.get('cx');
  try {
    const { order, changed } = await run(cx);
    if (changed) cx.waitUntil(foodNotify.orderPaid(cx, order).catch((e) => console.error('[food dispatch]', e.message)));
    return foodResult(c, 'success', order.order_no);
  } catch (err) {
    console.error('[food pay]', err.message);
    return foodResult(c, 'error', c.req.query('orderId') || c.req.query('orderNo'));
  }
}

pay.get('/food/confirm', (c) => {
  const transactionId = c.req.query('transactionId') || '';
  const orderId = c.req.query('orderId') || '';
  if (!/^\d+$/.test(transactionId) || !orderId) return foodResult(c, 'error');
  return foodPaid(c, (cx) => food.confirmLinePay(cx, orderId, transactionId));
});

pay.get('/food/cancel', (c) => foodResult(c, 'cancel', c.req.query('orderId')));

pay.get('/food/mock', (c) => {
  const { config } = c.get('cx');
  if (!config.devMode || config.linePayEnabled) return c.notFound();
  return foodPaid(c, (cx) => food.markPaid(cx.db, c.req.query('orderNo') || '', `MOCK-${Date.now()}`));
});

export default pay;
