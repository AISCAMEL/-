// LLM（Claude/OpenAI）が使えないときの挙動のテスト。
// 有料APIは一切呼ばない：APIキーを消してから読み込み、Slack送信は fetch スタブで捕捉する。
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.RESEND_API_KEY;
process.env.TWILIO_VALIDATE_SIGNATURE = 'false';
process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/TEST/TEST/dummy';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { TenantContext } from '../src/types.js';

const { buildApp } = await import('../src/server.js');
const { ConversationOrchestrator } = await import('../src/ai/orchestrator.js');
const status = await import('../src/ai/llmStatus.js');
const { summarizeCallDetailed } = await import('../src/ai/summarize.js');
const { putSession } = await import('../src/twilio/sessionStore.js');
const { farewellWaitMs } = await import('../src/ws/conversation.js');
const { buildBlocks } = await import('../src/notify/slack.js');

function ctx(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: 't1', companyName: 'テスト店', industry: null,
    greetingMessage: 'こんにちは', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: true, transferPhoneNumber: '+819000000000',
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: false, notifyOnCallback: false, notifyOnTransfer: false,
    fallbackMessage: null, aiInstructions: null, receptionTypes: [],
    salesCallReply: null, onlineBookingUrl: null, faqs: [],
    ...overrides,
  };
}

const sent: any[] = [];
const realFetch = globalThis.fetch;
let app: FastifyInstance;
before(async () => {
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).startsWith('https://hooks.slack.com/')) {
      sent.push(JSON.parse(init.body));
      return new Response('ok', { status: 200 });
    }
    throw new Error(`unexpected network call in test: ${String(url)}`);
  }) as typeof fetch;
  app = await buildApp({ logger: false });
  await app.ready();
});
after(async () => { globalThis.fetch = realFetch; await app.close(); });

const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

// ---------------------------------------------------------------- llmStatus

test('classifyLlmError: 401 invalid x-api-key は auth（秘密値はマスク）', () => {
  const err = {
    status: 401,
    error: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key sk-ant-api03-ABCDEFGHIJKLMNOP' } },
  };
  const f = status.classifyLlmError(err);
  assert.equal(f.kind, 'auth');
  assert.equal(f.status, 401);
  assert.equal(f.type, 'authentication_error');
  assert.doesNotMatch(f.message, /ABCDEFGHIJKLMNOP/);
  assert.equal(status.classifyLlmError({ status: 429 }).kind, 'rate_limit');
  assert.equal(status.classifyLlmError({ status: 529 }).kind, 'overloaded');
  assert.equal(status.classifyLlmError({ status: 400 }).kind, 'bad_request');
  assert.equal(status.classifyLlmError(new TypeError('fetch failed')).kind, 'network');
});

test('認証エラー後はプロバイダを一時停止し、health に auth_error を出す（成功で解除）', () => {
  status.setProviderConfigured('anthropic', true);
  status.resetLlmStatusForTest();
  const origErr = console.error; console.error = () => {};
  try { status.recordLlmFailure('anthropic', { status: 401 }, 'test'); }
  finally { console.error = origErr; }
  assert.equal(status.isAuthBroken('anthropic'), true);
  assert.equal(status.isAuthBroken('anthropic', Date.now() + status.AUTH_BACKOFF_MS + 1), false);
  const h = status.llmHealth() as any;
  assert.equal(h.anthropic.status, 'auth_error');
  assert.equal(h.anthropic.last_error.kind, 'auth');
  assert.equal(JSON.stringify(h).includes('sk-'), false);
  status.recordLlmSuccess('anthropic');
  assert.equal(status.isAuthBroken('anthropic'), false);
  assert.equal((status.llmHealth() as any).anthropic.status, 'ok');
  status.resetLlmStatusForTest();
  status.setProviderConfigured('anthropic', false);
});

test('GET /health は ok:true のまま llm_status を返す', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ok, true);
  assert.ok('llm_status' in res.json());
});

// ---------------------------------------------------------------- 縮退会話

test('AI応答不可：同じ案内を繰り返さず、2ターン目で折り返しを約束して終話', async () => {
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 't1', callId: null });
  const spoken: string[] = [];
  const r1 = await o.handleUserUtteranceStream('車の査定をお願いしたいです', (t) => spoken.push(t));
  assert.equal(r1.should_end_call, false);
  assert.equal(r1.should_transfer, false);
  assert.match(r1.reply, /申し訳ございません/);
  assert.match(r1.reply, /お名前とご用件/);
  assert.doesNotMatch(r1.reply, /ご用件をお伺いします/);

  const r2 = await o.handleUserUtteranceStream('山田です。来週査定をお願いしたいです', (t) => spoken.push(t));
  assert.equal(r2.should_end_call, true);
  assert.match(r2.reply, /折り返し/);
  assert.notEqual(r1.reply, r2.reply);
  assert.equal(o.degraded, true);
  assert.equal(spoken.join(''), r1.reply + r2.reply);
  assert.equal(o.transcript.length, 4);
});

test('AI応答不可：担当者希望でも切断(転送)せず折り返し案内にする', async () => {
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 't1', callId: null });
  const r = await o.handleUserUtteranceStream('担当者と話したい', () => {});
  assert.equal(r.should_transfer, false);
  assert.match(r.reply, /折り返し/);
});

