// 文字 AI 客服（Claude API）
import Anthropic from '@anthropic-ai/sdk';
import { all, run, getSettings, twNow } from '../db.js';
import * as booking from './booking.js';
import * as studio from './studio.js';

const HISTORY_LIMIT = 12; // 帶入最近幾則對話

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** D.STUDIO 模式的店家知識：服務價格來自 dstudio，預約須知與店家資訊來自設定 */
function studioKnowledge(s, catalog, faqs) {
  const contact = s.store_phone ? `請客人致電 ${s.store_phone}，或` : '請客人';
  return `你是「${s.store_name}」LINE 官方帳號的文字客服。${s.store_name} 是預約制的美睫工作室。
${s.ai_extra_prompt}

# 回覆規則
- 回覆會直接顯示在 LINE 聊天室：使用純文字，不要用 Markdown 標題、表格或粗體符號；可適度使用 emoji。
- 盡量簡短（通常 3–6 行內），一次回答使用者問的事。
- 只根據下方「店家資料」回答。資料中沒有的資訊（例如停車、個別價格例外、醫療建議、不在清單上的服務）不要自行編造，${contact}直接在聊天室留言，店員會回覆。
- 你不能直接幫客人預約、改期或取消。預約請點選聊天室下方的「線上預約」；查看自己的預約請點「我的預約」；改期或取消依預約須知辦理，說明店員會協助。
- 客人問有沒有空檔或最近可以約的時間：根據「目前對話的會員」裡的「最近可預約時段」列出幾個，並請客人到「線上預約」選擇；清單是空的就說目前線上時段已滿，可以留言由店員協助安排。
- 客人問「訂單」「預約」「我的單」的狀態時：客人說的「訂單」通常是指預約。請根據「目前對話的會員」裡的預約逐筆列出日期時間、項目與狀態；沒有預約才說目前查不到紀錄，並請客人點選下方「我的預約」查看。
- 若客人情緒激動、要求真人或涉及客訴退款，請道歉並說明已通知專人，稍後會由店員回覆。
- 不要說你無法查詢，也不要提到「系統」「資料」或引用資料裡的標題文字。

# 店家資料
店名：${s.store_name}
地址：${s.store_address}${s.store_phone ? `\n電話：${s.store_phone}` : ''}
營業方式：採預約制，可預約的日期與時段以「線上預約」為準。

## 預約須知
${s.store_policy || '（無）'}

## 服務項目與價格
${studio.catalogText(catalog)}

## 常見問題
${faqs.map((f) => `Q：${f.question}\nA：${f.answer}`).join('\n\n') || '（無）'}`;
}

