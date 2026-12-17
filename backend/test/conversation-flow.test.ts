// 会話フロー（聞き取り・確認・訂正・引き継ぎ）のテスト。
// 課金API（LLM・TTS・Twilio）は呼ばない：台本LLM（ScriptedLlm）とメモリ上の予約ツールだけを使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJapaneseDateTime, checkDateTime, isOpenNow } from '../src/ai/dialog/datetime.js';
import { DialogTracker, extractName, normalizeCallerId, phoneKana } from '../src/ai/dialog/tracker.js';
import { guardReply, emptyToolInfo } from '../src/ai/dialog/guard.js';
import { buildHandoffMemo, formatHandoffMemo } from '../src/ai/dialog/handoff.js';
import { ConversationOrchestrator } from '../src/ai/orchestrator.js';
import { ScriptedLlm, FOLLOW } from '../src/sim/scriptedLlm.js';
import { FakeCalendar } from '../src/sim/fakeTools.js';
import { SCENARIOS } from '../src/sim/scenarios.js';
import { runScenario, BASE_TENANT } from '../src/sim/runner.js';
import type { TenantContext } from '../src/types.js';

const THU_10AM = new Date('2026-12-17T01:00:00Z'); // 2026-12-17(木) 10:00 JST
const HOURS_MON_SAT = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['09:00', '20:00']]]));
const ctx = (o: Partial<TenantContext> = {}): TenantContext => ({ ...BASE_TENANT, ...o });

// ---------------- 日時の変換 ----------------

test('日時: 「明日の3時」→ 翌日15:00（午後と仮定して復唱で確認）', () => {
  const p = parseJapaneseDateTime('明日の3時でお願いします', THU_10AM)!;
  assert.equal(p.date, '2026-12-18');
  assert.equal(p.time, '15:00');
  assert.equal(p.relative, true);
  assert.match(p.assumptions.join(), /午後3時/);
  assert.equal(p.label, '12月18日、金曜日の午後3時');
});

test('日時: 明後日・午前10時半・来週火曜・今週末・12月20日', () => {
  assert.deepEqual([parseJapaneseDateTime('あさっての午前10時半', THU_10AM)!.date, parseJapaneseDateTime('あさっての午前10時半', THU_10AM)!.time], ['2026-12-19', '10:30']);
  assert.equal(parseJapaneseDateTime('来週の火曜日', THU_10AM)!.date, '2026-12-22');
  const wk = parseJapaneseDateTime('今週末あたり', THU_10AM)!;
  assert.equal(wk.date, '2026-12-19');
  assert.ok(wk.ambiguous.some((a) => /週末/.test(a)));
  assert.equal(parseJapaneseDateTime('12月20日の14時', THU_10AM)!.time, '14:00');
  assert.equal(parseJapaneseDateTime('１２月２０日', THU_10AM)!.date, '2026-12-20');
});

test('日時: 年をまたぐ月日・曜日だけ・漢数字・時刻だけ', () => {
  assert.equal(parseJapaneseDateTime('1月5日', THU_10AM)!.date, '2027-01-05');
  assert.equal(parseJapaneseDateTime('土曜日', THU_10AM)!.date, '2026-12-19');
  assert.equal(parseJapaneseDateTime('二十日の三時', THU_10AM)!.date, '2026-12-20');
  const t = parseJapaneseDateTime('15時ごろ', THU_10AM)!;
  assert.equal(t.date, null);
  assert.ok(t.ambiguous.includes('日にち'));
  assert.equal(parseJapaneseDateTime('よろしくお願いします', THU_10AM), null);
  assert.equal(parseJapaneseDateTime('来週', THU_10AM)!.ambiguous[0], '来週の何曜日か');
});

test('日時チェック: 過去・休業日・営業時間外・営業時間データなし・OK', () => {
  const past = parseJapaneseDateTime('12月16日の10時', THU_10AM)!;
  assert.equal(checkDateTime(past, HOURS_MON_SAT, THU_10AM).status, 'past');
  const todayEarlier = parseJapaneseDateTime('今日の午前9時', THU_10AM)!;
  assert.equal(checkDateTime(todayEarlier, HOURS_MON_SAT, THU_10AM).status, 'past');
  const sun = parseJapaneseDateTime('日曜日の10時', THU_10AM)!;
  assert.equal(checkDateTime(sun, HOURS_MON_SAT, THU_10AM).status, 'closed_day');
  const late = parseJapaneseDateTime('明日の夜9時', THU_10AM)!;
  const c = checkDateTime(late, HOURS_MON_SAT, THU_10AM);
  assert.equal(c.status, 'outside_hours');
  assert.equal(c.hoursLabel, '9時から20時');
  assert.equal(checkDateTime(parseJapaneseDateTime('明日の10時', THU_10AM)!, {}, THU_10AM).status, 'unknown_hours');
  assert.equal(checkDateTime(parseJapaneseDateTime('明日の10時', THU_10AM)!, HOURS_MON_SAT, THU_10AM).status, 'ok');
  assert.equal(isOpenNow(HOURS_MON_SAT, THU_10AM), true);
  assert.equal(isOpenNow(HOURS_MON_SAT, new Date('2026-12-17T12:30:00Z')), false);
  assert.equal(isOpenNow({}, THU_10AM), null); // データが無ければ判断しない
});

