// 客服對話：後台與其他 Worker（dstudio 後台）共用
import { all, run, getSettings, setSettings } from '../db.js';
import * as members from './members.js';
import { saveMessage } from './ai.js';
import { pushStrict } from '../line/api.js';
import * as msg from '../line/messages.js';

/** 對話列表（每位會員最後一則訊息） */
export const listChats = (db) => all(db, `
  SELECT m.id member_id, COALESCE(m.name, m.display_name) member_name, m.picture_url, m.ai_paused,
    c.content last_message, c.role last_role, c.created_at last_at
  FROM members m JOIN chat_messages c ON c.id = (SELECT MAX(id) FROM chat_messages WHERE member_id = m.id)
  ORDER BY c.id DESC LIMIT 200`);

/** 單一會員的對話（最近 200 則，舊→新） */
export async function getChat(db, memberId) {
  return {
    member: await members.getMember(db, memberId),
    messages: (await all(db, 'SELECT * FROM chat_messages WHERE member_id = ? ORDER BY id DESC LIMIT 200', memberId)).reverse(),
  };
}

/** 店員回覆：存入對話並以 LINE 推播；推播失敗時拋出錯誤 */
export async function staffReply(cx, memberId, text) {
  const m = await members.getMember(cx.db, memberId);
  text = String(text || '').trim().slice(0, 5000);
  if (!m || !text) throw new Error('請輸入訊息');
  await saveMessage(cx.db, m.id, 'staff', text);
  if (!m.line_user_id.startsWith('dev-')) await pushStrict(cx.config, m.line_user_id, msg.text(cx.config, text));
  return { ok: true };
}

/** 真人接手（暫停這位客人的 AI 自動回覆） */
export async function setAiPaused(db, memberId, paused) {
  await run(db, 'UPDATE members SET ai_paused = ? WHERE id = ?', paused ? 1 : 0, memberId);
  return members.getMember(db, memberId);
}

/** 全店 AI 自動回覆開關 */
export const getAiEnabled = async (db) => (await getSettings(db)).ai_enabled === 'true';
export async function setAiEnabled(db, enabled) {
  await setSettings(db, { ai_enabled: enabled ? 'true' : 'false' });
  return getAiEnabled(db);
}
