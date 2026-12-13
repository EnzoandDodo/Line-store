const { db, getSettings } = require('../db');

const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

function todayStr(d = new Date()) {
  // process.env.TZ 已設為 Asia/Taipei
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00`).getTime());
}

// 某天店家是否營業、是否在可預約範圍內
function dateStatus(date, settings = getSettings()) {
  if (!isValidDate(date)) return { open: false, reason: '日期格式錯誤' };
  const d = new Date(`${date}T00:00:00`);
  const today = new Date(`${todayStr()}T00:00:00`);
  const daysAhead = Number(settings.booking_days_ahead) || 30;
  const diff = Math.round((d - today) / 86400000);
  if (diff < 0) return { open: false, reason: '不可預約過去的日期' };
  if (diff > daysAhead) return { open: false, reason: `僅開放 ${daysAhead} 天內的預約` };
  const closed = String(settings.closed_weekdays || '').split(',').filter((x) => x !== '').map(Number);
  if (closed.includes(d.getDay())) return { open: false, reason: '公休日' };
  return { open: true };
}

function activeStaff() {
  return db.prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY sort, id').all();
}

function staffBusy(staffId, date, start, end, excludeBookingId = 0) {
  const row = db.prepare(`
    SELECT 1 FROM bookings
    WHERE staff_id = ? AND date = ? AND status IN ('confirmed','awaiting_payment')
      AND id != ? AND start_time < ? AND end_time > ?
    LIMIT 1
  `).get(staffId, date, excludeBookingId, end, start);
  return Boolean(row);
}

/**
 * 回傳某服務、某日的可預約時段
 * staffId 為空 → 任一設計師有空即可
 */
function getAvailableSlots({ serviceId, date, staffId }) {
  const settings = getSettings();
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND is_active = 1').get(serviceId);
  if (!service) return { slots: [], reason: '找不到服務項目' };
  const status = dateStatus(date, settings);
  if (!status.open) return { slots: [], reason: status.reason };

  const staffList = staffId ? activeStaff().filter((s) => s.id === Number(staffId)) : activeStaff();
  if (!staffList.length) return { slots: [], reason: '沒有可預約的設計師' };

  const open = toMin(settings.open_time);
  const close = toMin(settings.close_time);
  const step = Number(settings.slot_minutes) || 30;

  let minStart = open;
  if (date === todayStr()) {
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    minStart = Math.max(open, Math.ceil((nowMin + 60) / step) * step); // 至少 1 小時後
  }

  const slots = [];
  for (let t = open; t + service.duration_min <= close; t += step) {
    if (t < minStart) continue;
    const start = toHHMM(t);
    const end = toHHMM(t + service.duration_min);
    const free = staffList.filter((s) => !staffBusy(s.id, date, start, end));
    if (free.length) slots.push({ start, end, staffIds: free.map((s) => s.id) });
  }
  return { slots, service };
}

/** 建立預約（transaction 內重新檢查衝突，避免重複預約） */
function createBooking({ memberId, serviceId, staffId, date, startTime, note }) {
  return db.transaction(() => {
    const { slots, service, reason } = getAvailableSlots({ serviceId, date, staffId });
    if (!service) throw new BookingError(reason || '服務不存在');
    const slot = slots.find((s) => s.start === startTime);
    if (!slot) throw new BookingError(reason || '此時段已被預約，請選擇其他時段');
    const assigned = staffId ? Number(staffId) : slot.staffIds[0];
    const status = service.deposit > 0 ? 'awaiting_payment' : 'confirmed';
    const info = db.prepare(`
      INSERT INTO bookings (member_id, service_id, staff_id, date, start_time, end_time, status, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(memberId, service.id, assigned, date, slot.start, slot.end, status, note || null);
    return getBooking(info.lastInsertRowid);
  })();
}

function getBooking(id) {
  return db.prepare(`
    SELECT b.*, s.name AS service_name, s.price AS service_price, s.deposit AS service_deposit,
           st.name AS staff_name, m.display_name AS member_display_name, m.name AS member_name,
           m.phone AS member_phone, m.line_user_id
    FROM bookings b
    JOIN services s ON s.id = b.service_id
    LEFT JOIN staff st ON st.id = b.staff_id
    JOIN members m ON m.id = b.member_id
    WHERE b.id = ?
  `).get(id);
}

function listMemberBookings(memberId) {
  return db.prepare(`
    SELECT b.*, s.name AS service_name, st.name AS staff_name
    FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN staff st ON st.id = b.staff_id
    WHERE b.member_id = ? ORDER BY b.date DESC, b.start_time DESC LIMIT 50
  `).all(memberId);
}

function upcomingMemberBookings(memberId) {
  return db.prepare(`
    SELECT b.*, s.name AS service_name, st.name AS staff_name
    FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN staff st ON st.id = b.staff_id
    WHERE b.member_id = ? AND b.date >= ? AND b.status IN ('confirmed','awaiting_payment')
    ORDER BY b.date, b.start_time
  `).all(memberId, todayStr());
}

function canMemberCancel(booking) {
  if (!['confirmed', 'awaiting_payment'].includes(booking.status)) return false;
  const hours = Number(getSettings().cancel_hours) || 0;
  const start = new Date(`${booking.date}T${booking.start_time}:00`);
  return start - Date.now() >= hours * 3600 * 1000;
}

function setBookingStatus(id, status) {
  db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
  return getBooking(id);
}

class BookingError extends Error {}

module.exports = {
  getAvailableSlots, createBooking, getBooking, listMemberBookings, upcomingMemberBookings,
  canMemberCancel, setBookingStatus, dateStatus, todayStr, BookingError,
};
