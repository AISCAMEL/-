// カーメル宛て着信の模擬テスト（電話番号なし・費用なし・本番に影響なし）。
// Twilio が実際に送ってくる順番（着信 webhook → 会話 WebSocket → 通話終了 webhook）を、
// 手元のサーバーに対してそのまま再現する。AI（Anthropic API）は手元の偽サーバーで代用する。
//   前提：schema.sql → seed.sql を流した空のテスト用DB（TEST_DATABASE_URL があるときだけ動く。CIでは skip）
//   TEST_DATABASE_URL=postgres://postgres@localhost:55432/aio node --import tsx --test --test-concurrency=1 test/*.test.ts
//   （DBを使うテストファイルどうしが同じDBを同時に使わないよう、1つずつ実行する）
// 外部への送信はしない：Slack・メール・SMS など 127.0.0.1 以外への fetch はすべて止めて記録する。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';

const DB = process.env.TEST_DATABASE_URL ?? '';
const skip = !DB;

const BUYMO = '00000000-0000-0000-0000-000000000001';
const CARMEL = '00000000-0000-0000-0000-00000000c001';
const BUYMO_NUMBER = '+815099998888';
const CARMEL_TEST_NUMBER = '+815000000777'; // テスト用の架空番号（テスト内で追加・削除）
const CALLER = '+819012345678'; // 架空の発信者
const CREDIT_REDACTED = '（信用情報に関わる発言のため、記録を省略しました）';

// ---- 偽の Anthropic API（会話＝ストリーミング、要約＝通常応答） ----
type Step = { tool?: { name: string; input: Record<string, unknown> }; text?: string };
let script: Step[] = [];
const llmRequests: { stream: boolean; body: any }[] = [];
let llmServer: http.Server;
const SUMMARY_JSON = {
  summary: 'カーローンの相談と来店希望。担当者から折り返し。', category: 'inquiry',
  customer_name: '山田', company_name: null, requested_datetime: '来週水曜10時',
  request_detail: 'カーローンの相談・来店希望', next_action: '担当者から折り返し',
  urgency: 'normal', sentiment: 'neutral', callback_requested: true,
};

