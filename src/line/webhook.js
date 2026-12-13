import { Hono } from 'hono';
import { getSettings, run } from '../db.js';
import * as members from '../services/members.js';
import * as ai from '../services/ai.js';
import * as line from './api.js';
import * as msg from './messages.js';

const webhook = new Hono();

// 關鍵字 → 固定回覆（優先於 AI）
export function keywordReply(config, textIn, settings) {
  const t = textIn.trim();
  if (config.studio) return studioKeywordReply(config, t, settings);
  if (/^(選單|menu|服務|主選單)$/i.test(t)) return msg.menuCard(config, settings.store_name);
  if (/^(預約|我要預約|線上預約)$/.test(t)) {
    return msg.receipt(config, { title: '線上預約', color: '#2D6CDF', rows: [['說明', '點選下方按鈕選擇服務、設計師與時段']], buttonLabel: '📅 立即預約', buttonPage: 'booking.html' });
  }
  if (/^(購物|商城|買東西|線上購物)$/.test(t)) {
    return msg.receipt(config, { title: '線上購物', color: '#E8833A', rows: [['說明', '沙龍專業洗護商品，LINE Pay 付款']], buttonLabel: '🛍 前往商城', buttonPage: 'shop.html' });
  }
  if (/^(會員|會員中心|我的預約|我的訂單|點數)$/.test(t)) {
    return msg.receipt(config, { title: '會員中心', color: '#7B5CD6', rows: [['說明', '查看預約、訂單、點數與修改資料']], buttonLabel: '👤 進入會員中心', buttonPage: 'member.html' });
  }
  if (/^(營業時間|地址|電話|營業資訊)$/.test(t)) {
    return msg.text(config, `🏠 ${settings.store_name}\n📍 ${settings.store_address}\n📞 ${settings.store_phone}\n🕙 ${settings.open_time}–${settings.close_time}`);
  }
  return null;
}

// D.STUDIO 模式：預約、我的預約、營業資訊
function studioKeywordReply(config, t, settings) {
  if (/^(選單|menu|服務|主選單)$/i.test(t)) return msg.menuCard(config, settings.store_name);
  if (/^(預約|我要預約|線上預約)$/.test(t)) {
    return msg.receipt(config, { title: '線上預約', color: '#1C1B19', rows: [['說明', '選擇服務、加購與時段，送出後會收到 LINE 通知']], buttonLabel: '📅 立即預約', buttonPage: 'booking.html' });
  }
  if (/^(會員|會員中心|我的預約|我的訂單|查預約|查詢預約)$/.test(t)) {
    return msg.receipt(config, { title: '我的預約', color: '#A8865A', rows: [['說明', '查看預約日期、項目與確認狀態，24 小時前可線上取消']], buttonLabel: '📋 查看我的預約', buttonPage: msg.myBookingsUrl(config) });
  }
  if (/^(營業時間|地址|電話|營業資訊|交通|位置|交通位置)$/.test(t)) {
    const map = `https://maps.google.com/?q=${encodeURIComponent(settings.store_address)}`;
    return msg.text(config, [`🏛 ${settings.store_name}`, `📍 ${settings.store_address}`, `🗺 ${map}`,
      ...(settings.store_phone ? [`📞 ${settings.store_phone}`] : []), '🗓 採預約制，每週日公休', `📅 線上預約：${msg.liffUrl(config, 'booking.html')}`].join('\n'));
  }
  return null;
}

async function getOrCreateMember(cx, userId) {
  const profile = await line.getProfile(cx.config, userId).catch(() => ({})); // 未加好友時可能取不到
  return members.upsertMember(cx.db, { lineUserId: userId, displayName: profile?.displayName, pictureUrl: profile?.pictureUrl });
}

async function handleEvent(cx, event) {
  const { db, config } = cx;
  const userId = event.source?.userId;
  if (!userId) return;
  const settings = await getSettings(db);

  if (event.type === 'follow') {
    await getOrCreateMember(cx, userId);
    return line.reply(config, event.replyToken, [msg.text(config, settings.welcome_message), msg.menuCard(config, settings.store_name)]);
  }

  if (event.type === 'unfollow') {
    await run(db, 'UPDATE members SET is_blocked = 1 WHERE line_user_id = ?', userId);
    return;
  }

  if (event.type === 'message' && event.message.type === 'text') {
    const member = (await members.getMemberByLineId(db, userId)) || (await getOrCreateMember(cx, userId));
    const textIn = event.message.text;

    const fixed = keywordReply(config, textIn, settings);
    if (fixed) {
      await ai.saveMessage(db, member.id, 'user', textIn);
      return line.reply(config, event.replyToken, fixed);
    }

    await line.showLoading(config, userId); // 顯示「輸入中」動畫
    const answer = await ai.replyTo(cx, member, textIn);
    if (answer) {
      try {
        await line.reply(config, event.replyToken, msg.text(config, answer));
      } catch {
        await line.push(config, userId, msg.text(config, answer)); // reply token 過期時改用 push
      }
    }
    return; // AI 關閉或真人接手：不自動回覆，由後台客服處理
  }

  if (event.type === 'message') {
    return line.reply(config, event.replyToken, msg.text(config, '目前僅支援文字訊息，請用文字描述您的問題，或點選下方按鈕 😊'));
  }
}

webhook.post('/', async (c) => {
  const cx = c.get('cx');
  if (!cx.config.lineEnabled) return c.json({ error: 'LINE channel 尚未設定' }, 503);
  const raw = await c.req.text();
  if (!line.validateSignature(raw, cx.config.line.channelSecret, c.req.header('x-line-signature'))) {
    return c.json({ error: 'invalid signature' }, 401);
  }
  const body = JSON.parse(raw);
  // 先回 200，事件在背景處理（AI 回覆需要幾秒）
  for (const event of body.events || []) {
    cx.waitUntil(handleEvent(cx, event).catch((err) => console.error('[webhook] event failed', err?.message || err)));
  }
  return c.text('OK');
});

export default webhook;
