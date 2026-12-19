// AI応対テスト（/api/ai-test）が、電話の着信と同じ経路（同じプロンプト・同じLLM・同じツール・
// 同じ応対方針）で返答することを確かめる。Anthropic API は手元の偽サーバーで代用する（外部送信・課金なし）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

type Step = { tool?: { name: string; input: Record<string, unknown> }; text?: string; status?: number };
const requests: any[] = [];
let script: Step[] = [];
let server: http.Server;

function sse(res: http.ServerResponse, step: Step): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  ev('message_start', { type: 'message_start', message: {
    id: 'msg_test', type: 'message', role: 'assistant', model: 'test', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
  let i = 0;
  if (step.text) {
    ev('content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: step.text } });
    ev('content_block_stop', { type: 'content_block_stop', index: i });
    i++;
  }
  if (step.tool) {
    ev('content_block_start', { type: 'content_block_start', index: i,
      content_block: { type: 'tool_use', id: `toolu_${requests.length}`, name: step.tool.name, input: {} } });
    ev('content_block_delta', { type: 'content_block_delta', index: i,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.tool.input) } });
    ev('content_block_stop', { type: 'content_block_stop', index: i });
  }
  ev('message_delta', { type: 'message_delta',
    delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  ev('message_stop', { type: 'message_stop' });
  res.end();
}

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : {};
      requests.push({ path: req.url, body: json });
      const step = script.shift() ?? { text: '承知いたしました。' };
      if (step.status) {
        res.writeHead(step.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      sse(res, step);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  // LLM 設定はモジュール読み込み時に決まるため、import より前に偽サーバーへ向ける。
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test-dummy-not-a-real-key-000000';
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
  delete process.env.OPENAI_API_KEY;
  delete process.env.DATABASE_URL;
});

after(() => { server?.close(); });

async function load() {
  const { loadJson, seedToContext } = await import('../src/tenants/seedTenant.js');
  const { tenantTestReply, NO_LLM_MARK, testHistoryToTranscript } = await import('../src/ai/testchat.js');
  const { buildReplyPrompt } = await import('../src/ai/prompts.js');
  const { schedulingTools } = await import('../src/ai/schedulingTools.js');
  const seed = loadJson<any>(resolve('db/tenants/carmel-demo.json'));
  return { tenantTestReply, NO_LLM_MARK, testHistoryToTranscript, buildReplyPrompt, schedulingTools, ctx: seedToContext(seed) };
}

const CARMEL_ID = '00000000-0000-0000-0000-00000000c001';
const OPENING = 'お電話ありがとうございます。カーメルです。こちらはAIがご用件をお伺いしております。本日はどのようなご用件でしょうか。（これはテスト画面です）';

test('AI応対テスト：電話と同じプロンプト・ツール・履歴で Claude を呼ぶ（冒頭あいさつは履歴に入れない）', async () => {
  const { tenantTestReply, buildReplyPrompt, schedulingTools, ctx } = await load();
  requests.length = 0;
  script = [{ text: 'お電話ありがとうございます。ご用件を伺えますか。' }];
  const r = await tenantTestReply(ctx, [{ role: 'ai', content: OPENING }], 'もしもし', CARMEL_ID);
  assert.equal(r.engine, 'llm');
  assert.equal(r.reply, 'お電話ありがとうございます。ご用件を伺えますか。');
  assert.equal(r.intent, ''); // 画面に「分類」札が出ない＝AI応答
  assert.equal(requests.length, 1);
  const body = requests[0].body;
  assert.equal(requests[0].path, '/v1/messages');
  const system = Array.isArray(body.system) ? body.system.map((b: any) => b.text).join('') : body.system;
  assert.equal(system, buildReplyPrompt(ctx, { callerNumber: null }));
  assert.deepEqual(body.tools.map((t: any) => t.name).sort(), schedulingTools.map((t) => t.name).sort());
  assert.deepEqual(body.messages, [{ role: 'user', content: 'もしもし' }]);
  assert.ok(!JSON.stringify(body).includes('これはテスト画面です'));
});

test('AI応対テスト：返答ガード（金額・在庫断定）と予約の希望受付（request_only）が効く', async () => {
  const { tenantTestReply, ctx } = await load();
  requests.length = 0;
  script = [
    { tool: { name: 'book_appointment', input: { date: '2027-01-06', time: '10:00', customer_name: '山田' } } },
    { text: '来週水曜の10時でご希望を承りました。下取りは30万円ほどです。担当者から折り返しご連絡いたします。' },
  ];
  const r = await tenantTestReply(ctx, [
    { role: 'ai', content: OPENING },
    { role: 'customer', content: '来週の水曜日の10時に来店したいです' },
    { role: 'ai', content: '来週水曜日の10時のご来店をご希望ですね。お名前を伺えますか。' },
  ], '山田です。予約確定でお願いします', CARMEL_ID);
  assert.equal(r.engine, 'llm');
  assert.ok(!/30万円/.test(r.reply), r.reply);
  assert.ok(r.reply.includes('担当者が確認のうえ、折り返しご案内いたします。'), r.reply);
  assert.ok(r.guarded && r.guarded.includes('amount'), JSON.stringify(r.guarded));
  // 2回目の呼び出しに渡ったツール結果は request_only（予約しない）
  const toolResult = requests[1].body.messages.at(-1).content[0];
  assert.equal(toolResult.type, 'tool_result');
  const out = JSON.parse(toolResult.content);
  assert.equal(out.booked, false);
  assert.equal(out.request_only, true);
  // 履歴は電話と同じ形（あいさつ除外、顧客→AI→顧客）
  assert.deepEqual(requests[0].body.messages.map((m: any) => m.role), ['user', 'assistant', 'user']);
});

test('AI応対テスト：予約できる店舗でも、テストでは予約・SMSを実行しない（dryRun）', async () => {
  const { makeSchedulingRunner } = await import('../src/ai/schedulingTools.js');
  const run = makeSchedulingRunner('00000000-0000-0000-0000-000000000001', null, { endCall: false }, true, { dryRun: true });
  const b = await run('book_appointment', { date: '2027-01-09', time: '11:00', type: '出張査定' }) as any;
  assert.equal(b.test_mode, true);
  assert.equal(b.booked, true);
  for (const [name, key] of [['reschedule_appointment', 'rescheduled'], ['cancel_appointment', 'cancelled'], ['send_link_sms', 'sent']] as const) {
    const o = await run(name, { kind: 'web_assessment', phone: '09000000000' }) as any;
    assert.equal(o.test_mode, true, name);
    assert.equal(o[key], true, name);
  }
});

test('信用情報の記録省略：お客様の発言に加え、AIが復唱した返答も履歴（次のターン・要約・記録）から省く', async () => {
  const { ctx } = await load();
  const { ConversationOrchestrator } = await import('../src/ai/orchestrator.js');
  const { CREDIT_REDACTED } = await import('../src/ai/policy.js');
  const o = new ConversationOrchestrator(ctx, undefined, { tenantId: CARMEL_ID, callId: null, callerNumber: null, testMode: true });
  script = [
    { text: '自己破産のご経験があるとのこと、承知しました。詳しいご事情は担当者が直接お伺いします。' },
    { text: '承知いたしました。お名前を伺えますか。' },
  ];
  requests.length = 0;
  const r1 = await o.handleUserUtteranceStream('実は自己破産していて', () => {});
  assert.ok(r1.reply.includes('担当者が直接お伺いします'));
  await o.handleUserUtteranceStream('試乗もしたいです', () => {});
  assert.ok(!JSON.stringify(requests[1].body.messages).includes('自己破産'), '次のターンのAIに渡さない');
  assert.ok(o.transcript.every((l) => !l.message.includes('自己破産')), JSON.stringify(o.transcript));
  assert.equal(o.transcript.filter((l) => l.message === CREDIT_REDACTED).length, 2);
  assert.equal(o.redactForRecord(r1.reply), CREDIT_REDACTED);
  // 省略しないテナント（BUYMO等＝ai_policy {}）は従来どおり
  const plain = new ConversationOrchestrator({ ...ctx, aiPolicy: {} }, undefined, undefined);
  script = [{ text: '自己破産のご経験があるとのこと、承知しました。' }];
  await plain.handleUserUtteranceStream('実は自己破産していて', () => {});
  assert.ok(plain.transcript.some((l) => l.message.includes('自己破産')));
  assert.equal(plain.redactForRecord('自己破産'), '自己破産');
});


test('AI応対テスト：LLM が失敗したら、画面で分かる目印つきの簡易応答（OpenAI前提の文言は出さない）', async () => {
  const { tenantTestReply, NO_LLM_MARK, ctx } = await load();
  requests.length = 0;
  script = [{ status: 401 }, { status: 401 }, { status: 401 }];
  const r = await tenantTestReply(ctx, [{ role: 'ai', content: OPENING }], 'もしもし', CARMEL_ID);
  assert.equal(r.engine, 'llm_failed');
  assert.ok(r.reply.startsWith(NO_LLM_MARK), r.reply);
  assert.equal(r.intent, 'fallback');
  assert.ok(!/OpenAI/.test(r.reply));
});
