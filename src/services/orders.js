const crypto = require('crypto');
const config = require('../config');
const { db, getSettings } = require('../db');
const linepay = require('./linepay');
const members = require('./members');
const booking = require('./booking');

const PAYMENT_TIMEOUT_MIN = 20; // 未付款訂單 / 待付訂金預約保留時間

class OrderError extends Error {}

function newOrderNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${ymd}${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function getOrder(id) {
  const order = db.prepare(`
    SELECT o.*, m.line_user_id, m.display_name AS member_display_name, m.name AS member_name
    FROM orders o JOIN members m ON m.id = o.member_id WHERE o.id = ?
  `).get(id);
  if (order) order.items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(id);
  return order;
}

function getOrderByNo(orderNo) {
  const row = db.prepare('SELECT id FROM orders WHERE order_no = ?').get(orderNo);
  return row ? getOrder(row.id) : null;
}

function listMemberOrders(memberId) {
  const orders = db.prepare('SELECT * FROM orders WHERE member_id = ? ORDER BY id DESC LIMIT 50').all(memberId);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
  return orders.map((o) => ({ ...o, items: items.all(o.id) }));
}

/** 建立商品訂單：檢查並保留庫存 */
function createProductOrder({ memberId, items, delivery, recipient, phone, address, note }) {
  if (!Array.isArray(items) || !items.length) throw new OrderError('購物車是空的');
  const settings = getSettings();
  return db.transaction(() => {
    const lines = [];
    for (const it of items) {
      const qty = Math.floor(Number(it.quantity));
      if (!(qty > 0 && qty <= 99)) throw new OrderError('商品數量錯誤');
      const p = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(it.productId);
      if (!p) throw new OrderError('商品已下架');
      if (p.stock < qty) throw new OrderError(`「${p.name}」庫存不足（剩 ${p.stock}）`);
      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(qty, p.id);
      lines.push({ product_id: p.id, name: p.name, price: p.price, quantity: qty });
    }
    const isDelivery = delivery === 'delivery';
    if (isDelivery && !(recipient && phone && address)) throw new OrderError('宅配請填寫收件人、電話與地址');
    const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
    const fee = isDelivery && subtotal < Number(settings.free_shipping_over) ? Number(settings.shipping_fee) || 0 : 0;
    if (fee > 0) lines.push({ product_id: null, name: '運費', price: fee, quantity: 1 });
    const amount = subtotal + fee;

    const info = db.prepare(`
      INSERT INTO orders (order_no, member_id, type, amount, delivery, recipient, phone, address, note)
      VALUES (?, ?, 'product', ?, ?, ?, ?, ?, ?)
    `).run(newOrderNo(), memberId, amount, isDelivery ? 'delivery' : 'pickup', recipient || null, phone || null, address || null, note || null);
    const ins = db.prepare('INSERT INTO order_items (order_id, product_id, name, price, quantity) VALUES (?, ?, ?, ?, ?)');
    for (const l of lines) ins.run(info.lastInsertRowid, l.product_id, l.name, l.price, l.quantity);
    return getOrder(info.lastInsertRowid);
  })();
}

/** 預約訂金訂單 */
function createDepositOrder(b) {
  const info = db.prepare(`
    INSERT INTO orders (order_no, member_id, type, booking_id, amount) VALUES (?, ?, 'booking_deposit', ?, ?)
  `).run(newOrderNo(), b.member_id, b.id, b.service_deposit);
  db.prepare('INSERT INTO order_items (order_id, name, price, quantity) VALUES (?, ?, ?, 1)')
    .run(info.lastInsertRowid, `預約訂金：${b.service_name} ${b.date} ${b.start_time}`, b.service_deposit);
  return getOrder(info.lastInsertRowid);
}

/** 向 LINE Pay 發起付款，回傳 { web, app } 付款網址 */
async function startPayment(order) {
  if (order.status !== 'pending') throw new OrderError('此訂單無法付款');
  const settings = getSettings();
  if (!config.linePayEnabled) {
    if (!config.devMode) throw new OrderError('尚未設定 LINE Pay');
    const url = `${config.baseUrl}/pay/mock?orderNo=${order.order_no}`;
    return { web: url, app: url, mock: true };
  }
  const info = await linepay.requestPayment({
    order,
    items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })),
    packageName: settings.store_name,
  });
  db.prepare('UPDATE orders SET transaction_id = ? WHERE id = ?').run(info.transactionId, order.id);
  return { web: info.paymentUrl.web, app: info.paymentUrl.app };
}

/**
 * 付款完成：標記已付款、發點數、確認預約。
 * 冪等：重複呼叫不會重複發點數。
 * 回傳 { order, changed }
 */
function markPaid(orderId, transactionId) {
  return db.transaction(() => {
    const order = getOrder(orderId);
    if (order.status === 'paid') return { order, changed: false };
    if (order.status !== 'pending') throw new OrderError(`訂單狀態為 ${order.status}，無法完成付款`);
    db.prepare(`UPDATE orders SET status = 'paid', transaction_id = COALESCE(?, transaction_id), paid_at = datetime('now','localtime') WHERE id = ?`)
      .run(transactionId || null, orderId);
    if (order.booking_id) booking.setBookingStatus(order.booking_id, 'confirmed');
    const pts = members.pointsForAmount(order.amount);
    if (pts > 0) members.addPoints(order.member_id, pts, `訂單 ${order.order_no} 消費回饋`);
    return { order: getOrder(orderId), changed: true };
  })();
}

/** LINE Pay confirmUrl 被呼叫時 */
async function confirmLinePay(orderNo, transactionId) {
  const order = getOrderByNo(orderNo);
  if (!order) throw new OrderError('找不到訂單');
  if (order.status === 'paid') return { order, changed: false };
  if (order.transaction_id && order.transaction_id !== String(transactionId)) throw new OrderError('交易編號不符');
  await linepay.confirmPayment(transactionId, order.amount);
  return markPaid(order.id, String(transactionId));
}

/** 取消未付款訂單並釋放庫存 / 預約時段 */
function cancelOrder(orderId, reason = 'cancelled') {
  return db.transaction(() => {
    const order = getOrder(orderId);
    if (!order || order.status !== 'pending') return order;
    db.prepare(`UPDATE orders SET status = 'cancelled', note = COALESCE(note || ' / ', '') || ? WHERE id = ?`).run(reason, orderId);
    for (const it of order.items) {
      if (it.product_id) db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(it.quantity, it.product_id);
    }
    if (order.booking_id) {
      db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'awaiting_payment'`).run(order.booking_id);
    }
    return getOrder(orderId);
  })();
}

/** 定期清除逾時未付款的訂單 */
function expireStale() {
  const rows = db.prepare(`
    SELECT id FROM orders WHERE status = 'pending' AND created_at < datetime('now','localtime', ?)
  `).all(`-${PAYMENT_TIMEOUT_MIN} minutes`);
  for (const r of rows) cancelOrder(r.id, '逾時未付款');
  return rows.length;
}

function setOrderStatus(id, status) {
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, id);
  return getOrder(id);
}

module.exports = {
  createProductOrder, createDepositOrder, startPayment, markPaid, confirmLinePay, cancelOrder,
  expireStale, getOrder, getOrderByNo, listMemberOrders, setOrderStatus, OrderError, PAYMENT_TIMEOUT_MIN,
};
