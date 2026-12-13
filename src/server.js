const config = require('./config');
const app = require('./app');
const orders = require('./services/orders');

app.listen(config.port, () => {
  console.log(`LINE store server running on :${config.port}`);
  console.log(`  後台      ${config.baseUrl}/admin/`);
  console.log(`  Webhook   ${config.baseUrl}/webhook  ${config.lineEnabled ? '' : '(LINE channel 未設定)'}`);
  console.log(`  LIFF      ${config.baseUrl}/liff/  ${config.line.liffId ? '' : '(LIFF_ID 未設定)'}`);
  console.log(`  LINE Pay  ${config.linePayEnabled ? (config.linePay.sandbox ? 'sandbox' : 'production') : (config.devMode ? '模擬付款 (DEV_MODE)' : '未設定')}`);
  if (config.devMode) console.log('  ⚠ DEV_MODE 開啟中，正式上線前請關閉');
});

// 每分鐘清除逾時未付款訂單
setInterval(() => {
  try { orders.expireStale(); } catch (e) { console.error(e); }
}, 60 * 1000).unref();