function sse(res: http.ServerResponse, step: Step, n: number): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  ev('message_start', { type: 'message_start', message: {
    id: `msg_${n}`, type: 'message', role: 'assistant', model: 'test', content: [],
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
      content_block: { type: 'tool_use', id: `toolu_${n}`, name: step.tool.name, input: {} } });
    ev('content_block_delta', { type: 'content_block_delta', index: i,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(step.tool.input) } });
    ev('content_block_stop', { type: 'content_block_stop', index: i });
  }
  ev('message_delta', { type: 'message_delta',
    delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  ev('message_stop', { type: 'message_stop' });
  res.end();
}

// ---- 外部送信の遮断 ----
const blocked: string[] = [];
const realFetch = globalThis.fetch;

let app: FastifyInstance;
let base = '';
let q: (sql: string, p?: unknown[]) => Promise<any[]>;

before(async () => {
  if (skip) return;
  llmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : {};
      const stream = Boolean(json.stream);
      llmRequests.push({ stream, body: json });
      if (stream) return sse(res, script.shift() ?? { text: '承知いたしました。' }, llmRequests.length);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: `msg_${llmRequests.length}`, type: 'message', role: 'assistant', model: 'test',
        content: [{ type: 'text', text: JSON.stringify(SUMMARY_JSON) }],
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
      }));
    });
  });
  await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()));
  const llmPort = (llmServer.address() as AddressInfo).port;

  Object.assign(process.env, {
    DATABASE_URL: DB, AUTH_DEV_MODE: 'false',
    TWILIO_VALIDATE_SIGNATURE: 'false', TWILIO_ENABLE_HINTS: 'true',
    // 全体共通の Slack 宛先（ダミー）。カーメルはここにも送らないこと、BUYMOは従来どおり送ることを確かめる。
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/TEST/GLOBAL/dummy',
    ANTHROPIC_API_KEY: 'sk-ant-test-dummy-not-a-real-key-000000',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${llmPort}`,
    OPENAI_API_KEY: '', OPENROUTER_API_KEY: '', RESEND_API_KEY: '',
    TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '',
  });
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url instanceof Request ? url.url : url);
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) return realFetch(url, init);
    blocked.push(u);
    return new Response('ok');
  }) as typeof fetch;

  const db = await import('../src/db/index.js');
  q = (sql, p = []) => db.query(sql, p);
  const { Client } = (await import('pg')).default;
  const c = new Client({ connectionString: DB });
  await c.connect();
  await c.query(readFileSync(resolve('db/tenants/carmel-demo.sql'), 'utf8'));
  await c.end();
  await q(`insert into phone_numbers (tenant_id, phone_number, type, status) values ($1,$2,'twilio','active')
           on conflict (phone_number) do update set status='active', tenant_id=excluded.tenant_id`, [CARMEL, CARMEL_TEST_NUMBER]);
  await q(`update tenants set status = 'trial' where id = $1`, [CARMEL]);

  const { buildApp } = await import('../src/server.js');
  app = await buildApp({ logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (skip) return;
  if (q) await q(`delete from phone_numbers where phone_number = $1`, [CARMEL_TEST_NUMBER]).catch(() => {});
  if (app) await app.close();
  llmServer?.close();
});

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const post = (url: string, payload: Record<string, string>) => app.inject({
  method: 'POST', url,
  headers: { 'content-type': 'application/x-www-form-urlencoded', host: base },
  payload: form(payload),
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newSid = () => 'CAsim' + Math.random().toString(16).slice(2).padEnd(12, '0');

/** ConversationRelay のふりをする WebSocket クライアント。 */
async function relay(): Promise<{
  ws: WebSocket; send: (m: unknown) => void;
  next: () => Promise<{ text: string; ended: boolean }>;
  close: () => void;
}> {
  const ws = new WebSocket(`ws://${base}/ws/conversation`);
  const inbox: any[] = [];
  let wake: (() => void) | null = null;
  ws.on('message', (d) => { inbox.push(JSON.parse(String(d))); wake?.(); });
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j); });
  const take = async (timeoutMs = 8000): Promise<any> => {
    const t0 = Date.now();
    while (!inbox.length) {
      if (Date.now() - t0 > timeoutMs) throw new Error('relay: 応答待ちタイムアウト');
      await new Promise<void>((r) => { wake = r; setTimeout(r, 50); });
    }
    return inbox.shift();
  };
  /** 1発話分（last:true まで）の読み上げ文を集める。end が来たら ended=true。 */
  const next = async () => {
    let text = '';
    for (;;) {
      const m = await take();
      if (m.type === 'end') return { text, ended: true };
      if (m.type === 'text') { text += m.token ?? ''; if (m.last) return { text, ended: false }; }
    }
  };
  return { ws, send: (m) => ws.send(JSON.stringify(m)), next, close: () => ws.close() };
}

async function waitFinalized(callSid: string, timeoutMs = 8000): Promise<any> {
  const t0 = Date.now();
  for (;;) {
    const [row] = await q(`select * from calls where twilio_call_sid = $1`, [callSid]);
    if (row?.ended_at) return row;
    if (Date.now() - t0 > timeoutMs) throw new Error('通話終了処理が完了しない');
    await sleep(100);
  }
}

