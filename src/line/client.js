const line = require('@line/bot-sdk');
const config = require('../config');

const client = config.lineEnabled
  ? new line.messagingApi.MessagingApiClient({ channelAccessToken: config.line.channelAccessToken })
  : null;
const blobClient = config.lineEnabled
  ? new line.messagingApi.MessagingApiBlobClient({ channelAccessToken: config.line.channelAccessToken })
  : null;

async function push(to, messages) {
  if (!client || !to) return;
  try {
    await client.pushMessage({ to, messages: Array.isArray(messages) ? messages : [messages] });
  } catch (err) {
    console.error('[LINE push failed]', err.message);
  }
}

async function reply(replyToken, messages) {
  if (!client) return;
  await client.replyMessage({ replyToken, messages: Array.isArray(messages) ? messages : [messages] });
}

module.exports = { client, blobClient, push, reply };
