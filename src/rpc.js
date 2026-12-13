// 給同一個 Cloudflare 帳號裡的其他 Worker（例如 dstudio 預約網站）用的內部介面
// 只能透過 service binding 呼叫，外部網路連不到；LINE 金鑰留在這個 Worker，不需複製給別人
import { WorkerEntrypoint } from 'cloudflare:workers';
import { makeConfig } from './config.js';
import * as line from './line/api.js';
import * as chat from './services/chat.js';
import * as ai from './services/ai.js';
import { all, run, getSettings, setSettings } from './db.js';

// dstudio 後台可以讀寫的店家設定
const STORE_KEYS = ['store_name', 'store_address', 'store_phone', 'store_policy', 'welcome_message', 'ai_enabled', 'ai_provider', 'ai_extra_prompt'];
const pick = (obj) => Object.fromEntries(STORE_KEYS.filter((k) => k in obj).map((k) => [k, String(obj[k] ?? '').slice(0, 8000)]));

export class LineNotify extends WorkerEntrypoint {
  /** 以官方帳號推播一則文字訊息給 LINE 使用者（對方需已加好友） */
  async push(to, text) {
    if (typeof to !== 'string' || !/^U[0-9a-f]{32}$/.test(to)) throw new Error('invalid LINE userId');
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty text');
    const config = makeConfig(this.env, '');
    if (!config.lineEnabled) return { ok: false, reason: 'LINE 尚未設定' };
    await line.pushStrict(config, to, { type: 'text', text: text.slice(0, 5000) });
    return { ok: true };
  }

  // ---- LINE 客服（dstudio 後台用；dstudio 端已檢查後台密碼）----

  async listChats() {
    return { chats: await chat.listChats(this.env.DB), aiEnabled: await chat.getAiEnabled(this.env.DB) };
  }

  async getChat(memberId) {
    return chat.getChat(this.env.DB, toId(memberId));
  }

  async reply(memberId, text) {
    return chat.staffReply({ db: this.env.DB, config: makeConfig(this.env, '') }, toId(memberId), text);
  }

  async setAiPaused(memberId, paused) {
    return chat.setAiPaused(this.env.DB, toId(memberId), Boolean(paused));
  }

  async setAiEnabled(enabled) {
    return chat.setAiEnabled(this.env.DB, Boolean(enabled));
  }

  // ---- 店家設定 / AI 知識庫（dstudio 後台「設定」分頁）----
  async getStoreSettings() {
    return {
      settings: pick(await getSettings(this.env.DB)),
      providers: ai.configuredProviders(this.#cx()).map((p) => ({ name: p.name, label: p.label, model: p.model })),
    };
  }

  async setStoreSettings(values) {
    await setSettings(this.env.DB, pick(values || {}));
    return pick(await getSettings(this.env.DB));
  }

  async listFaqs() {
    return all(this.env.DB, 'SELECT id, question, answer, sort FROM faqs ORDER BY sort, id');
  }

  async saveFaq({ id, question, answer, sort } = {}) {
    question = String(question || '').trim().slice(0, 300);
    answer = String(answer || '').trim().slice(0, 3000);
    if (!question || !answer) throw new Error('請填寫問題與回答');
    const n = Number(sort) || 0;
    if (id) await run(this.env.DB, 'UPDATE faqs SET question = ?, answer = ?, sort = ? WHERE id = ?', question, answer, n, toId(id));
    else await run(this.env.DB, 'INSERT INTO faqs (question, answer, sort) VALUES (?, ?, ?)', question, answer, n);
    return this.listFaqs();
  }

  async deleteFaq(id) {
    await run(this.env.DB, 'DELETE FROM faqs WHERE id = ?', toId(id));
    return this.listFaqs();
  }

  /** 以客人身分測試 AI（不傳到 LINE、不記錄） */
  async testAi(question, provider) {
    question = String(question || '').trim().slice(0, 1000);
    if (!question) throw new Error('請輸入問題');
    const cx = this.#cx();
    if (provider && !ai.PROVIDERS[provider]) throw new Error('未知的 AI 供應商');
    const settings = await getSettings(this.env.DB);
    const started = Date.now();
    const r = await ai.generate(cx, { id: 0, name: '測試客人', tier: '一般會員', points: 0 }, [{ role: 'user', content: question }],
      provider ? { only: provider } : { preferred: settings.ai_provider });
    if (!r) throw new Error('AI 客服尚未啟用');
    return { answer: r.text, provider: r.provider.label, model: r.provider.model, skipped: r.errors, ms: Date.now() - started };
  }

  /** 加過好友的 LINE 客人（選「接收通知的帳號」用） */
  async listMembers() {
    return all(this.env.DB, `SELECT id, COALESCE(name, display_name) name, display_name, line_user_id, picture_url FROM members
      WHERE line_user_id NOT LIKE 'dev-%' AND is_blocked = 0 ORDER BY id DESC LIMIT 300`);
  }

  #cx() {
    return { env: this.env, db: this.env.DB, config: makeConfig(this.env, ''), waitUntil: (p) => this.ctx.waitUntil(p) };
  }
}

function toId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error('invalid member id');
  return n;
}