test('模擬着信：カーメル宛ての1通話を最初から最後まで（AI開示・返答ガード・予約は希望受付・信用情報は記録しない・通知なし）', { skip }, async () => {
  blocked.length = 0; llmRequests.length = 0;
  const [buymoBefore] = await q(`select count(*)::int n from calls where tenant_id = $1`, [BUYMO]);
  const callSid = newSid();

  // ① 着信（Twilio → /api/twilio/incoming-call）
  const r = await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: callSid });
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('<ConversationRelay'), 'AI会話につながる');
  assert.ok(r.body.includes('カーメルです') && r.body.includes('AIがご用件をお伺いしております'), '冒頭でカーメル・AIであることを伝える');
  assert.ok(/hints="[^"]*カーメル[^"]*自社リース/.test(r.body), 'カーメル用の聞き取りヒント');
  assert.ok(!r.body.includes('BUYMO'), 'BUYMOの文言が混ざらない');
  const greeting = /name="greeting" value="([^"]+)"/.exec(r.body)?.[1] ?? '';

  // ② 会話（ConversationRelay → /ws/conversation）
  const c = await relay();
  c.send({ type: 'setup', callSid, sessionId: 'VXsim', from: CALLER, to: CARMEL_TEST_NUMBER, customParameters: { greeting } });
  const hello = await c.next();
  assert.ok(hello.text.startsWith('お電話ありがとうございます。カーメルです。'), hello.text);

  // ②-1 ローン審査の可否を聞かれて、AIがうっかり断定した → 読み上げ前に差し替わる
  script = [{ text: 'はい、審査は通りやすいので大丈夫です。お名前を伺えますか。' }];
  c.send({ type: 'prompt', voicePrompt: 'ローンの審査って通りますか？', last: true });
  const t1 = await c.next();
  assert.ok(!/通りやすい|大丈夫/.test(t1.text), `審査可否の断定は読み上げない: ${t1.text}`);
  assert.ok(t1.text.includes('担当者が確認のうえ、折り返しご案内いたします'), t1.text);

  // ②-2 お客様が信用情報を話す（AI が復唱してしまった場合も、記録には残さない）
  script = [{ text: '自己破産のご経験があるとのこと、承知しました。詳しいご事情は担当者が直接お伺いします。' }];
  c.send({ type: 'prompt', voicePrompt: '実は5年前に自己破産していて、それでも組めますか', last: true });
  await c.next();

  // ②-3 来店予約 → AI が予約ツールを呼んでも、カーメルは「希望受付」で確定しない
  script = [
    { tool: { name: 'book_appointment', input: { date: '2027-01-06', time: '10:00', customer_name: '山田', purpose: '来店' } } },
    { text: '来週水曜日の10時のご来店をご希望として承りました。担当者が確認のうえ折り返しご連絡いたします。' },
  ];
  c.send({ type: 'prompt', voicePrompt: '山田です。来週水曜の10時に来店したいので予約してください', last: true });
  const t3 = await c.next();
  assert.ok(t3.text.includes('ご希望として承りました'), t3.text);

  // ②-4 締め → end_call で通話終了
  script = [{ text: 'お電話ありがとうございました。失礼いたします。', tool: { name: 'end_call', input: {} } }];
  c.send({ type: 'prompt', voicePrompt: 'はい、それでお願いします。以上です', last: true });
  const t4 = await c.next();
  assert.ok(t4.text.includes('失礼いたします'));
  const fin = await c.next(); // 締めの読み上げを待ってから end が届く
  assert.equal(fin.ended, true, 'AIから通話を終える');
  c.close();

  // 会話で AI に渡った内容：カーメルの指示で、BUYMOの情報は入らない
  const chat = llmRequests.filter((x) => x.stream);
  assert.ok(chat.length >= 5);
  const sys = (b: any) => (Array.isArray(b.system) ? b.system.map((s: any) => s.text).join('') : String(b.system));
  assert.ok(sys(chat[0].body).includes('カーメル'));
  assert.ok(!/BUYMO|四倉町/.test(sys(chat[0].body)), 'プロンプトにBUYMOの情報が混ざらない');
  // 予約ツールの結果は「希望受付」（確定していない）
  const toolResult = JSON.stringify(chat.map((x) => x.body.messages).flat()
    .filter((m: any) => Array.isArray(m.content)).map((m: any) => m.content).flat()
    .filter((b: any) => b.type === 'tool_result'));
  assert.ok(/request_only|希望/.test(toolResult), toolResult.slice(0, 300));
  // 次のターン以降、信用情報は会話履歴からも省かれている
  const laterMsgs = JSON.stringify(chat[chat.length - 1].body.messages);
  assert.ok(!laterMsgs.includes('自己破産'), '後のターンの履歴に信用情報が残らない');

  // ③ 通話終了（Twilio → /api/twilio/connect-ended）
  const e = await post('/api/twilio/connect-ended', { CallSid: callSid, From: CALLER, To: CARMEL_TEST_NUMBER });
  assert.equal(e.statusCode, 200);
  const call = await waitFinalized(callSid);

  // 通話記録はカーメルに入る（BUYMOには入らない）
  assert.equal(call.tenant_id, CARMEL);
  assert.equal(call.from_number, CALLER);
  assert.equal(call.status, 'callback_requested');
  assert.equal(call.summary, SUMMARY_JSON.summary);
  const [buymoAfter] = await q(`select count(*)::int n from calls where tenant_id = $1`, [BUYMO]);
  assert.equal(buymoAfter.n, buymoBefore.n, 'BUYMOの通話履歴に混ざらない');

  // 文字起こし：信用情報は（お客様の発言も、AIの復唱も）残らない。差し替え後の返答が残る。
  await sleep(200);
  const lines = await q(`select speaker, message from transcripts where call_id = $1 order by sequence`, [call.id]);
  assert.equal(lines.length, 8, JSON.stringify(lines));
  assert.ok(lines.every((l) => !/自己破産|破産/.test(l.message)), JSON.stringify(lines));
  assert.ok(lines.some((l) => l.message === CREDIT_REDACTED));
  assert.ok(lines.every((l) => !/通りやすい/.test(l.message)));

  // 要約用に AI へ渡した文字起こしにも信用情報は入らない
  const summaryReq = llmRequests.filter((x) => !x.stream);
  assert.equal(summaryReq.length, 1);
  assert.ok(!JSON.stringify(summaryReq[0].body).includes('自己破産'));

  // 予約は確定していない（appointments に入らない）
  const [ap] = await q(`select count(*)::int n from appointments where tenant_id = $1`, [CARMEL]);
  assert.equal(ap.n, 0);

  // 通知なし：Slack（全体共通の宛先にも）・メール・SMS どこへも送らない。通知ログも無い。
  assert.deepEqual(blocked, [], `外部送信が発生: ${blocked.join(', ')}`);
  const [nt] = await q(`select count(*)::int n from notifications where call_id = $1`, [call.id]);
  assert.equal(nt.n, 0);
});

