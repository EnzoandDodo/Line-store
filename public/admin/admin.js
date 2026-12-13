// 店家後台 SPA
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `NT$ ${Number(n || 0).toLocaleString()}`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/admin${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('請重新登入'); }
  if (!res.ok) throw new Error(data.error || '發生錯誤');
  return data;
}

const STATUS = {
  booking: { confirmed: ['已確認', 'ok'], awaiting_payment: ['待付訂金', 'warn'], completed: ['已完成', 'ok'], cancelled: ['已取消', 'off'], no_show: ['未到', 'bad'] },
  order: { pending: ['待付款', 'warn'], paid: ['已付款', 'ok'], shipped: ['已出貨', 'ok'], completed: ['已完成', 'ok'], cancelled: ['已取消', 'off'], refunded: ['已退款', 'bad'] },
};
const badge = (k, s) => { const [t, c] = STATUS[k][s] || [s, '']; return `<span class="badge ${c}">${t}</span>`; };

function modal(html) { $('#modalBox').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
const alertErr = (e) => alert(e.message);

// ---------------- 登入 ----------------
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
};
async function logout() { await api('/logout', { method: 'POST' }); showLogin(); }
function changePassword() {
  modal(`<h2>修改後台密碼</h2><form class="form" id="pwf">
    <label>目前密碼</label><input type="password" name="current" autocomplete="current-password" required>
    <label>新密碼（至少 8 個字元）</label><input type="password" name="next" autocomplete="new-password" minlength="8" maxlength="128" required>
    <label>再輸入一次新密碼</label><input type="password" name="again" autocomplete="new-password" required>
    <div class="muted">修改後，其他裝置上的後台登入會被登出。</div>
    <div class="foot"><button type="button" class="btn" onclick="closeModal()">取消</button><button class="btn primary">確認修改</button></div></form>`);
  $('#pwf').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.next !== f.again) return alert('兩次輸入的新密碼不一樣');
    try {
      await api('/password', { method: 'POST', body: { current: f.current, next: f.next } });
      closeModal(); alert('密碼已修改，下次請用新密碼登入');
    } catch (err) { alertErr(err); }
  };
}

// ---------------- 頁面 ----------------
const pages = {};
let current = 'dashboard';
let statusInfo = {};
let adminUser = '';

function go(page) {
  current = page;
  location.hash = page;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.page === page));
  $('#page').innerHTML = '<div class="muted">載入中…</div>';
  pages[page]().catch(alertErr);
}
document.querySelectorAll('#nav a').forEach((a) => { a.onclick = () => go(a.dataset.page); });

pages.dashboard = async () => {
  const d = await api('/dashboard');
  const st = statusInfo;
  const chk = (ok, label, hint) => `<div>${ok ? '✅' : '⚠️'} ${label}${ok ? '' : `<div class="muted">${hint}</div>`}</div>`;
  $('#page').innerHTML = `
    <h1 class="title">儀表板 <span class="muted">${d.today}</span></h1>
    <div class="stats">
      <div class="stat"><div class="l">今日預約</div><div class="v">${d.todayBookings}</div></div>
      <div class="stat"><div class="l">未來預約</div><div class="v">${d.upcomingBookings}</div></div>
      <div class="stat"><div class="l">今日營收（線上）</div><div class="v">${money(d.todayRevenue)}</div></div>
      <div class="stat"><div class="l">本月營收（線上）</div><div class="v">${money(d.monthRevenue)}</div></div>
      <div class="stat"><div class="l">待出貨訂單</div><div class="v">${d.ordersToShip}</div></div>
      <div class="stat"><div class="l">會員數（7 日新增）</div><div class="v">${d.members} <span class="muted">+${d.newMembers7d}</span></div></div>
      <div class="stat"><div class="l">待回覆對話</div><div class="v">${d.unansweredChats}</div></div>
    </div>
    <div class="card"><h3 style="margin-top:0">今日預約</h3>${bookingTable(d.todayList)}</div>
    <div class="card"><h3 style="margin-top:0">系統狀態</h3><div class="status-list">
      ${chk(st.line, 'LINE Messaging API', 'wrangler secret put LINE_CHANNEL_SECRET / LINE_CHANNEL_ACCESS_TOKEN')}
      ${chk(st.liff, 'LIFF（預約／購物／會員頁）', '設定 LIFF_ID 與 LINE_LOGIN_CHANNEL_ID')}
      ${chk(st.linePay, `LINE Pay ${st.linePay ? (st.linePaySandbox ? '(Sandbox 測試)' : '(正式)') : ''}`, st.devMode ? '目前使用模擬付款' : '設定 LINEPAY_CHANNEL_ID / LINEPAY_CHANNEL_SECRET')}
      ${chk(st.ai, `AI 客服${st.aiProviders?.length ? `（${st.aiProviders.map((p) => p.label).join('、')}）` : ''}`, '設定 GEMINI_API_KEY、GROQ_API_KEY 或 ANTHROPIC_API_KEY')}
      ${st.devMode ? '<div>⚠️ DEV_MODE 開啟中<div class="muted">正式上線前請在 wrangler.toml 設 DEV_MODE = "false" 後重新部署</div></div>' : ''}
    </div></div>`;
  bindBookingActions(pages.dashboard);
};

