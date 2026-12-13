// 文字 AI 客服（Claude API）
import Anthropic from '@anthropic-ai/sdk';
import { all, run, getSettings, twNow } from '../db.js';
import * as booking from './booking.js';

const HISTORY_LIMIT = 12; // 帶入最近幾則對話

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 店家知識（內容只在後台修改時才變動 → 可吃到 prompt cache） */
export async function buildStoreKnowledge(db) {
  const [s, services, staff, products, faqs] = await Promise.all([
    getSettings(db),
    all(db, 'SELECT * FROM services WHERE is_active = 1 ORDER BY sort, id'),
    all(db, 'SELECT * FROM staff WHERE is_active = 1 ORDER BY sort, id'),
    all(db, 'SELECT * FROM products WHERE is_active = 1 ORDER BY sort, id'),
    all(db, 'SELECT * FROM faqs ORDER BY sort, id'),
  ]);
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
export async function buildMemberContext(db, member) {
  const now = twNow();
  const upcoming = await booking.upcomingMemberBookings(db, member.id);
  return `# 目前對話的會員
現在時間：${booking.todayStr()} 週${WEEKDAYS[now.getUTCDay()]} ${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}
稱呼：${member.name || member.display_name || '客人'}
會員等級：${member.tier}，點數：${member.points}
即將到來的預約：${upcoming.length ? upcoming.map((b) => `${b.date} ${b.start_time} ${b.service_name}（${b.staff_name || '不指定'}）${b.status === 'awaiting_payment' ? '［待付訂金］' : ''}`).join('；') : '無'}`;
}

export function saveMessage(db, memberId, role, content) {
  return run(db, 'INSERT INTO chat_messages (member_id, role, content) VALUES (?, ?, ?)', memberId, role, content);
}

/** 將對話紀錄轉為 Claude messages（user / assistant 交替；真人客服回覆視為 assistant） */
export async function loadHistory(db, memberId) {
  const rows = (await all(db, 'SELECT role, content FROM chat_messages WHERE member_id = ? ORDER BY id DESC LIMIT ?', memberId, HISTORY_LIMIT)).reverse();
  return mergeHistory(rows);
}

/** 對話紀錄（舊→新）轉為 user / assistant 交替的 messages */
export function mergeHistory(rows) {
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

const BUSY_REPLY = '抱歉，客服系統暫時忙碌中，請稍後再試，或點選下方按鈕使用線上服務 🙏';

/** 目前使用的 AI：有 ANTHROPIC_API_KEY 用 Claude，否則用 Cloudflare Workers AI（免費額度） */
export function aiProvider(cx) {
  if (cx.config.ai.apiKey) return { name: 'claude', model: cx.config.ai.model };
  if (cx.env?.AI) return { name: 'workers-ai', model: cx.config.ai.workersModel };
  return null;
}

async function generateWithClaude(cx, knowledge, memberContext, messages) {
  const client = new Anthropic({ apiKey: cx.config.ai.apiKey });
  try {
    const response = await client.beta.messages.create({
      model: cx.config.ai.model,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: [
        { type: 'text', text: knowledge, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: memberContext },
      ],
      messages,
    });
    if (response.stop_reason === 'refusal') return FALLBACK_REPLY;
    return response.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() || FALLBACK_REPLY;
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) console.error('[AI] rate limited');
    else if (err instanceof Anthropic.AuthenticationError) console.error('[AI] invalid ANTHROPIC_API_KEY');
    else if (err instanceof Anthropic.APIError) console.error(`[AI] API error ${err.status}: ${err.message}`);
    else console.error('[AI] error', err);
    throw err;
  }
}

/** 清掉模型可能輸出的思考過程與 Markdown 符號（LINE 只顯示純文字） */
export function cleanReply(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^[\s\S]*<\/think>/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

async function generateWithWorkersAI(cx, knowledge, memberContext, messages) {
  const result = await cx.env.AI.run(cx.config.ai.workersModel, {
    messages: [{ role: 'system', content: `${knowledge}\n\n${memberContext}\n\n請一律使用繁體中文回答。` }, ...messages],
    max_tokens: 800,
    temperature: 0.3,
  });
  const text = typeof result?.response === 'string' ? result.response
    : result?.choices?.[0]?.message?.content ?? (typeof result === 'string' ? result : '');
  return cleanReply(text) || FALLBACK_REPLY;
}

/** 產生回覆文字（不寫入對話紀錄） */
export async function generate(cx, member, messages) {
  const provider = aiProvider(cx);
  if (!provider) return null;
  const [knowledge, memberContext] = await Promise.all([buildStoreKnowledge(cx.db), buildMemberContext(cx.db, member)]);
  return provider.name === 'claude'
    ? generateWithClaude(cx, knowledge, memberContext, messages)
    : generateWithWorkersAI(cx, knowledge, memberContext, messages);
}

/**
 * 回覆使用者文字訊息。會先寫入使用者訊息，再寫入 AI 回覆。
 * 回傳要傳給使用者的文字；AI 未啟用時回傳 null。
 */
export async function replyTo(cx, member, userText) {
  const { db } = cx;
  await saveMessage(db, member.id, 'user', userText);
  const settings = await getSettings(db);
  if (!aiProvider(cx) || settings.ai_enabled !== 'true' || member.ai_paused) return null;

  const messages = await loadHistory(db, member.id);
  if (!messages.length) return null;

  let replyText;
  try {
    replyText = await generate(cx, member, messages);
  } catch (err) {
    console.error('[AI] generate failed', err?.message || err);
    replyText = BUSY_REPLY;
  }
  await saveMessage(db, member.id, 'assistant', replyText);
  return replyText;
}
