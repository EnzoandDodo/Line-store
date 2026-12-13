// 建立 LINE 聊天室下方的圖文選單並設為預設
// 用法：npm run richmenu [圖片路徑]   （預設 assets/richmenu.jpg，2500x1686）
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { client, blobClient } = require('../src/line/client');
const { liffUrl } = require('../src/line/messages');

(async () => {
  if (!client) throw new Error('請先在 .env 設定 LINE_CHANNEL_SECRET 與 LINE_CHANNEL_ACCESS_TOKEN');
  if (!config.line.liffId) console.warn('⚠ 未設定 LIFF_ID，選單會直接連到 BASE_URL 網頁（無法自動登入）');

  const W = 2500 / 3, H = 1686 / 2;
  const area = (col, row, action) => ({ bounds: { x: Math.round(col * W), y: Math.round(row * H), width: Math.round(W), height: Math.round(H) }, action });
  const { richMenuId } = await client.createRichMenu({
    size: { width: 2500, height: 1686 },
    selected: true,
    name: 'main-menu',
    chatBarText: '服務選單',
    areas: [
      area(0, 0, { type: 'uri', label: '線上預約', uri: liffUrl('booking.html') }),
      area(1, 0, { type: 'uri', label: '線上購物', uri: liffUrl('shop.html') }),
      area(2, 0, { type: 'uri', label: '會員中心', uri: liffUrl('member.html') }),
      area(0, 1, { type: 'uri', label: '我的訂單', uri: liffUrl('member.html?tab=orders') }),
      area(1, 1, { type: 'message', label: '營業資訊', text: '營業資訊' }),
      area(2, 1, { type: 'message', label: 'AI 客服', text: '您好，我想詢問問題' }),
    ],
  });

  const img = process.argv[2] || path.join(__dirname, '..', 'assets', 'richmenu.jpg');
  const type = img.endsWith('.png') ? 'image/png' : 'image/jpeg';
  await blobClient.setRichMenuImage(richMenuId, new Blob([fs.readFileSync(img)], { type }));
  await client.setDefaultRichMenu(richMenuId);
  console.log(`✅ 圖文選單已建立並設為預設：${richMenuId}`);
})().catch((err) => {
  console.error('❌', err.message, err.body || '');
  process.exit(1);
});
