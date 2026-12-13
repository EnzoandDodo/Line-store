require('dotenv').config({ quiet: true });

process.env.TZ = process.env.TZ || 'Asia/Taipei';

const bool = (v, d = false) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

const config = {
  port: Number(process.env.PORT || 3000),
  baseUrl: (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ''),
  devMode: bool(process.env.DEV_MODE, false),
  dbPath: process.env.DB_PATH || require('path').join(__dirname, '..', 'data', 'store.db'),
  line: {
    channelSecret: process.env.LINE_CHANNEL_SECRET || '',
    channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
    loginChannelId: process.env.LINE_LOGIN_CHANNEL_ID || '',
    liffId: process.env.LIFF_ID || '',
  },
  linePay: {
    channelId: process.env.LINEPAY_CHANNEL_ID || '',
    channelSecret: process.env.LINEPAY_CHANNEL_SECRET || '',
    sandbox: bool(process.env.LINEPAY_SANDBOX, true),
  },
  ai: {
    apiKey: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.AI_MODEL || 'claude-opus-5-5',
  },
  admin: {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || '',
    sessionSecret: process.env.SESSION_SECRET || 'dev-secret',
  },
};

config.lineEnabled = Boolean(config.line.channelSecret && config.line.channelAccessToken);
config.linePayEnabled = Boolean(config.linePay.channelId && config.linePay.channelSecret);

module.exports = config;
