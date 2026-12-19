// 本番障害の再現：ANTHROPIC_API_KEY は設定済みだが無効（401 invalid x-api-key）。
// 実際の Anthropic API には接続しない：fetch をスタブし、api.anthropic.com には 401 を返す。
delete process.env.OPENAI_API_KEY;
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-dummy-not-a-real-key-0000000000';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { TenantContext } from '../src/types.js';

let anthropicCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const url = typeof input === 'string' ? input : input?.url ?? String(input);
  if (url.includes('api.anthropic.com')) {
    anthropicCalls++;
    return new Response(
      JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    );
  }
  throw new Error(`unexpected network call in test: ${url}`);
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const { ConversationOrchestrator } = await import('../src/ai/orchestrator.js');
const llm = await import('../src/ai/llm.js');
const status = await import('../src/ai/llmStatus.js');
const { summarizeCallDetailed } = await import('../src/ai/summarize.js');

function ctx(): TenantContext {
  return {
    tenantId: 't1', companyName: 'テスト店', industry: null,
    greetingMessage: 'こんにちは', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: false, transferPhoneNumber: null,
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null, aiInstructions: null, receptionTypes: [],
    salesCallReply: null, onlineBookingUrl: null, faqs: [],
  };
}

const quiet = async <T>(fn: () => Promise<T>): Promise<{ out: T; logs: string[] }> => {
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try { return { out: await fn(), logs }; } finally { console.error = orig; }
};

test('401: 1ターン目は1回だけ呼んで縮退応答、2ターン目以降はAPIを呼ばず終話', async () => {
  assert.equal(llm.llmProvider, 'anthropic');
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 't1', callId: null });

  const { out: r1, logs } = await quiet(() => o.handleUserUtteranceStream('査定をお願いしたい', () => {}));
  assert.equal(anthropicCalls, 1, '認証エラーは再試行しない');
  assert.match(r1.reply, /お名前とご用件/);
  assert.equal(r1.should_end_call, false);
  // ログは原因と対処が分かる形で、キーそのものは出さない
  const log = logs.join('\n');
  assert.match(log, /kind=auth/);
  assert.match(log, /ANTHROPIC_API_KEY が無効/);
  assert.doesNotMatch(log, /dummy-not-a-real-key/);

  const { out: r2 } = await quiet(() => o.handleUserUtteranceStream('山田です', () => {}));
  assert.equal(anthropicCalls, 1, '認証エラー検知後は一定時間呼ばない');
  assert.equal(r2.should_end_call, true);
  assert.match(r2.reply, /折り返し/);

  const h = status.llmHealth() as any;
  assert.equal(h.anthropic.status, 'auth_error');
});

test('401: 要約も例外にならず簡易要約を返す', async () => {
  const r = await summarizeCallDetailed([{ speaker: 'customer', message: '査定をお願いしたい' }], { degraded: true });
  assert.equal(r.aiGenerated, false);
  assert.match(r.summary.summary, /査定をお願いしたい/);
  assert.equal(r.summary.callback_requested, true);
});

test('起動時のキー検証：401 なら auth_error を記録（モデル一覧のみ・課金なし）', async () => {
  status.resetLlmStatusForTest();
  const before = anthropicCalls;
  const msgs: string[] = [];
  await quiet(() => llm.verifyLlmCredentials((m) => msgs.push(m)));
  assert.equal(anthropicCalls, before + 1);
  assert.match(msgs.join('\n'), /検証NG（kind=auth status=401）/);
  assert.equal((status.llmHealth() as any).anthropic.status, 'auth_error');
});
