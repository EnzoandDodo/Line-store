# LINE 官方帳號商店系統（美髮 / 美容沙龍）

在 LINE 官方帳號裡提供：

| 功能 | 說明 |
|---|---|
| 📅 **預約** | 選服務 → 設計師（可不指定）→ 日期 → 時段。自動避開公休日與已被預約的時段；可設定某些服務須先用 LINE Pay 付訂金。預約成功／取消會推播 LINE 通知。 |
| 🛍 **購物** | 商品列表、購物車、到店取貨或宅配（滿額免運），以 LINE Pay 付款，自動扣庫存。 |
| 👤 **會員登入管理** | 透過 LIFF 用 LINE 帳號自動登入，不需另外註冊。會員中心可看預約、訂單、點數、修改資料；消費自動累積點數與升級。 |
| 💬 **文字 AI 客服** | 使用 Claude，依店家資料、服務、商品、AI 知識庫自動回答。可隨時「真人接手」暫停 AI，由店員在後台回覆。 |
| 🖥 **後台管理** | 儀表板、預約、訂單（出貨／退款）、會員（點數調整、備註）、客服對話、服務項目、設計師、商品、AI 知識庫、店家設定。 |
| 💳 **引導至 LINE Pay 付費** | 購物與預約訂金都導向 LINE Pay（在 LINE App 內直接開啟 LINE Pay），付款完成自動確認訂單並推播收據；後台可一鍵退款。 |

另外附有聊天室下方的**圖文選單**（`assets/richmenu.jpg`，可換成自己的設計）。

---

## 架構

部署在 **Cloudflare Workers**（免主機、全球 CDN）：

- Worker（`src/index.js`，Hono）：API、LINE webhook、LINE Pay 回呼
- **D1**：SQLite 資料庫（會員、預約、訂單…）
- Static Assets：`public/` 的 LIFF 頁、後台、付款結果頁
- Cron Trigger：每 5 分鐘清除逾時未付款訂單

## 本機開發（不需任何帳號）

```bash
npm install
cp .dev.vars.example .dev.vars   # DEV_MODE=true 即可試用
npm run db:migrate:local         # 建立本機資料庫與範例資料
npm run dev                      # http://localhost:8787
```

- 後台：http://localhost:8787/admin/ （帳號 `admin`，密碼為 `.dev.vars` 的 `ADMIN_PASSWORD`）
- 預約／購物／會員：`/liff/booking.html`、`/liff/shop.html`、`/liff/member.html`（網址加 `?dev=名字` 可模擬不同會員）

開發模式下使用「假會員」與「模擬付款」；設定 LINE Login 後假會員自動停用，設定 LINE Pay 後模擬付款自動停用。
執行測試：`npm test`（會自動以 wrangler dev 啟動本機 Worker）。

---

## 部署到 Cloudflare

### 1. 建立資料庫並部署
```bash
npx wrangler login
npm run db:create          # 把輸出的 database_id 填進 wrangler.toml
npm run db:migrate         # 建立正式資料表與範例資料
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET   # 一段長的隨機字串
npm run deploy             # 網址：https://line-store.<你的子網域>.workers.dev
```
之後下方各項金鑰都用 `npx wrangler secret put 名稱` 設定（或在 Cloudflare 後台 → Workers → line-store → Settings → Variables）。
非機密設定（`LIFF_ID`、`LINE_LOGIN_CHANNEL_ID`、`LINEPAY_CHANNEL_ID`、`DEV_MODE`…）寫在 `wrangler.toml` 的 `[vars]`。
**正式上線前請把 `DEV_MODE` 改為 `"false"` 再部署。**

