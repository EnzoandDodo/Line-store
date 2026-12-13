const crypto = require('crypto');
const config = require('./config');
const members = require('./services/members');

// ---------- LIFF 會員登入：驗證 LINE ID Token ----------
const tokenCache = new Map(); // idToken -> { payload, exp }

async function verifyIdToken(idToken) {
  const cached = tokenCache.get(idToken);
  if (cached && cached.exp > Date.now()) return cached.payload;
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: config.line.loginChannelId }),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  tokenCache.set(idToken, { payload, exp: Math.min(payload.exp * 1000, Date.now() + 10 * 60 * 1000) });
  if (tokenCache.size > 5000) tokenCache.clear();
  return payload;
}

/** 需要會員登入的 API：Authorization: Bearer <LIFF ID Token> */
async function requireMember(req, res, next) {
  try {
    const auth = req.get('authorization') || '';
    const idToken = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    let lineUser = null;

    if (idToken && config.line.loginChannelId) {
      const p = await verifyIdToken(idToken);
      if (p) lineUser = { lineUserId: p.sub, displayName: p.name, pictureUrl: p.picture };
    } else if (config.devMode && !config.line.loginChannelId && req.get('x-dev-user')) {
      // 開發模式：無 LINE Login 時用假會員測試
      const id = req.get('x-dev-user').replace(/[^\w-]/g, '').slice(0, 40);
      lineUser = { lineUserId: `dev-${id}`, displayName: `測試會員 ${id}` };
    }

    if (!lineUser) return res.status(401).json({ error: '請先登入 LINE' });
    req.member = members.upsertMember(lineUser);
    next();
  } catch (err) {
    next(err);
  }
}

// ---------- 後台登入：HMAC 簽章 cookie ----------
const COOKIE = 'admin_session';
const MAX_AGE_MS = 12 * 3600 * 1000;

function signSession(username) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + MAX_AGE_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', config.admin.sessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function readSession(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', config.admin.sessionSecret).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return data.exp > Date.now() ? data : null;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function adminLogin(req, res) {
  const { username, password } = req.body || {};
  if (!config.admin.password) return res.status(500).json({ error: '請先在 .env 設定 ADMIN_PASSWORD' });
  if (!safeEqual(username, config.admin.username) || !safeEqual(password, config.admin.password)) {
    return res.status(401).json({ error: '帳號或密碼錯誤' });
  }
  res.cookie(COOKIE, signSession(username), {
    httpOnly: true, sameSite: 'strict', secure: config.baseUrl.startsWith('https'), maxAge: MAX_AGE_MS,
  });
  res.json({ ok: true });
}

function adminLogout(req, res) {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}

function requireAdmin(req, res, next) {
  const s = readSession(req.cookies?.[COOKIE]);
  if (!s) return res.status(401).json({ error: '請先登入後台' });
  req.admin = s.u;
  next();
}

module.exports = { requireMember, requireAdmin, adminLogin, adminLogout, verifyIdToken };
