const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { seed } = require('./seed');

seed();

const app = express();
app.set('trust proxy', 1);

// LINE webhook 必須在 express.json() 之前（簽章驗證需要原始 body）
app.use('/webhook', require('./line/webhook').router);

app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());

app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/api'));
app.use('/pay', require('./routes/pay'));

const pub = path.join(__dirname, '..', 'public');
app.use(express.static(pub, { extensions: ['html'] }));
app.get('/', (req, res) => res.redirect('/admin/'));
app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: '系統錯誤，請稍後再試' });
});

module.exports = app;
