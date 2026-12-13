// 後台管理 API
const express = require('express');
const config = require('../config');
const { db, getSettings, setSettings } = require('../db');
const { requireAdmin, adminLogin, adminLogout } = require('../auth');
const booking = require('../services/booking');
const orders = require('../services/orders');
const members = require('../services/members');
const linepay = require('../services/linepay');
const ai = require('../services/ai');
const notify = require('../line/notify');

const router = express.Router();

router.post('/login', adminLogin);
router.post('/logout', adminLogout);
router.use(requireAdmin);

router.get('/me', (req, res) => res.json({
  username: req.admin,
  status: {
    line: config.lineEnabled, liff: Boolean(config.line.liffId), linePay: config.linePayEnabled,
    linePaySandbox: config.linePay.sandbox, ai: ai.enabled(), devMode: config.devMode,
  },
}));

// ---------- 儀表板 ----------
router.get('/dashboard', (req, res) => {
  orders.expireStale();
  const today = booking.todayStr();
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  res.json({
    today,
    todayBookings: one(`SELECT COUNT(*) c FROM bookings WHERE date = ? AND status = 'confirmed'`, today).c,
    upcomingBookings: one(`SELECT COUNT(*) c FROM bookings WHERE date >= ? AND status = 'confirmed'`, today).c,
    todayRevenue: one(`SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status IN ('paid','shipped','completed') AND date(paid_at) = ?`, today).s,
    monthRevenue: one(`SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status IN ('paid','shipped','completed') AND substr(paid_at,1,7) = ?`, today.slice(0, 7)).s,
    ordersToShip: one(`SELECT COUNT(*) c FROM orders WHERE status = 'paid' AND type = 'product'`).c,
    members: one('SELECT COUNT(*) c FROM members').c,
    newMembers7d: one(`SELECT COUNT(*) c FROM members WHERE created_at >= datetime('now','localtime','-7 days')`).c,
    unansweredChats: one(`
      SELECT COUNT(*) c FROM members m WHERE (
        SELECT role FROM chat_messages WHERE member_id = m.id ORDER BY id DESC LIMIT 1) = 'user'`).c,
    todayList: db.prepare(`
      SELECT b.*, s.name service_name, st.name staff_name, COALESCE(m.name, m.display_name) member_name, m.phone member_phone
      FROM bookings b JOIN services s ON s.id=b.service_id LEFT JOIN staff st ON st.id=b.staff_id JOIN members m ON m.id=b.member_id
      WHERE b.date = ? AND b.status IN ('confirmed','completed','no_show') ORDER BY b.start_time`).all(today),
  });
});

// ---------- 通用 CRUD（服務、設計師、商品、FAQ）----------
const CRUD = {
  services: ['name', 'description', 'duration_min', 'price', 'deposit', 'is_active', 'sort'],
  staff: ['name', 'title', 'is_active', 'sort'],
  products: ['name', 'description', 'price', 'stock', 'image_url', 'category', 'is_active', 'sort'],
  faqs: ['question', 'answer', 'sort'],
};
const NUMERIC = new Set(['duration_min', 'price', 'deposit', 'is_active', 'sort', 'stock']);

function pick(table, body) {
  const out = {};
  for (const f of CRUD[table]) {
    if (body[f] === undefined) continue;
    out[f] = NUMERIC.has(f) ? Math.trunc(Number(body[f]) || 0) : String(body[f] ?? '').trim();
  }
  return out;
}

