// 着信の瞬間Slack通知のテスト。実際のSlackには送らない（fetch をスタブ化）。
// 設定(config)は import 時に読まれるため、env を先に設定してから動的 import する。
process.env.TWILIO_VALIDATE_SIGNATURE = 'false';
process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/TEST/TEST/dummy';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';

const { buildApp } = await import('../src/server.js');
const slack = await import('../src/notify/slack.js');

const sent: { url: string; body: any }[] = [];
const realFetch = globalThis.fetch;
let app: FastifyInstance;

before(async () => {
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).startsWith('https://hooks.slack.com/')) {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response('ok', { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  app = await buildApp({ logger: false });
  await app.ready();
});
after(async () => { globalThis.fetch = realFetch; await app.close(); });

const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

test('resolveSlackWebhookUrl: テナント設定を優先し、未設定なら環境変数', () => {
  assert.equal(slack.resolveSlackWebhookUrl('https://hooks.slack.com/services/T/A/tenant'), 'https://hooks.slack.com/services/T/A/tenant');
  assert.equal(slack.resolveSlackWebhookUrl(null), process.env.SLACK_WEBHOOK_URL);
  assert.equal(slack.resolveSlackWebhookUrl('  '), process.env.SLACK_WEBHOOK_URL);
  const saved = process.env.SLACK_WEBHOOK_URL;
  delete process.env.SLACK_WEBHOOK_URL;
  try { assert.equal(slack.resolveSlackWebhookUrl(null), ''); }
  finally { process.env.SLACK_WEBHOOK_URL = saved; }
});

test('formatJst: UTC→JST', () => {
  assert.equal(slack.formatJst(new Date('2026-12-18T15:04:05Z')), '2026/12/19 00:04:05');
});

test('claimIncomingNotification: 同一CallSidはTTL内で1回だけ', () => {
  const t = 1_000_000;
  assert.equal(slack.claimIncomingNotification('CA_dedup_unit', t), true);
  assert.equal(slack.claimIncomingNotification('CA_dedup_unit', t + 1000), false);
  assert.equal(slack.claimIncomingNotification('CA_other_unit', t + 1000), true);
  assert.equal(slack.claimIncomingNotification('CA_dedup_unit', t + 11 * 60 * 1000), true);
  assert.equal(slack.claimIncomingNotification('', t), true);
});

test('POST /api/twilio/incoming-call → TwiMLを返し、Slackへ着信通知（再送は重複させない）', async () => {
  const form = 'CallSid=CAtestincoming0001&From=%2B819012345678&To=%2B815017215674';
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const res1 = await app.inject({ method: 'POST', url: '/api/twilio/incoming-call', headers, payload: form });
  assert.equal(res1.statusCode, 200);
  assert.match(res1.body, /<ConversationRelay /);
  await waitFor(() => sent.length >= 1);
  assert.equal(sent.length, 1);
  const text = JSON.stringify(sent[0].body);
  assert.match(text, /着信がありました/);
  assert.match(text, /\+819012345678/);
  assert.match(text, /\+815017215674/);
  assert.match(text, /CAtestincoming0001/);
  assert.match(text, /着信時刻\(JST\)/);

  // Twilio の再送（同一CallSid）
  const res2 = await app.inject({ method: 'POST', url: '/api/twilio/incoming-call', headers, payload: form });
  assert.equal(res2.statusCode, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.length, 1);
});

test('Slack送信が失敗してもTwiML応答は正常', async () => {
  const before = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network down'); }) as typeof fetch;
  try {
    const res = await app.inject({
      method: 'POST', url: '/api/twilio/incoming-call',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'CallSid=CAtestincoming0002&From=%2B819000000000&To=%2B815017215674',
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<Response>/);
    await new Promise((r) => setTimeout(r, 50));
  } finally { globalThis.fetch = before; }
});