// ---------------- 聞き取り状態 ----------------

test('名前の取り出し：です/と申します/はい付き、名前でない返事は取らない', () => {
  assert.equal(extractName('山田です'), '山田');
  assert.equal(extractName('はい、山田太郎と申します'), '山田太郎');
  assert.equal(extractName('佐藤さん'), '佐藤');
  assert.equal(extractName('はい'), null);
  assert.equal(extractName('目安だけでも教えてよ'), null);
  assert.equal(extractName('090-1234-5678です'), null);
});

test('発信者番号の正規化と、番号のカタカナ復唱（先頭ゼロを必ず読む）', () => {
  assert.equal(normalizeCallerId('+819012345678'), '09012345678');
  assert.equal(normalizeCallerId('anonymous'), null);
  assert.equal(phoneKana('0312345678'), 'ゼロ・サン、イチ・ニー・サン・ヨン、ゴー・ロク・ナナ・ハチ');
});

test('トラッカー: 電話番号を聞き取ったら確認待ち、「はい」で確認済み、「違います」でその項目だけ空に戻す', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  t.observeCustomer('折り返しをお願いします');
  t.observeAi('お名前を伺ってもよろしいでしょうか。');
  assert.equal(t.lastAsked, 'name'); // 「よろしいでしょうか」でも名前を聞く質問として扱う
  t.observeCustomer('鈴木です');
  t.observeAi('ご連絡先のお電話番号を教えていただけますか。');
  const o = t.observeCustomer('080-1111-2222');
  assert.deepEqual(o.newlyHeard, ['phone']);
  t.observeAi(t.phoneReadback());
  assert.deepEqual(t.pendingConfirm, ['phone']);
  const no = t.observeCustomer('違います');
  assert.equal(no.corrected, 'phone');
  assert.equal(t.slots.phone.status, 'empty');
  assert.equal(t.slots.name.value, '鈴木'); // 名前はそのまま
  assert.equal(t.slots.phone.corrections, 1);
});

test('トラッカー: 要約の「はい」までは確定できない（canFinalize）', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM, callerId: '+819011112222' });
  t.observeCustomer('折り返しの電話がほしいです');
  assert.equal(t.intent, 'callback');
  assert.equal(t.canFinalize().ok, false);
  t.observeAi('お名前を伺ってもよろしいでしょうか。');
  t.observeCustomer('田中です');
  t.observeAi('折り返しは、いまおかけのお電話番号でよろしいでしょうか。');
  t.observeCustomer('はい');
  assert.equal(t.slots.phone.status, 'confirmed');
  assert.equal(t.canFinalize().reason, 'summary_not_confirmed');
  t.observeAi(t.summaryText());
  assert.equal(t.summaryAsked, true);
  t.observeCustomer('はい');
  assert.equal(t.canFinalize().ok, true);
});

test('トラッカー: 聞き取れないが続くと言い方を変え、上限で終話（発信者番号の有無で文言が変わる）', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  t.observeAi('本日はどのようなご用件でしょうか。');
  const r: string[] = [];
  for (let i = 0; i < 3; i++) { const o = t.observeCustomer('えーと'); r.push(t.directReply(o)!.reply); t.observeAi(r[i]); }
  assert.equal(new Set(r).size, 3);
  assert.match(r[2], /おかけ直し/); // 非通知なのでかけ直しのお願い
  assert.equal(t.ended, true);
});

test('トラッカー: 緊急・苦情・担当者希望は引き継ぎ優先（必須は折り返し番号だけ）', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  const o = t.observeCustomer('さっき事故を起こして、けが人がいるんです');
  assert.equal(o.escalatedNow, 'emergency');
  assert.equal(t.injury, true);
  assert.deepEqual(t.requiredSlots(), ['phone']);
  assert.equal(t.mode, 'handoff');
  const t2 = new DialogTracker(ctx(), { now: () => THU_10AM });
  assert.equal(t2.observeCustomer('担当者と話したいんですけど').escalatedNow, 'human_request');
  // 整体の「腰が痛い」は緊急にしない
  const t3 = new DialogTracker(ctx(), { now: () => THU_10AM });
  assert.equal(t3.observeCustomer('腰が痛いので予約したいです').escalatedNow, null);
});

