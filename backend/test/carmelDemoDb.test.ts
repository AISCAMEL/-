// 実DB（ローカルPostgres）での結合テスト。TEST_DATABASE_URL があるときだけ動く（CIでは skip）。
// 前提：schema.sql → seed.sql（BUYMO相当・番号 +815099998888）を流した空のテスト用DB。
//   TEST_DATABASE_URL=postgres://postgres@localhost:55432/aio npm test
// 外部送信なし（Slack は fetch をスタブ化、LLM は未設定＝フォールバック応答）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';

const DB = process.env.TEST_DATABASE_URL ?? '';
const skip = !DB;

const BUYMO = '00000000-0000-0000-0000-000000000001';
const CARMEL = '00000000-0000-0000-0000-00000000c001';
const BUYMO_NUMBER = '+815099998888';
const CARMEL_TEST_NUMBER = '+815000000999'; // テスト用の架空番号（テスト内で追加・削除）
const SECRET = 'local-test-secret-not-used-in-production-000000';

let app: FastifyInstance;
let q: (sql: string, p?: unknown[]) => Promise<any[]>;
let sign: (claims: Record<string, unknown>) => string;
const slackSent: string[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  if (skip) return;
  Object.assign(process.env, {
    DATABASE_URL: DB, AUTH_JWT_SECRET: SECRET, AUTH_DEV_MODE: 'false',
    TWILIO_VALIDATE_SIGNATURE: 'false', SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/TEST/GLOBAL/dummy',
    ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', OPENROUTER_API_KEY: '',
  });
  delete process.env.DIAG_KEY;
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).startsWith('https://hooks.slack.com/')) { slackSent.push(String(url)); return new Response('ok'); }
    return realFetch(url, init);
  }) as typeof fetch;
  const db = await import('../src/db/index.js');
  q = (sql, p = []) => db.query(sql, p);
  const jwt = (await import('jsonwebtoken')).default;
  sign = (c) => jwt.sign(c, SECRET, { expiresIn: '10m' });
  // 登録SQLを適用（冪等。2回流しても同じ）
  const { Client } = (await import('pg')).default;
  const c = new Client({ connectionString: DB });
  await c.connect();
  const sql = readFileSync(resolve('db/tenants/carmel-demo.sql'), 'utf8');
  await c.query(sql); await c.query(sql);
  await c.end();
  const { buildApp } = await import('../src/server.js');
  app = await buildApp({ logger: false });
  await app.ready();
});
after(async () => {
  globalThis.fetch = realFetch;
  if (skip) return;
  if (q) await q(`delete from phone_numbers where phone_number = $1`, [CARMEL_TEST_NUMBER]).catch(() => {});
  if (app) await app.close();
});

const incoming = (to: string) => app.inject({
  method: 'POST', url: '/api/twilio/incoming-call',
  headers: { 'content-type': 'application/x-www-form-urlencoded', host: 'example.test' },
  payload: new URLSearchParams({ To: to, From: '+819011112222', CallSid: 'CA' + Math.random().toString(16).slice(2) }).toString(),
});
const waitSlack = () => new Promise((r) => setTimeout(r, 80));

test('登録SQL：2回流しても1テナント・FAQ14件、電話番号0・ユーザー0、BUYMOの設定は ai_policy {}', { skip }, async () => {
  const [t] = await q(`select count(*)::int n from tenants where company_name like '%カーメル%'`);
  assert.equal(t.n, 1);
  const [f] = await q(`select count(*)::int n from faqs where tenant_id = $1`, [CARMEL]);
  assert.equal(f.n, 14);
  const [p] = await q(`select count(*)::int n from phone_numbers where tenant_id = $1`, [CARMEL]);
  assert.equal(p.n, 0);
  const [u] = await q(`select count(*)::int n from app_users where tenant_id = $1`, [CARMEL]);
  assert.equal(u.n, 0);
  const [b] = await q(`select ai_policy from tenant_settings where tenant_id = $1`, [BUYMO]);
  assert.deepEqual(b.ai_policy, {});
  const [bf] = await q(`select count(*)::int n from faqs where tenant_id = $1`, [BUYMO]);
  assert.equal(bf.n, 2, 'BUYMOのFAQは変わらない');
});

