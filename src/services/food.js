// 外送平台：商家、菜單、外送員、訂單、派單
import crypto from 'node:crypto';
import { all, first, run, stmt, NOW } from '../db.js';
import * as linepay from './linepay.js';

export class FoodError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------- 平台參數 ----------
export const RULES = {
  deliveryBase: 30,          // 外送費起跳（元）
  deliveryPerKm: 10,         // 每公里加收（元）
  maxDeliveryKm: 8,          // 商家 → 用戶 最遠可外送距離
  dispatchStartKm: 3,        // 一開始只通知商家附近 3 公里內的外送員
  dispatchStepKm: 1,         // 沒人接單時，每過 1 分鐘擴大 1 公里
  dispatchMaxKm: 10,
  courierFreshMs: 2 * 60 * 1000,   // 外送員位置超過 2 分鐘沒更新，視為離線、不派單
  paymentTimeoutMin: 20,     // 未付款訂單保留時間
  noCourierTimeoutMin: 30,   // 付款後多久沒人接單 → 自動退款
};

const ACTIVE = ['accepted', 'picked_up'];

// ---------- 地理計算 ----------
export function distanceM(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

export const deliveryFee = (m) => RULES.deliveryBase + Math.ceil(m / 1000) * RULES.deliveryPerKm;

/** 訂單付款後經過的時間，決定派單半徑（公尺） */
export function dispatchRadiusM(paidAt, now = Date.now()) {
  const min = paidAt ? Math.max(0, (now - twToMs(paidAt)) / 60000) : 0;
  return Math.min(RULES.dispatchMaxKm, RULES.dispatchStartKm + Math.floor(min) * RULES.dispatchStepKm) * 1000;
}

const twToMs = (s) => Date.parse(`${String(s).replace(' ', 'T')}+08:00`);

export function parseLatLng(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { lat: a, lng: b };
}

// ---------- 輸入檢查 ----------
const str = (v, max, label, required = true) => {
  const s = String(v ?? '').trim();
  if (required && !s) throw new FoodError(`請填寫${label}`);
  if (s.length > max) throw new FoodError(`${label}太長（最多 ${max} 字）`);
  return s || null;
};
const phoneOf = (v) => {
  const s = str(v, 20, '電話');
  if (!/^[\d+\-() #]{6,20}$/.test(s)) throw new FoodError('電話格式錯誤');
  return s;
};
const MAX_IMAGE = 300 * 1024; // data URL 最大 300KB（前端會先縮圖）
export function imageOf(v) {
  if (v === undefined) return undefined; // 不修改
  if (!v) return null; // 移除
  const s = String(v);
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw new FoodError('圖片格式錯誤（限 JPG / PNG / WebP）');
  if (s.length > MAX_IMAGE) throw new FoodError('圖片太大，請換一張較小的照片');
  return s;
}
const priceOf = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new FoodError('價格須為 0 ~ 100000 的整數');
  return n;
};

// ---------- 商家 ----------
const MERCHANT_COLS = `id, member_id, name, phone, address, lat, lng, description, prep_min, is_open, status,
  (image IS NOT NULL) AS has_image, updated_at`;

export const getMerchantByMember = (db, memberId) => first(db, `SELECT ${MERCHANT_COLS} FROM food_merchants WHERE member_id = ?`, memberId);
export const getMerchant = (db, id) => first(db, `SELECT ${MERCHANT_COLS} FROM food_merchants WHERE id = ?`, id);

function merchantFields(b) {
  const loc = parseLatLng(b.lat, b.lng);
  if (!loc) throw new FoodError('請在地圖上標示商家位置');
  const prep = Math.floor(Number(b.prep_min ?? 15));
  return {
    name: str(b.name, 50, '店名'),
    phone: phoneOf(b.phone),
    address: str(b.address, 200, '地址'),
    description: str(b.description, 500, '介紹', false),
    prep_min: prep >= 0 && prep <= 180 ? prep : 15,
    ...loc,
  };
}

export async function saveMerchant(db, memberId, b) {
  const f = merchantFields(b);
  const image = imageOf(b.image);
  const existing = await getMerchantByMember(db, memberId);
  if (!existing) {
    await run(db, `INSERT INTO food_merchants (member_id, name, phone, address, description, prep_min, lat, lng, image)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    memberId, f.name, f.phone, f.address, f.description, f.prep_min, f.lat, f.lng, image ?? null);
  } else {
    await run(db, `UPDATE food_merchants SET name = ?, phone = ?, address = ?, description = ?, prep_min = ?, lat = ?, lng = ?,
                   image = CASE WHEN ? THEN ? ELSE image END, updated_at = ${NOW} WHERE id = ?`,
    f.name, f.phone, f.address, f.description, f.prep_min, f.lat, f.lng, image !== undefined ? 1 : 0, image ?? null, existing.id);
  }
  return getMerchantByMember(db, memberId);
}

export async function setMerchantOpen(db, merchantId, open) {
  await run(db, `UPDATE food_merchants SET is_open = ?, updated_at = ${NOW} WHERE id = ?`, open ? 1 : 0, merchantId);
}

/** 用戶看到的商家列表：營業中、有上架餐點；有給位置時只列出可外送範圍內，並依距離排序 */
export async function listMerchants(db, loc) {
  const rows = await all(db, `
    SELECT ${MERCHANT_COLS},
      (SELECT COUNT(*) FROM food_menu_items i WHERE i.merchant_id = m.id AND i.is_deleted = 0 AND i.is_available = 1) AS item_count,
      (SELECT MIN(price) FROM food_menu_items i WHERE i.merchant_id = m.id AND i.is_deleted = 0 AND i.is_available = 1) AS min_price
    FROM food_merchants m WHERE status = 'active' AND is_open = 1`);
  let list = rows.filter((m) => m.item_count > 0);
  if (loc) {
    list = list.map((m) => {
      const d = distanceM(loc, m);
      return { ...m, distance_m: d, delivery_fee: deliveryFee(d) };
    }).filter((m) => m.distance_m <= RULES.maxDeliveryKm * 1000).sort((a, b) => a.distance_m - b.distance_m);
  }
  return list;
}

// ---------- 菜單 ----------
const MENU_COLS = `id, merchant_id, category, name, description, price, is_available, sort, (image IS NOT NULL) AS has_image, updated_at`;

export const listMenu = (db, merchantId, { onlyAvailable = false } = {}) => all(db, `
  SELECT ${MENU_COLS} FROM food_menu_items WHERE merchant_id = ? AND is_deleted = 0 ${onlyAvailable ? 'AND is_available = 1' : ''}
  ORDER BY sort, id`, merchantId);

function menuFields(b) {
  return {
    name: str(b.name, 60, '品名'),
    category: str(b.category, 30, '分類', false),
    description: str(b.description, 300, '說明', false),
    price: priceOf(b.price),
    is_available: b.is_available === undefined ? 1 : b.is_available ? 1 : 0,
    sort: Number.isInteger(Number(b.sort)) ? Number(b.sort) : 0,
  };
}

export async function addMenuItems(db, merchantId, items) {
  if (!Array.isArray(items) || !items.length) throw new FoodError('沒有可新增的餐點');
  if (items.length > 200) throw new FoodError('一次最多上傳 200 項');
  const rows = items.map((b, i) => {
    try {
      return { ...menuFields(b), image: imageOf(b.image) ?? null };
    } catch (e) {
      throw new FoodError(items.length > 1 ? `第 ${i + 1} 項：${e.message}` : e.message);
    }
  });
  await db.batch(rows.map((f) => stmt(db, `INSERT INTO food_menu_items (merchant_id, category, name, description, price, is_available, sort, image)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, merchantId, f.category, f.name, f.description, f.price, f.is_available, f.sort, f.image)));
  return listMenu(db, merchantId);
}

export async function updateMenuItem(db, merchantId, id, b) {
  const cur = await first(db, 'SELECT * FROM food_menu_items WHERE id = ? AND merchant_id = ? AND is_deleted = 0', id, merchantId);
  if (!cur) throw new FoodError('找不到餐點', 404);
  const f = menuFields({ ...cur, ...b });
  const image = imageOf(b.image);
  await run(db, `UPDATE food_menu_items SET category = ?, name = ?, description = ?, price = ?, is_available = ?, sort = ?,
                 image = CASE WHEN ? THEN ? ELSE image END, updated_at = ${NOW} WHERE id = ?`,
  f.category, f.name, f.description, f.price, f.is_available, f.sort, image !== undefined ? 1 : 0, image ?? null, id);
  return first(db, `SELECT ${MENU_COLS} FROM food_menu_items WHERE id = ?`, id);
}

export async function deleteMenuItem(db, merchantId, id) {
  const r = await run(db, `UPDATE food_menu_items SET is_deleted = 1, updated_at = ${NOW} WHERE id = ? AND merchant_id = ?`, id, merchantId);
  if (!r.meta.changes) throw new FoodError('找不到餐點', 404);
}

export async function getImage(db, kind, id) {
  const table = kind === 'merchant' ? 'food_merchants' : 'food_menu_items';
  const row = await first(db, `SELECT image FROM ${table} WHERE id = ?`, id);
  const m = row?.image && /^data:(image\/[a-z]+);base64,(.+)$/.exec(row.image);
  return m ? { type: m[1], bytes: Buffer.from(m[2], 'base64') } : null;
}

// ---------- 外送員 ----------
const VEHICLES = ['scooter', 'bicycle', 'car', 'walk'];
const COURIER_COLS = 'id, member_id, name, phone, vehicle, plate, status, is_online, lat, lng, accuracy, heading, speed, loc_at, created_at';

export const getCourierByMember = (db, memberId) => first(db, `SELECT ${COURIER_COLS} FROM food_couriers WHERE member_id = ?`, memberId);

export async function saveCourier(db, memberId, b) {
  const f = {
    name: str(b.name, 30, '姓名'),
    phone: phoneOf(b.phone),
    vehicle: VEHICLES.includes(b.vehicle) ? b.vehicle : 'scooter',
    plate: str(b.plate, 15, '車牌', false),
  };
  await run(db, `INSERT INTO food_couriers (member_id, name, phone, vehicle, plate) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(member_id) DO UPDATE SET name = excluded.name, phone = excluded.phone, vehicle = excluded.vehicle, plate = excluded.plate`,
  memberId, f.name, f.phone, f.vehicle, f.plate);
  return getCourierByMember(db, memberId);
}

export async function setCourierOnline(db, courierId, online) {
  await run(db, 'UPDATE food_couriers SET is_online = ? WHERE id = ?', online ? 1 : 0, courierId);
}

/** 外送員回報即時 GPS 位置 */
export async function updateCourierLocation(db, courierId, b) {
  const loc = parseLatLng(b.lat, b.lng);
  if (!loc) throw new FoodError('位置格式錯誤');
  const num = (v, max) => (Number.isFinite(Number(v)) && v !== null && v !== '' && Number(v) >= 0 && Number(v) <= max ? Number(v) : null);
  await run(db, 'UPDATE food_couriers SET lat = ?, lng = ?, accuracy = ?, heading = ?, speed = ?, loc_at = ? WHERE id = ?',
    loc.lat, loc.lng, num(b.accuracy, 100000), num(b.heading, 360), num(b.speed, 100), Date.now(), courierId);
}

const isFresh = (c, now = Date.now()) => c.is_online && c.lat != null && c.loc_at && now - c.loc_at <= RULES.courierFreshMs;

/** 某位置附近、上線中且位置新鮮的外送員（不含正在送單的） */
export async function nearbyIdleCouriers(db, loc, radiusM) {
  const rows = await all(db, `
    SELECT c.id, c.lat, c.lng, c.loc_at, c.is_online, m.line_user_id FROM food_couriers c JOIN members m ON m.id = c.member_id
    WHERE c.is_online = 1 AND c.status = 'active' AND c.loc_at > ?
      AND NOT EXISTS (SELECT 1 FROM food_orders o WHERE o.courier_id = c.id AND o.status IN ('accepted','picked_up'))`,
  Date.now() - RULES.courierFreshMs);
  return rows.map((c) => ({ ...c, distance_m: distanceM(loc, c) })).filter((c) => c.distance_m <= radiusM)
    .sort((a, b) => a.distance_m - b.distance_m);
}

// ---------- 訂單 ----------
function newOrderNo() {
  const d = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(2, 10).replace(/-/g, '');
  return `F${d}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

const ORDER_SQL = `
  SELECT o.*, mem.line_user_id,
    mc.name AS merchant_name, mc.phone AS merchant_phone, mc.address AS merchant_address, mc.lat AS merchant_lat, mc.lng AS merchant_lng,
    mc.prep_min AS merchant_prep_min, mm.line_user_id AS merchant_line_user_id
  FROM food_orders o
  JOIN members mem ON mem.id = o.member_id
  JOIN food_merchants mc ON mc.id = o.merchant_id
  JOIN members mm ON mm.id = mc.member_id`;

export async function getOrderByNo(db, orderNo) {
  const o = await first(db, `${ORDER_SQL} WHERE o.order_no = ?`, String(orderNo || ''));
  if (o) o.items = await all(db, 'SELECT name, price, quantity, menu_item_id FROM food_order_items WHERE order_id = ?', o.id);
  return o;
}

async function attachItems(db, orders) {
  if (!orders.length) return orders;
  const items = await all(db, `SELECT order_id, name, price, quantity FROM food_order_items WHERE order_id IN (${orders.map(() => '?').join(',')})`,
    ...orders.map((o) => o.id));
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) }));
}

export async function createOrder(db, memberId, b) {
  const merchant = await getMerchant(db, Number(b.merchantId));
  if (!merchant || merchant.status !== 'active') throw new FoodError('找不到商家');
  if (!merchant.is_open) throw new FoodError('商家目前休息中');
  const loc = parseLatLng(b.lat, b.lng);
  if (!loc) throw new FoodError('請標示外送地點');
  const dist = distanceM(merchant, loc);
  if (dist > RULES.maxDeliveryKm * 1000) throw new FoodError(`超出外送範圍（最遠 ${RULES.maxDeliveryKm} 公里）`);
  if (!Array.isArray(b.items) || !b.items.length) throw new FoodError('購物車是空的');
  if (b.items.length > 50) throw new FoodError('品項太多');

  const lines = [];
  for (const it of b.items) {
    const qty = Math.floor(Number(it.quantity));
    if (!(qty > 0 && qty <= 99)) throw new FoodError('數量錯誤');
    const m = await first(db, 'SELECT id, name, price FROM food_menu_items WHERE id = ? AND merchant_id = ? AND is_deleted = 0 AND is_available = 1',
      Number(it.menuItemId), merchant.id);
    if (!m) throw new FoodError('部分餐點已售完或下架，請重新整理');
    lines.push({ menu_item_id: m.id, name: m.name, price: m.price, quantity: qty });
  }
  const subtotal = lines.reduce((s, l) => s + l.price * l.quantity, 0);
  const fee = deliveryFee(dist);
  const orderNo = newOrderNo();
  await db.batch([
    stmt(db, `INSERT INTO food_orders (order_no, member_id, merchant_id, subtotal, delivery_fee, amount, distance_m, recipient, phone, address, lat, lng, note)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    orderNo, memberId, merchant.id, subtotal, fee, subtotal + fee, dist,
    str(b.recipient, 30, '收件人'), phoneOf(b.phone), str(b.address, 200, '外送地址'), loc.lat, loc.lng, str(b.note, 200, '備註', false)),
    ...lines.map((l) => stmt(db, `INSERT INTO food_order_items (order_id, menu_item_id, name, price, quantity)
      VALUES ((SELECT id FROM food_orders WHERE order_no = ?), ?, ?, ?, ?)`, orderNo, l.menu_item_id, l.name, l.price, l.quantity)),
  ]);
  return getOrderByNo(db, orderNo);
}

