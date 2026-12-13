// D.STUDIO 預約網站的資料（dstudio-db，透過 DSTUDIO_DB 綁定唯讀查詢）
// 查詢失敗（例如本機測試沒有這個資料庫）時回傳 null / []，呼叫端改用本系統的資料
import { twNow } from '../db.js';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
export const mdw = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（週${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;

/** 上架中的服務與加購 */
export async function catalog(sdb) {
  if (!sdb) return null;
  try {
    const { results } = await sdb.prepare('SELECT kind, cat, title, descr, minutes, price, price_from FROM services WHERE active = 1 ORDER BY sort, id').all();
    return results;
  } catch (err) {
    console.error('[studio catalog]', err.message);
    return null;
  }
}

/** 最近還沒被預約的開放時段 */
export async function openSlots(sdb, limit = 12) {
  if (!sdb) return [];
  const now = twNow().toISOString();
  const [today, time] = [now.slice(0, 10), now.slice(11, 16)];
  try {
    const { results } = await sdb.prepare(`SELECT s.date, s.time FROM slots s
      WHERE (s.date > ?1 OR (s.date = ?1 AND s.time > ?2))
        AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.date = s.date AND b.time = s.time AND b.status <> 'cancelled')
      ORDER BY s.date, s.time LIMIT ?3`).bind(today, time, limit).all();
    return results;
  } catch (err) {
    console.error('[studio slots]', err.message);
    return [];
  }
}

/** 服務清單（AI 與「服務價目」回覆用） */
export function catalogText(rows, { withDesc = true } = {}) {
  const price = (r) => (r.price ? `NT$${r.price.toLocaleString('en-US')}${r.price_from ? ' 起' : ''}` : (r.price_from ? '依現場狀況報價' : '免費'));
  const mains = rows.filter((r) => r.kind === 'main');
  const cats = [...new Set(mains.map((r) => r.cat))];
  const desc = (r) => (withDesc && r.descr ? `（${r.descr.replace(/\s+/g, ' ').slice(0, 160)}）` : '');
  return [
    ...cats.map((c) => `【${c}】\n${mains.filter((r) => r.cat === c).map((r) => `- ${r.title}：${price(r)}${r.minutes ? `，約 ${r.minutes} 分鐘` : ''}${desc(r)}`).join('\n')}`),
    `【加購】\n${rows.filter((r) => r.kind === 'addon').map((r) => `- ${r.title}：${price(r)}${desc(r)}`).join('\n')}`,
  ].join('\n\n');
}