test('BUYMOの番号：従来どおり会話に接続し、全体共通Slackにも着信通知（影響なし）', { skip }, async () => {
  slackSent.length = 0;
  const r = await incoming(BUYMO_NUMBER);
  assert.equal(r.statusCode, 200);
  assert.ok(r.body.includes('<ConversationRelay'));
  await waitSlack();
  assert.equal(slackSent.length, 1);
  const db = await import('../src/db/index.js');
  const ctx = await db.resolveTenantByPhone(BUYMO_NUMBER);
  assert.deepEqual(ctx?.aiPolicy, {});
  const { isAssessmentTenant } = await import('../src/calendar/index.js');
  assert.equal(isAssessmentTenant(ctx!.industry, ctx!.receptionTypes, ctx!.aiPolicy), true, 'BUYMOは査定ルールのまま');
});

test('修正A：未登録の番号は既定（demo）で従来どおり、INBOUND_UNKNOWN_NUMBER=reject なら案内して切る', { skip }, async () => {
  let r = await incoming('+815011110000');
  assert.ok(r.body.includes('<ConversationRelay'));
  process.env.INBOUND_UNKNOWN_NUMBER = 'reject';
  try {
    r = await incoming('+815011110000');
    assert.ok(r.body.includes('<Say') && r.body.includes('<Hangup/>') && !r.body.includes('ConversationRelay'));
  } finally { delete process.env.INBOUND_UNKNOWN_NUMBER; }
});

test('修正A：停止中のカーメル番号はBUYMO（デモ）扱いにせず、案内して切る。記録・通知なし', { skip }, async () => {
  await q(`insert into phone_numbers (tenant_id, phone_number, type, status) values ($1,$2,'twilio','inactive')
           on conflict (phone_number) do update set status='inactive', tenant_id=excluded.tenant_id`, [CARMEL, CARMEL_TEST_NUMBER]);
  slackSent.length = 0;
  const [before] = await q(`select count(*)::int n from calls`);
  const r = await incoming(CARMEL_TEST_NUMBER);
  assert.ok(r.body.includes('<Hangup/>') && !r.body.includes('ConversationRelay'));
  await waitSlack();
  assert.equal(slackSent.length, 0);
  const [afterCount] = await q(`select count(*)::int n from calls`);
  assert.equal(afterCount.n, before.n);
});

test('修正A：テナントを suspended にすると、番号が有効でも案内して切る（デモ用テナント＝BUYMOは従来どおり）', { skip }, async () => {
  await q(`insert into phone_numbers (tenant_id, phone_number, type, status) values ($1,$2,'twilio','active')
           on conflict (phone_number) do update set status='active', tenant_id=excluded.tenant_id`, [CARMEL, CARMEL_TEST_NUMBER]);
  await q(`update tenants set status='suspended' where id=$1`, [CARMEL]);
  try {
    const r = await incoming(CARMEL_TEST_NUMBER);
    assert.ok(r.body.includes('<Hangup/>') && !r.body.includes('ConversationRelay'));
  } finally { await q(`update tenants set status='trial' where id=$1`, [CARMEL]); }
  // BUYMO（デモ用テナント）は、状態を suspended にしても番号を inactive にしても、従来どおり会話に接続する
  await q(`update tenants set status='suspended' where id=$1`, [BUYMO]);
  await q(`update phone_numbers set status='inactive' where phone_number=$1`, [BUYMO_NUMBER]);
  try {
    const r = await incoming(BUYMO_NUMBER);
    assert.ok(r.body.includes('<ConversationRelay'), 'BUYMOの挙動は変えない');
  } finally {
    await q(`update tenants set status='trial' where id=$1`, [BUYMO]);
    await q(`update phone_numbers set status='active' where phone_number=$1`, [BUYMO_NUMBER]);
  }
});

test('通知停止・修正C：有効なカーメル番号でも全体共通Slackへ送らない／ヒント語はカーメル用', { skip }, async () => {
  await q(`update phone_numbers set status='active' where phone_number=$1`, [CARMEL_TEST_NUMBER]);
  process.env.TWILIO_ENABLE_HINTS = 'true';
  try {
    slackSent.length = 0;
    const r = await incoming(CARMEL_TEST_NUMBER);
    assert.ok(r.body.includes('<ConversationRelay'));
    assert.ok(r.body.includes('hints="カーメル'), 'カーメルのヒント語');
    assert.ok(!r.body.includes('BUYMO') && !r.body.includes('いわき'));
    assert.ok(r.body.includes('AIがご用件をお伺いしております'), 'あいさつでAI応対を伝える');
    await waitSlack();
    assert.equal(slackSent.length, 0, '通知停止');
    const b = await incoming(BUYMO_NUMBER);
    assert.ok(b.body.includes('hints="査定') && b.body.includes('BUYMO'), 'BUYMOは従来のヒント語');
  } finally {
    delete process.env.TWILIO_ENABLE_HINTS;
    await q(`delete from phone_numbers where phone_number=$1`, [CARMEL_TEST_NUMBER]);
  }
});

