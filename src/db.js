// D1 輔助函式、店家設定、台灣時間
export const NOW = "datetime('now','+8 hours')"; // SQL 中的台灣現在時間

export const DEFAULT_SETTINGS = {
  store_name: '美髮沙龍',
  store_address: '台北市信義區某某路 100 號',
  store_phone: '02-1234-5678',
  open_time: '10:00',
  close_time: '20:00',
  closed_weekdays: '1', // 0=週日 … 6=週六，逗號分隔；預設週一公休
  slot_minutes: '30',
  booking_days_ahead: '30',
  cancel_hours: '24',
  points_per_amount: '100',
  shipping_fee: '80',
  free_shipping_over: '1500',
  ai_enabled: 'true',
  ai_provider: 'auto', // auto / claude / gemini / groq / workers-ai
  ai_extra_prompt: '語氣親切專業，使用繁體中文。',
  store_policy: '', // 預約須知（D.STUDIO 模式給 AI 參考）
  welcome_message: '歡迎加入！點選下方選單即可線上預約、購物與查看會員資料，有任何問題也可以直接傳訊息問我們 😊',
};

export const all = async (db, sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;
export const first = (db, sql, ...params) => db.prepare(sql).bind(...params).first();
export const run = (db, sql, ...params) => db.prepare(sql).bind(...params).run();
export const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);

export async function getSettings(db) {
  const rows = (await all(db, 'SELECT key, value FROM settings')).filter((r) => !r.key.startsWith('_')); // _ 開頭為內部資料（如後台密碼雜湊）
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

export async function setSettings(db, obj) {
  const stmts = Object.entries(obj)
    .filter(([k]) => k in DEFAULT_SETTINGS)
    .map(([k, v]) => stmt(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v ?? '')));
  if (stmts.length) await db.batch(stmts);
}

// ---------- 台灣時間（Workers 執行環境為 UTC）----------
const TW_OFFSET_MS = 8 * 3600 * 1000;

/** 回傳一個「以 UTC 欄位表示台灣時間」的 Date，請用 getUTC* 讀取 */
export function twNow() {
  return new Date(Date.now() + TW_OFFSET_MS);
}

export function twDateStr(d = twNow()) {
  return d.toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' → 該日星期（0=日） */
export function weekday(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

/** 台灣時間 'YYYY-MM-DD' + 'HH:MM' → epoch ms */
export function twToEpoch(dateStr, hhmm) {
  return Date.parse(`${dateStr}T${hhmm}:00+08:00`);
}
