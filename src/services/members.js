const { db, getSettings } = require('../db');

function upsertMember({ lineUserId, displayName, pictureUrl }) {
  db.prepare(`
    INSERT INTO members (line_user_id, display_name, picture_url, last_login_at)
    VALUES (?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(line_user_id) DO UPDATE SET
      display_name = COALESCE(excluded.display_name, members.display_name),
      picture_url = COALESCE(excluded.picture_url, members.picture_url),
      is_blocked = 0,
      last_login_at = excluded.last_login_at
  `).run(lineUserId, displayName ?? null, pictureUrl ?? null);
  return getMemberByLineId(lineUserId);
}

function getMemberByLineId(lineUserId) {
  return db.prepare('SELECT * FROM members WHERE line_user_id = ?').get(lineUserId);
}

function getMember(id) {
  return db.prepare('SELECT * FROM members WHERE id = ?').get(id);
}

function updateProfile(id, { name, phone, email, birthday }) {
  db.prepare('UPDATE members SET name = ?, phone = ?, email = ?, birthday = ? WHERE id = ?')
    .run(name || null, phone || null, email || null, birthday || null, id);
  return getMember(id);
}

function tierFor(points) {
  if (points >= 300) return 'VIP 金卡';
  if (points >= 100) return '銀卡會員';
  return '一般會員';
}

function addPoints(memberId, delta, reason) {
  db.transaction(() => {
    db.prepare('INSERT INTO point_logs (member_id, delta, reason) VALUES (?, ?, ?)').run(memberId, delta, reason);
    db.prepare('UPDATE members SET points = MAX(0, points + ?) WHERE id = ?').run(delta, memberId);
    const m = getMember(memberId);
    db.prepare('UPDATE members SET tier = ? WHERE id = ?').run(tierFor(m.points), memberId);
  })();
}

function pointsForAmount(amount) {
  const per = Number(getSettings().points_per_amount) || 100;
  return Math.floor(amount / per);
}

module.exports = { upsertMember, getMemberByLineId, getMember, updateProfile, addPoints, pointsForAmount, tierFor };