for (const table of Object.keys(CRUD)) {
  router.get(`/${table}`, (req, res) => res.json(db.prepare(`SELECT * FROM ${table} ORDER BY sort, id`).all()));

  router.post(`/${table}`, (req, res) => {
    const data = pick(table, req.body || {});
    const required = table === 'faqs' ? ['question', 'answer'] : ['name'];
    if (required.some((f) => !data[f])) return res.status(400).json({ error: '請填寫必填欄位' });
    const cols = Object.keys(data);
    const info = db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => data[c]));
    res.json(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(info.lastInsertRowid));
  });

  router.put(`/${table}/:id`, (req, res) => {
    const data = pick(table, req.body || {});
    const cols = Object.keys(data);
    if (!cols.length) return res.status(400).json({ error: '沒有要更新的欄位' });
    db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(',')} WHERE id = ?`).run(...cols.map((c) => data[c]), Number(req.params.id));
    res.json(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(req.params.id)));
  });

  router.delete(`/${table}/:id`, (req, res) => {
    try {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      if (String(err.code).startsWith('SQLITE_CONSTRAINT')) {
        return res.status(400).json({ error: '已有預約或訂單使用此資料，無法刪除，請改為「停用」' });
      }
      throw err;
    }
  });
}

// ---------- 預約管理 ----------
router.get('/bookings', (req, res) => {
  const { from = booking.todayStr(), to = '9999-12-31', status = '' } = req.query;
  res.json(db.prepare(`
    SELECT b.*, s.name service_name, st.name staff_name, COALESCE(m.name, m.display_name) member_name, m.phone member_phone
    FROM bookings b JOIN services s ON s.id=b.service_id LEFT JOIN staff st ON st.id=b.staff_id JOIN members m ON m.id=b.member_id
    WHERE b.date BETWEEN ? AND ? AND (? = '' OR b.status = ?)
    ORDER BY b.date, b.start_time LIMIT 500`).all(from, to, status, status));
});

router.put('/bookings/:id', (req, res) => {
  const { status } = req.body || {};
  if (!['confirmed', 'completed', 'cancelled', 'no_show'].includes(status)) return res.status(400).json({ error: '狀態錯誤' });
  const before = booking.getBooking(Number(req.params.id));
  if (!before) return res.status(404).json({ error: '找不到預約' });
  const b = booking.setBookingStatus(before.id, status);
  if (status === 'cancelled' && before.status !== 'cancelled') notify.bookingCancelled(b, true);
  if (status === 'completed' && before.status !== 'completed') {
    const pts = members.pointsForAmount(b.service_price);
    if (pts > 0) members.addPoints(b.member_id, pts, `完成服務：${b.service_name}`);
  }
  res.json(b);
});

// ---------- 訂單管理 ----------
router.get('/orders', (req, res) => {
  orders.expireStale();
  const { status = '' } = req.query;
  const rows = db.prepare(`
    SELECT o.*, COALESCE(m.name, m.display_name) member_name FROM orders o JOIN members m ON m.id=o.member_id
    WHERE (? = '' OR o.status = ?) ORDER BY o.id DESC LIMIT 300`).all(status, status);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
  res.json(rows.map((o) => ({ ...o, items: items.all(o.id) })));
});

router.put('/orders/:id', (req, res) => {
  const { status } = req.body || {};
  const order = orders.getOrder(Number(req.params.id));
  if (!order) return res.status(404).json({ error: '找不到訂單' });
  const allowed = { paid: ['shipped', 'completed'], shipped: ['completed'], pending: ['cancelled'] };
  if (!(allowed[order.status] || []).includes(status)) return res.status(400).json({ error: `無法從 ${order.status} 改為 ${status}` });
  const updated = status === 'cancelled' ? orders.cancelOrder(order.id, '店家取消') : orders.setOrderStatus(order.id, status);
  if (status === 'shipped') notify.orderShipped(updated);
  res.json(updated);
});

router.post('/orders/:id/refund', async (req, res) => {
  const order = orders.getOrder(Number(req.params.id));
  if (!order) return res.status(404).json({ error: '找不到訂單' });
  if (!['paid', 'shipped', 'completed'].includes(order.status)) return res.status(400).json({ error: '此訂單無法退款' });
  if (config.linePayEnabled && order.transaction_id && !order.transaction_id.startsWith('MOCK')) {
    try {
      await linepay.refundPayment(order.transaction_id);
    } catch (err) {
      return res.status(502).json({ error: err.message });
    }
  }
  db.transaction(() => {
    orders.setOrderStatus(order.id, 'refunded');
    const pts = members.pointsForAmount(order.amount);
    if (pts > 0) members.addPoints(order.member_id, -pts, `訂單 ${order.order_no} 退款`);
    if (order.booking_id) booking.setBookingStatus(order.booking_id, 'cancelled');
    for (const it of order.items) {
      if (it.product_id) db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(it.quantity, it.product_id);
    }
  })();
  const updated = orders.getOrder(order.id);
  notify.text(updated.line_user_id, `💰 訂單 ${updated.order_no} 已退款 NT$${updated.amount}，款項將退回您的 LINE Pay。`);
  res.json(updated);
});

// ---------- 會員管理 ----------
router.get('/members', (req, res) => {
  const q = `%${req.query.q || ''}%`;
  res.json(db.prepare(`
    SELECT m.*, (SELECT COUNT(*) FROM bookings WHERE member_id=m.id AND status IN ('confirmed','completed')) booking_count,
      (SELECT COALESCE(SUM(amount),0) FROM orders WHERE member_id=m.id AND status IN ('paid','shipped','completed')) total_spent
    FROM members m
    WHERE m.display_name LIKE ? OR m.name LIKE ? OR m.phone LIKE ?
    ORDER BY m.id DESC LIMIT 300`).all(q, q, q));
});

router.put('/members/:id', (req, res) => {
  const m = members.getMember(Number(req.params.id));
  if (!m) return res.status(404).json({ error: '找不到會員' });
  const { name, phone, email, birthday, note, tier } = req.body || {};
  db.prepare('UPDATE members SET name=?, phone=?, email=?, birthday=?, note=?, tier=COALESCE(?, tier) WHERE id=?')
    .run(name ?? m.name, phone ?? m.phone, email ?? m.email, birthday ?? m.birthday, note ?? m.note, tier || null, m.id);
  res.json(members.getMember(m.id));
});

router.post('/members/:id/points', (req, res) => {
  const delta = Math.trunc(Number(req.body?.delta));
  if (!delta) return res.status(400).json({ error: '請輸入點數' });
  members.addPoints(Number(req.params.id), delta, req.body?.reason || '後台調整');
  res.json(members.getMember(Number(req.params.id)));
});

// ---------- 客服對話 ----------
router.get('/chats', (req, res) => {
  res.json(db.prepare(`
    SELECT m.id member_id, COALESCE(m.name, m.display_name) member_name, m.picture_url, m.ai_paused,
      c.content last_message, c.role last_role, c.created_at last_at
    FROM members m JOIN chat_messages c ON c.id = (SELECT MAX(id) FROM chat_messages WHERE member_id = m.id)
    ORDER BY c.id DESC LIMIT 200`).all());
});

router.get('/chats/:memberId', (req, res) => {
  res.json({
    member: members.getMember(Number(req.params.memberId)),
    messages: db.prepare('SELECT * FROM chat_messages WHERE member_id = ? ORDER BY id DESC LIMIT 200').all(Number(req.params.memberId)).reverse(),
  });
});

// 真人客服回覆（LINE push）
router.post('/chats/:memberId', async (req, res) => {
  const m = members.getMember(Number(req.params.memberId));
  const text = String(req.body?.text || '').trim();
  if (!m || !text) return res.status(400).json({ error: '請輸入訊息' });
  ai.saveMessage(m.id, 'staff', text);
  await notify.text(m.line_user_id, text);
  res.json({ ok: true });
});

// 切換 AI 自動回覆（真人接手）
router.put('/chats/:memberId/ai', (req, res) => {
  db.prepare('UPDATE members SET ai_paused = ? WHERE id = ?').run(req.body?.paused ? 1 : 0, Number(req.params.memberId));
  res.json(members.getMember(Number(req.params.memberId)));
});

// 檢視 AI 客服目前使用的店家知識
router.get('/ai/prompt', (req, res) => res.json({ prompt: ai.buildStoreKnowledge() }));

// ---------- 店家設定 ----------
router.get('/settings', (req, res) => res.json(getSettings()));
router.put('/settings', (req, res) => {
  setSettings(req.body || {});
  res.json(getSettings());
});

module.exports = router;
