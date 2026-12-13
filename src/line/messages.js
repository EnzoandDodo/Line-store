// LINE 訊息樣板（Flex Message / Quick Reply）
const config = require('../config');

const liffUrl = (page) => (config.line.liffId
  ? `https://liff.line.me/${config.line.liffId}/${page}`
  : `${config.baseUrl}/liff/${page}`);

const quickReply = {
  items: [
    { type: 'action', action: { type: 'uri', label: '📅 線上預約', uri: liffUrl('booking.html') } },
    { type: 'action', action: { type: 'uri', label: '🛍 線上購物', uri: liffUrl('shop.html') } },
    { type: 'action', action: { type: 'uri', label: '👤 會員中心', uri: liffUrl('member.html') } },
    { type: 'action', action: { type: 'message', label: '💬 營業資訊', text: '營業時間' } },
  ],
};

function text(t, withQuickReply = true) {
  const msg = { type: 'text', text: String(t).slice(0, 5000) };
  if (withQuickReply) msg.quickReply = quickReply;
  return msg;
}

function menuCard(storeName) {
  const btn = (label, page, style = 'secondary') => ({
    type: 'button', style, height: 'sm', action: { type: 'uri', label, uri: liffUrl(page) },
  });
  return {
    type: 'flex',
    altText: `${storeName} 服務選單`,
    contents: {
      type: 'bubble',
      body: {
        type: 'box', layout: 'vertical', spacing: 'md',
        contents: [
          { type: 'text', text: storeName, weight: 'bold', size: 'xl' },
          { type: 'text', text: '請選擇您需要的服務', size: 'sm', color: '#888888' },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'sm',
        contents: [
          btn('📅 線上預約', 'booking.html', 'primary'),
          btn('🛍 線上購物', 'shop.html'),
          btn('👤 會員中心', 'member.html'),
        ],
      },
    },
  };
}

function row(label, value) {
  return {
    type: 'box', layout: 'horizontal',
    contents: [
      { type: 'text', text: label, size: 'sm', color: '#888888', flex: 2 },
      { type: 'text', text: String(value ?? '-'), size: 'sm', wrap: true, flex: 5 },
    ],
  };
}

function receipt({ title, color = '#06C755', rows, buttonLabel, buttonPage }) {
  const bubble = {
    type: 'bubble',
    header: {
      type: 'box', layout: 'vertical', backgroundColor: color,
      contents: [{ type: 'text', text: title, color: '#ffffff', weight: 'bold', size: 'lg' }],
    },
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: rows.map(([l, v]) => row(l, v)) },
  };
  if (buttonLabel) {
    bubble.footer = {
      type: 'box', layout: 'vertical',
      contents: [{ type: 'button', style: 'link', action: { type: 'uri', label: buttonLabel, uri: liffUrl(buttonPage) } }],
    };
  }
  return { type: 'flex', altText: title, contents: bubble };
}

function bookingMessage(b, title = '預約成功 ✅', color = '#06C755') {
  return receipt({
    title, color,
    rows: [
      ['服務', b.service_name],
      ['日期', b.date],
      ['時間', `${b.start_time} - ${b.end_time}`],
      ['設計師', b.staff_name || '不指定'],
      ['備註', b.note || '-'],
    ],
    buttonLabel: '查看我的預約',
    buttonPage: 'member.html',
  });
}

function orderPaidMessage(o) {
  const items = o.items.map((i) => `${i.name} x${i.quantity}`).join('\n');
  return receipt({
    title: '付款成功 💳',
    rows: [
      ['訂單編號', o.order_no],
      ['內容', items],
      ['金額', `NT$ ${o.amount.toLocaleString()}`],
      ['取貨', o.type === 'booking_deposit' ? '預約訂金' : (o.delivery === 'delivery' ? '宅配' : '到店取貨')],
    ],
    buttonLabel: '查看訂單',
    buttonPage: 'member.html',
  });
}

module.exports = { text, menuCard, bookingMessage, orderPaidMessage, receipt, liffUrl, quickReply };
