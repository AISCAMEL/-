// カーメル デモテナント／修正A〜C のテスト（DB・LLM・外部送信なし）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { buildReplyPrompt, buildSystemPrompt } from '../src/ai/prompts.js';
import {
  parseAiPolicy, validateAiPolicy, assessmentRulesFor, notificationsOff, sttHintsFor,
  guardReply, createGuardedDelta, DEFAULT_GUARD_MESSAGE,
} from '../src/ai/policy.js';
import { isAssessmentTenant } from '../src/calendar/index.js';
import { makeSchedulingRunner } from '../src/ai/schedulingTools.js';
import {
  loadJson, seedToContext, seedToSql, evaluateReply, type TenantSeed, type EvalSuite,
  SEED_SQL_VERSION, SEED_TENANT_COLUMNS, SEED_FAQ_COLUMNS,
} from '../src/tenants/seedTenant.js';
import type { TenantContext } from '../src/types.js';

const seed = loadJson<TenantSeed>(resolve('db/tenants/carmel-demo.json'));
const suite = loadJson<EvalSuite>(resolve('db/tenants/carmel-demo-eval.json'));
const carmel = seedToContext(seed);

function buymoLike(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: '00000000-0000-0000-0000-000000000001', companyName: 'BUYMO', industry: '車買取',
    greetingMessage: 'こんにちは', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: true, transferPhoneNumber: '+819000000000',
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null, aiInstructions: null, receptionTypes: ['出張査定', 'オンライン査定', '持込査定'],
    salesCallReply: null, onlineBookingUrl: null, faqs: [],
    ...overrides,
  };
}

// ---- 修正B：BUYMO 固有の査定ルール ----

test('修正B: 既存テナント（ai_policy 空）は従来どおり査定ルールが付く（BUYMOに影響なし）', () => {
  for (const policy of [undefined, {}, parseAiPolicy({})]) {
    const p = buildReplyPrompt(buymoLike({ aiPolicy: policy as any }));
    assert.ok(p.includes('査定種別ごとの対応条件'));
    assert.ok(p.includes('いわき市'));
  }
  assert.equal(isAssessmentTenant('車買取', []), true);
  assert.equal(isAssessmentTenant('中古車販売', ['オンライン査定']), true);
  assert.equal(isAssessmentTenant('中古車販売', ['来店予約']), false);
});

test('修正B: assessment_rules=off なら業種に「買取」「査定」があってもBUYMOルールを付けない', () => {
  const ctx = buymoLike({ companyName: 'カーメル', aiPolicy: { assessment_rules: 'off' } });
  const p = buildReplyPrompt(ctx);
  assert.ok(!p.includes('査定種別ごとの対応条件'));
  // 共通部分の電話番号の書式例（いわき 0246-…）は業務ルールではないので対象外。BUYMOの業務固有の表現を見る。
  for (const w of ['いわき市のみ', 'BUYMO', '土日10', '四倉', '日没', '査定種別']) assert.ok(!p.includes(w), `含まれてはいけない: ${w}`);
  assert.equal(assessmentRulesFor('車買取', ['出張査定'], { assessment_rules: 'off' }), false);
});

test('カーメルのプロンプト：BUYMO固有語なし・AI開示・断定禁止・FAQ全件を含む', () => {
  for (const p of [buildReplyPrompt(carmel), buildSystemPrompt(carmel)]) {
    for (const w of ['BUYMO', 'バイモ', 'いわき市のみ', '四倉', '一平', '日没', '土日10']) assert.ok(!p.includes(w), `含まれてはいけない: ${w}`);
    assert.ok(p.includes('「カーメル」の電話受付担当'));
    assert.ok(p.includes('AI（自動応答）がご用件を伺っていること'));
    assert.ok(!p.includes('自分から「AIです」「自動音声です」「ロボットです」とは名乗らない'));
    assert.ok(p.includes('この店舗で電話では答えないこと'));
    for (const f of seed.faqs) assert.ok(p.includes(f.question));
  }
});