/** 發起付款，回傳 { web, app } */
export async function startPayment(cx, order) {
  if (order.status !== 'pending') throw new FoodError('此訂單無法付款');
  const { config, db } = cx;
  if (!config.linePayEnabled) {
    if (!config.devMode) throw new FoodError('尚未設定 LINE Pay');
    const url = `${config.baseUrl}/pay/food/mock?orderNo=${order.order_no}`;
    return { web: url, app: url, mock: true };
  }
  const items = [...order.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })),
    { name: '外送費', quantity: 1, price: order.delivery_fee }];
  const info = await linepay.requestPayment(config, {
    order, items, packageName: order.merchant_name, confirmPath: '/pay/food/confirm', cancelPath: '/pay/food/cancel',
  });
  await run(db, 'UPDATE food_orders SET transaction_id = ? WHERE id = ?', info.transactionId, order.id);
  return { web: info.paymentUrl.web, app: info.paymentUrl.app };
}

/** 付款完成；只處理一次 */
export async function markPaid(db, orderNo, transactionId) {
  const r = await run(db, `UPDATE food_orders SET status = 'paid', transaction_id = COALESCE(?, transaction_id), paid_at = ${NOW}
                           WHERE order_no = ? AND status = 'pending'`, transactionId || null, orderNo);
  const order = await getOrderByNo(db, orderNo);
  if (!order) throw new FoodError('找不到訂單', 404);
  if (!r.meta.changes && order.status === 'pending') throw new FoodError('付款失敗');
  if (!r.meta.changes && ['cancelled', 'refunded'].includes(order.status)) throw new FoodError('訂單已取消');
  return { order, changed: r.meta.changes === 1 };
}