// ---------------- 預約 ----------------
function bookingTable(rows) {
  if (!rows.length) return '<div class="muted">沒有資料</div>';
  return `<div class="table-wrap"><table><tr><th>日期</th><th>時間</th><th>服務</th><th>設計師</th><th>會員</th><th>電話</th><th>備註</th><th>狀態</th><th></th></tr>
    ${rows.map((b) => `<tr><td>${b.date}</td><td>${b.start_time}–${b.end_time}</td><td>${esc(b.service_name)}</td><td>${esc(b.staff_name || '-')}</td>
      <td>${esc(b.member_name)}</td><td>${esc(b.member_phone || '')}</td><td>${esc(b.note || '')}</td><td>${badge('booking', b.status)}</td>
      <td style="white-space:nowrap">${b.status === 'confirmed' ? `
        <button class="btn sm" data-bk="${b.id}" data-st="completed">完成</button>
        <button class="btn sm" data-bk="${b.id}" data-st="no_show">未到</button>
        <button class="btn sm danger" data-bk="${b.id}" data-st="cancelled">取消</button>` : ''}</td></tr>`).join('')}
  </table></div>`;
}
function bindBookingActions(reload) {
  document.querySelectorAll('[data-bk]').forEach((b) => b.onclick = async () => {
    const label = { completed: '標記完成（會發放點數）', no_show: '標記未到', cancelled: '取消此預約並通知客人' }[b.dataset.st];
    if (!confirm(`確定要${label}？`)) return;
    await api(`/bookings/${b.dataset.bk}`, { method: 'PUT', body: { status: b.dataset.st } }).catch(alertErr);
    reload();
  });
}
pages.bookings = async () => {
  const from = $('#bkFrom')?.value || today();
  const to = $('#bkTo')?.value || '';
  const status = $('#bkStatus')?.value || '';
  const rows = await api(`/bookings?from=${from}&to=${to || '9999-12-31'}&status=${status}`);
  $('#page').innerHTML = `<h1 class="title">預約管理</h1>
    <div class="filters">從 <input type="date" id="bkFrom" value="${from}"> 到 <input type="date" id="bkTo" value="${to}">
      <select id="bkStatus"><option value="">全部狀態</option>${Object.entries(STATUS.booking).map(([k, [t]]) => `<option value="${k}" ${k === status ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <button class="btn" id="bkGo">查詢</button></div>
    <div class="card">${bookingTable(rows)}</div>`;
  $('#bkGo').onclick = pages.bookings;
  bindBookingActions(pages.bookings);
};

// ---------------- 訂單 ----------------
pages.orders = async () => {
  const status = $('#odStatus')?.value || '';
  const rows = await api(`/orders?status=${status}`);
  $('#page').innerHTML = `<h1 class="title">訂單管理</h1>
    <div class="filters"><select id="odStatus"><option value="">全部狀態</option>${Object.entries(STATUS.order).map(([k, [t]]) => `<option value="${k}" ${k === status ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="card table-wrap"><table><tr><th>訂單編號</th><th>時間</th><th>會員</th><th>內容</th><th>金額</th><th>取貨</th><th>狀態</th><th></th></tr>
    ${rows.map((o) => `<tr><td>${o.order_no}<div class="muted">${o.type === 'booking_deposit' ? '預約訂金' : '商品'}</div></td><td>${o.created_at}</td><td>${esc(o.member_name)}</td>
      <td>${o.items.map((i) => `${esc(i.name)} ×${i.quantity}`).join('<br>')}${o.note ? `<div class="muted">備註：${esc(o.note)}</div>` : ''}</td>
      <td>${money(o.amount)}</td>
      <td>${o.type === 'booking_deposit' ? '-' : o.delivery === 'delivery' ? `宅配<div class="muted">${esc(o.recipient)} ${esc(o.phone)}<br>${esc(o.address)}</div>` : '到店取貨'}</td>
      <td>${badge('order', o.status)}</td>
      <td style="white-space:nowrap">
        ${o.status === 'paid' && o.type === 'product' ? `<button class="btn sm" data-od="${o.id}" data-st="shipped">${o.delivery === 'delivery' ? '出貨' : '可取貨'}</button>` : ''}
        ${['paid', 'shipped'].includes(o.status) ? `<button class="btn sm" data-od="${o.id}" data-st="completed">完成</button>` : ''}
        ${['paid', 'shipped', 'completed'].includes(o.status) ? `<button class="btn sm danger" data-refund="${o.id}">退款</button>` : ''}
        ${o.status === 'pending' ? `<button class="btn sm danger" data-od="${o.id}" data-st="cancelled">取消</button>` : ''}
      </td></tr>`).join('') || '<tr><td colspan="8" class="muted">沒有訂單</td></tr>'}
    </table></div>`;
  $('#odStatus').onchange = pages.orders;
  document.querySelectorAll('[data-od]').forEach((b) => b.onclick = async () => {
    await api(`/orders/${b.dataset.od}`, { method: 'PUT', body: { status: b.dataset.st } }).catch(alertErr);
    pages.orders();
  });
  document.querySelectorAll('[data-refund]').forEach((b) => b.onclick = async () => {
    if (!confirm('確定全額退款？將透過 LINE Pay 退款並扣回點數。')) return;
    await api(`/orders/${b.dataset.refund}/refund`, { method: 'POST' }).catch(alertErr);
    pages.orders();
  });
};

// ---------------- 會員 ----------------
pages.members = async () => {
  const q = $('#mbQ')?.value || '';
  const rows = await api(`/members?q=${encodeURIComponent(q)}`);
  $('#page').innerHTML = `<h1 class="title">會員管理 <span class="muted">${rows.length} 位</span></h1>
    <div class="filters"><input id="mbQ" placeholder="搜尋名稱／電話" value="${esc(q)}"><button class="btn" id="mbGo">搜尋</button></div>
    <div class="card table-wrap"><table><tr><th>#</th><th>LINE 名稱</th><th>姓名</th><th>電話</th><th>等級</th><th>點數</th><th>預約數</th><th>線上消費</th><th>加入</th><th></th></tr>
    ${rows.map((m) => `<tr><td>${m.id}</td><td>${esc(m.display_name || '')}${m.is_blocked ? ' <span class="badge off">已封鎖</span>' : ''}</td><td>${esc(m.name || '')}</td>
      <td>${esc(m.phone || '')}</td><td>${esc(m.tier)}</td><td>${m.points}</td><td>${m.booking_count}</td><td>${money(m.total_spent)}</td><td>${m.created_at.slice(0, 10)}</td>
      <td style="white-space:nowrap"><button class="btn sm" data-edit="${m.id}">編輯</button> <button class="btn sm" data-pts="${m.id}">點數</button> <button class="btn sm" data-chat="${m.id}">對話</button></td></tr>`).join('')}
    </table></div>`;
  $('#mbGo').onclick = pages.members;
  $('#mbQ').onkeydown = (e) => { if (e.key === 'Enter') pages.members(); };
  document.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => {
    const m = rows.find((x) => x.id == b.dataset.edit);
    modal(`<h2>編輯會員 #${m.id}</h2><form class="form" id="f">
      <label>姓名</label><input name="name" value="${esc(m.name || '')}">
      <label>電話</label><input name="phone" value="${esc(m.phone || '')}">
      <label>Email</label><input name="email" value="${esc(m.email || '')}">
      <label>生日</label><input name="birthday" type="date" value="${esc(m.birthday || '')}">
      <label>等級</label><input name="tier" value="${esc(m.tier)}">
      <label>店家備註（客人看不到）</label><textarea name="note" rows="3">${esc(m.note || '')}</textarea>
      <div class="foot"><button type="button" class="btn" onclick="closeModal()">取消</button><button class="btn primary">儲存</button></div></form>`);
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      await api(`/members/${m.id}`, { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }).catch(alertErr);
      closeModal(); pages.members();
    };
  });
  document.querySelectorAll('[data-pts]').forEach((b) => b.onclick = () => {
    modal(`<h2>調整點數</h2><form class="form" id="f"><label>增減點數（負數為扣點）</label><input name="delta" type="number" required>
      <label>原因</label><input name="reason" placeholder="例如：店內消費折抵">
      <div class="foot"><button type="button" class="btn" onclick="closeModal()">取消</button><button class="btn primary">確定</button></div></form>`);
    $('#f').onsubmit = async (e) => {
      e.preventDefault();
      await api(`/members/${b.dataset.pts}/points`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }).catch(alertErr);
      closeModal(); pages.members();
    };
  });
  document.querySelectorAll('[data-chat]').forEach((b) => b.onclick = () => { chatMember = Number(b.dataset.chat); go('chats'); });
};

