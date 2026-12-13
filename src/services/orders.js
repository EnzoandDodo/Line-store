import crypto from 'node:crypto';
import { all, first, run, stmt, getSettings, NOW } from '../db.js';
import * as linepay from './linepay.js';
import { pointStatements, pointsForAmount } from './members.js';

export const PAYMENT_TIMEOUT_MIN = 20; // 未付款訂單 / 待付訂金預約保留時間

export class OrderError extends Error {}

function newOrderNo() {
  const d = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  return `${d}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function getOrder(db, id) {
  const order = await first(db, `
    SELECT o.*, m.line_user_id, m.display_name AS member_display_name, m.name AS member_name
    FROM orders o JOIN members m ON m.id = o.member_id WHERE o.id = ?`, id);
  if (order) order.items = await all(db, 'SELECT * FROM order_items WHERE order_id = ?', id);
  return order;
}

export async function getOrderByNo(db, orderNo) {
  const row = await first(db, 'SELECT id FROM orders WHERE order_no = ?', orderNo);
  return row ? getOrder(db, row.id) : null;
}

export async function attachItems(db, orders) {
  if (!orders.length) return orders;
  const items = await all(db, `SELECT * FROM order_items WHERE order_id IN (${orders.map(() => '?').join(',')})`, ...orders.map((o) => o.id));
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) }));
}

export async function listMemberOrders(db, memberId) {
  return attachItems(db, await all(db, 'SELECT * FROM orders WHERE member_id = ? ORDER BY id DESC LIMIT 50', memberId));
}

/**
 * 建立商品訂單並保留庫存。
 * 全部寫入放在同一個 batch：products.stock 有 CHECK (stock >= 0)，庫存不足時整批自動回滾。
 */
export async function createProductOrder(db, { memberId, items, delivery, recipient, phone, address, note }) {
  if (!Array.isArray(items) || !items.length) throw new OrderError('購物車是空的');
  const settings = await getSettings(db);
  const lines = [];
  for (const it of items) {
    const qty = Math.floor(Number(it.quantity));
    if (!(qty > 0 && qty <= 99)) throw new OrderError('商品數量錯誤');
    const p = await first(db, 'SELECT * FROM products WHERE id = ? AND is_active = 1', Number(it.productId));
    if (!p) throw new OrderError('商品已下架');
    if (p.stock < qty) throw new OrderError(`「${p.name}」庫存不足（剩 ${p.stock}）`);
    lines.push({ product_id: p.id, name: p.name, price: p.price, quantity: qty });
  }
  const isDelivery = delivery === 'delivery';
  if (isDelivery && !(recipient && phone && address)) throw new OrderError('宅配請填寫收件人、電話與地址');
  const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const fee = isDelivery && subtotal < Number(settings.free_shipping_over) ? Number(settings.shipping_fee) || 0 : 0;
  if (fee > 0) lines.push({ product_id: null, name: '運費', price: fee, quantity: 1 });

  const orderNo = newOrderNo();
  const orderIdSql = '(SELECT id FROM orders WHERE order_no = ?)';
  try {
    await db.batch([
      ...lines.filter((l) => l.product_id).map((l) => stmt(db, 'UPDATE products SET stock = stock - ? WHERE id = ?', l.quantity, l.product_id)),
      stmt(db, `INSERT INTO orders (order_no, member_id, type, amount, delivery, recipient, phone, address, note)
                VALUES (?, ?, 'product', ?, ?, ?, ?, ?, ?)`,
      orderNo, memberId, subtotal + fee, isDelivery ? 'delivery' : 'pickup', recipient || null, phone || null, address || null, note || null),
      ...lines.map((l) => stmt(db, `INSERT INTO order_items (order_id, product_id, name, price, quantity) VALUES (${orderIdSql}, ?, ?, ?, ?)`,
        orderNo, l.product_id, l.name, l.price, l.quantity)),
    ]);
  } catch (err) {
    if (/CHECK constraint/i.test(String(err.message))) throw new OrderError('商品庫存不足，請重新整理');
    throw err;
  }
  return getOrderByNo(db, orderNo);
}

/** 預約訂金訂單 */
export async function createDepositOrder(db, b) {
  const orderNo = newOrderNo();
  await db.batch([
    stmt(db, `INSERT INTO orders (order_no, member_id, type, booking_id, amount) VALUES (?, ?, 'booking_deposit', ?, ?)`,
      orderNo, b.member_id, b.id, b.service_deposit),
    stmt(db, 'INSERT INTO order_items (order_id, name, price, quantity) VALUES ((SELECT id FROM orders WHERE order_no = ?), ?, ?, 1)',
      orderNo, `預約訂金：${b.service_name} ${b.date} ${b.start_time}`, b.service_deposit),
  ]);
  return getOrderByNo(db, orderNo);
}

/** 向 LINE Pay 發起付款，回傳 { web, app } 付款網址 */
export async function startPayment(cx, order) {
  if (order.status !== 'pending') throw new OrderError('此訂單無法付款');
  const { config, db } = cx;
  if (!config.linePayEnabled) {
    if (!config.devMode) throw new OrderError('尚未設定 LINE Pay');
    const url = `${config.baseUrl}/pay/mock?orderNo=${order.order_no}`;
    return { web: url, app: url, mock: true };
  }
  const settings = await getSettings(db);
  const info = await linepay.requestPayment(config, {
    order,
    items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })),
    packageName: settings.store_name,
  });
  await run(db, 'UPDATE orders SET transaction_id = ? WHERE id = ?', info.transactionId, order.id);
  return { web: info.paymentUrl.web, app: info.paymentUrl.app };
}

/**
 * 付款完成：標記已付款、發點數、確認預約。
 * 用「WHERE status = 'pending'」確保只處理一次，重複呼叫不會重複發點數。
 */
export async function markPaid(db, orderId, transactionId) {
  const order = await getOrder(db, orderId);
  if (order.status === 'paid') return { order, changed: false };
  if (order.status !== 'pending') throw new OrderError(`訂單狀態為 ${order.status}，無法完成付款`);
  const res = await run(db, `UPDATE orders SET status = 'paid', transaction_id = COALESCE(?, transaction_id), paid_at = ${NOW}
                             WHERE id = ? AND status = 'pending'`, transactionId || null, orderId);
  if (res.meta.changes !== 1) return { order: await getOrder(db, orderId), changed: false };
  const follow = [];
  if (order.booking_id) follow.push(stmt(db, `UPDATE bookings SET status = 'confirmed' WHERE id = ?`, order.booking_id));
  const pts = await pointsForAmount(db, order.amount);
  if (pts > 0) follow.push(...pointStatements(db, order.member_id, pts, `訂單 ${order.order_no} 消費回饋`));
  if (follow.length) await db.batch(follow);
  return { order: await getOrder(db, orderId), changed: true };
}

/** LINE Pay confirmUrl 被呼叫時 */
export async function confirmLinePay(cx, orderNo, transactionId) {
  const order = await getOrderByNo(cx.db, orderNo);
  if (!order) throw new OrderError('找不到訂單');
  if (order.status === 'paid') return { order, changed: false };
  if (order.transaction_id && order.transaction_id !== String(transactionId)) throw new OrderError('交易編號不符');
  await linepay.confirmPayment(cx.config, transactionId, order.amount);
  return markPaid(cx.db, order.id, String(transactionId));
}

/** 取消未付款訂單並釋放庫存 / 預約時段 */
export async function cancelOrder(db, orderId, reason = 'cancelled') {
  const order = await getOrder(db, orderId);
  if (!order || order.status !== 'pending') return order;
  const res = await run(db, `UPDATE orders SET status = 'cancelled', note = COALESCE(note || ' / ', '') || ? WHERE id = ? AND status = 'pending'`, reason, orderId);
  if (res.meta.changes === 1) {
    const follow = order.items.filter((it) => it.product_id)
      .map((it) => stmt(db, 'UPDATE products SET stock = stock + ? WHERE id = ?', it.quantity, it.product_id));
    if (order.booking_id) follow.push(stmt(db, `UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'awaiting_payment'`, order.booking_id));
    if (follow.length) await db.batch(follow);
  }
  return getOrder(db, orderId);
}

/** 清除逾時未付款的訂單（由 Cron 與相關 API 呼叫） */
export async function expireStale(db) {
  const rows = await all(db, `SELECT id FROM orders WHERE status = 'pending' AND created_at < datetime('now','+8 hours', ?)`, `-${PAYMENT_TIMEOUT_MIN} minutes`);
  for (const r of rows) await cancelOrder(db, r.id, '逾時未付款');
  return rows.length;
}

export async function setOrderStatus(db, id, status) {
  await run(db, 'UPDATE orders SET status = ? WHERE id = ?', status, id);
  return getOrder(db, id);
}