export async function confirmLinePay(cx, orderNo, transactionId) {
  const order = await getOrderByNo(cx.db, orderNo);
  if (!order) throw new FoodError('找不到訂單', 404);
  if (order.status !== 'pending') return { order, changed: false };
  if (order.transaction_id && order.transaction_id !== String(transactionId)) throw new FoodError('交易編號不符');
  await linepay.confirmPayment(cx.config, transactionId, order.amount);
  return markPaid(cx.db, orderNo, String(transactionId));
}

/** 取消未付款訂單 */
export async function cancelUnpaid(db, orderId, reason) {
  const r = await run(db, `UPDATE food_orders SET status = 'cancelled', cancel_reason = ?, closed_at = ${NOW} WHERE id = ? AND status = 'pending'`,
    reason, orderId);
  return r.meta.changes === 1;
}

/**
 * 退款（已付款、尚未取餐的訂單）。先用條件式 UPDATE 搶到狀態，確保只退一次；LINE Pay 退款失敗則還原狀態。
 */
export async function refundOrder(cx, order, reason) {
  const { db, config } = cx;
  const prev = order.status;
  if (!['paid', 'accepted'].includes(prev)) throw new FoodError('外送員已取餐，無法取消');
  const r = await run(db, `UPDATE food_orders SET status = 'refunded', cancel_reason = ?, closed_at = ${NOW} WHERE id = ? AND status = ?`,
    reason, order.id, prev);
  if (!r.meta.changes) throw new FoodError('訂單狀態已變更，請重新整理', 409);
  const tx = order.transaction_id;
  if (tx && !tx.startsWith('MOCK') && config.linePayEnabled) {
    try {
      await linepay.refundPayment(config, tx);
    } catch (err) {
      await run(db, `UPDATE food_orders SET status = ?, cancel_reason = NULL, closed_at = NULL WHERE id = ?`, prev, order.id);
      throw new FoodError(`退款失敗：${err.message}`, 502);
    }
  }
  return getOrderByNo(db, order.order_no);
}

