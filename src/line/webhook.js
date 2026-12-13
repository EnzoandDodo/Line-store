const express = require('express');
const line = require('@line/bot-sdk');
const config = require('../config');
const { getSettings, db } = require('../db');
const members = require('../services/members');
const ai = require('../services/ai');
const { client, reply, push } = require('./client');
const msg = require('./messages');

const router = express.Router();

// 關鍵字 → 固定回覆（優先於 AI）
function keywordReply(textIn, settings) {
  const t = textIn.trim();
  if (/^(選單|menu|服務|主選單)$/i.test(t)) return msg.menuCard(settings.store_name);
  if (/^(預約|我要預約|線上預約)$/.test(t)) {
    return msg.receipt({ title: '線上預約', color: '#2D6CDF', rows: [['說明', '點選下方按鈕選擇服務、設計師與時段']], buttonLabel: '📅 立即預約', buttonPage: 'booking.html' });
  }
  if (/^(購物|商城|買東西|線上購物)$/.test(t)) {
    return msg.receipt({ title: '線上購物', color: '#E8833A', rows: [['說明', '沙龍專業洗護商品，LINE Pay 付款']], buttonLabel: '🛍 前往商城', buttonPage: 'shop.html' });
  }
  if (/^(會員|會員中心|我的預約|我的訂單|點數)$/.test(t)) {
    return msg.receipt({ title: '會員中心', color: '#7B5CD6', rows: [['說明', '查看預約、訂單、點數與修改資料']], buttonLabel: '👤 進入會員中心', buttonPage: 'member.html' });
  }
  if (/^(營業時間|地址|電話|營業資訊)$/.test(t)) {
    return msg.text(`🏠 ${settings.store_name}\n📍 ${settings.store_address}\n📞 ${settings.store_phone}\n🕙 ${settings.open_time}–${settings.close_time}`);
  }
  return null;
}

async function getOrCreateMember(userId) {
  let profile = {};
  try {
    profile = await client.getProfile(userId);
  } catch {
    /* 使用者未加好友時可能取不到 */
  }
  return members.upsertMember({ lineUserId: userId, displayName: profile.displayName, pictureUrl: profile.pictureUrl });
}

async function handleEvent(event) {
  const userId = event.source?.userId;
  if (!userId) return;
  const settings = getSettings();

  if (event.type === 'follow') {
    await getOrCreateMember(userId);
    return reply(event.replyToken, [msg.text(settings.welcome_message, false), msg.menuCard(settings.store_name)]);
  }

  if (event.type === 'unfollow') {
    db.prepare('UPDATE members SET is_blocked = 1 WHERE line_user_id = ?').run(userId);
    return;
  }

  if (event.type === 'message' && event.message.type === 'text') {
    const member = members.getMemberByLineId(userId) || (await getOrCreateMember(userId));
    const textIn = event.message.text;

    const fixed = keywordReply(textIn, settings);
    if (fixed) {
      ai.saveMessage(member.id, 'user', textIn);
      return reply(event.replyToken, fixed);
    }

    // 顯示「輸入中」動畫，AI 產生回覆需要幾秒
    client.showLoadingAnimation({ chatId: userId, loadingSeconds: 20 }).catch(() => {});
    const answer = await ai.replyTo(member, textIn);
    if (answer) {
      try {
        await reply(event.replyToken, msg.text(answer));
      } catch {
        await push(userId, msg.text(answer)); // reply token 過期時改用 push
      }
    }
    // AI 關閉或真人接手：不自動回覆，由後台客服處理
    return;
  }

  if (event.type === 'message') {
    return reply(event.replyToken, msg.text('目前僅支援文字訊息，請用文字描述您的問題，或點選下方按鈕 😊'));
  }
}

if (config.lineEnabled) {
  router.post('/', line.middleware({ channelSecret: config.line.channelSecret }), (req, res) => {
    // 先回 200，避免 LINE 平台逾時重送
    res.sendStatus(200);
    for (const event of req.body.events || []) {
      handleEvent(event).catch((err) => console.error('[webhook] event failed', err?.message || err));
    }
  });
} else {
  router.post('/', (req, res) => res.status(503).json({ error: 'LINE channel 尚未設定' }));
}

module.exports = { router, keywordReply };
