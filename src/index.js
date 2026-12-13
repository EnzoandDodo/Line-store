// Cloudflare Workers 進入點
import { Hono } from 'hono';
import { makeContext } from './config.js';
import webhook from './line/webhook.js';
import api from './routes/api.js';
import admin from './routes/admin.js';
import pay from './routes/pay.js';
import { expireStale } from './services/orders.js';

export { LineNotify } from './rpc.js'; // 給 dstudio 等其他 Worker 透過 service binding 推播 LINE

const app = new Hono();

app.use('*', async (c, next) => {
  c.set('cx', makeContext(c.env, c.req.url, c.executionCtx));
  await next();
});

app.route('/webhook', webhook);
app.route('/api/admin', admin);
app.route('/api', api);
app.route('/pay', pay);

app.get('/', (c) => c.redirect('/admin/'));
app.get('/healthz', (c) => c.json({ ok: true }));

app.notFound((c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.json({ error: 'Not found' }, 404)));

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: '系統錯誤，請稍後再試' }, 500);
});

export default {
  fetch: app.fetch,
  // Cron：清除逾時未付款訂單
  async scheduled(event, env, ctx) {
    ctx.waitUntil(expireStale(env.DB).then((n) => n && console.log(`expired ${n} orders`)));
  },
};