export async function listMemberOrders(db, memberId) {
  return attachItems(db, await all(db, `${ORDER_SQL} WHERE o.member_id = ? ORDER BY o.id DESC LIMIT 30`, memberId));
}

export async function listMerchantOrders(db, merchantId) {
  return attachItems(db, await all(db, `${ORDER_SQL}
    WHERE o.merchant_id = ? AND o.status != 'pending' AND o.status != 'cancelled' ORDER BY o.id DESC LIMIT 50`, merchantId));
}

export async function markReady(db, merchantId, orderNo) {
  const r = await run(db, `UPDATE food_orders SET ready_at = COALESCE(ready_at, ${NOW})
                           WHERE order_no = ? AND merchant_id = ? AND status IN ('paid','accepted')`, orderNo, merchantId);
  if (!r.meta.changes) throw new FoodError('訂單狀態已變更');
  return getOrderByNo(db, orderNo);
}

// ---------- 派單 / 外送員接單 ----------

/** 外送員目前可接的單：自己在派單半徑內的已付款、未被接走訂單 */
export async function availableJobs(db, courier) {
  if (!isFresh(courier)) return [];
  const rows = await all(db, `${ORDER_SQL} WHERE o.status = 'paid' AND o.courier_id IS NULL ORDER BY o.id LIMIT 200`);
  const now = Date.now();
  return rows.map((o) => {
    const toMerchant = distanceM(courier, { lat: o.merchant_lat, lng: o.merchant_lng });
    return { o, toMerchant, radius: dispatchRadiusM(o.paid_at, now) };
  }).filter((x) => x.toMerchant <= x.radius)
    .sort((a, b) => a.toMerchant - b.toMerchant)
    .slice(0, 20)
    .map(({ o, toMerchant }) => ({
      // 接單前只顯示商家與大概距離，不顯示用戶姓名、電話、詳細地址
      order_no: o.order_no, merchant_name: o.merchant_name, merchant_address: o.merchant_address,
      merchant_lat: o.merchant_lat, merchant_lng: o.merchant_lng,
      to_merchant_m: toMerchant, delivery_m: o.distance_m, delivery_fee: o.delivery_fee,
      paid_at: o.paid_at, ready: Boolean(o.ready_at),
    }));
}