// ---------------- 客服對話 ----------------
let chatMember = null;
let chatTimer = null;
pages.chats = async () => {
  clearInterval(chatTimer);
  const list = await api('/chats');
  if (!chatMember && list.length) chatMember = list[0].member_id;
  $('#page').innerHTML = `<h1 class="title">客服對話</h1>
    <div class="chat-layout">
      <div class="card chat-list">${list.map((c) => `<div class="chat-item ${c.member_id === chatMember ? 'on' : ''}" data-m="${c.member_id}">
        <div style="display:flex;justify-content:space-between"><b>${esc(c.member_name || '會員')}</b>
          ${c.last_role === 'user' ? '<span class="badge warn">待回覆</span>' : ''}${c.ai_paused ? '<span class="badge">真人</span>' : ''}</div>
        <div class="last">${esc(c.last_message)}</div><div class="muted">${c.last_at}</div></div>`).join('') || '<div class="muted" style="padding:14px">尚無對話</div>'}</div>
      <div class="card chat-box" id="chatBox"></div>
    </div>`;
  document.querySelectorAll('.chat-item').forEach((el) => el.onclick = () => { chatMember = Number(el.dataset.m); pages.chats(); });
  if (chatMember) await loadChat();
  chatTimer = setInterval(() => { if (current === 'chats') loadChat(true); else clearInterval(chatTimer); }, 8000);
};
async function loadChat(silent) {
  const { member: m, messages } = await api(`/chats/${chatMember}`);
  if (!m) return;
  const box = $('#chatBox');
  if (!box) return;
  const draft = $('#reply')?.value || '';
  const WHO = { user: '客人', assistant: '🤖 AI 客服', staff: '🧑 店員' };
  box.innerHTML = `<div class="chat-head"><b>${esc(m.name || m.display_name || '會員')}</b>
      <span class="muted">${esc(m.tier)}・${m.points} 點${m.phone ? '・' + esc(m.phone) : ''}</span>
      <label style="margin-left:auto;display:flex;gap:6px;align-items:center"><input type="checkbox" id="aiPause" ${m.ai_paused ? 'checked' : ''}> 真人接手（暫停 AI）</label></div>
    <div class="chat-msgs" id="msgs">${messages.map((x) => `<div class="bubble ${x.role}"><div class="who">${WHO[x.role]}・${x.created_at.slice(5, 16)}</div>${esc(x.content)}</div>`).join('')}</div>
    <div class="chat-input"><textarea id="reply" placeholder="輸入訊息，以店員身分透過 LINE 傳給客人（Enter 送出，Shift+Enter 換行）">${esc(draft)}</textarea><button class="btn primary" id="send">送出</button></div>`;
  $('#msgs').scrollTop = 1e9;
  $('#aiPause').onchange = async (e) => { await api(`/chats/${m.id}/ai`, { method: 'PUT', body: { paused: e.target.checked } }); };
  const send = async () => {
    const text = $('#reply').value.trim();
    if (!text) return;
    $('#reply').value = '';
    await api(`/chats/${m.id}`, { method: 'POST', body: { text } }).catch(alertErr);
    loadChat();
  };
  $('#send').onclick = send;
  $('#reply').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
  if (!silent) $('#reply').focus();
}