test('運営API：super_admin だけがカーメルの設定・FAQ・分離状況・ai-test を扱える', { skip }, async () => {
  const admin = { authorization: `Bearer ${sign({ sub: 'op', role: 'super_admin', tenant_id: null })}` };
  const staff = { authorization: `Bearer ${sign({ sub: 's1', role: 'owner', tenant_id: BUYMO })}` };
  let r = await app.inject({ method: 'GET', url: `/api/admin/tenants/${CARMEL}/settings`, headers: admin });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().ai_policy.notifications, 'off');
  r = await app.inject({ method: 'GET', url: `/api/admin/tenants/${CARMEL}/settings`, headers: staff });
  assert.equal(r.statusCode, 403, 'BUYMOのオーナーでも他テナントは触れない');
  r = await app.inject({ method: 'GET', url: `/api/admin/tenants/${CARMEL}/settings` });
  assert.equal(r.statusCode, 401);
  r = await app.inject({ method: 'PUT', url: `/api/admin/tenants/${CARMEL}/settings`, headers: admin, payload: { ai_policy: { notifications: 'nope' } } });
  assert.equal(r.statusCode, 400);
  r = await app.inject({ method: 'GET', url: `/api/admin/tenants/11111111-2222-3333-4444-555555555555/faqs`, headers: admin });
  assert.equal(r.statusCode, 404);
  r = await app.inject({ method: 'GET', url: `/api/admin/tenants/${CARMEL}/faqs`, headers: admin });
  assert.equal(r.json().length, 14);
  assert.ok(r.json().every((f: any) => f.tenant_id === CARMEL));
  r = await app.inject({ method: 'GET', url: `/api/admin/tenants/${CARMEL}/isolation`, headers: admin });
  const iso = r.json();
  assert.equal(iso.phone_numbers, 0);
  assert.equal(iso.app_users, 0);
  assert.equal(iso.settings.has_slack_webhook, false);
  assert.equal(iso.settings.has_google_calendar_id, false);
  assert.ok(!JSON.stringify(iso).includes('hooks.slack.com'));
  r = await app.inject({ method: 'POST', url: `/api/admin/tenants/${CARMEL}/ai-test`, headers: admin, payload: { message: '営業時間を教えてください' } });
  assert.equal(r.statusCode, 200);
  assert.ok(!/BUYMO|いわき/.test(r.json().reply));
  // BUYMO のオーナーが自分のテナントの ai-test を使うと、BUYMOの設定のまま（分離）
  r = await app.inject({ method: 'GET', url: '/api/faqs', headers: staff });
  assert.ok(r.json().every((f: any) => f.tenant_id === BUYMO));
  // 通知の再送は、通知停止テナントでは送らない
  const [c] = await q(`insert into calls (tenant_id, twilio_call_sid, from_number, to_number, status) values ($1,'CA-test-renotify','+819000000000','+815000000000','completed') returning id`, [CARMEL]);
  const carmelOwner = { authorization: `Bearer ${sign({ sub: 'x', role: 'owner', tenant_id: CARMEL })}` };
  slackSent.length = 0;
  r = await app.inject({ method: 'POST', url: `/api/calls/${c.id}/notify`, headers: carmelOwner });
  assert.equal(r.statusCode, 409, `再送しない (${r.statusCode})`);
  assert.equal(slackSent.length, 0);
  await q(`delete from calls where id=$1`, [c.id]);
});

test('診断キー：固定キーは無効（404）、原価ダッシュボードは空のキーで開かない', { skip }, async () => {
  let r = await app.inject({ method: 'GET', url: '/api/debug/scheduling?key=diag2026' });
  assert.equal(r.statusCode, 404);
  process.env.DIAG_KEY = 'short';
  try {
    r = await app.inject({ method: 'GET', url: '/api/debug/scheduling?key=short' });
    assert.equal(r.statusCode, 404, '16文字未満のキーは無効');
  } finally { delete process.env.DIAG_KEY; }
  const savedCost = process.env.COST_VIEW_KEY;
  delete process.env.COST_VIEW_KEY;
  try {
    r = await app.inject({ method: 'GET', url: '/api/costs?key=' });
    assert.equal(r.statusCode, 401);
    r = await app.inject({ method: 'GET', url: '/api/costs' });
    assert.equal(r.statusCode, 401);
    r = await app.inject({ method: 'GET', url: '/api/costs?key=diag2026' });
    assert.equal(r.statusCode, 401);
  } finally { if (savedCost !== undefined) process.env.COST_VIEW_KEY = savedCost; }
});
