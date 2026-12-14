// 外送平台的 LINE 推播（背景送出）
import { push } from './api.js';
import { RULES, nearbyIdleCouriers } from '../services/food.js';

export const foodUrl = (config, page) =>
  config.line.liffId ? `https://liff.line.me/${config.line.liffId}/food/${page}` : `${config.baseUrl}/liff/food/${page}`;

const send = (cx, to, text) => cx.waitUntil(push(cx.config, to, { type: 'text', text: text.slice(0, 5000) }));
const km = (m) => `${(m / 1000).toFixed(1)} 公里`;
const track = (cx, o) => foodUrl(cx.config, `order.html?no=${o.order_no}`);

/** 付款完成：通知用戶、商家，並派單給附近的外送員 */
export async function orderPaid(cx, o) {
  send(cx, o.line_user_id, `✅ 已付款 NT$${o.amount}，正在為您尋找外送員…\n${o.merchant_name}・訂單 ${o.order_no}\n追蹤訂單：${track(cx, o)}`);
  send(cx, o.merchant_line_user_id, `🔔 新訂單 ${o.order_no}\n${o.items.map((i) => `${i.name} x${i.quantity}`).join('\n')}${o.note ? `\n備註：${o.note}` : ''}\n${foodUrl(cx.config, 'merchant.html')}`);
  const couriers = await nearbyIdleCouriers(cx.db, { lat: o.merchant_lat, lng: o.merchant_lng }, RULES.dispatchStartKm * 1000);
  for (const c of couriers.slice(0, 30)) {
    send(cx, c.line_user_id, `🛵 附近有新訂單！\n${o.merchant_name}（距離您 ${km(c.distance_m)}）\n外送距離 ${km(o.distance_m)}・外送費 NT$${o.delivery_fee}\n搶單：${foodUrl(cx.config, 'courier.html')}`);
  }
}

export const accepted = (cx, o, courier) =>
  send(cx, o.line_user_id, `🛵 外送員 ${courier.name} 已接單，正前往 ${o.merchant_name} 取餐。\n即時位置：${track(cx, o)}`);
export const pickedUp = (cx, o) => send(cx, o.line_user_id, `📦 外送員已取餐，正在前往您的地址！\n即時位置：${track(cx, o)}`);
export const delivered = (cx, o) => send(cx, o.line_user_id, `🎉 餐點已送達，祝您用餐愉快！（訂單 ${o.order_no}）`);
export const refunded = (cx, o) => {
  send(cx, o.line_user_id, `↩️ 訂單 ${o.order_no} 已取消並退款 NT$${o.amount}。\n原因：${o.cancel_reason || '—'}`);
  send(cx, o.merchant_line_user_id, `❌ 訂單 ${o.order_no} 已取消（${o.cancel_reason || '—'}），請勿出餐。`);
};
