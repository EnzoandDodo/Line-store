// LINE 訊息樣板（Flex Message / Quick Reply）
// 每個函式的第一個參數 config 用來產生 LIFF 連結

export const liffUrl = (config, page) => (config.line.liffId
  ? `https://liff.line.me/${config.line.liffId}/${page}`
  : `${config.baseUrl}/liff/${page}`);

const quickReply = (config) => ({
  items: [
    { type: 'action', action: { type: 'uri', label: '📅 線上預約', uri: liffUrl(config, 'booking.html') } },
    { type: 'action', action: { type: 'uri', label: '🛍 線上購物', uri: liffUrl(config, 'shop.html') } },
    { type: 'action', action: { type: 'uri', label: '👤 會員中心', uri: liffUrl(config, 'member.html') } },
    { type: 'action', action: { type: 'message', label: '💬 營業資訊', text: '營業時間' } },
  ],
});

export function text(config, t, withQuickReply = true) {
  const msg = { type: 'text', text: String(t).slice(0, 5000) };
  if (withQuickReply) msg.quickReply = quickReply(config);
  return msg;
}

export function menuCard(config, storeName) {
  const btn = (label, page, style = 'secondary') => ({
    type: 'button', style, height: 'sm', action: { type: 'uri', label, uri: liffUrl(config, page) },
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

export function receipt(config, { title, color = '#06C755', rows, buttonLabel, buttonPage }) {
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
      contents: [{ type: 'button', style: 'link', action: { type: 'uri', label: buttonLabel, uri: liffUrl(config, buttonPage) } }],
    };
  }
  return { type: 'flex', altText: title, contents: bubble };
}

export function bookingMessage(config, b, title = '預約成功 ✅', color = '#06C755') {
  return receipt(config, {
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

export function orderPaidMessage(config, o) {
  const items = o.items.map((i) => `${i.name} x${i.quantity}`).join('\n');
  return receipt(config, {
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
