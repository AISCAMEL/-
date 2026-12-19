// スケジュール決定後の動線（オンライン査定の明るい時間帯ガード・会議URLのSMS・ウェブ査定）。
// DB無し（デモモード）・Twilio未設定（SMSはドライラン）で実行する。外部通信は fetch スタブで遮断。
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.DATABASE_URL;
process.env.TWILIO_ACCOUNT_SID = '';
process.env.TWILIO_AUTH_TOKEN = '';
process.env.TWILIO_SMS_FROM = '';
globalThis.fetch = (async () => { throw new Error('network disabled in tests'); }) as typeof fetch;

const cal = await import('../src/calendar/index.js');
const { makeSchedulingRunner } = await import('../src/ai/schedulingTools.js');
const { sendCustomerSms, buildCustomerSmsBody } = await import('../src/notify/customerSms.js');
const { updateSettings } = await import('../src/db/queries.js');
const { buildReplyPrompt } = await import('../src/ai/prompts.js');

const TENANT = 'demo-tenant';
const CALLER = '+818016749492';

before(async () => {
  await updateSettings(TENANT, { online_meeting_url: 'https://meet.example.com/room-1', appraisal_form_url: 'https://form.example.com/web' });
});

// ---- 種別判定・時間帯 ----
test('apptKind: ウェブ査定とオンライン査定（ビデオ）を区別する', () => {
  assert.equal(cal.apptKind('ウェブ査定'), 'web');
  assert.equal(cal.apptKind('オンライン査定'), 'online');
  assert.equal(cal.apptKind('Zoomで査定'), 'online');
  assert.equal(cal.apptKind('持込査定'), 'store');
  assert.equal(cal.apptKind('出張査定'), 'visit');
});

test('onlineEndHHMM: 日没に合わせて季節で終了時刻が変わる', () => {
  assert.equal(cal.onlineEndHHMM('2026-12-20'), '16:00');
  assert.equal(cal.onlineEndHHMM('2026-06-20'), '18:00');
  assert.equal(cal.onlineEndHHMM('2026-03-20'), '17:00');
  const h = cal.typeBusinessHours('online', '2026-12-20');
  assert.deepEqual(h.sun, [['10:00', '16:00']]);
  assert.deepEqual(cal.typeBusinessHours('web', '2026-12-20'), {});
  assert.deepEqual(cal.typeBusinessHours('store', '2026-12-20').sun, [['10:00', '18:00']]);
});

// ---- book_appointment のガード ----
test('book_appointment: オンライン査定の夜（日没後）は too_dark でウェブ査定へ誘導', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER, companyName: 'テスト査定' });
  const r = await run('book_appointment', { date: '2999-12-10', time: '19:00', type: 'オンライン査定', customer_name: '山田太郎' }) as any;
  assert.equal(r.booked, false);
  assert.equal(r.reason, 'too_dark');
  assert.match(r.message, /ウェブ査定/);
});

test('book_appointment: オンライン査定の早朝は time_not_allowed', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER });
  const r = await run('book_appointment', { date: '2999-12-10', time: '08:00', type: 'オンライン査定' }) as any;
  assert.equal(r.booked, false);
  assert.equal(r.reason, 'time_not_allowed');
});

test('book_appointment: ウェブ査定は日時予約しない（no_booking_needed）', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER });
  const r = await run('book_appointment', { date: '2999-12-10', time: '14:00', type: 'ウェブ査定' }) as any;
  assert.equal(r.booked, false);
  assert.equal(r.reason, 'no_booking_needed');
});

test('book_appointment: 持込査定は18時以降を受けない', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER });
  const r = await run('book_appointment', { date: '2999-12-10', time: '18:30', type: '持込査定' }) as any;
  assert.equal(r.booked, false);
  assert.equal(r.reason, 'time_not_allowed');
});

test('book_appointment: オンライン査定が取れたら会議URLを発信者の携帯へSMS（ドライラン）', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER, companyName: 'テスト査定' });
  const r = await run('book_appointment', { date: '2999-12-11', time: '11:00', type: 'オンライン査定', customer_name: '山田太郎' }) as any;
  assert.equal(r.booked, true, JSON.stringify(r));
  assert.equal(r.meeting_url.sent, true);
  assert.equal(r.meeting_url.dry_run, true);
  assert.equal(r.meeting_url.to_tail, '9492');
  assert.match(r.meeting_url.message, /ショートメール|SMS/);
  // 送り直し（kind=meeting_url）は直近の予約のURLを使う
  const again = await run('send_link_sms', { kind: 'meeting_url' }) as any;
  assert.equal(again.sent, true);
});