// ---------------- 出力ガード ----------------

test('ガード: 質問は1つだけ、FAQに無い金額は落として担当者確認、FAQにある金額は話してよい', () => {
  const faqCtx = ctx({ faqs: [{ question: '初回料金', answer: '初回は5,000円です。', category: null }] });
  const t = new DialogTracker(faqCtx, { now: () => THU_10AM });
  const obs = t.observeCustomer('料金はいくらですか');
  const g = guardReply('初回は5,000円です。回数券は30,000円です。お名前は？お電話番号は？', t, faqCtx, obs);
  assert.match(g.text, /5,000円/);
  assert.doesNotMatch(g.text, /30,000円/);
  assert.equal((g.text.match(/？/g) ?? []).length, 1);
  assert.ok(g.actions.includes('drop_price'));
  assert.ok(g.actions.includes('drop_extra_question'));
});

test('ガード: 空き状況はツールで確認できたときだけ「空いております」と言える', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  const obs = t.observeCustomer('明日空いてますか');
  assert.doesNotMatch(guardReply('明日は空いております。', t, ctx(), obs).text, /空いております/);
  const info = emptyToolInfo(); info.slotsFound = true;
  assert.match(guardReply('明日は15時が空いております。', t, ctx(), obs, info).text, /空いております/);
});

test('ガード: 不要な個人情報を聞く質問を落とし、専門用語を言い換える', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  const obs = t.observeCustomer('予約したいです');
  const g = guardReply('アポイントを承ります。生年月日を教えていただけますか。', t, ctx(), obs);
  assert.doesNotMatch(g.text, /生年月日/);
  assert.match(g.text, /ご予約/);
});

test('ガード: 同じ項目を上限回数聞いたら、繰り返さず担当者確認に回す', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM });
  t.observeCustomer('予約したいです');
  for (let i = 0; i < 3; i++) { t.observeAi('お名前を伺ってもよろしいでしょうか。'); t.observeCustomer('うーんと、あのですね'); }
  const obs = t.observeCustomer('ちょっとまって');
  const g = guardReply('お名前を伺ってもよろしいでしょうか。', t, ctx(), obs);
  assert.ok(g.actions.includes('ask_limit_fallback'));
  assert.match(g.text, /担当者から改めて確認/);
  assert.equal(t.slots.name.gaveUp, true);
});

// ---------------- オーケストレーター（ツールのゲート） ----------------

function orch(o: { llm: ScriptedLlm; cal?: FakeCalendar; tenant?: Partial<TenantContext>; callerId?: string | null; voiceTransfer?: boolean; now?: Date }) {
  const cal = o.cal ?? new FakeCalendar();
  const now = o.now ?? THU_10AM;
  return new ConversationOrchestrator(ctx(o.tenant), undefined, { tenantId: 'sim', callId: null, callerId: o.callerId ?? null }, {
    llm: o.llm, toolRunnerFactory: (s) => cal.runner(s), now: () => now, guard: true, voiceTransfer: o.voiceTransfer ?? false,
  });
}

test('ゲート: 確認前の book_appointment は実行されず、確認文に差し替わる', async () => {
  const llm = new ScriptedLlm();
  const cal = new FakeCalendar();
  const o = orch({ llm, cal });
  llm.setNext({ tools: [{ name: 'book_appointment', input: { date: '2026-12-18', time: '15:00' } }], say: '明日の15時で承りました。' });
  const r = await o.handleUserUtteranceStream('明日の15時に予約したいです', () => {});
  assert.equal(cal.bookings.length, 0);
  assert.equal(o.blockedTools[0]?.reason, 'needs_confirmation');
  assert.doesNotMatch(r.reply, /承りました/);
});

test('ゲート: 予約のキャンセルは、お客様の「はい」の直後だけ実行できる', async () => {
  const llm = new ScriptedLlm();
  const o = orch({ llm });
  llm.setNext({ tools: [{ name: 'cancel_appointment', input: { customer_name: '山田' } }], say: 'キャンセルいたしました。' });
  await o.handleUserUtteranceStream('予約をキャンセルしたいです', () => {});
  assert.equal(o.blockedTools[0]?.reason, 'needs_consent');
  llm.setNext('12月18日の15時のご予約ですね。こちらをキャンセルでよろしいですか。');
  await o.handleUserUtteranceStream('山田です', () => {});
  llm.setNext({ tools: [{ name: 'cancel_appointment', input: { customer_name: '山田' } }], say: 'キャンセルが完了しました。' });
  const before = o.blockedTools.length;
  await o.handleUserUtteranceStream('はい', () => {});
  assert.equal(o.blockedTools.length, before);
});