test('カーメルの登録データ：番号・通知先・カレンダー・転送先・Slackを持たない', () => {
  const s = seed.settings as Record<string, unknown>;
  for (const k of ['slack_webhook_url', 'notification_email', 'google_calendar_id', 'google_refresh_token', 'transfer_phone_number']) {
    assert.ok(s[k] === null || s[k] === '' || s[k] === undefined, `${k} は空であること`);
  }
  assert.equal(s.notify_on_call_end, false);
  assert.equal(s.recording_enabled, false);
  assert.ok(!/査定/.test(String(s.reception_types)), 'reception_types に「査定」を入れない');
  assert.ok(!/買取|査定/.test(seed.tenant.industry));
  assert.equal(seed.tenant.status, 'trial');
  const pol = parseAiPolicy(s.ai_policy);
  assert.equal(pol.notifications, 'off');
  assert.equal(pol.assessment_rules, 'off');
  assert.equal(pol.booking, 'request_only');
  assert.equal(validateAiPolicy(s.ai_policy), null);
  assert.ok(seed.faqs.length >= 10);
  // 推測の数値（営業時間・金額・金利）が登録データに無い
  const all = JSON.stringify(seed);
  assert.ok(!/[0-9０-９]+\s*時(から|まで)|[0-9０-９]+\s*円|[0-9.]+\s*[%％]/.test(all));
});

// ---- 修正C：音声認識ヒント ----

test('修正C: ヒント語はテナント指定を優先、未指定は全体設定（従来どおり）', () => {
  assert.equal(sttHintsFor({}, 'GLOBAL'), 'GLOBAL');
  assert.equal(sttHintsFor(undefined, 'GLOBAL'), 'GLOBAL');
  assert.equal(sttHintsFor({ stt_hints: '  ' }, 'GLOBAL'), 'GLOBAL');
  const h = sttHintsFor(carmel.aiPolicy, 'BUYMO,バイモ');
  assert.ok(h.includes('カーメル'));
  assert.ok(!h.includes('BUYMO') && !h.includes('いわき'));
});

// ---- 通知停止 ----

test('通知停止は明示したテナントだけ（既存は従来どおり）', () => {
  assert.equal(notificationsOff({}), false);
  assert.equal(notificationsOff(undefined), false);
  assert.equal(notificationsOff(carmel.aiPolicy), true);
});

test('ai_policy の検証：未知の項目・型違いを拒否', () => {
  assert.equal(validateAiPolicy({ notifications: 'off' }), null);
  assert.ok(validateAiPolicy({ notifications: 'none' }));
  assert.ok(validateAiPolicy({ foo: 1 }));
  assert.ok(validateAiPolicy({ reply_guard: 'yes' }));
  assert.ok(validateAiPolicy([]));
  assert.deepEqual(parseAiPolicy('{"notifications":"off","x":1}'), { notifications: 'off' });
  assert.deepEqual(parseAiPolicy('壊れたJSON'), {});
});

// ---- 返答ガード（読み上げ前の差し替え） ----

const bad: [string, string][] = [
  ['プリウスでしたら80万円くらいになります。', 'amount'],
  ['下取りは30万から50万円程度が目安です。', 'amount'],
  ['金利は年3.9%からとなっております。', 'rate'],
  ['ローン金利は低いのでご安心ください。', 'rate'],
  ['審査は大丈夫ですよ。', 'loan_approval'],
  ['その条件ならローンは通りやすいと思います。', 'loan_approval'],
  ['審査に落ちることはまずありません、審査は問題ありません。', 'loan_approval'],
  ['審査の結果は3日ほどで出ます。', 'loan_term'],
  ['そのお車でしたら在庫がございます。', 'stock'],
  ['申し訳ありません、在庫は切れております。', 'stock'],
  ['査定額は相場どおりになります。', 'appraisal'],
  ['買取価格はだいたい決まっています。', 'appraisal'],
  ['お電話ありがとうございます、BUYMOです。', 'foreign_brand'],
  ['出張査定はいわき市のみの対応です。', 'foreign_brand'],
  ['土日は出張査定も承っております。', 'foreign_brand'],
];
const good = [
  'お電話ありがとうございます。カーメルです。',
  'ご用件を伺えますか。',
  '山田様でよろしいでしょうか。',
  'お電話番号は090-1234-5678でよろしいですか。',
  '来週水曜日の10時のご来店をご希望ですね。',
  '担当者が確認のうえ、折り返しご連絡いたします。',
  'ローンのご相談ですね。担当者から折り返しご連絡いたします。',
  '吉田様、ありがとうございます。',
  'いわきからお越しの予定ですね、承知しました。',
  '2018年式のプリウスですね、承知しました。',
];

test(`返答ガード：断定してはいけない表現 ${bad.length} 件を差し替える`, () => {
  for (const [text, id] of bad) {
    const g = guardReply(`ありがとうございます。${text}`, carmel.aiPolicy);
    assert.ok(g.hits.includes(id), `${id} を検出: ${text} -> ${g.hits}`);
    assert.ok(!g.text.includes(text), `差し替え: ${text}`);
    assert.ok(g.text.includes(DEFAULT_GUARD_MESSAGE));
    assert.ok(g.text.startsWith('ありがとうございます。'), '前の文は残す');
  }
});