/** 店家知識（內容只在後台修改時才變動 → 可吃到 prompt cache） */
export async function buildStoreKnowledge(db, studioDb) {
  const catalog = await studio.catalog(studioDb);
  if (catalog) {
    const [s, faqs] = await Promise.all([getSettings(db), all(db, 'SELECT * FROM faqs ORDER BY sort, id')]);
    return studioKnowledge(s, catalog, faqs);
  }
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
- 客人問「訂單」「預約」「我的單」的狀態時：客人說的「訂單」通常是指預約。請同時查看下方「目前對話的會員」裡的「預約」和「購物訂單」，有預約就先逐筆列出日期時間、項目與狀態，再補充購物訂單（如果有）。兩者都沒有，才說目前查不到紀錄並請客人點選下方「我的訂單」查看。
- 不要說你無法查詢，也不要提到「系統」「資料」或引用資料裡的標題文字。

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

const ORDER_STATUS = { pending: '待付款', paid: '已付款（準備中）', shipped: '已出貨', completed: '已完成', cancelled: '已取消', refunded: '已退款' };
const DSTUDIO_STATUS = { new: '待確認', confirmed: '已確認' };

/** 會員最近 5 筆購物訂單 */
export const recentMemberOrders = (db, memberId) => all(db, `
  SELECT o.order_no, o.amount, o.status, o.delivery, o.created_at,
    (SELECT GROUP_CONCAT(i.name || ' x' || i.quantity, '、') FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o WHERE o.member_id = ? AND o.type = 'product'
  ORDER BY o.id DESC LIMIT 5`, memberId);

/** D.STUDIO 預約網站（dstudio-db）裡這位 LINE 使用者即將到來的預約；沒有綁定或查詢失敗時回傳 [] */
export async function dstudioBookings(dstudioDb, lineUserId) {
  if (!dstudioDb || !lineUserId) return [];
  try {
    const { results } = await dstudioDb.prepare(`SELECT * FROM bookings
      WHERE line_user_id = ?1 AND date >= ?2 AND status IN ('new','confirmed') ORDER BY date, time LIMIT 5`)
      .bind(lineUserId, booking.todayStr()).all();
    return results.map((r) => ({ ...r, items: JSON.parse(r.items).map((i) => i.title).join('、') }));
  } catch (err) {
    console.error('[dstudio bookings]', err.message);
    return [];
  }
}

const { mdw } = studio;
// D.STUDIO LINE Pay 定金狀態
const DEPOSIT_TEXT = { pending: '尚未付款（請客人用 LINE Pay 轉帳後，到「我的預約」按「我已付定金」）', reported: '客人已回報付款，店家對帳中', paid: '已收到' };
const listBlock = (title, lines, empty) => `## ${title}\n${lines.length ? lines.map((l) => `- ${l}`).join('\n') : empty}`;

/** 每位會員的即時資訊（放在快取斷點之後） */
export async function buildMemberContext(db, member, dstudioDb) {
  const now = twNow();
  const studioMode = Boolean(dstudioDb); // D.STUDIO 模式：只看 dstudio 的預約，不顯示本系統的範例預約與購物訂單
  const [upcoming, orders, studioBks, slots] = await Promise.all([
    studioMode ? [] : booking.upcomingMemberBookings(db, member.id),
    studioMode ? [] : recentMemberOrders(db, member.id),
    dstudioBookings(dstudioDb, member.line_user_id),
    studio.openSlots(dstudioDb),
  ]);
  return `# 目前對話的會員
現在時間：${booking.todayStr()} 週${WEEKDAYS[now.getUTCDay()]} ${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}
稱呼：${member.name || member.display_name || '客人'}
會員等級：${member.tier}，點數：${member.points}
${listBlock('預約（即將到來）', [
    ...upcoming.map((b) => `${mdw(b.date)} ${b.start_time} ${b.service_name}（設計師：${b.staff_name || '不指定'}），狀態：${b.status === 'awaiting_payment' ? '待付訂金' : '已確認'}`),
    ...studioBks.map((b) => `${mdw(b.date)} ${b.time} ${b.items}（D.STUDIO），狀態：${DSTUDIO_STATUS[b.status] || b.status}${DEPOSIT_TEXT[b.deposit_status] ? `，定金 NT$${b.deposit}：${DEPOSIT_TEXT[b.deposit_status]}` : ''}`),
  ], '這位客人目前沒有即將到來的預約。')}
${studioMode ? '' : listBlock('購物訂單（最近 5 筆）', orders.map((o) => `訂單 ${o.order_no}（${o.created_at.slice(0, 10)} 下單）${o.items || ''}，NT$${o.amount}，狀態：${ORDER_STATUS[o.status] || o.status}，${o.delivery === 'pickup' ? '到店取貨' : '宅配'}`),
    '這位客人沒有購物訂單。')}${dstudioDb ? `\n${listBlock('最近可預約時段（尚未被預約）', slots.map((x) => `${mdw(x.date)} ${x.time}`), '目前線上沒有可預約的時段。')}` : ''}`;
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

// ---------------- AI 供應商 ----------------
// claude：付費、品質最好；gemini / groq / workers-ai：有免費額度
export const PROVIDERS = {
  claude: { label: 'Claude', available: (cx) => Boolean(cx.config.ai.apiKey), model: (cx) => cx.config.ai.model },
  gemini: { label: 'Google Gemini', available: (cx) => Boolean(cx.config.ai.geminiKey), model: (cx) => cx.config.ai.geminiModel },
  groq: { label: 'Groq', available: (cx) => Boolean(cx.config.ai.groqKey), model: (cx) => cx.config.ai.groqModel },
  'workers-ai': { label: 'Cloudflare Workers AI', available: (cx) => Boolean(cx.env?.AI), model: (cx) => cx.config.ai.workersModel },
};
const AUTO_ORDER = ['claude', 'groq', 'gemini', 'workers-ai'];

/**
 * 依序要嘗試的供應商：先用後台選的（auto = 依 Claude → Gemini → Groq → Workers AI），
 * 失敗（額度用完、逾時…）時自動改用下一個已設定的供應商。
 */
export function providerChain(cx, preferred = 'auto') {
  const available = AUTO_ORDER.filter((n) => PROVIDERS[n].available(cx));
  if (preferred && preferred !== 'auto' && available.includes(preferred)) {
    return [preferred, ...available.filter((n) => n !== preferred)];
  }
  return available;
}

/** 目前會優先使用的 AI（沒有任何可用時回傳 null） */
export function aiProvider(cx, preferred = 'auto') {
  const [name] = providerChain(cx, preferred);
  return name ? { name, label: PROVIDERS[name].label, model: PROVIDERS[name].model(cx) } : null;
}

export function configuredProviders(cx) {
  return AUTO_ORDER.filter((n) => PROVIDERS[n].available(cx)).map((n) => ({ name: n, label: PROVIDERS[n].label, model: PROVIDERS[n].model(cx) }));
}

async function generateWithClaude(cx, system, messages) {
  const client = new Anthropic({ apiKey: cx.config.ai.apiKey, maxRetries: 1 });
  try {
    const response = await client.beta.messages.create({
      model: cx.config.ai.model,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: [
        { type: 'text', text: system.knowledge, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: system.memberContext },
      ],
      messages,
    });
    if (response.stop_reason === 'refusal') return FALLBACK_REPLY;
    return response.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) throw new Error('Claude 請求太頻繁（429）');
    if (err instanceof Anthropic.AuthenticationError) throw new Error('ANTHROPIC_API_KEY 無效');
    if (err instanceof Anthropic.APIError) throw new Error(`Claude API 錯誤 ${err.status}: ${err.message}`);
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

const plainSystem = (system) => `${system.knowledge}\n\n${system.memberContext}\n\n請一律使用繁體中文回答。`;

async function generateWithWorkersAI(cx, system, messages) {
  const result = await cx.env.AI.run(cx.config.ai.workersModel, {
    messages: [{ role: 'system', content: plainSystem(system) }, ...messages],
    max_tokens: 800,
    temperature: 0.3,
  });
  return typeof result?.response === 'string' ? result.response
    : result?.choices?.[0]?.message?.content ?? (typeof result === 'string' ? result : '');
}

async function fetchJson(url, init, label) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${label} 錯誤 ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Google Gemini（generateContent API）
async function generateWithGemini(cx, system, messages) {
  const model = cx.config.ai.geminiModel;
  const data = await fetchJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cx.config.ai.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: plainSystem(system) }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
    }),
  }, 'Gemini');
  const cand = data.candidates?.[0];
  if (!cand) throw new Error(`Gemini 沒有回覆（${data.promptFeedback?.blockReason || '未知原因'}）`);
  return (cand.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
}

