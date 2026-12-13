-- 時間一律存台灣時間（UTC+8）
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 會員（以 LINE userId 為唯一識別）
CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  line_user_id TEXT UNIQUE NOT NULL,
  display_name TEXT,
  picture_url TEXT,
  name TEXT,
  phone TEXT,
  email TEXT,
  birthday TEXT,
  points INTEGER NOT NULL DEFAULT 0,
  tier TEXT NOT NULL DEFAULT '一般會員',
  note TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  ai_paused INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);

CREATE TABLE services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  duration_min INTEGER NOT NULL DEFAULT 60,
  price INTEGER NOT NULL DEFAULT 0,
  deposit INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  title TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  service_id INTEGER NOT NULL REFERENCES services(id),
  staff_id INTEGER REFERENCES staff(id),
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed', -- awaiting_payment / confirmed / completed / cancelled / no_show
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_bookings_date ON bookings(date, staff_id);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  price INTEGER NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  image_url TEXT,
  category TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE NOT NULL,
  member_id INTEGER NOT NULL REFERENCES members(id),
  type TEXT NOT NULL DEFAULT 'product',  -- product / booking_deposit
  booking_id INTEGER REFERENCES bookings(id),
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending / paid / shipped / completed / cancelled / refunded
  pay_method TEXT NOT NULL DEFAULT 'linepay',
  transaction_id TEXT,
  delivery TEXT NOT NULL DEFAULT 'pickup',
  recipient TEXT,
  phone TEXT,
  address TEXT,
  note TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);

CREATE TABLE point_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  delta INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);

CREATE TABLE faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  role TEXT NOT NULL,   -- user / assistant / staff
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_chat_member ON chat_messages(member_id, id);

-- ===== 範例資料（美髮 / 美容沙龍）=====
INSERT INTO services (name, description, duration_min, price, deposit, sort) VALUES
  ('設計剪髮', '含洗髮、造型吹整', 60, 800, 0, 1),
  ('質感染髮', '依髮長調整價格，含基礎護髮', 150, 2800, 500, 2),
  ('日系燙髮', '溫塑燙 / 冷燙，依設計師建議', 180, 3200, 500, 3),
  ('頭皮深層 SPA', '頭皮檢測 + 深層清潔 + 舒壓按摩', 60, 1200, 0, 4),
  ('凝膠美甲', '單色 / 漸層，不含卸甲', 90, 1000, 0, 5);

INSERT INTO staff (name, title, sort) VALUES ('Amy', '總監設計師', 1), ('Ken', '資深設計師', 2), ('Mia', '美甲師', 3);

INSERT INTO products (name, description, price, stock, category, image_url, sort) VALUES
  ('胺基酸修護洗髮精 500ml', '溫和清潔，適合染燙受損髮', 680, 50, '洗護', '', 1),
  ('深層修護髮膜 250ml', '每週 1–2 次，恢復髮絲光澤', 880, 30, '洗護', '', 2),
  ('輕盈造型髮油 100ml', '不油膩，打造自然空氣感', 550, 40, '造型', '', 3),
  ('頭皮舒緩精華 50ml', '舒緩頭皮乾癢、強健髮根', 1280, 20, '頭皮', '', 4),
  ('沙龍儲值禮券 NT$3000', '可折抵店內所有服務', 3000, 999, '禮券', '', 5);

INSERT INTO faqs (question, answer, sort) VALUES
  ('有停車位嗎？', '店家附近有公有停車場（步行約 3 分鐘），本店未提供專屬停車位。', 1),
  ('可以臨時取消或改期嗎？', '預約前 24 小時可在「會員中心」自行取消；24 小時內請直接致電店家。已付訂金可改期一次。', 2),
  ('付款方式有哪些？', '店內可用現金、信用卡、LINE Pay；線上購物與預約訂金使用 LINE Pay。', 3),
  ('會員點數怎麼算？', '每消費 NT$100 累積 1 點，1 點可折抵 NT$1，於店內結帳時使用。', 4),
  ('商品可以宅配嗎？', '可以，單筆滿 NT$1500 免運，未滿酌收運費 NT$80；也可選擇到店取貨。', 5);