test('模擬着信：要約AIが失敗しても、カーメルは通知しない（簡易要約で記録だけ残す）', { skip }, async () => {
  blocked.length = 0;
  const callSid = newSid();
  await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: callSid });
  const c = await relay();
  c.send({ type: 'setup', callSid, sessionId: 'VXsim2', from: CALLER, to: CARMEL_TEST_NUMBER, customParameters: { greeting: 'お電話ありがとうございます。' } });
  await c.next();
  script = [{ text: '承知いたしました。お名前を伺えますか。' }];
  c.send({ type: 'prompt', voicePrompt: '試乗したいです', last: true });
  await c.next();
  c.close();
  // 要約の応答を壊す（JSONでない）
  const orig = SUMMARY_JSON.summary;
  const saved = llmServer.listeners('request')[0] as any;
  llmServer.removeAllListeners('request');
  llmServer.on('request', (req, res) => {
    let b = ''; req.on('data', (x) => { b += x; });
    req.on('end', () => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"type":"api_error","message":"x"}}'); });
  });
  try {
    await post('/api/twilio/connect-ended', { CallSid: callSid, From: CALLER, To: CARMEL_TEST_NUMBER });
    const call = await waitFinalized(callSid, 20000);
    assert.equal(call.tenant_id, CARMEL);
    assert.notEqual(call.summary, orig);
    assert.deepEqual(blocked, [], `外部送信が発生: ${blocked.join(', ')}`);
  } finally {
    llmServer.removeAllListeners('request');
    llmServer.on('request', saved);
  }
});

test('対照：BUYMO宛ての模擬着信は従来どおり（着信・通話終了とも全体共通Slackへ通知、記録はBUYMO）', { skip }, async () => {
  blocked.length = 0;
  const callSid = newSid();
  const r = await post('/api/twilio/incoming-call', { To: BUYMO_NUMBER, From: CALLER, CallSid: callSid });
  assert.ok(r.body.includes('<ConversationRelay'));
  await sleep(100);
  assert.equal(blocked.filter((u) => u.startsWith('https://hooks.slack.com/')).length, 1, '着信通知');
  const c = await relay();
  c.send({ type: 'setup', callSid, sessionId: 'VXsim3', from: CALLER, to: BUYMO_NUMBER, customParameters: { greeting: 'お電話ありがとうございます。' } });
  await c.next();
  script = [{ text: '承知いたしました。お名前を伺えますか。' }];
  c.send({ type: 'prompt', voicePrompt: '車の査定をお願いしたいです', last: true });
  await c.next();
  c.close();
  await post('/api/twilio/connect-ended', { CallSid: callSid, From: CALLER, To: BUYMO_NUMBER });
  const call = await waitFinalized(callSid);
  assert.equal(call.tenant_id, BUYMO);
  for (let i = 0; i < 30 && blocked.filter((u) => u.startsWith('https://hooks.slack.com/')).length < 2; i++) await sleep(100);
  assert.equal(blocked.filter((u) => u.startsWith('https://hooks.slack.com/')).length, 2, '通話終了の通知');
  const lines = await q(`select message from transcripts where call_id = $1 and speaker = 'customer'`, [call.id]);
  assert.ok(lines.some((l) => l.message === '車の査定をお願いしたいです'), 'BUYMOの文字起こしは従来どおり');
});

