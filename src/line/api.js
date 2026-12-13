// LINE Messaging API（直接用 fetch，Workers 上不需額外套件）
import crypto from 'node:crypto';

const API = 'https://api.line.me/v2/bot';

async function lineFetch(config, path, { method = 'POST', body } = {}) {
  if (!config.lineEnabled) return null;
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${config.line.channelAccessToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`LINE API ${path} ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

const arr = (m) => (Array.isArray(m) ? m : [m]);

export const reply = (config, replyToken, messages) => lineFetch(config, '/message/reply', { body: { replyToken, messages: arr(messages) } });

export async function push(config, to, messages) {
  if (!to || to.startsWith('dev-')) return;
  try {
    await lineFetch(config, '/message/push', { body: { to, messages: arr(messages) } });
  } catch (err) {
    console.error('[LINE push failed]', err.message);
  }
}

/** 推播；失敗時拋出錯誤（給需要知道結果的呼叫端） */
export const pushStrict = (config, to, messages) => lineFetch(config, '/message/push', { body: { to, messages: arr(messages) } });

export const getProfile = (config, userId) => lineFetch(config, `/profile/${encodeURIComponent(userId)}`, { method: 'GET' });

export const showLoading = (config, chatId, loadingSeconds = 20) =>
  lineFetch(config, '/chat/loading/start', { body: { chatId, loadingSeconds } }).catch(() => {});

/** 驗證 webhook 簽章（x-line-signature） */
export function validateSignature(rawBody, channelSecret, signature) {
  if (!signature) return false;
  const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