test('ゲート: 過去の日時や、確認した日時と違う日時では予約しない', async () => {
  const llm = new ScriptedLlm();
  const cal = new FakeCalendar();
  const o = orch({ llm, cal, callerId: '+819011112222' });
  const t = o.tracker!;
  // 確認済みの状態を作る
  t.observeCustomer('予約をお願いします');
  t.observeAi('お名前を伺ってもよろしいでしょうか。'); t.observeCustomer('山田です');
  t.observeAi('ご希望の日にちとお時間はございますか。'); t.observeCustomer('明日の15時');
  t.observeAi('折り返しは、いまおかけのお電話番号でよろしいでしょうか。'); t.observeCustomer('はい');
  t.observeAi(t.summaryText()); t.observeCustomer('はい');
  assert.equal(t.canFinalize().ok, true);
  llm.setNext({ tools: [{ name: 'book_appointment', input: { date: '2026-12-19', time: '15:00' } }], say: '確認いたします。' });
  await o.handleUserUtteranceStream('お願いします', () => {});
  assert.equal(o.blockedTools.at(-1)?.reason, 'datetime_mismatch');
  llm.setNext({ tools: [{ name: 'book_appointment', input: { date: '2026-12-16', time: '15:00' } }], say: '確認いたします。' });
  await o.handleUserUtteranceStream('お願いします', () => {});
  assert.equal(o.blockedTools.at(-1)?.reason, 'past_datetime');
  assert.equal(cal.bookings.length, 0);
});

test('LLM が使えない／空の返答でも、次に聞くべき1問で会話を続ける', async () => {
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 'sim', callId: null }, { llm: null, guard: true, now: () => THU_10AM });
  const r = await o.handleUserUtteranceStream('予約したいんですけど', () => {});
  assert.match(r.reply, /お名前/);
});

test('営業時間外は、実転送が有効でも転送せず折り返しで引き継ぐ', async () => {
  const llm = new ScriptedLlm([FOLLOW]);
  const o = orch({ llm, voiceTransfer: true, callerId: '+819011112222', now: new Date('2026-12-17T12:30:00Z'),
    tenant: { businessHours: HOURS_MON_SAT, humanTransferEnabled: true, transferPhoneNumber: '+819099990000' } });
  const r = await o.handleUserUtteranceStream('担当者と話したいです', () => {});
  assert.equal(r.should_transfer, false);
  assert.match(r.reply, /折り返し/);
});

test('会話ガードを無効（CONVERSATION_GUARD=false 相当）にすると従来の経路', async () => {
  const llm = new ScriptedLlm(['ご用件を承ります。']);
  const o = new ConversationOrchestrator(ctx(), undefined, { tenantId: 'sim', callId: null }, { llm, guard: false, toolRunnerFactory: (s) => new FakeCalendar().runner(s) });
  assert.equal(o.tracker, null);
  const r = await o.handleUserUtteranceStream('こんにちは', () => {});
  assert.equal(r.reply, 'ご用件を承ります。');
  assert.equal(o.handoffMemo(), null);
});

test('引き継ぎメモ: 8項目がそろい、未確認事項が分かる', () => {
  const t = new DialogTracker(ctx(), { now: () => THU_10AM, callerId: '+819011112222' });
  t.observeCustomer('苦情なんですが、対応がひどい');
  const memo = buildHandoffMemo(t.snapshot(), [], THU_10AM);
  const text = formatHandoffMemo(memo);
  for (const h of ['【引き継ぎメモ】', '用件：苦情', 'お名前：', '電話番号：', '希望日時：', '緊急度：高', '要点：', '次アクション：責任者から 090-1111-2222', '未確認事項：電話番号']) {
    assert.ok(text.includes(h), `missing ${h}\n${text}`);
  }
  assert.equal(memo.created_at, '2026-12-17T10:00:00+09:00');
});

// ---------------- シナリオ（npm run sim と同じもの） ----------------

for (const sc of SCENARIOS) {
  test(`シナリオ${sc.id}: ${sc.title}`, async () => {
    const r = await runScenario(sc);
    const ng = r.checks.filter((c) => !c.ok).map((c) => `${c.name}${c.detail ? `（${c.detail}）` : ''}`);
    assert.deepEqual(ng, [], ng.join('\n'));
    assert.ok(r.checks.length >= 8);
    assert.ok(r.memo, '引き継ぎメモが無い');
  });
}
