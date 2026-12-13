// 首次啟動時寫入美髮/美容沙龍範例資料（資料表為空時才會寫入）
const { db } = require('./db');

function seed() {
  const count = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;

  if (count('services') === 0) {
    const s = db.prepare('INSERT INTO services (name, description, duration_min, price, deposit, sort) VALUES (?, ?, ?, ?, ?, ?)');
    [
      ['設計剪髮', '含洗髮、造型吹整', 60, 800, 0, 1],
      ['質感染髮', '依髮長調整價格，含基礎護髮', 150, 2800, 500, 2],
      ['日系燙髮', '溫塑燙 / 冷燙，依設計師建議', 180, 3200, 500, 3],
      ['頭皮深層 SPA', '頭皮檢測 + 深層清潔 + 舒壓按摩', 60, 1200, 0, 4],
      ['凝膠美甲', '單色 / 漸層，不含卸甲', 90, 1000, 0, 5],
    ].forEach((r) => s.run(...r));
  }

  if (count('staff') === 0) {
    const s = db.prepare('INSERT INTO staff (name, title, sort) VALUES (?, ?, ?)');
    [['Amy', '總監設計師', 1], ['Ken', '資深設計師', 2], ['Mia', '美甲師', 3]].forEach((r) => s.run(...r));
  }

  if (count('products') === 0) {
    const s = db.prepare('INSERT INTO products (name, description, price, stock, category, image_url, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
    [
      ['胺基酸修護洗髮精 500ml', '溫和清潔，適合染燙受損髮', 680, 50, '洗護', '', 1],
      ['深層修護髮膜 250ml', '每週 1–2 次，恢復髮絲光澤', 880, 30, '洗護', '', 2],
      ['輕盈造型髮油 100ml', '不油膩，打造自然空氣感', 550, 40, '造型', '', 3],
      ['頭皮舒緩精華 50ml', '舒緩頭皮乾癢、強健髮根', 1280, 20, '頭皮', '', 4],
      ['沙龍儲值禮券 NT$3000', '可折抵店內所有服務', 3000, 999, '禮券', '', 5],
    ].forEach((r) => s.run(...r));
  }

  if (count('faqs') === 0) {
    const s = db.prepare('INSERT INTO faqs (question, answer, sort) VALUES (?, ?, ?)');
    [
      ['有停車位嗎？', '店家附近有公有停車場（步行約 3 分鐘），本店未提供專屬停車位。', 1],
      ['可以臨時取消或改期嗎？', '預約前 24 小時可在「會員中心」自行取消；24 小時內請直接致電店家。已付訂金可改期一次。', 2],
      ['付款方式有哪些？', '店內可用現金、信用卡、LINE Pay；線上購物與預約訂金使用 LINE Pay。', 3],
      ['會員點數怎麼算？', '每消費 NT$100 累積 1 點，1 點可折抵 NT$1，於店內結帳時使用。', 4],
      ['商品可以宅配嗎？', '可以，單筆滿 NT$1500 免運，未滿酌收運費 NT$80；也可選擇到店取貨。', 5],
    ].forEach((r) => s.run(...r));
  }
}

module.exports = { seed };