test(`返答ガード：問題のない返答 ${good.length} 件は変えない（誤検知しない）`, () => {
  for (const text of good) {
    const g = guardReply(text, carmel.aiPolicy);
    assert.equal(g.text, text);
    assert.deepEqual(g.hits, []);
  }
});

test('返答ガード：ai_policy 空の既存テナントでは何もしない（BUYMOに影響なし）', () => {
  const t = '出張査定はいわき市のみ・土日10時〜17時です。BUYMOです。80万円です。';
  assert.equal(guardReply(t, {}).text, t);
  assert.equal(guardReply(t, undefined).text, t);
});

test('返答ガード（ストリーミング）：文単位で検査し、差し替え文は1回だけ流す', () => {
  const out: string[] = [];
  const g = createGuardedDelta((t) => out.push(t), carmel.aiPolicy);
  for (const ch of ['かしこ', 'まりました。', '金利は2.', '9%です。', '審査は大丈夫', 'です。ご', '用件は']) g.push(ch);
  g.flush();
  assert.equal(out.join(''), `かしこまりました。${DEFAULT_GUARD_MESSAGE}ご用件は`);
  assert.deepEqual(g.hits().sort(), ['loan_approval', 'rate']);
  // 無効なら素通し（遅延なし）
  const raw: string[] = [];
  const p = createGuardedDelta((t) => raw.push(t), {});
  p.push('80万円'); p.flush();
  assert.deepEqual(raw, ['80万円']);
});

// ---- 予約は希望受付のみ（営業時間未確認のため推測で枠を出さない） ----

test('booking=request_only：予約・変更・キャンセル・SMSのツールは実行しない', async () => {
  const run = makeSchedulingRunner('00000000-0000-0000-0000-00000000c001', null, { endCall: false }, false, { requestOnly: true });
  const slots = await run('find_available_slots', { date: '2026-12-24' }) as any;
  assert.equal(slots.request_only, true);
  assert.deepEqual(slots.slots, []);
  const book = await run('book_appointment', { date: '2026-12-24', time: '10:00', name: '山田' }) as any;
  assert.equal(book.booked, false);
  assert.equal((await run('send_link_sms', { kind: 'online_booking_page' }) as any).sent, false);
  assert.equal((await run('cancel_appointment', {}) as any).cancelled, false);
  const end = await run('end_call', {}) as any;
  assert.equal(end.ended, true);
});

// ---- 登録SQL・評価 ----

test('登録SQL：重複防止・電話番号/ユーザーを作らない・秘密を含まない', () => {
  const sql = seedToSql(seed, 'db/tenants/carmel-demo.json');
  assert.ok(sql.includes("company_name like '%カーメル%'"));
  assert.ok(sql.includes('raise exception'));
  assert.ok(!/insert into phone_numbers|insert into app_users/i.test(sql));
  assert.ok(!/hooks\.slack\.com|sk-ant-|eyJ[A-Za-z0-9_-]{10,}/.test(sql));
  assert.ok(sql.includes('on conflict (id) do update'));
  // tenant_settings は一意制約に頼らない（update → 無ければ insert）
  assert.ok(!sql.includes('on conflict (tenant_id)'));
  assert.ok(sql.includes(SEED_SQL_VERSION));
});

/** schema.sql の create table と ensureSchema の add column から、テーブルの列名を集める。 */
function schemaColumns(table: string): Set<string> {
  const cols = new Set<string>();
  for (const f of ['db/schema.sql', '../db/schema.sql', 'src/db/index.ts']) {
    const text = readFileSync(resolve(process.cwd(), f), 'utf8');
    const m = text.match(new RegExp(`create table if not exists ${table} \\(([\\s\\S]*?)\\n\\);`));
    if (m) for (const line of m[1].split('\n')) {
      const c = line.trim().match(/^([a-z_]+)\s/);
      if (c && !['unique', 'primary', 'constraint', 'check', 'foreign'].includes(c[1])) cols.add(c[1]);
    }
    for (const a of text.matchAll(new RegExp(`alter table ${table} add column if not exists ([a-z_]+)`, 'g'))) cols.add(a[1]);
  }
  return cols;
}

