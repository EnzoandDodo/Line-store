// 給同一個 Cloudflare 帳號裡的其他 Worker（例如 dstudio 預約網站）用的內部介面
// 只能透過 service binding 呼叫，外部網路連不到；LINE 金鑰留在這個 Worker，不需複製給別人
import { WorkerEntrypoint } from 'cloudflare:workers';
import { makeConfig } from './config.js';
import * as line from './line/api.js';
import * as chat from './services/chat.js';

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
}

function toId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error('invalid member id');
  return n;
}
