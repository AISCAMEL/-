import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server.js';
import { setDraining } from '../src/health.js';

// テスト環境は DB・LLM・Twilio 未設定（デモモード）前提。
let app: FastifyInstance;
before(async () => { app = await buildApp({ logger: false }); await app.ready(); });
after(async () => { setDraining(false); await app.close(); });

const SECRET_LIKE = /sk-ant-|sk-[A-Za-z0-9]{10}|postgres(ql)?:\/\/|AC[0-9a-f]{32}|\bre_[A-Za-z0-9]{16,}/;

test('/health: 稼働時間・バージョンを返し、秘密情報を含まない', async () => {
  const res = await app.inject({ url: '/health' });
  assert.equal(res.statusCode, 200);
  const b = res.json();
  assert.equal(b.ok, true);
  assert.equal(b.status, 'up');
  assert.equal(typeof b.uptime_sec, 'number');
  assert.ok(b.started_at);
  assert.ok(b.version);
  assert.doesNotMatch(res.body, SECRET_LIKE);
});

test('/ready: 必須設定が欠けていれば 503 と欠けている項目名（値は出さない）', async () => {
  const res = await app.inject({ url: '/ready' });
  // テスト環境は LLM・Twilio未設定なので not_ready。
  assert.equal(res.statusCode, 503);
  const b = res.json();
  assert.equal(b.ok, false);
  assert.ok(b.failed.includes('llm_configured'));
  assert.ok(b.failed.includes('twilio_auth_token'));
  assert.equal(b.checks.database_configured, false);
  assert.ok(Array.isArray(b.hints));
  assert.doesNotMatch(res.body, SECRET_LIKE);
});

test('/health: シャットダウン中（draining）は 503', async () => {
  setDraining(true);
  try {
    const res = await app.inject({ url: '/health' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().status, 'draining');
  } finally {
    setDraining(false);
  }
});

test('診断URL: 旧固定キー diag2026 では開けない（DIAG_KEY 未設定時は常に404）', async () => {
  delete process.env.DIAG_KEY;
  const res = await app.inject({ url: '/api/debug/scheduling?key=diag2026' });
  assert.equal(res.statusCode, 404);
});

test('診断URL: DIAG_KEY と一致しないキーは404（短すぎるDIAG_KEYも無効）', async () => {
  process.env.DIAG_KEY = 'short';
  try {
    const res = await app.inject({ url: '/api/debug/scheduling?key=short' });
    assert.equal(res.statusCode, 404);
  } finally {
    delete process.env.DIAG_KEY;
  }
});

test('原価ダッシュボード: キー未設定時はキー無し・旧固定キーで開けない', async () => {
  delete process.env.COST_VIEW_KEY;
  for (const url of ['/api/costs', '/api/costs?key=', '/api/costs?key=diag2026']) {
    const res = await app.inject({ url });
    assert.equal(res.statusCode, 401, url);
  }
});

test('スタッフ発信API: キー未設定時は旧固定キーで使えない（第三者による発信＝課金を防ぐ）', async () => {
  delete process.env.COST_VIEW_KEY;
  const res = await app.inject({ method: 'POST', url: '/api/outbound/call?key=diag2026', payload: {} });
  assert.equal(res.statusCode, 401);
  const res2 = await app.inject({ url: '/api/outbound/contacts?key=' });
  assert.equal(res2.statusCode, 401);
});
