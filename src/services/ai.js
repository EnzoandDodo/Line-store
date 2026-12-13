// 文字 AI 客服（Claude API）
const Anthropic = require('@anthropic-ai/sdk');
const config = require('../config');
const { db, getSettings } = require('../db');
const booking = require('./booking');

const client = config.ai.apiKey ? new Anthropic({ apiKey: config.ai.apiKey }) : null;

const HISTORY_LIMIT = 12; // 帶入最近幾則對話

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 店家知識（內容只在後台修改時才變動 → 可吃到 prompt cache） */
function buildStoreKnowledge() {
  const s = getSettings();
  const services = db.prepare('SELECT * FROM services WHERE is_active = 1 ORDER BY sort, id').all();
  const staff = db.prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY sort, id').all();
  const products = db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY sort, id').all();
  const faqs = db.prepare('SELECT * FROM faqs ORDER BY sort, id').all();
  const closed = String(s.closed_weekdays || '').split(',').filter(Boolean).map((d) => `週${WEEKDAYS[Number(d)]}`).join('、') || '無';

  return `你是「${s.store_name}」LINE 官方帳號的文字客服。
${s.ai_extra_prompt}

# 回覆規則
- 回覆會直接顯示在 LINE 聊天室：使用純文字，不要用 Markdown 標題、表格或粗體符號；可適度使用 emoji。
- 盡量簡短（通常 3–6 行內），一次回答使用者問的事。
- 只根據下方「店家資料」回答。資料中沒有的資訊（例如個別價格例外、醫療建議、不在清單上的服務）不要自行編造，請說明會由專人回覆，或請客人致電 ${s.store_phone}。
- 你不能直接幫客人預約、下單、取消或退款。需要時請引導客人點選聊天室下方的按鈕：「線上預約」「線上購物」「會員中心」。
- 若客人情緒激動、要求真人或涉及客訴退款，請道歉並說明已通知專人，稍後會由店員回覆。

# 店家資料
店名：${s.store_name}
地址：${s.store_address}
電話：${s.store_phone}
營業時間：${s.open_time}–${s.close_time}，公休：${closed}
預約規則：可預約 ${s.booking_days_ahead} 天內；預約前 ${s.cancel_hours} 小時可在會員中心自行取消。部分服務需先以 LINE Pay 支付訂金才算預約成功。
會員點數：每消費 NT$${s.points_per_amount} 累積 1 點。
購物運費：宅配 NT$${s.shipping_fee}，滿 NT$${s.free_shipping_over} 免運；也可到店取貨。付款方式：LINE Pay。

## 服務項目
${services.map((x) => `- ${x.name}：NT$${x.price}，約 ${x.duration_min} 分鐘${x.deposit ? `，需訂金 NT$${x.deposit}` : ''}${x.description ? `（${x.description}）` : ''}`).join('\n') || '（無）'}

## 設計師
${staff.map((x) => `- ${x.name}${x.title ? `（${x.title}）` : ''}`).join('\n') || '（無）'}

## 商品
${products.map((x) => `- ${x.name}：NT$${x.price}${x.stock <= 0 ? '（目前缺貨）' : ''}${x.description ? `，${x.description}` : ''}`).join('\n') || '（無）'}

## 常見問題
${faqs.map((f) => `Q：${f.question}\nA：${f.answer}`).join('\n\n') || '（無）'}`;
}

/** 每位會員的即時資訊（放在快取斷點之後） */
function buildMemberContext(member) {
  const now = new Date();
  const upcoming = booking.upcomingMemberBookings(member.id);
  return `# 目前對話的會員
現在時間：${booking.todayStr(now)} 週${WEEKDAYS[now.getDay()]} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}
稱呼：${member.name || member.display_name || '客人'}
會員等級：${member.tier}，點數：${member.points}
即將到來的預約：${upcoming.length ? upcoming.map((b) => `${b.date} ${b.start_time} ${b.service_name}（${b.staff_name || '不指定'}）${b.status === 'awaiting_payment' ? '［待付訂金］' : ''}`).join('；') : '無'}`;
}

function saveMessage(memberId, role, content) {
  db.prepare('INSERT INTO chat_messages (member_id, role, content) VALUES (?, ?, ?)').run(memberId, role, content);
}

/** 將對話紀錄轉為 Claude messages（user / assistant 交替；真人客服回覆視為 assistant） */
function loadHistory(memberId) {
  const rows = db.prepare('SELECT role, content FROM chat_messages WHERE member_id = ? ORDER BY id DESC LIMIT ?')
    .all(memberId, HISTORY_LIMIT).reverse();
  const msgs = [];
  for (const r of rows) {
    const role = r.role === 'user' ? 'user' : 'assistant';
    const content = r.role === 'staff' ? `（店員回覆）${r.content}` : r.content;
    const last = msgs[msgs.length - 1];
    if (last && last.role === role) last.content += `\n${content}`;
    else msgs.push({ role, content });
  }
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

const FALLBACK_REPLY = '不好意思，這個問題我先幫您轉給店員，稍後會由專人回覆您 🙏';

/**
 * 回覆使用者文字訊息。會先寫入使用者訊息，再寫入 AI 回覆。
 * 回傳要傳給使用者的文字；AI 未啟用時回傳 null。
 */
async function replyTo(member, userText) {
  saveMessage(member.id, 'user', userText);
  const settings = getSettings();
  if (!client || settings.ai_enabled !== 'true' || member.ai_paused) return null;

  const messages = loadHistory(member.id);
  if (!messages.length) return null;

  let replyText;
  try {
    const response = await client.beta.messages.create({
      model: config.ai.model,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: [
        { type: 'text', text: buildStoreKnowledge(), cache_control: { type: 'ephemeral' } },
        { type: 'text', text: buildMemberContext(member) },
      ],
      messages,
    });
    if (response.stop_reason === 'refusal') {
      replyText = FALLBACK_REPLY;
    } else {
      replyText = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() || FALLBACK_REPLY;
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) console.error('[AI] rate limited');
    else if (err instanceof Anthropic.AuthenticationError) console.error('[AI] invalid ANTHROPIC_API_KEY');
    else if (err instanceof Anthropic.APIError) console.error(`[AI] API error ${err.status}: ${err.message}`);
    else console.error('[AI] error', err);
    replyText = '抱歉，客服系統暫時忙碌中，請稍後再試，或點選下方按鈕使用線上服務 🙏';
  }

  saveMessage(member.id, 'assistant', replyText);
  return replyText;
}

module.exports = { replyTo, saveMessage, buildStoreKnowledge, buildMemberContext, loadHistory, enabled: () => Boolean(client) };
