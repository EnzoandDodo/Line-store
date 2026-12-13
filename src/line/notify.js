// 交易相關的 LINE 推播通知
const { push } = require('./client');
const msg = require('./messages');

module.exports = {
  bookingConfirmed: (b) => push(b.line_user_id, msg.bookingMessage(b)),
  bookingCancelled: (b, byStore = false) => push(b.line_user_id, msg.bookingMessage(b, byStore ? '預約已由店家取消' : '預約已取消', '#999999')),
  orderPaid: (o) => push(o.line_user_id, msg.orderPaidMessage(o)),
  orderShipped: (o) => push(o.line_user_id, msg.text(`📦 您的訂單 ${o.order_no} 已出貨${o.delivery === 'pickup' ? '／可到店取貨' : ''}，感謝您的購買！`)),
  text: (lineUserId, t) => push(lineUserId, msg.text(t)),
};
