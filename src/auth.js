import crypto from 'node:crypto';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import * as members from './services/members.js';

// ---------- LIFF 會員登入：驗證 LINE ID Token ----------
const tokenCache = new Map(); // idToken -> { payload, exp }（同一個 Worker instance 內有效）

export async function verifyIdToken(idToken, channelId) {
  const cached = tokenCache.get(idToken);
  if (cached && cached.exp > Date.now()) return cached.payload;
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  if (tokenCache.size > 2000) tokenCache.clear();
  tokenCache.set(idToken, { payload, exp: Math.min(payload.exp * 1000, Date.now() + 10 * 60 * 1000) });
  return payload;
}

/** 需要會員登入的 API：Authorization: Bearer <LIFF ID Token> */
export async function requireMember(c, next) {
  const { config, db } = c.get('cx');
  const auth = c.req.header('authorization') || '';
  const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  let lineUser = null;

  if (idToken && config.line.loginChannelId) {
    const p = await verifyIdToken(idToken, config.line.loginChannelId);
    if (p) lineUser = { lineUserId: p.sub, displayName: p.name, pictureUrl: p.picture };
  } else if (config.devMode && !config.line.loginChannelId && c.req.header('x-dev-user')) {
    // 開發模式：尚未設定 LINE Login 時，用假會員測試
    const id = c.req.header('x-dev-user').replace(/[^\w-]/g, '').slice(0, 40);
    lineUser = { lineUserId: `dev-${id}`, displayName: `測試會員 ${id}` };
  }

  if (!lineUser) return c.json({ error: '請先登入 LINE' }, 401);
  c.set('member', await members.upsertMember(db, lineUser));
  await next();
}

// ---------- 後台登入：HMAC 簽章 cookie ----------
const COOKIE = 'admin_session';
const MAX_AGE_S = 12 * 3600;

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

function signSession(secret, username) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + MAX_AGE_S * 1000 })).toString('base64url');
  return `${payload}.${hmac(secret, payload)}`;
}

function readSession(secret, token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = hmac(secret, payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return data.exp > Date.now() ? data : null;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function adminLogin(c) {
  const { config } = c.get('cx');
  if (!config.admin.password || !config.admin.sessionSecret) {
    return c.json({ error: '請先設定 ADMIN_PASSWORD 與 SESSION_SECRET（wrangler secret put）' }, 500);
  }
  const { username, password } = await c.req.json().catch(() => ({}));
  if (!safeEqual(username, config.admin.username) || !safeEqual(password, config.admin.password)) {
    return c.json({ error: '帳號或密碼錯誤' }, 401);
  }
  setCookie(c, COOKIE, signSession(config.admin.sessionSecret, username), {
    httpOnly: true, sameSite: 'Strict', secure: new URL(c.req.url).protocol === 'https:', maxAge: MAX_AGE_S, path: '/',
  });
  return c.json({ ok: true });
}

export function adminLogout(c) {
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
}

export async function requireAdmin(c, next) {
  const { config } = c.get('cx');
  const s = config.admin.sessionSecret && readSession(config.admin.sessionSecret, getCookie(c, COOKIE));
  if (!s) return c.json({ error: '請先登入後台' }, 401);
  c.set('admin', s.u);
  await next();
}