test('send_link_sms: 予約前に meeting_url を求めたら no_meeting', async () => {
  const run = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER });
  const r = await run('send_link_sms', { kind: 'meeting_url' }) as any;
  assert.equal(r.sent, false);
  assert.equal(r.reason, 'no_meeting');
});

test('send_link_sms: ウェブ査定フォームを携帯へ送る／固定電話には送らない', async () => {
  const mobile = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: CALLER });
  const ok = await mobile('send_link_sms', { kind: 'web_assessment' }) as any;
  assert.equal(ok.sent, true);
  assert.equal(ok.dry_run, true);

  const landline = makeSchedulingRunner(TENANT, null, undefined, true, { callerNumber: '+81246123456' });
  const ng = await landline('send_link_sms', { kind: 'web_assessment' }) as any;
  assert.equal(ng.sent, false);
  assert.equal(ng.reason, 'not_mobile');
  assert.ok(ng.message);
});

test('sendCustomerSms: URL未登録・番号なしは送らない', async () => {
  assert.equal((await sendCustomerSms('web_assessment', { tenantId: TENANT, callId: null, phone: CALLER, companyName: 'X', url: '' })).reason, 'no_url');
  assert.equal((await sendCustomerSms('web_assessment', { tenantId: TENANT, callId: null, phone: '', companyName: 'X', url: 'https://a.example' })).reason, 'no_phone');
});

test('buildCustomerSmsBody: 会議URLのSMSに日時・URL・明るい場所の注意を含む', () => {
  const b = buildCustomerSmsBody('meeting_url', { companyName: 'テスト査定', url: 'https://meet.example.com/x', whenLabel: '12月20日(日) 14:00' });
  assert.match(b, /【テスト査定】/);
  assert.match(b, /12月20日\(日\) 14:00/);
  assert.match(b, /https:\/\/meet\.example\.com\/x/);
  assert.match(b, /明るく/);
});

// ---- プロンプト：夜はウェブ査定・発信者番号・ミスマッチ低減 ----
function assessCtx(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT, companyName: 'テスト査定', industry: '車買取',
    greetingMessage: '', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: false, transferPhoneNumber: null,
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null, aiInstructions: null, receptionTypes: ['出張査定', 'オンライン査定', '持込査定'],
    salesCallReply: null, onlineBookingUrl: null, faqs: [], appraisalFormUrl: 'https://form.example.com/web',
    ...overrides,
  } as any;
}

test('buildReplyPrompt: 夜のオンライン査定はウェブ査定へ、冬は16:00まで', () => {
  const p = buildReplyPrompt(assessCtx(), { callerNumber: CALLER, now: new Date('2026-12-19T10:00:00Z') });
  assert.match(p, /10:00〜16:00/);
  assert.match(p, /ウェブ査定（24時間受付）/);
  assert.match(p, /send_link_sms（kind=web_assessment）/);
  assert.match(p, /現在 19:00/);
});

test('buildReplyPrompt: 発信者番号を示して確認する（携帯はSMS可・固定は不可）', () => {
  const m = buildReplyPrompt(assessCtx(), { callerNumber: CALLER });
  assert.match(m, /おかけいただいている 080-1674-9492 にご連絡してよろしいですか/);
  assert.match(m, /SMS（ショートメール）はこの番号に送れる/);
  const f = buildReplyPrompt(assessCtx(), { callerNumber: '+81246123456' });
  assert.match(f, /0246-12-3456/);
  assert.match(f, /固定電話のためSMSは送れない/);
  const anon = buildReplyPrompt(assessCtx(), { callerNumber: 'anonymous' });
  assert.match(anon, /発信者番号は分かりません/);
});

test('buildReplyPrompt: ミスマッチ低減の進め方（意図の言い換え・日付と曜日・段階的な聞き直し・登録前の確認）', () => {
  for (const industry of ['車買取', '美容室・サロン']) {
    const p = buildReplyPrompt(assessCtx({ industry, receptionTypes: industry === '車買取' ? ['オンライン査定'] : ['カット'] }));
    assert.match(p, /聞き違い・ずれ・取り違えを防ぐ進め方/);
    assert.match(p, /通話を短くすることではなく/);
    assert.match(p, /日付と曜日/);
    assert.match(p, /3回目でも曖昧なら/);
    assert.match(p, /要点（日時と曜日・内容・お名前・ご連絡先）をまとめて1回復唱/);
    assert.match(p, /①要点のまとめ/);
    assert.ok(!p.includes('短く・ずれなく'));
  }
});
