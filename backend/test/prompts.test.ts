import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReplyPrompt } from '../src/ai/prompts.js';
import type { TenantContext } from '../src/types.js';

function ctx(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: 't1', companyName: 'テスト店', industry: null,
    greetingMessage: 'こんにちは', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: true, transferPhoneNumber: '+819000000000',
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null, aiInstructions: null, receptionTypes: [],
    salesCallReply: null, onlineBookingUrl: null, faqs: [],
    ...overrides,
  };
}

// 査定テナント（買取）のみ、査定専用ルール（査定種別・必要書類・概算金額・撮影/査定）を付与する。
test('buildReplyPrompt: 買取業種は査定専用ブロックを含む', () => {
  const p = buildReplyPrompt(ctx({ industry: '車買取', receptionTypes: ['出張査定', 'オンライン査定', '持込査定'] }));
  assert.ok(p.includes('査定種別ごとの対応条件'));
  assert.ok(p.includes('必要書類'));
  assert.ok(p.includes('出張査定'));
});

// 受付タイプに査定が含まれるテナントも査定扱い。
test('buildReplyPrompt: 受付タイプに査定を含めば査定扱い', () => {
  const p = buildReplyPrompt(ctx({ industry: 'その他', receptionTypes: ['オンライン査定'] }));
  assert.ok(p.includes('査定種別ごとの対応条件'));
});

// 非査定業種（美容室）は査定専用ルールを含まず、汎用予約ガイダンスを付与する。
test('buildReplyPrompt: 美容室は査定専用ブロックを含まず汎用予約ガイダンスになる', () => {
  const p = buildReplyPrompt(ctx({ industry: '美容室・サロン', receptionTypes: ['カット', 'カラー'] }));
  assert.ok(!p.includes('査定種別ごとの対応条件'));
  assert.ok(!p.includes('必要書類'));
  assert.ok(!p.includes('出張査定'));
  assert.ok(!p.includes('BUYMO'));
  assert.ok(!p.includes('車種'));
  // 汎用の予約／キャンセル／終話ガイダンスは残る
  assert.ok(p.includes('# 予約（ツールを使う）'));
  assert.ok(p.includes('cancel_appointment'));
  assert.ok(p.includes('end_call'));
});

// 整体も非査定扱い。
test('buildReplyPrompt: 整体・接骨院は非査定扱い', () => {
  const p = buildReplyPrompt(ctx({ industry: '整体・接骨院', receptionTypes: ['施術予約'] }));
  assert.ok(!p.includes('査定種別ごとの対応条件'));
  assert.ok(p.includes('# 予約（ツールを使う）'));
});
