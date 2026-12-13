// 建立 LINE 聊天室下方的圖文選單並設為預設（在自己電腦上執行一次即可）
// 用法：
//   LINE_CHANNEL_ACCESS_TOKEN=xxx LIFF_ID=xxx BOOKING_URL=（選填，外部預約網址） ORDERS_URL=（選填，「我的訂單」網址） BASE_URL=https://line-store.xxx.workers.dev npm run richmenu [圖片路徑]
// 圖片預設 assets/richmenu.jpg（2500x1686，1MB 以內）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liffUrl } from '../src/line/messages.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const studioUrl = (process.env.STUDIO_URL || '').replace(/\/$/, ''); // 有設定時使用 D.STUDIO 版選單
const config = { line: { liffId: process.env.LIFF_ID || '' }, bookingUrl: process.env.BOOKING_URL || '', baseUrl: (process.env.BASE_URL || '').replace(/\/$/, '') };

async function line(url, init) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

if (!token) throw new Error('請設定 LINE_CHANNEL_ACCESS_TOKEN');
if (!studioUrl && !config.line.liffId && !config.baseUrl) throw new Error('請設定 LIFF_ID（建議）或 BASE_URL');

const W = 2500 / 3;
const H = 1686 / 2;
const area = (col, row, action) => ({ bounds: { x: Math.round(col * W), y: Math.round(row * H), width: Math.round(W), height: Math.round(H) }, action });

const { richMenuId } = await line('https://api.line.me/v2/bot/richmenu', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    size: { width: 2500, height: 1686 },
    selected: true,
    name: 'main-menu',
    chatBarText: studioUrl ? 'D.STUDIO 選單' : '服務選單',
    areas: studioUrl ? [
      // D.STUDIO 版：搭配 assets/richmenu-dstudio.jpg
      area(0, 0, { type: 'uri', label: '線上預約', uri: studioUrl }),
      area(1, 0, { type: 'uri', label: '我的預約', uri: `${studioUrl}?view=mine` }),
      area(2, 0, { type: 'uri', label: '服務價目', uri: `${studioUrl}?view=service` }),
      area(0, 1, { type: 'uri', label: '預約須知', uri: `${studioUrl}?view=info` }),
      area(1, 1, { type: 'uri', label: '交通位置', uri: process.env.MAP_URL || 'https://maps.google.com/' }),
      area(2, 1, { type: 'message', label: '線上客服', text: '您好，我想詢問問題' }),
    ] : [
      area(0, 0, { type: 'uri', label: '線上預約', uri: liffUrl(config, 'booking.html') }),
      area(1, 0, { type: 'uri', label: '線上購物', uri: liffUrl(config, 'shop.html') }),
      area(2, 0, { type: 'uri', label: '會員中心', uri: liffUrl(config, 'member.html') }),
      area(0, 1, { type: 'uri', label: '我的訂單', uri: process.env.ORDERS_URL || liffUrl(config, 'member.html?tab=orders') }),
      area(1, 1, { type: 'message', label: '營業資訊', text: '營業資訊' }),
      area(2, 1, { type: 'message', label: 'AI 客服', text: '您好，我想詢問問題' }),
    ],
  }),
});

const img = process.argv[2] || path.join(here, '..', 'assets', studioUrl ? 'richmenu-dstudio.jpg' : 'richmenu.jpg');
await line(`https://api-data.line.me/v2/bot/richmenu/${richMenuId}/content`, {
  method: 'POST',
  headers: { 'Content-Type': img.endsWith('.png') ? 'image/png' : 'image/jpeg' },
  body: fs.readFileSync(img),
});
await line(`https://api.line.me/v2/bot/user/all/richmenu/${richMenuId}`, { method: 'POST', headers: {} });
console.log(`✅ 圖文選單已建立並設為預設：${richMenuId}`);
