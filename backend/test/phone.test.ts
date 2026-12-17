import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  speakPhoneNumbers, inspectHeardPhone, phoneHeardNote, createSpeechStreamFilter,
} from '../src/ai/phone.js';
import { ConversationOrchestrator } from '../src/ai/orchestrator.js';
import type { TenantContext } from '../src/types.js';

const MOBILE_KANA = 'ゼロ・キュウ・ゼロ、イチ・ニー・サン・ヨン、ゴー・ロク・ナナ・ハチ';

// ---- 読み上げ側（先頭桁欠けの再現ケース） ----

test('回帰: 読点区切りの復唱「090、1234、5678」も先頭のゼロを含めてカタカナ化する', () => {
  // 修正前は 7桁未満の塊ごとに判定され、数字のまま TTS に渡り「きゅうじゅう…」と読まれていた。
  const out = speakPhoneNumbers('お電話番号は090、1234、5678でお間違いないですか。');
  assert.equal(out, `お電話番号は${MOBILE_KANA}でお間違いないですか。`);
});

test('回帰: 全角・読点区切りでも変換する', () => {
  assert.equal(speakPhoneNumbers('０９０、１２３４、５６７８ですね。'), `${MOBILE_KANA}ですね。`);
});

test('回帰: 固定電話「03、1234、5678」の先頭0も落とさない', () => {
  assert.equal(
    speakPhoneNumbers('03、1234、5678でよろしいですか'),
    'ゼロ・サン、イチ・ニー・サン・ヨン、ゴー・ロク・ナナ・ハチでよろしいですか',
  );
});

test('ハイフン区切り・区切りなしも3-4-4で読む', () => {
  assert.equal(speakPhoneNumbers('090-1234-5678ですね'), `${MOBILE_KANA}ですね`);
  assert.equal(speakPhoneNumbers('09012345678ですね'), `${MOBILE_KANA}ですね`);
});

test('0始まりの短い数字（市外局番だけ等）も先頭0を落とさない', () => {
  assert.equal(speakPhoneNumbers('最初は090ですね'), '最初はゼロ・キュウ・ゼロですね');
});

test('金額・時刻・日付・人数は変換しない', () => {
  for (const s of [
    '査定額は1,500,000円です。',
    '10時、11時、14時が空いています。',
    '09:30からです。',
    '2026年12月17日です。',
    '3名様ですね。',
    '走行距離は120000キロですね。',
    '1、2、3の順です。',
  ]) {
    assert.equal(speakPhoneNumbers(s), s, s);
  }
});

test('ストリーミングで数字が分割されて届いても番号全体を変換する', () => {
  const got: string[] = [];
  const f = createSpeechStreamFilter((t) => got.push(t));
  for (const tok of ['お電話番号は', '09', '0、12', '34、567', '8でよろ', 'しいですか。']) f.push(tok);
  f.flush();
  assert.equal(got.join(''), `お電話番号は${MOBILE_KANA}でよろしいですか。`);
});

test('ストリーミング：金額は分割されても変換しない', () => {
  const got: string[] = [];
  const f = createSpeechStreamFilter((t) => got.push(t));
  for (const tok of ['査定額は1,50', '0,000', '円です。']) f.push(tok);
  f.flush();
  assert.equal(got.join(''), '査定額は1,500,000円です。');
});

// ---- 聞き取り側（STT結果の判定） ----

test('STTで先頭の0が欠けた携帯番号を検知し候補を出す', () => {
  const r = inspectHeardPhone('90-1234-5678です');
  assert.deepEqual(r, { digits: '9012345678', status: 'missing_leading_zero', candidate: '090-1234-5678' });
});

test('STTで先頭の0が欠けた固定番号（03）を検知', () => {
  const r = inspectHeardPhone('3 1234 5678');
  assert.equal(r?.status, 'missing_leading_zero');
  assert.equal(r?.candidate, '03-1234-5678');
});

test('正しい番号はok（携帯11桁・固定10桁・漢数字・カタカナのゼロ）', () => {
  assert.equal(inspectHeardPhone('090-1234-5678')?.status, 'ok');
  assert.equal(inspectHeardPhone('0246-12-3456')?.status, 'ok');
  assert.equal(inspectHeardPhone('〇九〇一二三四五六七八')?.status, 'ok');
  assert.equal(inspectHeardPhone('ゼロ90 1234 5678')?.status, 'ok');
});

test('携帯なのに10桁（途中の桁欠け）は suspicious', () => {
  const r = inspectHeardPhone('090-123-5678');
  assert.equal(r?.status, 'suspicious');
  assert.equal(r?.candidate, null);
});

test('前に別の数（「3、」等）が付いても番号部分を拾う', () => {
  assert.equal(inspectHeardPhone('吉田です、3、090、1234、5678')?.status, 'ok');
});

test('「吉田さん」などの普通の言葉を数字扱いしない／番号が無ければ null', () => {
  assert.equal(inspectHeardPhone('吉田さんにお願いします'), null);
  assert.equal(inspectHeardPhone('10時でお願いします'), null);
});

test('注記：問題なしは null、欠けありは候補と復唱指示を含む', () => {
  assert.equal(phoneHeardNote('09012345678'), null);
  const note = phoneHeardNote('9012345678') ?? '';
  assert.match(note, /090-1234-5678/);
  assert.match(note, /確定せず/);
});

// ---- Orchestrator への組み込み ----

function ctx(): TenantContext {
  return {
    tenantId: 't1', companyName: 'テスト店', industry: null,
    greetingMessage: 'こんにちは', aiTone: 'polite', businessHours: {}, holidaySettings: {},
    humanTransferEnabled: false, transferPhoneNumber: null,
    notificationEmail: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null, faqs: [],
  } as TenantContext;
}

test('Orchestrator: 先頭0欠けの番号にAI向け注記が付き、文字起こしには混ざらない', async () => {
  const o = new ConversationOrchestrator(ctx());
  await o.handleUserUtterance('折り返しの電話番号は90-1234-5678です');
  assert.equal(o.transcript[0].message, '折り返しの電話番号は90-1234-5678です');
  const note = o.aiNotes.get(0) ?? '';
  assert.match(note, /090-1234-5678/);
});

test('Orchestrator: 電話番号の話題でなければ注記しない（管理番号などの誤検知防止）', async () => {
  const o = new ConversationOrchestrator(ctx());
  await o.handleUserUtterance('走行距離は123456789キロくらいです');
  assert.equal(o.aiNotes.size, 0);
});
