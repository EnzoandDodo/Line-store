// LINE Pay Online API v3
// 文件：https://pay.line.me/tw/developers/apis/onlineApis
import crypto from 'node:crypto';

const host = (lp) => (lp.sandbox ? 'https://sandbox-api-pay.line.me' : 'https://api-pay.line.me');

export function sign(secret, uri, body, nonce) {
  return crypto.createHmac('sha256', secret).update(secret + uri + body + nonce).digest('base64');
}

// LINE Pay 的 transactionId 是 19 位數字，超過 JS Number 精度，必須以字串保存
export function parseKeepingBigIds(text) {
  return JSON.parse(text.replace(/"(transactionId|authorizationTransactionId|refundTransactionId)"\s*:\s*(\d+)/g, '"$1":"$2"'));
}

export class LinePayError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

async function call(lp, method, uri, payload) {
  const body = payload ? JSON.stringify(payload) : '';
  const nonce = crypto.randomUUID();
  const res = await fetch(host(lp) + uri, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-LINE-ChannelId': lp.channelId,
      'X-LINE-Authorization-Nonce': nonce,
      'X-LINE-Authorization': sign(lp.channelSecret, uri, body, nonce),
    },
    body: method === 'GET' ? undefined : body,
  });
  const text = await res.text();
  let data;
  try {
    data = parseKeepingBigIds(text);
  } catch {
    throw new LinePayError(`LINE Pay 回應格式錯誤 (HTTP ${res.status})`, `HTTP_${res.status}`);
  }
  if (data.returnCode !== '0000') throw new LinePayError(`LINE Pay 錯誤 ${data.returnCode}: ${data.returnMessage}`, data.returnCode);
  return data.info;
}

/** 建立付款請求，回傳 { paymentUrl: { web, app }, transactionId } */
export function requestPayment(config, { order, items, packageName, confirmPath = '/pay/linepay/confirm', cancelPath = '/pay/linepay/cancel' }) {
  return call(config.linePay, 'POST', '/v3/payments/request', {
    amount: order.amount,
    currency: 'TWD',
    orderId: order.order_no,
    packages: [{
      id: `pkg-${order.order_no}`,
      amount: items.reduce((sum, i) => sum + i.price * i.quantity, 0),
      name: packageName.slice(0, 100),
      products: items.map((i) => ({ name: i.name.slice(0, 4000), quantity: i.quantity, price: i.price })),
    }],
    redirectUrls: {
      confirmUrl: `${config.baseUrl}${confirmPath}`,
      cancelUrl: `${config.baseUrl}${cancelPath}?orderId=${encodeURIComponent(order.order_no)}`,
    },
  });
}

export const confirmPayment = (config, transactionId, amount) =>
  call(config.linePay, 'POST', `/v3/payments/${transactionId}/confirm`, { amount, currency: 'TWD' });

export const refundPayment = (config, transactionId, refundAmount) =>
  call(config.linePay, 'POST', `/v3/payments/${transactionId}/refund`, refundAmount ? { refundAmount } : {});
