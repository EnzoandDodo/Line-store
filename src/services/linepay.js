// LINE Pay Online API v3
// 文件：https://pay.line.me/tw/developers/apis/onlineApis
const crypto = require('crypto');
const config = require('../config');

const host = () => (config.linePay.sandbox ? 'https://sandbox-api-pay.line.me' : 'https://api-pay.line.me');

function sign(uri, body, nonce) {
  const secret = config.linePay.channelSecret;
  return crypto.createHmac('sha256', secret).update(secret + uri + body + nonce).digest('base64');
}

// LINE Pay 的 transactionId 是 19 位數字，超過 JS Number 精度，必須以字串保存
function parseKeepingBigIds(text) {
  return JSON.parse(text.replace(/"(transactionId|authorizationTransactionId|refundTransactionId)"\s*:\s*(\d+)/g, '"$1":"$2"'));
}

async function call(method, uri, payload) {
  const body = payload ? JSON.stringify(payload) : '';
  const nonce = crypto.randomUUID();
  const res = await fetch(host() + uri, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-LINE-ChannelId': config.linePay.channelId,
      'X-LINE-Authorization-Nonce': nonce,
      'X-LINE-Authorization': sign(uri, body, nonce),
    },
    body: method === 'GET' ? undefined : body,
  });
  const text = await res.text();
  let data;
  try {
    data = parseKeepingBigIds(text);
  } catch {
    throw new LinePayError(`LINE Pay 回應格式錯誤 (HTTP ${res.status})`, 'HTTP_' + res.status);
  }
  if (data.returnCode !== '0000') {
    throw new LinePayError(`LINE Pay 錯誤 ${data.returnCode}: ${data.returnMessage}`, data.returnCode);
  }
  return data.info;
}

/**
 * 建立付款請求，回傳 { paymentUrl: { web, app }, transactionId }
 * order: { order_no, amount }, items: [{ name, quantity, price }]
 */
async function requestPayment({ order, items, packageName }) {
  const payload = {
    amount: order.amount,
    currency: 'TWD',
    orderId: order.order_no,
    packages: [
      {
        id: `pkg-${order.order_no}`,
        amount: items.reduce((sum, i) => sum + i.price * i.quantity, 0),
        name: packageName.slice(0, 100),
        products: items.map((i) => ({ name: i.name.slice(0, 4000), quantity: i.quantity, price: i.price })),
      },
    ],
    redirectUrls: {
      confirmUrl: `${config.baseUrl}/pay/linepay/confirm`,
      cancelUrl: `${config.baseUrl}/pay/linepay/cancel?orderId=${encodeURIComponent(order.order_no)}`,
    },
  };
  return call('POST', '/v3/payments/request', payload);
}

async function confirmPayment(transactionId, amount) {
  return call('POST', `/v3/payments/${transactionId}/confirm`, { amount, currency: 'TWD' });
}

async function refundPayment(transactionId, refundAmount) {
  return call('POST', `/v3/payments/${transactionId}/refund`, refundAmount ? { refundAmount } : {});
}

class LinePayError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

module.exports = { requestPayment, confirmPayment, refundPayment, LinePayError, parseKeepingBigIds, sign };
