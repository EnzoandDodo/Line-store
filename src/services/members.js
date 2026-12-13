import { first, run, stmt, getSettings, NOW } from '../db.js';

export async function upsertMember(db, { lineUserId, displayName, pictureUrl }) {
  await run(db, `
    INSERT INTO members (line_user_id, display_name, picture_url, last_login_at)
    VALUES (?, ?, ?, ${NOW})
    ON CONFLICT(line_user_id) DO UPDATE SET
      display_name = COALESCE(excluded.display_name, members.display_name),
      picture_url = COALESCE(excluded.picture_url, members.picture_url),
      is_blocked = 0,
      last_login_at = excluded.last_login_at
  `, lineUserId, displayName ?? null, pictureUrl ?? null);
  return getMemberByLineId(db, lineUserId);
}

export const getMemberByLineId = (db, lineUserId) => first(db, 'SELECT * FROM members WHERE line_user_id = ?', lineUserId);
export const getMember = (db, id) => first(db, 'SELECT * FROM members WHERE id = ?', id);

export async function updateProfile(db, id, { name, phone, email, birthday }) {
  await run(db, 'UPDATE members SET name = ?, phone = ?, email = ?, birthday = ? WHERE id = ?',
    name || null, phone || null, email || null, birthday || null, id);
  return getMember(db, id);
}

/** 點數異動的 SQL（可放進 db.batch 與其他操作一起原子執行）；同時依點數更新等級 */
export function pointStatements(db, memberId, delta, reason) {
  return [
    stmt(db, 'INSERT INTO point_logs (member_id, delta, reason) VALUES (?, ?, ?)', memberId, delta, reason),
    stmt(db, `UPDATE members SET points = MAX(0, points + ?) WHERE id = ?`, delta, memberId),
    stmt(db, `UPDATE members SET tier = CASE WHEN points >= 300 THEN 'VIP 金卡' WHEN points >= 100 THEN '銀卡會員' ELSE '一般會員' END WHERE id = ?`, memberId),
  ];
}

export async function addPoints(db, memberId, delta, reason) {
  await db.batch(pointStatements(db, memberId, delta, reason));
}

export async function pointsForAmount(db, amount, settings) {
  const s = settings || (await getSettings(db));
  return Math.floor(amount / (Number(s.points_per_amount) || 100));
}
