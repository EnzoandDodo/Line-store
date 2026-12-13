// 後台管理 API
import { Hono } from 'hono';
import { all, first, run, stmt, getSettings, setSettings } from '../db.js';
import { requireAdmin, adminLogin, adminLogout, adminChangePassword } from '../auth.js';
import * as booking from '../services/booking.js';
import * as orders from '../services/orders.js';
import * as members from '../services/members.js';
import * as linepay from '../services/linepay.js';
import * as ai from '../services/ai.js';
import * as notify from '../line/notify.js';

const admin = new Hono();
const body = (c) => c.req.json().catch(() => ({}));

admin.post('/login', adminLogin);
admin.post('/logout', adminLogout);
admin.use('*', requireAdmin);
admin.post('/password', adminChangePassword);

admin.get('/me', (c) => {
  const { config } = c.get('cx');
  return c.json({
    username: c.get('admin'),
    status: {
      line: config.lineEnabled, liff: Boolean(config.line.liffId && config.line.loginChannelId), linePay: config.linePayEnabled,
      linePaySandbox: config.linePay.sandbox, ai: Boolean(ai.aiProvider(c.get('cx'))), aiProviders: ai.configuredProviders(c.get('cx')), devMode: config.devMode,
    },
  });
});

// ---------- 儀表板 ----------
admin.get('/dashboard', async (c) => {
  const { db } = c.get('cx');
  await orders.expireStale(db);
  const today = booking.todayStr();
  const PAID = "('paid','shipped','completed')";
  const [r1, r2, r3, r4, r5, r6, r7, r8, todayList] = await Promise.all([
    first(db, `SELECT COUNT(*) c FROM bookings WHERE date = ? AND status = 'confirmed'`, today),
    first(db, `SELECT COUNT(*) c FROM bookings WHERE date >= ? AND status = 'confirmed'`, today),
    first(db, `SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status IN ${PAID} AND date(paid_at) = ?`, today),
    first(db, `SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status IN ${PAID} AND substr(paid_at,1,7) = ?`, today.slice(0, 7)),
    first(db, `SELECT COUNT(*) c FROM orders WHERE status = 'paid' AND type = 'product'`),
    first(db, 'SELECT COUNT(*) c FROM members'),
    first(db, `SELECT COUNT(*) c FROM members WHERE created_at >= datetime('now','+8 hours','-7 days')`),
    first(db, `SELECT COUNT(*) c FROM members m WHERE (SELECT role FROM chat_messages WHERE member_id = m.id ORDER BY id DESC LIMIT 1) = 'user'`),
    all(db, `
      SELECT b.*, s.name service_name, st.name staff_name, COALESCE(m.name, m.display_name) member_name, m.phone member_phone
      FROM bookings b JOIN services s ON s.id=b.service_id LEFT JOIN staff st ON st.id=b.staff_id JOIN members m ON m.id=b.member_id
      WHERE b.date = ? AND b.status IN ('confirmed','completed','no_show') ORDER BY b.start_time`, today),
  ]);
  return c.json({
    today, todayBookings: r1.c, upcomingBookings: r2.c, todayRevenue: r3.s, monthRevenue: r4.s,
    ordersToShip: r5.c, members: r6.c, newMembers7d: r7.c, unansweredChats: r8.c, todayList,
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

function pick(table, b) {
  const out = {};
  for (const f of CRUD[table]) {
    if (b[f] === undefined) continue;
    out[f] = NUMERIC.has(f) ? Math.trunc(Number(b[f]) || 0) : String(b[f] ?? '').trim();
  }
  if ('stock' in out) out.stock = Math.max(0, out.stock);
  return out;
}

for (const table of Object.keys(CRUD)) {
  admin.get(`/${table}`, async (c) => c.json(await all(c.get('cx').db, `SELECT * FROM ${table} ORDER BY sort, id`)));

  admin.post(`/${table}`, async (c) => {
    const { db } = c.get('cx');
    const data = pick(table, await body(c));
    const required = table === 'faqs' ? ['question', 'answer'] : ['name'];
    if (required.some((f) => !data[f])) return c.json({ error: '請填寫必填欄位' }, 400);
    const cols = Object.keys(data);
    const res = await run(db, `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((k) => data[k]));
    return c.json(await first(db, `SELECT * FROM ${table} WHERE id = ?`, res.meta.last_row_id));
  });

  admin.put(`/${table}/:id`, async (c) => {
    const { db } = c.get('cx');
    const data = pick(table, await body(c));
    const cols = Object.keys(data);
    if (!cols.length) return c.json({ error: '沒有要更新的欄位' }, 400);
    const id = Number(c.req.param('id'));
    await run(db, `UPDATE ${table} SET ${cols.map((k) => `${k} = ?`).join(',')} WHERE id = ?`, ...cols.map((k) => data[k]), id);
    return c.json(await first(db, `SELECT * FROM ${table} WHERE id = ?`, id));
  });

  admin.delete(`/${table}/:id`, async (c) => {
    const { db } = c.get('cx');
    try {
      await run(db, `DELETE FROM ${table} WHERE id = ?`, Number(c.req.param('id')));
      return c.json({ ok: true });
    } catch (err) {
      if (/FOREIGN KEY|constraint/i.test(String(err.message))) {
        return c.json({ error: '已有預約或訂單使用此資料，無法刪除，請改為「停用」' }, 400);
      }
      throw err;
    }
  });
}

// ---------- 預約管理 ----------
admin.get('/bookings', async (c) => {
  const { from = booking.todayStr(), to = '9999-12-31', status = '' } = c.req.query();
  return c.json(await all(c.get('cx').db, `
    SELECT b.*, s.name service_name, st.name staff_name, COALESCE(m.name, m.display_name) member_name, m.phone member_phone
    FROM bookings b JOIN services s ON s.id=b.service_id LEFT JOIN staff st ON st.id=b.staff_id JOIN members m ON m.id=b.member_id
    WHERE b.date BETWEEN ? AND ? AND (? = '' OR b.status = ?)
    ORDER BY b.date, b.start_time LIMIT 500`, from, to || '9999-12-31', status, status));
});

admin.put('/bookings/:id', async (c) => {
  const cx = c.get('cx');
  const { db } = cx;
  const { status } = await body(c);
  if (!['confirmed', 'completed', 'cancelled', 'no_show'].includes(status)) return c.json({ error: '狀態錯誤' }, 400);
  const before = await booking.getBooking(db, Number(c.req.param('id')));
  if (!before) return c.json({ error: '找不到預約' }, 404);
  const b = await booking.setBookingStatus(db, before.id, status);
  if (status === 'cancelled' && before.status !== 'cancelled') notify.bookingCancelled(cx, b, true);
  if (status === 'completed' && before.status !== 'completed') {
    const pts = await members.pointsForAmount(db, b.service_price);
    if (pts > 0) await members.addPoints(db, b.member_id, pts, `完成服務：${b.service_name}`);
  }
  return c.json(b);
});

// ---------- 訂單管理 ----------
admin.get('/orders', async (c) => {
  const { db } = c.get('cx');
  await orders.expireStale(db);
  const status = c.req.query('status') || '';
  const rows = await all(db, `
    SELECT o.*, COALESCE(m.name, m.display_name) member_name FROM orders o JOIN members m ON m.id=o.member_id
    WHERE (? = '' OR o.status = ?) ORDER BY o.id DESC LIMIT 300`, status, status);
  return c.json(await orders.attachItems(db, rows));
});

admin.put('/orders/:id', async (c) => {
  const cx = c.get('cx');
  const { status } = await body(c);
  const order = await orders.getOrder(cx.db, Number(c.req.param('id')));
  if (!order) return c.json({ error: '找不到訂單' }, 404);
  const allowed = { paid: ['shipped', 'completed'], shipped: ['completed'], pending: ['cancelled'] };
  if (!(allowed[order.status] || []).includes(status)) return c.json({ error: `無法從 ${order.status} 改為 ${status}` }, 400);
  const updated = status === 'cancelled' ? await orders.cancelOrder(cx.db, order.id, '店家取消') : await orders.setOrderStatus(cx.db, order.id, status);
  if (status === 'shipped') notify.orderShipped(cx, updated);
  return c.json(updated);
});

admin.post('/orders/:id/refund', async (c) => {
  const cx = c.get('cx');
  const { db, config } = cx;
  const order = await orders.getOrder(db, Number(c.req.param('id')));
  if (!order) return c.json({ error: '找不到訂單' }, 404);
  if (!['paid', 'shipped', 'completed'].includes(order.status)) return c.json({ error: '此訂單無法退款' }, 400);
  if (config.linePayEnabled && order.transaction_id && !order.transaction_id.startsWith('MOCK')) {
    try {
      await linepay.refundPayment(config, order.transaction_id);
    } catch (err) {
      return c.json({ error: err.message }, 502);
    }
  }
  const res = await run(db, `UPDATE orders SET status = 'refunded' WHERE id = ? AND status IN ('paid','shipped','completed')`, order.id);
  if (res.meta.changes === 1) {
    const follow = order.items.filter((it) => it.product_id).map((it) => stmt(db, 'UPDATE products SET stock = stock + ? WHERE id = ?', it.quantity, it.product_id));
    if (order.booking_id) follow.push(stmt(db, `UPDATE bookings SET status = 'cancelled' WHERE id = ?`, order.booking_id));
    const pts = await members.pointsForAmount(db, order.amount);
    if (pts > 0) follow.push(...members.pointStatements(db, order.member_id, -pts, `訂單 ${order.order_no} 退款`));
    if (follow.length) await db.batch(follow);
  }
  const updated = await orders.getOrder(db, order.id);
  notify.text(cx, updated.line_user_id, `💰 訂單 ${updated.order_no} 已退款 NT$${updated.amount}，款項將退回您的 LINE Pay。`);
  return c.json(updated);
});

// ---------- 會員管理 ----------
admin.get('/members', async (c) => {
  const q = `%${c.req.query('q') || ''}%`;
  return c.json(await all(c.get('cx').db, `
    SELECT m.*, (SELECT COUNT(*) FROM bookings WHERE member_id=m.id AND status IN ('confirmed','completed')) booking_count,
      (SELECT COALESCE(SUM(amount),0) FROM orders WHERE member_id=m.id AND status IN ('paid','shipped','completed')) total_spent
    FROM members m
    WHERE COALESCE(m.display_name,'') LIKE ? OR COALESCE(m.name,'') LIKE ? OR COALESCE(m.phone,'') LIKE ?
    ORDER BY m.id DESC LIMIT 300`, q, q, q));
});

admin.put('/members/:id', async (c) => {
  const { db } = c.get('cx');
  const m = await members.getMember(db, Number(c.req.param('id')));
  if (!m) return c.json({ error: '找不到會員' }, 404);
  const { name, phone, email, birthday, note, tier } = await body(c);
  await run(db, 'UPDATE members SET name=?, phone=?, email=?, birthday=?, note=?, tier=COALESCE(?, tier) WHERE id=?',
    name ?? m.name, phone ?? m.phone, email ?? m.email, birthday ?? m.birthday, note ?? m.note, tier || null, m.id);
  return c.json(await members.getMember(db, m.id));
});

admin.post('/members/:id/points', async (c) => {
  const { db } = c.get('cx');
  const b = await body(c);
  const delta = Math.trunc(Number(b.delta));
  if (!delta) return c.json({ error: '請輸入點數' }, 400);
  await members.addPoints(db, Number(c.req.param('id')), delta, b.reason || '後台調整');
  return c.json(await members.getMember(db, Number(c.req.param('id'))));
});

// ---------- 客服對話 ----------
admin.get('/chats', async (c) => c.json(await all(c.get('cx').db, `
  SELECT m.id member_id, COALESCE(m.name, m.display_name) member_name, m.picture_url, m.ai_paused,
    c.content last_message, c.role last_role, c.created_at last_at
  FROM members m JOIN chat_messages c ON c.id = (SELECT MAX(id) FROM chat_messages WHERE member_id = m.id)
  ORDER BY c.id DESC LIMIT 200`)));

admin.get('/chats/:memberId', async (c) => {
  const { db } = c.get('cx');
  const id = Number(c.req.param('memberId'));
  return c.json({
    member: await members.getMember(db, id),
    messages: (await all(db, 'SELECT * FROM chat_messages WHERE member_id = ? ORDER BY id DESC LIMIT 200', id)).reverse(),
  });
});

// 真人客服回覆（LINE push）
admin.post('/chats/:memberId', async (c) => {
  const cx = c.get('cx');
  const m = await members.getMember(cx.db, Number(c.req.param('memberId')));
  const text = String((await body(c)).text || '').trim();
  if (!m || !text) return c.json({ error: '請輸入訊息' }, 400);
  await ai.saveMessage(cx.db, m.id, 'staff', text);
  notify.text(cx, m.line_user_id, text);
  return c.json({ ok: true });
});

// 切換 AI 自動回覆（真人接手）
admin.put('/chats/:memberId/ai', async (c) => {
  const { db } = c.get('cx');
  const id = Number(c.req.param('memberId'));
  await run(db, 'UPDATE members SET ai_paused = ? WHERE id = ?', (await body(c)).paused ? 1 : 0, id);
  return c.json(await members.getMember(db, id));
});

// 檢視 AI 客服目前使用的店家知識
admin.get('/ai/prompt', async (c) => c.json({ prompt: await ai.buildStoreKnowledge(c.get('cx').db) }));

// 列出某家 AI 可用的模型
admin.get('/ai/models', async (c) => {
  try {
    return c.json({ models: await ai.listModels(c.get('cx'), c.req.query('provider')) });
  } catch (err) {
    return c.json({ error: String(err?.message || err) }, 502);
  }
});

// 測試 AI 客服（不經過 LINE、不寫入對話紀錄）
// provider：只測某一家（空白 = 依後台設定，含自動備援）；model：暫時指定其他模型做比較
admin.post('/ai/test', async (c) => {
  const cx = c.get('cx');
  const { question, provider, model } = await body(c);
  if (!String(question || '').trim()) return c.json({ error: '請輸入問題' }, 400);
  if (provider && !ai.PROVIDERS[provider]) return c.json({ error: '未知的 AI 供應商' }, 400);
  if (model) {
    const key = { 'workers-ai': 'workersModel', gemini: 'geminiModel', groq: 'groqModel', claude: 'model' }[provider || 'workers-ai'];
    cx.config.ai[key] = String(model);
  }
  const settings = await getSettings(cx.db);
  const member = { id: 0, name: '測試客人', tier: '一般會員', points: 0 };
  const started = Date.now();
  try {
    const r = await ai.generate(cx, member, [{ role: 'user', content: String(question).slice(0, 1000) }],
      provider ? { only: provider } : { preferred: settings.ai_provider });
    if (!r) return c.json({ error: provider ? `${ai.PROVIDERS[provider].label} 尚未設定金鑰` : 'AI 客服尚未啟用' }, 400);
    return c.json({ answer: r.text, provider: r.provider, skipped: r.errors, ms: Date.now() - started });
  } catch (err) {
    return c.json({ error: `AI 錯誤：${err?.message || err}` }, 502);
  }
});

// ---------- 店家設定 ----------
admin.get('/settings', async (c) => c.json(await getSettings(c.get('cx').db)));
admin.put('/settings', async (c) => {
  const { db } = c.get('cx');
  await setSettings(db, await body(c));
  return c.json(await getSettings(db));
});

export default admin;
