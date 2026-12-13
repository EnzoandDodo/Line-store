// LIFF 共用：初始化、登入、API 呼叫
const App = {
  config: null,
  idToken: null,
  devUser: null,

  async init({ requireLogin = true } = {}) {
    this.config = await fetch('/api/config').then((r) => r.json());
    if (this.config.devMode) {
      // 開發模式：不需 LINE，網址可加 ?dev=名字 模擬不同會員
      this.devUser = new URLSearchParams(location.search).get('dev') || localStorage.getItem('devUser') || 'demo';
      localStorage.setItem('devUser', this.devUser);
      return;
    }
    if (!this.config.liffId) throw new Error('LIFF_ID 尚未設定');
    await liff.init({ liffId: this.config.liffId });
    if (requireLogin && !liff.isLoggedIn()) {
      liff.login({ redirectUri: location.href });
      await new Promise(() => {}); // 等待跳轉
    }
    if (liff.isLoggedIn()) this.idToken = liff.getIDToken();
  },

  async api(path, { method = 'GET', body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.idToken) headers.Authorization = `Bearer ${this.idToken}`;
    if (this.devUser) headers['X-Dev-User'] = this.devUser;
    const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !this.devUser && window.liff) {
      liff.login({ redirectUri: location.href }); // ID token 過期，重新登入
    }
    if (!res.ok) throw new Error(data.error || '發生錯誤');
    return data;
  },

  // 前往 LINE Pay：在 LINE App 內使用 app 連結直接開啟 LINE Pay
  goPay(paymentUrl) {
    const inClient = window.liff && liff.isInClient && liff.isInClient();
    location.href = inClient && paymentUrl.app ? paymentUrl.app : paymentUrl.web;
  },

  toast(msg, ms = 2200) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), ms);
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  money(n) { return `NT$ ${Number(n).toLocaleString()}`; },

  close() {
    if (window.liff && liff.isInClient && liff.isInClient()) liff.closeWindow();
  },
};

const STATUS = {
  booking: { confirmed: ['已確認', 'ok'], awaiting_payment: ['待付訂金', 'warn'], completed: ['已完成', 'ok'], cancelled: ['已取消', 'off'], no_show: ['未到', 'off'] },
  order: { pending: ['待付款', 'warn'], paid: ['已付款', 'ok'], shipped: ['已出貨', 'ok'], completed: ['已完成', 'ok'], cancelled: ['已取消', 'off'], refunded: ['已退款', 'off'] },
};
function badge(kind, s) {
  const [t, c] = STATUS[kind][s] || [s, ''];
  return `<span class="badge ${c}">${t}</span>`;
}
