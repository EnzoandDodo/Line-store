// 給同一個 Cloudflare 帳號裡的其他 Worker（例如 dstudio 預約網站）用的內部介面
// 只能透過 service binding 呼叫，外部網路連不到；LINE 金鑰留在這個 Worker，不需複製給別人
import { WorkerEntrypoint } from 'cloudflare:workers';
import { makeConfig } from './config.js';
import * as line from './line/api.js';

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
}