// ---------------- 通用 CRUD ----------------
function crudPage({ table, title, fields, columns, hint }) {
  return async () => {
    const rows = await api(`/${table}`);
    $('#page').innerHTML = `<h1 class="title">${title}<span class="actions"><button class="btn primary" id="add">＋ 新增</button></span></h1>
      ${hint ? `<div class="card muted">${hint}</div>` : ''}
      <div class="card table-wrap"><table><tr>${columns.map((c) => `<th>${c.label}</th>`).join('')}<th></th></tr>
      ${rows.map((r) => `<tr>${columns.map((c) => `<td>${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}
        <td style="white-space:nowrap"><button class="btn sm" data-e="${r.id}">編輯</button> <button class="btn sm danger" data-d="${r.id}">刪除</button></td></tr>`).join('')
        || `<tr><td colspan="${columns.length + 1}" class="muted">尚無資料</td></tr>`}
      </table></div>`;
    const form = (r = {}) => {
      modal(`<h2>${r.id ? '編輯' : '新增'}${title}</h2><form class="form" id="f">
        ${fields.map((f) => `<label>${f.label}${f.required ? ' *' : ''}</label>${f.type === 'textarea'
          ? `<textarea name="${f.key}" rows="${f.rows || 3}">${esc(r[f.key] ?? f.default ?? '')}</textarea>`
          : f.type === 'bool'
            ? `<select name="${f.key}"><option value="1" ${(r[f.key] ?? 1) == 1 ? 'selected' : ''}>啟用</option><option value="0" ${r[f.key] == 0 ? 'selected' : ''}>停用</option></select>`
            : `<input name="${f.key}" type="${f.type || 'text'}" value="${esc(r[f.key] ?? f.default ?? '')}" ${f.required ? 'required' : ''}>`}${f.help ? `<div class="muted">${f.help}</div>` : ''}`).join('')}
        <div class="foot"><button type="button" class="btn" onclick="closeModal()">取消</button><button class="btn primary">儲存</button></div></form>`);
      $('#f').onsubmit = async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(e.target));
        try {
          await api(r.id ? `/${table}/${r.id}` : `/${table}`, { method: r.id ? 'PUT' : 'POST', body });
          closeModal(); pages[current]();
        } catch (err) { alertErr(err); }
      };
    };
    $('#add').onclick = () => form();
    document.querySelectorAll('[data-e]').forEach((b) => b.onclick = () => form(rows.find((r) => r.id == b.dataset.e)));
    document.querySelectorAll('[data-d]').forEach((b) => b.onclick = async () => {
      if (!confirm('確定刪除？')) return;
      await api(`/${table}/${b.dataset.d}`, { method: 'DELETE' }).catch(alertErr);
      pages[current]();
    });
  };
}
const active = (r) => (r.is_active ? '<span class="badge ok">啟用</span>' : '<span class="badge off">停用</span>');

pages.services = crudPage({
  table: 'services', title: '服務項目',
  fields: [
    { key: 'name', label: '名稱', required: true }, { key: 'description', label: '說明', type: 'textarea', rows: 2 },
    { key: 'duration_min', label: '服務時間（分鐘）', type: 'number', default: 60 }, { key: 'price', label: '價格', type: 'number', default: 0 },
    { key: 'deposit', label: 'LINE Pay 訂金', type: 'number', default: 0, help: '大於 0 時，客人預約須先以 LINE Pay 付訂金才算成功' },
    { key: 'sort', label: '排序', type: 'number', default: 0 }, { key: 'is_active', label: '狀態', type: 'bool' },
  ],
  columns: [{ key: 'name', label: '名稱' }, { label: '時間', render: (r) => `${r.duration_min} 分` }, { label: '價格', render: (r) => money(r.price) },
    { label: '訂金', render: (r) => (r.deposit ? money(r.deposit) : '-') }, { key: 'sort', label: '排序' }, { label: '狀態', render: active }],
});
pages.staff = crudPage({
  table: 'staff', title: '設計師',
  fields: [{ key: 'name', label: '名稱', required: true }, { key: 'title', label: '職稱' }, { key: 'sort', label: '排序', type: 'number', default: 0 }, { key: 'is_active', label: '狀態', type: 'bool' }],
  columns: [{ key: 'name', label: '名稱' }, { key: 'title', label: '職稱' }, { key: 'sort', label: '排序' }, { label: '狀態', render: active }],
});
pages.products = crudPage({
  table: 'products', title: '商品',
  fields: [
    { key: 'name', label: '名稱', required: true }, { key: 'description', label: '說明', type: 'textarea', rows: 2 },
    { key: 'price', label: '價格', type: 'number', required: true }, { key: 'stock', label: '庫存', type: 'number', default: 0 },
    { key: 'category', label: '分類' }, { key: 'image_url', label: '圖片網址（https）' },
    { key: 'sort', label: '排序', type: 'number', default: 0 }, { key: 'is_active', label: '狀態', type: 'bool' },
  ],
  columns: [{ key: 'name', label: '名稱' }, { key: 'category', label: '分類' }, { label: '價格', render: (r) => money(r.price) },
    { label: '庫存', render: (r) => (r.stock <= 5 ? `<b style="color:#d92d20">${r.stock}</b>` : r.stock) }, { label: '狀態', render: active }],
});
pages.faqs = crudPage({
  table: 'faqs', title: 'AI 知識庫',
  hint: 'AI 客服會根據「店家設定、服務項目、商品、設計師」以及這裡的問答來回覆客人。資料中沒有的內容，AI 會請客人等待專人回覆。',
  fields: [{ key: 'question', label: '問題', required: true }, { key: 'answer', label: '回答', type: 'textarea', required: true, rows: 4 }, { key: 'sort', label: '排序', type: 'number', default: 0 }],
  columns: [{ key: 'question', label: '問題' }, { key: 'answer', label: '回答' }],
});

// ---------------- 店家設定 ----------------
pages.settings = async () => {
  const s = await api('/settings');
  const F = [
    ['store_name', '店名'], ['store_phone', '電話'], ['store_address', '地址'],
    ['open_time', '營業開始（HH:MM）'], ['close_time', '營業結束（HH:MM）'],
    ['closed_weekdays', '公休日（0=日,1=一…6=六，逗號分隔）'], ['slot_minutes', '預約時段間隔（分鐘）'],
    ['booking_days_ahead', '可預約天數'], ['cancel_hours', '幾小時前可線上取消'],
    ['points_per_amount', '每消費多少元得 1 點'], ['shipping_fee', '宅配運費'], ['free_shipping_over', '滿額免運'],
  ];
  $('#page').innerHTML = `<h1 class="title">店家設定</h1><form class="card form" id="f">
    <div class="grid2">${F.map(([k, l]) => `<div><label>${l}</label><input name="${k}" value="${esc(s[k])}"></div>`).join('')}</div>
    <label>加入好友歡迎訊息</label><textarea name="welcome_message" rows="3">${esc(s.welcome_message)}</textarea>
    <h3>AI 客服</h3>
    <label>AI 自動回覆</label><select name="ai_enabled"><option value="true" ${s.ai_enabled === 'true' ? 'selected' : ''}>開啟</option><option value="false" ${s.ai_enabled !== 'true' ? 'selected' : ''}>關閉（全部由真人回覆）</option></select>
    <label>優先使用的 AI（失敗或額度用完時自動改用其他已設定的 AI）</label><select name="ai_provider">
      ${[['auto', '自動（Claude → Groq → Gemini → Cloudflare）'], ['gemini', 'Google Gemini（免費額度）'], ['groq', 'Groq（免費額度）'], ['workers-ai', 'Cloudflare Workers AI（免費額度）'], ['claude', 'Claude（付費）']]
        .map(([v, t]) => `<option value="${v}" ${s.ai_provider === v ? 'selected' : ''}>${t}${v === 'auto' || (statusInfo.aiProviders || []).some((p) => p.name === v) ? '' : '　— 未設定金鑰'}</option>`).join('')}</select>
    <label>AI 額外指示（語氣、注意事項、優惠活動等）</label><textarea name="ai_extra_prompt" rows="4">${esc(s.ai_extra_prompt)}</textarea>
    <div class="foot"><button type="button" class="btn" id="preview">檢視 AI 使用的店家資料</button><button class="btn primary">儲存設定</button></div></form>
    <div class="card form"><h3 style="margin-top:0">測試 AI 客服</h3>
      <div class="muted">以客人身分問一個問題，看 AI 會怎麼回答（不會傳到 LINE，也不會記錄）。修改店家資料後請先按「儲存設定」。</div>
      <label>問題</label><textarea id="aiQ" rows="2">請問有停車位嗎？</textarea>
      <label>使用</label><select id="aiP"><option value="">依上方設定（含自動備援）</option>${(statusInfo.aiProviders || []).map((p) => `<option value="${p.name}">只用 ${p.label}（${esc(p.model)}）</option>`).join('')}</select>
      <div class="foot"><button type="button" class="btn primary" id="aiAsk">送出測試</button></div>
      <pre id="aiA" style="white-space:pre-wrap;background:#f6f7f9;padding:12px;border-radius:8px;min-height:40px"></pre></div>
    <div class="card form"><h3 style="margin-top:0">後台帳號</h3>
      <div class="muted">目前登入：${esc(adminUser)}</div>
      <div class="foot"><button type="button" class="btn" id="chpw">🔑 修改密碼</button><button type="button" class="btn" id="logout">登出</button></div></div>`;
  $('#chpw').onclick = changePassword;
  $('#logout').onclick = logout;
  $('#aiAsk').onclick = async () => {
    $('#aiA').textContent = 'AI 思考中…';
    try {
      const r = await api('/ai/test', { method: 'POST', body: { question: $('#aiQ').value, provider: $('#aiP').value } });
      $('#aiA').textContent = `${r.answer}\n\n— ${r.provider.label}（${r.provider.model}），${(r.ms / 1000).toFixed(1)} 秒`
        + (r.skipped?.length ? `\n（先試過但失敗：${r.skipped.join('；')}）` : '');
    } catch (e) { $('#aiA').textContent = e.message; }
  };
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    await api('/settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }).then(() => alert('已儲存')).catch(alertErr);
  };
  $('#preview').onclick = async () => {
    const { prompt } = await api('/ai/prompt');
    modal(`<h2>AI 客服使用的店家資料</h2><pre style="white-space:pre-wrap;font-size:12px">${esc(prompt)}</pre><div class="form"><div class="foot"><button class="btn" onclick="closeModal()">關閉</button></div></div>`);
  };
};

// ---------------- 啟動 ----------------
async function refreshBadge() {
  try {
    const d = await api('/dashboard');
    $('#chatBadge').textContent = d.unansweredChats;
    $('#chatBadge').classList.toggle('hidden', !d.unansweredChats);
  } catch { /* ignore */ }
}

async function start() {
  try {
    const me = await api('/me');
    statusInfo = me.status;
    adminUser = me.username;
  } catch { return showLogin(); }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const s = await api('/settings');
  $('#brand').textContent = `${s.store_name} 後台`;
  go(pages[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard');
  refreshBadge();
  setInterval(refreshBadge, 30000);
}
start();