test('AI応答不可：締めの文言はテナントのフォールバック文を優先', async () => {
  const o = new ConversationOrchestrator(ctx({ fallbackMessage: '担当より本日中にご連絡します。失礼いたします。' }));
  await o.handleUserUtteranceStream('こんにちは', () => {});
  const r2 = await o.handleUserUtteranceStream('田中です', () => {});
  assert.equal(r2.reply, '担当より本日中にご連絡します。失礼いたします。');
  assert.equal(r2.should_end_call, true);
});

test('AI応答不可（発信）：1ターンで改めて連絡する旨を伝えて終話', async () => {
  const o = new ConversationOrchestrator(ctx(), { purpose: 'sales', goal: '' });
  const r = await o.handleUserUtteranceStream('はい', () => {});
  assert.equal(r.should_end_call, true);
  assert.match(r.reply, /改めてご連絡/);
});

test('farewellWaitMs: 締めの長さに応じて 3.5〜12秒', () => {
  assert.equal(farewellWaitMs(''), 3500);
  assert.equal(farewellWaitMs('あ'.repeat(60)), 8400);
  assert.equal(farewellWaitMs('あ'.repeat(500)), 12000);
});

// ---------------------------------------------------------------- 要約フォールバック

test('要約：AI不可なら文字起こしから簡易要約（縮退通話は折り返し扱い）', async () => {
  const r = await summarizeCallDetailed([
    { speaker: 'ai', message: 'お電話ありがとうございます' },
    { speaker: 'customer', message: '査定をお願いしたい' },
    { speaker: 'customer', message: '山田です' },
  ], { degraded: true });
  assert.equal(r.aiGenerated, false);
  assert.match(r.summary.summary, /AI要約なし/);
  assert.match(r.summary.summary, /査定をお願いしたい \/ 山田です/);
  assert.equal(r.summary.callback_requested, true);
  assert.equal(r.summary.category, 'callback');

  const empty = await summarizeCallDetailed([]);
  assert.match(empty.summary.summary, /通話内容なし/);
});

test('Slack通知ブロック：AI要約なし・AI応答不可・通話情報を明記', () => {
  const blocks = buildBlocks({
    fromNumber: '+819011112222',
    summary: { summary: 'x', category: 'callback', customer_name: null, company_name: null, requested_datetime: null,
      request_detail: null, next_action: null, urgency: 'normal', sentiment: 'neutral', callback_requested: true, should_follow_up: true },
    statusLabel: '折り返し希望（AI応答不可）',
    call: { toNumber: '+815017215674', startedAt: new Date('2026-12-19T01:44:00Z'), durationSec: 75, callSid: 'CAxyz', aiSummary: false, aiDegraded: true },
  });
  const text = JSON.stringify(blocks);
  assert.match(text, /AI要約を生成できなかった/);
  assert.match(text, /AIが応答できず/);
  assert.match(text, /2026\/12\/19 10:44:00/);
  assert.match(text, /1分15秒/);
  assert.match(text, /CAxyz/);
});

// ---------------------------------------------------------------- 通話終了通知（結合）

test('connect-ended：AI要約が無くても（ON/OFF設定に関わらず）Slackへ通話終了通知、再送は重複しない', async () => {
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 't1', callId: null });
  await o.handleUserUtteranceStream('査定をお願いしたい', () => {});
  await o.handleUserUtteranceStream('山田です', () => {});
  const callSid = 'CAtestcallended0001';
  putSession({
    callSid, sessionId: null, tenantId: '00000000-0000-0000-0000-000000000001', callId: null,
    from: '+819011112222', to: '+815017215674', startedAt: Date.now() - 60_000, orchestrator: o,
  });
  sent.length = 0;
  const origLog = console.log; console.log = () => {}; // メールのドライラン出力を抑止
  try {
    const form = `CallSid=${callSid}&From=%2B819011112222&To=%2B815017215674`;
    const headers = { 'content-type': 'application/x-www-form-urlencoded' };
    const res = await app.inject({ method: 'POST', url: '/api/twilio/connect-ended', headers, payload: form });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<Hangup\/>/);
    await waitFor(() => sent.length >= 1);
    const text = JSON.stringify(sent[0]);
    assert.match(text, /新しい電話受付がありました/);
    assert.match(text, /\+819011112222/);
    assert.match(text, /AI要約を生成できなかった/);
    assert.match(text, /査定をお願いしたい/);
    assert.match(text, /折り返し希望（AI応答不可）/);

    await app.inject({ method: 'POST', url: '/api/twilio/connect-ended', headers, payload: form });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, 1);
  } finally { console.log = origLog; }
});

test('connect-ended：会話セッションが無くても最低限の通知を送る', async () => {
  sent.length = 0;
  const res = await app.inject({
    method: 'POST', url: '/api/twilio/connect-ended',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'CallSid=CAtestnosession0001&From=%2B819033334444&To=%2B815017215674',
  });
  assert.equal(res.statusCode, 200);
  await waitFor(() => sent.length >= 1);
  const text = JSON.stringify(sent[0]);
  assert.match(text, /\+819033334444/);
  assert.match(text, /会話の記録がありません/);
  assert.match(text, /CAtestnosession0001/);
});
