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

// 後台改過的密碼以 PBKDF2 雜湊存在 settings 表（key 以 _ 開頭，不會出現在一般設定中）；
// 沒改過時使用 Worker secret ADMIN_PASSWORD
const PW_KEY = '_admin_password';
const PBKDF2_ITER = 100000; // Workers 上限
const MIN_PW_LEN = 8;

async function pbkdf2(password, salt, iter) {
  const key = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return Buffer.from(bits).toString('base64url');
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `pbkdf2$${PBKDF2_ITER}$${salt.toString('base64url')}$${await pbkdf2(password, salt, PBKDF2_ITER)}`;
}

async function checkPassword(config, stored, password) {
  if (!stored) return Boolean(config.admin.password) && safeEqual(password, config.admin.password);
  const [, iter, salt, hash] = stored.split('$');
  return safeEqual(await pbkdf2(String(password ?? ''), Buffer.from(salt, 'base64url'), Number(iter)), hash);
}

const storedHash = async (db) => (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(PW_KEY).first())?.value || '';
// 簽章金鑰包含密碼雜湊：改密碼後，所有舊的登入（含其他裝置）立即失效
const sessionKey = (config, stored) => `${config.admin.sessionSecret}:${stored}`;

function setSessionCookie(c, key, username) {
  setCookie(c, COOKIE, signSession(key, username), {
    httpOnly: true, sameSite: 'Strict', secure: new URL(c.req.url).protocol === 'https:', maxAge: MAX_AGE_S, path: '/',
  });
}

export async function adminLogin(c) {
  const { config, db } = c.get('cx');
  const stored = await storedHash(db);
  if (!config.admin.sessionSecret || (!stored && !config.admin.password)) {
    return c.json({ error: '請先設定 ADMIN_PASSWORD 與 SESSION_SECRET（wrangler secret put）' }, 500);
  }
  const { username, password } = await c.req.json().catch(() => ({}));
  const okUser = safeEqual(username, config.admin.username);
  if (!(await checkPassword(config, stored, password)) || !okUser) {
    return c.json({ error: '帳號或密碼錯誤' }, 401);
  }
  setSessionCookie(c, sessionKey(config, stored), username);
  return c.json({ ok: true });
}

/** 後台修改密碼：需輸入目前密碼 */
export async function adminChangePassword(c) {
  const { config, db } = c.get('cx');
  const { current, next } = await c.req.json().catch(() => ({}));
  if (!(await checkPassword(config, await storedHash(db), current))) return c.json({ error: '目前密碼錯誤' }, 400);
  if (typeof next !== 'string' || next.length < MIN_PW_LEN) return c.json({ error: `新密碼至少需要 ${MIN_PW_LEN} 個字元` }, 400);
  if (next.length > 128) return c.json({ error: '新密碼太長' }, 400);
  if (next === current) return c.json({ error: '新密碼不能和目前密碼相同' }, 400);
  const hash = await hashPassword(next);
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(PW_KEY, hash).run();
  setSessionCookie(c, sessionKey(config, hash), c.get('admin')); // 目前這個瀏覽器保持登入
  return c.json({ ok: true });
}

export function adminLogout(c) {
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
}

export async function requireAdmin(c, next) {
  const { config, db } = c.get('cx');
  const token = getCookie(c, COOKIE);
  const s = config.admin.sessionSecret && token && readSession(sessionKey(config, await storedHash(db)), token);
  if (!s) return c.json({ error: '請先登入後台' }, 401);
  c.set('admin', s.u);
  await next();
}