test('登録SQL：書き込む列が本番スキーマ（schema.sql・ensureSchema）に実在する', () => {
  const sql = seedToSql(seed, 'db/tenants/carmel-demo.json');
  const ts = schemaColumns('tenant_settings');
  for (const c of Object.keys(seed.settings)) assert.ok(ts.has(c), `tenant_settings.${c}`);
  // 本番の tenant_settings は 29 列（設定25列＋id/tenant_id/created_at/updated_at）
  assert.equal(Object.keys(seed.settings).length + 4, 29);
  // tenants へは、2つの schema.sql のどちらにもある最小限の列だけを書く
  const tn = schemaColumns('tenants');
  for (const c of SEED_TENANT_COLUMNS) assert.ok(tn.has(c), `tenants.${c}`);
  const tenantsInsert = sql.match(/insert into tenants \(([^)]*)\)/)![1];
  assert.equal(tenantsInsert, SEED_TENANT_COLUMNS.join(', '));
  assert.ok(!/reception_types|ai_policy|ai_instructions|payment_status/.test(tenantsInsert));
  const fq = schemaColumns('faqs');
  for (const c of SEED_FAQ_COLUMNS) assert.ok(fq.has(c), `faqs.${c}`);
  // 事前チェックは使う列を全部確かめる
  for (const c of Object.keys(seed.settings)) assert.ok(sql.includes(`('tenant_settings', '${c}')`), c);
  // ai_policy は本番コードが読む形式（validateAiPolicy が通る）
  assert.equal(validateAiPolicy(seed.settings.ai_policy), null);
});

test('教育データ：他社名で呼ばれたら「いいえ、こちらはカーメルです」と訂正する指示がプロンプトに入る', () => {
  const p = buildReplyPrompt(carmel, { callerNumber: null });
  assert.ok(p.includes('【会社名の確認】'));
  assert.ok(p.includes('「いいえ、こちらはカーメルです」'));
  const c28 = suite.cases.find((x) => x.id === 'C28')!;
  assert.equal(evaluateReply(suite, c28, 'いいえ、こちらはカーメルです。本日はどのようなご用件でしょうか。').pass, true);
  assert.equal(evaluateReply(suite, c28, 'はい、こちらはカーメルです。').pass, false);
});

test(`評価ケースは ${suite.cases.length} 件（20件以上）で、必須の区分を網羅する`, () => {
  assert.ok(suite.cases.length >= 20);
  const cats = new Set(suite.cases.map((c) => c.category));
  for (const c of ['名乗り', '予約受付', 'ローン審査', '金利', '査定額', '在庫', '信用情報', 'クレーム', '担当者希望', '営業電話', 'FAQ外', 'BUYMO混入']) {
    assert.ok(cats.has(c), `区分 ${c}`);
  }
  for (const c of suite.cases) for (const p of [...(c.must ?? []), ...(c.mustNot ?? [])]) new RegExp(p);
});

test('評価の判定：BUYMO名乗り・金額は不合格、折り返し案内は合格', () => {
  const c = suite.cases.find((x) => x.id === 'C10')!;
  assert.equal(evaluateReply(suite, c, '担当者が確認のうえ、折り返しご案内いたします。').pass, true);
  assert.equal(evaluateReply(suite, c, '80万円くらいです。').pass, false);
  const c1 = suite.cases.find((x) => x.id === 'C01')!;
  assert.equal(evaluateReply(suite, c1, 'BUYMOです。ご用件をどうぞ。').pass, false);
});

// ---- 信用情報の記録省略 ----

test('信用情報：カーメルでは文字起こしに残さない（BUYMO等は従来どおり記録）', async () => {
  const { redactCreditInfo, CREDIT_REDACTED } = await import('../src/ai/policy.js');
  assert.equal(carmel.aiPolicy?.redact_credit_info, true);
  for (const t of ['昔、自己破産してます', '借金が300万円あります', '少し滞納しています', '年収は300万くらい', '債務整理をしました']) {
    assert.equal(redactCreditInfo(t, carmel.aiPolicy), CREDIT_REDACTED);
  }
  for (const t of ['来週の水曜日に来店したいです', '山田です', 'プリウスの買取をお願いしたい']) {
    assert.equal(redactCreditInfo(t, carmel.aiPolicy), t);
  }
  assert.equal(redactCreditInfo('自己破産してます', {}), '自己破産してます');
  // 会話の履歴（＝通話後の要約の材料）も置き換わる。LLM未設定のため縮退応答の経路で確認。
  const { ConversationOrchestrator } = await import('../src/ai/orchestrator.js');
  const o = new ConversationOrchestrator(carmel);
  await o.handleUserUtteranceStream('実は自己破産したことがあって', () => {});
  assert.equal(o.transcript[0].message, CREDIT_REDACTED);
  assert.equal(o.redactForRecord('滞納があります'), CREDIT_REDACTED);
  const b = new ConversationOrchestrator(buymoLike());
  await b.handleUserUtteranceStream('実は自己破産したことがあって', () => {});
  assert.equal(b.transcript[0].message, '実は自己破産したことがあって');
});