### 2. LINE Messaging API（聊天機器人）
1. 到 [LINE Developers](https://developers.line.biz/console/) 建立 Provider，選擇你的官方帳號對應的 **Messaging API channel**。
2. 取得 **Channel secret**、發行 **Channel access token (long-lived)** → 設為 secret `LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`。
3. Webhook URL 設為 `https://你的網址/webhook`，開啟「Use webhook」。
4. 到 [LINE Official Account Manager](https://manager.line.biz/) → 回應設定：**關閉「自動回應訊息」**、開啟 Webhook（否則官方預設回覆會和 AI 客服重複）。

### 3. LINE Login + LIFF（會員登入、預約／購物頁）
1. 在同一個 Provider 建立 **LINE Login channel**，Channel ID 填入 `wrangler.toml` 的 `LINE_LOGIN_CHANNEL_ID`。
2. 在該 channel 的 LIFF 頁籤新增 LIFF app：
   - Size：`Full`
   - Endpoint URL：`https://你的網址/liff/`
   - Scopes：勾選 `openid`、`profile`
   - Bot link feature：`On (Aggressive)`（引導加入官方帳號好友）
3. 取得 LIFF ID 填入 `wrangler.toml` 的 `LIFF_ID`。
4. 將 LINE Login channel 設為 **Published**。

### 4. LINE Pay
1. 申請 [LINE Pay 商家](https://pay.line.me/tw/center/main)（測試可先申請 [Sandbox](https://pay.line.me/tw/developers/techsupport/sandbox/creation)）。
2. 商家中心 → 管理付款連結 → 管理連結金鑰，取得 Channel ID / Channel Secret Key → `LINEPAY_CHANNEL_ID` 填入 `wrangler.toml`，`LINEPAY_CHANNEL_SECRET` 設為 secret。
3. 測試用 `LINEPAY_SANDBOX=true`，正式收款改為 `false`。
4. Cloudflare Workers 沒有固定對外 IP，請勿在 LINE Pay 商家中心啟用 IP 白名單（或改用 Cloudflare 的固定 IP 方案）。

付款流程：建立訂單 → 呼叫 LINE Pay Request API → 使用者在 LINE Pay 付款 → LINE Pay 導回 `/pay/linepay/confirm` → 伺服器呼叫 Confirm API → 訂單改為已付款、加點數、推播收據。
未付款訂單保留 20 分鐘，逾時自動取消並釋放庫存／預約時段。

### 5. AI 客服
支援四家 AI，**設定幾家都可以**，後台「店家設定 → 優先使用的 AI」選要先用哪一家；失敗或免費額度用完時，會自動改用下一家已設定的 AI：

| AI | 費用 | 設定方式（Cloudflare → line-store → Settings → Variables and Secrets，類型 Secret） |
|---|---|---|
| Cloudflare Workers AI | 每日免費額度 | 不用設定，已內建（模型：`WORKERS_AI_MODEL`） |
| Google Gemini | 有免費方案 | `GEMINI_API_KEY`（[Google AI Studio](https://aistudio.google.com/apikey) 取得；模型：`GEMINI_MODEL`） |
| Groq | 有免費方案 | `GROQ_API_KEY`（[Groq Console](https://console.groq.com/keys) 取得；模型：`GROQ_MODEL`） |
| Claude | 付費 | `ANTHROPIC_API_KEY`（[Claude Console](https://platform.claude.com/) 取得；模型：`AI_MODEL`） |

自動順序為 Claude → Groq → Gemini → Workers AI（Groq 速度最快，排在前面）。後台「店家設定」最下方的「測試 AI 客服」可以指定只用某一家，比較回答品質。
各家免費方案的額度與條款會變動，請以官網為準（例如 Gemini 免費方案的對話內容可能被用於改進產品）。

AI 只根據以下資料回答，不會亂編價格或承諾：
- 後台「店家設定」（地址、營業時間、運費、規則、AI 額外指示）
- 服務項目、設計師、商品
- 「AI 知識庫」的問答

資料以外的問題，AI 會請客人等待專人回覆；店員可在後台「客服對話」看到並以店員身分回覆，或勾選「真人接手」讓 AI 暫停。

### 6. 圖文選單（在自己電腦執行一次）
```bash
LINE_CHANNEL_ACCESS_TOKEN=xxx LIFF_ID=xxx npm run richmenu                  # 使用 assets/richmenu.jpg
LINE_CHANNEL_ACCESS_TOKEN=xxx LIFF_ID=xxx npm run richmenu -- my-menu.png   # 自己的圖（2500×1686，1MB 內）
```
選單版位（3×2）：線上預約／線上購物／會員中心／我的訂單／營業資訊／AI 客服。

目前上線的是 D.STUDIO 版選單（線上預約／我的預約／服務價目／預約須知／交通位置／線上客服，圖片 `assets/richmenu-dstudio.jpg`，由 `assets/richmenu-dstudio.html` 產生）：
```bash
node scripts/render-richmenu.js            # 修改 html 後重新產生圖片
LINE_CHANNEL_ACCESS_TOKEN=xxx STUDIO_URL=https://liff.line.me/2013153531-V9bYSqv1 \
MAP_URL='https://maps.google.com/?q=臺北市大安區安和路一段21巷18號1樓' npm run richmenu
```

---

## 🛵 美食外送平台（類似 foodpanda）

同一個 Worker 內建外送平台，三種角色都用 LINE 帳號登入（同一個帳號可同時是用戶、商家、外送員）：

| 角色 | 頁面 | 功能 |
|---|---|---|
| 🙋 用戶 | `/liff/food/`（LIFF：`https://liff.line.me/<LIFF_ID>/food/`） | 在地圖標示外送地點 → 列出 8 公里內營業中的商家（依距離排序、顯示外送費）→ 點餐 → LINE Pay 付款 |
| 🧾 追蹤 | `/liff/food/order.html?no=訂單編號` | 付款後顯示「尋找外送員中」；外送員接單後地圖上出現 🛵 **即時位置**（每 4 秒更新）、外送員姓名與電話 |
| 🏪 商家 | `/liff/food/merchant.html` | 註冊（店名、電話、地址、地圖定位、封面照）、新增／編輯餐點與照片、**一次上傳整份菜單**（貼上或 CSV：`品名,價格,分類,說明`）、直接**修改價格**、標示售完、營業開關、接收訂單、備餐完成、拒單（自動退款） |
| 🛵 外送員 | `/liff/food/courier.html` | 註冊（姓名、手機、交通工具、車牌）、上線接單後**持續回報 GPS**（移動中每 5 秒、靜止每 10 秒）、看到附近可接的單、搶單、取餐、送達、今日收入 |

### 派單規則（`src/services/food.js` 的 `RULES`）
- 外送費：30 元 + 每公里 10 元（商家到用戶的直線距離，無條件進位）；最遠 8 公里。
- 付款完成後，系統 LINE 推播給商家 **3 公里內**、上線中、2 分鐘內有回報位置、且手上沒有單的外送員；
  沒人接單時，每過 1 分鐘可接單範圍擴大 1 公里（最多 10 公里）。
- 搶單用條件式 UPDATE：同一張單只會有一位外送員成功，外送員同時只能接一張單。
- 接單前外送員只看得到商家與距離；接單後才看得到用戶姓名、電話與地址。
  用戶只在「外送員前往商家／外送中」時看得到外送員位置，送達後不再提供。
- 付款後 30 分鐘沒人接單 → 自動退款並通知（Cron）；未付款訂單 20 分鐘後自動取消。

### 訂單狀態
`pending` 待付款 → `paid` 等待外送員 → `accepted` 前往商家 → `picked_up` 外送中 → `delivered` 已送達
（另有 `cancelled` 未付款取消、`refunded` 已退款）

### 上線前
1. `npm run db:migrate` 套用 `migrations/0002_food.sql`。
2. 把頁面網址放進圖文選單或傳給商家／外送員（例如 `https://liff.line.me/<LIFF_ID>/food/courier.html`）。
3. 地圖使用 Leaflet + OpenStreetMap 圖磚。OSM 免費圖磚不適合大流量，正式營運請改用 Google Maps、Mapbox 等付費圖磚（改 `public/liff/food/food.js` 的 `tileLayer`）。

### 目前的限制（之後可升級）
- **網頁 GPS 只在畫面開著時回報**：手機鎖屏或切到其他 App 時瀏覽器會停止定位（已用 Wake Lock 讓螢幕保持開啟）。要背景持續回報需做成原生 App。
- 即時位置用輪詢（每 4 秒）；量大時可改用 Durable Objects + WebSocket 推送。
- 餐點照片縮圖後存在 D1；量大時建議改存 R2。
- 平台抽成、外送員薪資結算、商家／外送員審核與停權的後台介面尚未製作（資料表已有 `status` 欄位）。

---

## 聊天室關鍵字

| 使用者輸入 | 回覆 |
|---|---|
| 選單、服務 | 服務選單卡片 |
| 預約 | 預約按鈕 |
| 購物、商城 | 商城按鈕 |
| 會員、我的預約、我的訂單、點數 | 會員中心按鈕 |
| 營業時間、地址、電話、營業資訊 | 店家資訊 |
| 其他文字 | AI 客服回覆 |

每則回覆下方都會附上快速按鈕（預約／購物／會員／營業資訊）。

---

## 專案結構

```
src/
  index.js             Worker 進入點（路由、Cron）
  config.js            讀取環境變數 / secrets
  db.js                D1 輔助函式、店家設定、台灣時間
  auth.js              LIFF ID Token 驗證、後台登入
  line/                webhook、LINE API、訊息樣板、推播通知
  services/            預約、訂單、會員、LINE Pay、AI 客服
  routes/              api（LIFF 前端）、admin（後台）、pay（LINE Pay 回呼）
migrations/            D1 資料表與範例資料
public/                LIFF 頁、後台、付款結果頁（Static Assets）
scripts/setup-richmenu.js  建立圖文選單
test/                  端對端測試（wrangler dev + 本機 D1）
```

## 安全提醒
- 正式環境務必 `DEV_MODE = "false"`，並設定強密碼的 `ADMIN_PASSWORD` 與長隨機字串 `SESSION_SECRET`。
- 機密一律用 `wrangler secret put`，不要寫進 `wrangler.toml`；`.dev.vars` 不要上傳到 Git（已列在 `.gitignore`）。
- D1 可用 `npx wrangler d1 export line-store --remote --output backup.sql` 備份。