// Groq（OpenAI 相容 API）
async function generateWithGroq(cx, system, messages) {
  const data = await fetchJson('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cx.config.ai.groqKey}` },
    body: JSON.stringify({
      model: cx.config.ai.groqModel,
      messages: [{ role: 'system', content: plainSystem(system) }, ...messages],
      temperature: 0.3,
      max_tokens: 1024,
    }),
  }, 'Groq');
  return data.choices?.[0]?.message?.content || '';
}

const GENERATORS = { claude: generateWithClaude, gemini: generateWithGemini, groq: generateWithGroq, 'workers-ai': generateWithWorkersAI };

/**
 * 產生回覆文字（不寫入對話紀錄）。
 * 依 providerChain 順序嘗試，回傳 { text, provider, errors }；全部失敗時丟出錯誤。
 * options.only：只用指定的供應商（後台測試用）
 */
export async function generate(cx, member, messages, { preferred = 'auto', only } = {}) {
  const chain = only ? [only].filter((n) => PROVIDERS[n]?.available(cx)) : providerChain(cx, preferred);
  if (!chain.length) return null;
  const [knowledge, memberContext] = await Promise.all([buildStoreKnowledge(cx.db, cx.env?.DSTUDIO_DB), buildMemberContext(cx.db, member, cx.env?.DSTUDIO_DB)]);
  const errors = [];
  for (const name of chain) {
    try {
      const text = cleanReply(await GENERATORS[name](cx, { knowledge, memberContext }, messages));
      if (!text) throw new Error('回覆是空的');
      return { text, provider: { name, label: PROVIDERS[name].label, model: PROVIDERS[name].model(cx) }, errors };
    } catch (err) {
      console.error(`[AI] ${name} failed:`, err?.message || err);
      errors.push(`${PROVIDERS[name].label}：${err?.message || err}`);
    }
  }
  throw new Error(errors.join('；'));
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
  const preferred = settings.ai_provider || 'auto';

  const messages = await loadHistory(db, member.id);
  if (!messages.length) return null;

  let replyText;
  try {
    replyText = (await generate(cx, member, messages, { preferred })).text;
  } catch (err) {
    console.error('[AI] generate failed', err?.message || err);
    replyText = BUSY_REPLY;
  }
  await saveMessage(db, member.id, 'assistant', replyText);
  return replyText;
}

/** 列出 Gemini / Groq 目前帳號可用的模型（後台選模型用） */
export async function listModels(cx, provider) {
  if (provider === 'groq' && cx.config.ai.groqKey) {
    const d = await fetchJson('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${cx.config.ai.groqKey}` } }, 'Groq');
    return (d.data || []).filter((m) => m.active !== false).map((m) => m.id).sort();
  }
  if (provider === 'gemini' && cx.config.ai.geminiKey) {
    const d = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': cx.config.ai.geminiKey } }, 'Gemini');
    return (d.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, '')).sort();
  }
  return [];
}