// ---- DB照会の一時的な失敗（修正Aの残り） ----
/** phone_numbers を一時的に読めなくして、テナントの照会だけを失敗させる。 */
async function withLookupDown<T>(fn: () => Promise<T>): Promise<T> {
  await q(`alter table phone_numbers rename to phone_numbers_down`);
  try { return await fn(); } finally { await q(`alter table phone_numbers_down rename to phone_numbers`); }
}

test('照会失敗：着信〜接続中にDB照会が失敗しても、カーメル宛てをBUYMOとして応対・記録・通知しない', { skip }, async () => {
  // 一度でも正常に照会できた番号は、直近の設定で応対を続ける。
  await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: newSid() });
  blocked.length = 0;
  const callSid = newSid();
  const r = await relay();
  try {
    await withLookupDown(async () => {
      const res = await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: callSid });
      assert.ok(res.body.includes('AIがご用件をお伺いしております'), 'カーメルのあいさつのまま');
      r.send({ type: 'setup', callSid, from: CALLER, to: CARMEL_TEST_NUMBER, customParameters: { greeting: 'テスト' } });
      await r.next();
    });
    const [row] = await q(`select tenant_id from calls where twilio_call_sid = $1`, [callSid]);
    assert.equal(row?.tenant_id, CARMEL, 'カーメルの通話として記録');
    await sleep(100);
    assert.deepEqual(blocked, [], '共通Slackへ送らない');
  } finally { r.close(); }
});

test('照会失敗：通話終了時にDB照会が失敗しても、通知停止を守る（共通Slackへ通話内容を送らない）', { skip }, async () => {
  const callSid = newSid();
  await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: callSid });
  const r = await relay();
  try {
    r.send({ type: 'setup', callSid, from: CALLER, to: CARMEL_TEST_NUMBER, customParameters: { greeting: 'テスト' } });
    await r.next();
    blocked.length = 0;
    await withLookupDown(async () => {
      await post('/api/twilio/connect-ended', { CallSid: callSid, From: CALLER, To: CARMEL_TEST_NUMBER });
      await waitFinalized(callSid);
      await sleep(600);
    });
    assert.deepEqual(blocked, []);
  } finally { r.close(); }
});

test('照会失敗：会話サーバーに繋がらずに終わった通話でも、通知停止を守る', { skip }, async () => {
  const callSid = newSid();
  await post('/api/twilio/incoming-call', { To: CARMEL_TEST_NUMBER, From: CALLER, CallSid: callSid });
  blocked.length = 0;
  await withLookupDown(async () => {
    await post('/api/twilio/connect-ended', { CallSid: callSid, From: CALLER, To: CARMEL_TEST_NUMBER });
    await sleep(600);
  });
  assert.deepEqual(blocked, []);
});

test('照会失敗：BUYMO宛ては会話に接続し、共通Slackへの着信通知も従来どおり', { skip }, async () => {
  await post('/api/twilio/incoming-call', { To: BUYMO_NUMBER, From: CALLER, CallSid: newSid() });
  await sleep(100);
  blocked.length = 0;
  await withLookupDown(async () => {
    const res = await post('/api/twilio/incoming-call', { To: BUYMO_NUMBER, From: CALLER, CallSid: newSid() });
    assert.ok(res.body.includes('<ConversationRelay'));
    await sleep(100);
  });
  assert.equal(blocked.length, 1);
});
