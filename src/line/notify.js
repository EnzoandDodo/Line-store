// 交易相關的 LINE 推播通知（以 waitUntil 背景送出，不拖慢回應）
import { push } from './api.js';
import * as msg from './messages.js';

const send = (cx, to, m) => cx.waitUntil(push(cx.config, to, m));

export const bookingConfirmed = (cx, b) => send(cx, b.line_user_id, msg.bookingMessage(cx.config, b));
export const bookingCancelled = (cx, b, byStore = false) =>
  send(cx, b.line_user_id, msg.bookingMessage(cx.config, b, byStore ? '預約已由店家取消' : '預約已取消', '#999999'));
export const orderPaid = (cx, o) => send(cx, o.line_user_id, msg.orderPaidMessage(cx.config, o));
export const orderShipped = (cx, o) =>
  send(cx, o.line_user_id, msg.text(cx.config, `📦 您的訂單 ${o.order_no} 已出貨${o.delivery === 'pickup' ? '／可到店取貨' : ''}，感謝您的購買！`));
export const text = (cx, lineUserId, t) => send(cx, lineUserId, msg.text(cx.config, t));
