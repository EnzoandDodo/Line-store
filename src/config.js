// 由 Cloudflare 環境變數（wrangler.toml [vars] + secrets）建立設定
const bool = (v, d = false) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

export function makeConfig(env, requestUrl) {
  const origin = requestUrl ? new URL(requestUrl).origin : '';
  const config = {
    baseUrl: (env.BASE_URL || origin).replace(/\/$/, ''),
    devMode: bool(env.DEV_MODE, false),
    line: {
      channelSecret: env.LINE_CHANNEL_SECRET || '',
      channelAccessToken: env.LINE_CHANNEL_ACCESS_TOKEN || '',
      loginChannelId: env.LINE_LOGIN_CHANNEL_ID || '',
      liffId: env.LIFF_ID || '',
    },
    linePay: {
      channelId: env.LINEPAY_CHANNEL_ID || '',
      channelSecret: env.LINEPAY_CHANNEL_SECRET || '',
      sandbox: bool(env.LINEPAY_SANDBOX, true),
    },
    ai: {
      apiKey: env.ANTHROPIC_API_KEY || '',
      model: env.AI_MODEL || 'claude-opus-5-5',
      workersModel: env.WORKERS_AI_MODEL || '@cf/mistralai/mistral-small-3.1-24b-instruct',
      geminiKey: env.GEMINI_API_KEY || '',
      geminiModel: env.GEMINI_MODEL || 'gemini-3.8-flash',
      groqKey: env.GROQ_API_KEY || '',
      groqModel: env.GROQ_MODEL || 'openai/gpt-oss-120b',
    },
    bookingUrl: env.BOOKING_URL || '', // 有設定時，「線上預約」改連到這個網址
    myBookingsUrl: env.MY_BOOKINGS_URL || '', // 「我的預約」網址（D.STUDIO）
    studio: Boolean(env.DSTUDIO_DB), // D.STUDIO 模式：服務、時段、預約都以 dstudio 為準
    admin: {
      username: env.ADMIN_USERNAME || 'admin',
      password: env.ADMIN_PASSWORD || '',
      sessionSecret: env.SESSION_SECRET || '',
    },
  };
  config.lineEnabled = Boolean(config.line.channelSecret && config.line.channelAccessToken);
  config.linePayEnabled = Boolean(config.linePay.channelId && config.linePay.channelSecret);
  return config;
}

/** 每個請求的共用內容：cx = { env, db, config, waitUntil } */
export function makeContext(env, requestUrl, executionCtx) {
  return {
    env,
    db: env.DB,
    config: makeConfig(env, requestUrl),
    waitUntil: (p) => (executionCtx?.waitUntil ? executionCtx.waitUntil(p) : p),
  };
}
