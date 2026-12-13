import { all, first, run, getSettings, twNow, twDateStr, weekday, twToEpoch } from '../db.js';

const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export const todayStr = () => twDateStr();

export class BookingError extends Error {}

function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

/** 某天店家是否營業、是否在可預約範圍內 */
export function dateStatus(date, settings) {
  if (!isValidDate(date)) return { open: false, reason: '日期格式錯誤' };
  const daysAhead = Number(settings.booking_days_ahead) || 30;
  const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${todayStr()}T00:00:00Z`)) / 86400000);
  if (diff < 0) return { open: false, reason: '不可預約過去的日期' };
  if (diff > daysAhead) return { open: false, reason: `僅開放 ${daysAhead} 天內的預約` };
  const closed = String(settings.closed_weekdays || '').split(',').filter((x) => x.trim() !== '').map(Number);
  if (closed.includes(weekday(date))) return { open: false, reason: '公休日' };
  return { open: true };
}

const ACTIVE = "('confirmed','awaiting_payment')";

/** 回傳某服務、某日的可預約時段；staffId 為空 → 任一設計師有空即可 */
export async function getAvailableSlots(db, { serviceId, date, staffId }) {
  const settings = await getSettings(db);
  const service = await first(db, 'SELECT * FROM services WHERE id = ? AND is_active = 1', serviceId);
  if (!service) return { slots: [], reason: '找不到服務項目' };
  const status = dateStatus(date, settings);
  if (!status.open) return { slots: [], reason: status.reason };

  let staffList = await all(db, 'SELECT * FROM staff WHERE is_active = 1 ORDER BY sort, id');
  if (staffId) staffList = staffList.filter((s) => s.id === Number(staffId));
  if (!staffList.length) return { slots: [], reason: '沒有可預約的設計師' };

  const busy = await all(db, `SELECT staff_id, start_time, end_time FROM bookings WHERE date = ? AND status IN ${ACTIVE}`, date);

  const open = toMin(settings.open_time);
  const close = toMin(settings.close_time);
  const step = Number(settings.slot_minutes) || 30;
  let minStart = open;
  if (date === todayStr()) {
    const n = twNow();
    minStart = Math.max(open, Math.ceil((n.getUTCHours() * 60 + n.getUTCMinutes() + 60) / step) * step); // 至少 1 小時後
  }

  const slots = [];
  for (let t = open; t + service.duration_min <= close; t += step) {
    if (t < minStart) continue;
    const start = toHHMM(t);
    const end = toHHMM(t + service.duration_min);
    const free = staffList.filter((s) => !busy.some((b) => b.staff_id === s.id && b.start_time < end && b.end_time > start));
    if (free.length) slots.push({ start, end, staffIds: free.map((s) => s.id) });
  }
  return { slots, service };
}

/**
 * 建立預約。INSERT 本身帶「沒有衝突才寫入」的條件，兩人同時搶同一時段也只會有一人成功。
 */
export async function createBooking(db, { memberId, serviceId, staffId, date, startTime, note }) {
  const { slots, service, reason } = await getAvailableSlots(db, { serviceId, date, staffId });
  if (!service) throw new BookingError(reason || '服務不存在');
  const slot = slots.find((s) => s.start === startTime);
  if (!slot) throw new BookingError(reason || '此時段已被預約，請選擇其他時段');
  const status = service.deposit > 0 ? 'awaiting_payment' : 'confirmed';

  for (const sid of staffId ? [Number(staffId)] : slot.staffIds) {
    const res = await run(db, `
      INSERT INTO bookings (member_id, service_id, staff_id, date, start_time, end_time, status, note)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM bookings WHERE staff_id = ? AND date = ? AND status IN ${ACTIVE} AND start_time < ? AND end_time > ?
      )`,
    memberId, service.id, sid, date, slot.start, slot.end, status, note || null,
    sid, date, slot.end, slot.start);
    if (res.meta.changes === 1) return getBooking(db, res.meta.last_row_id);
  }
  throw new BookingError('此時段剛被預約走了，請選擇其他時段');
}

export const getBooking = (db, id) => first(db, `
  SELECT b.*, s.name AS service_name, s.price AS service_price, s.deposit AS service_deposit,
         st.name AS staff_name, m.display_name AS member_display_name, m.name AS member_name,
         m.phone AS member_phone, m.line_user_id
  FROM bookings b
  JOIN services s ON s.id = b.service_id
  LEFT JOIN staff st ON st.id = b.staff_id
  JOIN members m ON m.id = b.member_id
  WHERE b.id = ?`, id);

export const listMemberBookings = (db, memberId) => all(db, `
  SELECT b.*, s.name AS service_name, st.name AS staff_name
  FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN staff st ON st.id = b.staff_id
  WHERE b.member_id = ? ORDER BY b.date DESC, b.start_time DESC LIMIT 50`, memberId);

export const upcomingMemberBookings = (db, memberId) => all(db, `
  SELECT b.*, s.name AS service_name, st.name AS staff_name
  FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN staff st ON st.id = b.staff_id
  WHERE b.member_id = ? AND b.date >= ? AND b.status IN ${ACTIVE}
  ORDER BY b.date, b.start_time`, memberId, todayStr());

export function canMemberCancel(booking, settings) {
  if (!['confirmed', 'awaiting_payment'].includes(booking.status)) return false;
  const hours = Number(settings.cancel_hours) || 0;
  return twToEpoch(booking.date, booking.start_time) - Date.now() >= hours * 3600 * 1000;
}

export async function setBookingStatus(db, id, status) {
  await run(db, 'UPDATE bookings SET status = ? WHERE id = ?', status, id);
  return getBooking(db, id);
}