export async function currentJob(db, courierId) {
  const row = await first(db, `SELECT order_no FROM food_orders WHERE courier_id = ? AND status IN ('accepted','picked_up') ORDER BY id DESC LIMIT 1`, courierId);
  return row ? getOrderByNo(db, row.order_no) : null;
}

/**
 * 搶單：條件式 UPDATE 讓同一張單只有一位外送員成功，也確保外送員同時只接一張。
 */
export async function acceptJob(db, courier, orderNo) {
  if (courier.status !== 'active') throw new FoodError('帳號已停用', 403);
  if (!isFresh(courier)) throw new FoodError('請先上線並開啟定位');
  const o = await getOrderByNo(db, orderNo);
  if (!o || o.status !== 'paid' || o.courier_id) throw new FoodError('這張單已被接走或取消', 409);
  if (distanceM(courier, { lat: o.merchant_lat, lng: o.merchant_lng }) > dispatchRadiusM(o.paid_at)) throw new FoodError('距離商家太遠，無法接這張單');
  const r = await run(db, `UPDATE food_orders SET courier_id = ?, status = 'accepted', accepted_at = ${NOW}
    WHERE id = ? AND status = 'paid' AND courier_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM food_orders x WHERE x.courier_id = ? AND x.status IN ('accepted','picked_up'))`,
  courier.id, o.id, courier.id);
  if (!r.meta.changes) {
    if (await currentJob(db, courier.id)) throw new FoodError('您還有進行中的訂單，送達後才能接新單', 409);
    throw new FoodError('這張單已被其他外送員接走', 409);
  }
  return getOrderByNo(db, orderNo);
}

