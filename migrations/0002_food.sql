-- 外送平台：商家、菜單、外送員、外送訂單
-- 商家、外送員、用戶都以 LINE 帳號登入（members），同一個 LINE 帳號可以同時是用戶、商家與外送員

CREATE TABLE food_merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER UNIQUE NOT NULL REFERENCES members(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  description TEXT,
  image TEXT,                                 -- 封面照片（data URL，由 /api/food/images 提供）
  prep_min INTEGER NOT NULL DEFAULT 15,       -- 平均備餐時間（分鐘）
  is_open INTEGER NOT NULL DEFAULT 1,         -- 商家自行開關「營業中」
  status TEXT NOT NULL DEFAULT 'active',      -- active / suspended（平台停權）
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_food_merchants_geo ON food_merchants(lat, lng);

CREATE TABLE food_menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES food_merchants(id),
  category TEXT,
  name TEXT NOT NULL,
  description TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  image TEXT,
  is_available INTEGER NOT NULL DEFAULT 1,    -- 暫時售完
  is_deleted INTEGER NOT NULL DEFAULT 0,      -- 軟刪除：舊訂單仍可看到品名
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_food_menu_merchant ON food_menu_items(merchant_id, is_deleted);

CREATE TABLE food_couriers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER UNIQUE NOT NULL REFERENCES members(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  vehicle TEXT NOT NULL DEFAULT 'scooter',    -- scooter / bicycle / car / walk
  plate TEXT,
  status TEXT NOT NULL DEFAULT 'active',      -- active / suspended
  is_online INTEGER NOT NULL DEFAULT 0,       -- 上線接單中
  lat REAL,
  lng REAL,
  accuracy REAL,
  heading REAL,
  speed REAL,
  loc_at INTEGER,                             -- 最後回報位置時間（epoch ms）
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX idx_food_couriers_online ON food_couriers(is_online, loc_at);

CREATE TABLE food_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE NOT NULL,
  member_id INTEGER NOT NULL REFERENCES members(id),
  merchant_id INTEGER NOT NULL REFERENCES food_merchants(id),
  courier_id INTEGER REFERENCES food_couriers(id),
  -- pending 待付款 / paid 已付款、等待外送員接單 / accepted 外送員前往商家 / picked_up 外送中
  -- delivered 已送達 / cancelled 未付款取消 / refunded 已退款
  status TEXT NOT NULL DEFAULT 'pending',
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  distance_m INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  note TEXT,
  transaction_id TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours')),
  paid_at TEXT,
  ready_at TEXT,                              -- 商家備餐完成
  accepted_at TEXT,
  picked_up_at TEXT,
  delivered_at TEXT,
  closed_at TEXT                              -- 取消／退款時間
);
CREATE INDEX idx_food_orders_status ON food_orders(status, courier_id);
CREATE INDEX idx_food_orders_member ON food_orders(member_id, id);
CREATE INDEX idx_food_orders_merchant ON food_orders(merchant_id, id);
CREATE INDEX idx_food_orders_courier ON food_orders(courier_id, status);

CREATE TABLE food_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES food_orders(id),
  menu_item_id INTEGER,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);
CREATE INDEX idx_food_order_items_order ON food_order_items(order_id);