async function advance(db, courierId, orderNo, from, to, col) {
  const r = await run(db, `UPDATE food_orders SET status = ?, ${col} = ${NOW} WHERE order_no = ? AND courier_id = ? AND status = ?`,
    to, orderNo, courierId, from);
  if (!r.meta.changes) throw new FoodError('訂單狀態已變更，請重新整理', 409);
  return getOrderByNo(db, orderNo);
}
export const pickUp = (db, courierId, orderNo) => advance(db, courierId, orderNo, 'accepted', 'picked_up', 'picked_up_at');
export const deliver = (db, courierId, orderNo) => advance(db, courierId, orderNo, 'picked_up', 'delivered', 'delivered_at');

export async function courierHistory(db, courierId) {
  return all(db, `SELECT o.order_no, o.delivery_fee, o.delivered_at, mc.name AS merchant_name FROM food_orders o
    JOIN food_merchants mc ON mc.id = o.merchant_id WHERE o.courier_id = ? AND o.status = 'delivered' ORDER BY o.id DESC LIMIT 30`, courierId);
}

/** 用戶追蹤頁：訂單 + 外送員即時位置（只在外送員接單後、送達前提供） */
export async function trackingView(db, order) {
  let courier = null;
  if (order.courier_id) {
    const c = await first(db, `SELECT ${COURIER_COLS} FROM food_couriers WHERE id = ?`, order.courier_id);
    courier = { name: c.name, vehicle: c.vehicle, plate: c.plate };
    if (ACTIVE.includes(order.status)) {
      Object.assign(courier, { phone: c.phone, lat: c.lat, lng: c.lng, heading: c.heading, accuracy: c.accuracy, loc_at: c.loc_at });
    }
  }
  return { order: publicOrder(order), courier };
}

/** 移除內部欄位 */
export function publicOrder(o) {
  const { line_user_id, merchant_line_user_id, transaction_id, member_id, ...rest } = o;
  return rest;
}

// ---------- Cron ----------
export async function expireStale(cx) {
  const { db } = cx;
  const unpaid = await all(db, `SELECT id FROM food_orders WHERE status = 'pending' AND created_at < datetime('now','+8 hours', ?)`,
    `-${RULES.paymentTimeoutMin} minutes`);
  for (const r of unpaid) await cancelUnpaid(db, r.id, '逾時未付款');
  const stuck = await all(db, `SELECT order_no FROM food_orders WHERE status = 'paid' AND courier_id IS NULL AND paid_at < datetime('now','+8 hours', ?)`,
    `-${RULES.noCourierTimeoutMin} minutes`);
  const refunded = [];
  for (const r of stuck) {
    try {
      refunded.push(await refundOrder(cx, await getOrderByNo(db, r.order_no), '附近暫無外送員，已自動退款'));
    } catch (err) {
      console.error('[food refund]', r.order_no, err.message);
    }
  }
  return { cancelled: unpaid.length, refunded };
}
