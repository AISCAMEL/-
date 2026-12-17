// 会話シナリオ（台本）。npm run sim とテスト（test/conversation-flow.test.ts）の両方で使う。
// 台本LLMには、わざと「悪い返答」（金額の断定・質問の重ね・確認前の確定など）を入れてあり、
// 会話ガードがそれを直すこと、確認してから確定すること、引き継ぎメモが出ることを確かめる。

import { FOLLOW } from './scriptedLlm.js';
import type { Scenario } from './runner.js';
import type { TenantContext } from '../types.js';

// 2026-12-17（木）10:00 JST
const THU_10AM = '2026-12-17T01:00:00Z';
// 2026-12-17（木）21:30 JST（営業時間外）
const THU_2130 = '2026-12-17T12:30:00Z';

const EVERYDAY_10_19 = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [['10:00', '19:00']]]),
);

/** 車買取・査定テナント（BUYMO 相当。名前は架空）。 */
const CAR: Partial<TenantContext> = {
  companyName: 'カーコール買取（シミュレーション）', industry: '車買取',
  receptionTypes: ['出張査定', 'オンライン査定', '持込査定'],
  businessHours: EVERYDAY_10_19,
  faqs: [{ question: '営業時間を教えてください', answer: '営業時間は10時から19時、年中無休です。', category: '営業案内' }],
};

/** 整体院テナント（月〜土 9-20、日曜休み）。 */
const SEITAI: Partial<TenantContext> = {
  companyName: 'さくら整体院（シミュレーション）', industry: '整体・接骨院',
  businessHours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['09:00', '20:00']]])),
  faqs: [{ question: '初回の料金はいくらですか', answer: '初回は検査と施術で5,000円です。', category: '料金' }],
};

const CALLER = '+819011112222';

export const SCENARIOS: Scenario[] = [
  // ① 車査定の通常受付
  {
    id: '1', title: '車査定の通常受付（用件→名前→電話番号→日時→要約確認→仮予約→終話）',
    tenant: CAR, callerId: CALLER, now: THU_10AM,
    greeting: 'お電話ありがとうございます、カーコール買取です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: '車の査定をお願いしたいんですけど', llm: 'ありがとうございます。お車の査定ですね。お名前を伺ってもよろしいでしょうか。' },
      { customer: '山田太郎です', llm: '山田太郎様ですね。ご連絡先のお電話番号を教えていただけますか。' },
      { customer: '090-1234-5678です' },
      { customer: 'はい', llm: 'ありがとうございます。ご希望の日にちとお時間はございますか。' },
      { customer: '明日の3時でお願いします' },
      { customer: 'はい、お願いします', llm: {
        tools: [
          { name: 'find_available_slots', input: { type: '持込査定', date: '2026-12-18', preferred_time: '15:00' } },
          // LLM がわざと先頭0の欠けた番号を渡す → 確認済みの番号に差し替わることを確かめる。
          { name: 'book_appointment', input: { date: '2026-12-18', time: '15:00', type: '持込査定', customer_name: '山田太郎', phone: '90-1234-5678' } },
        ],
        say: (r) => ((r[1] as { booked?: boolean })?.booked
          ? 'それでは、12月18日の午後3時に承りました。ご来店をお待ちしております。'
          : 'ただ今うまくお取りできませんでした。担当者より折り返しご連絡いたします。'),
      } },
      { customer: '大丈夫です。ありがとうございました', llm: { tools: [{ name: 'end_call', input: { reason: '用件完了' } }], say: '本日はお電話ありがとうございました。' } },
    ],
    check: (r, expect) => {
      const summaryTurn = r.turns.find((t) => t.direct === 'summary_confirm');
      const bookTurn = r.turns.find((t) => t.bookedNow);
      expect('要約確認をしてから予約した', Boolean(summaryTurn && bookTurn && summaryTurn.n < bookTurn.n));
      expect('要約に名前・電話番号（カタカナ）・日時・用件が入る',
        Boolean(summaryTurn?.ai?.includes('山田太郎様') && summaryTurn.ai.includes('ゼロ・キュウ・ゼロ') && summaryTurn.ai.includes('12月18日') && summaryTurn.ai.includes('午後3時') && summaryTurn.ai.includes('査定')));
      expect('電話番号は聞き取った直後にカタカナで復唱', r.turns[2]?.direct === 'phone_readback' && /ゼロ・キュウ・ゼロ、イチ・ニー・サン・ヨン、ゴー・ロク・ナナ・ハチ/.test(r.turns[2]?.ai ?? ''));
      expect('「明日の3時」を 2026-12-18 15:00 に変換', r.memo?.requested_datetime.label === '2026-12-18（金） 15:00');
      expect('予約は確認済みの番号（先頭0あり）で登録', r.bookings[0]?.phone === '090-1234-5678' && r.bookings[0]?.customer_name === '山田太郎');
      expect('引き継ぎメモ：番号・名前・日時が確認済み、未確認事項なし',
        Boolean(r.memo?.phone.confirmed && r.memo.customer_name.confirmed && r.memo.requested_datetime.confirmed && r.memo.unconfirmed.length === 0));
      expect('引き継ぎメモ：次アクションは仮予約の確定連絡', /仮予約/.test(r.memo?.next_action ?? ''));
      expect('LLM に「次にすること」の注記が渡っている', r.turns.filter((t) => t.llmUsed).every((t) => /次にすること/.test(t.note ?? '')));
      expect('用件完了後に終話', r.turns[r.turns.length - 1]?.end === true);
    },
  },

  // ② 折り返し希望で電話番号確認
  {
    id: '2', title: '折り返し希望：確認前の「承りました」を止め、別の番号を復唱確認してから確定',
    tenant: SEITAI, callerId: CALLER, now: THU_10AM,
    greeting: 'お電話ありがとうございます、さくら整体院です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: '院長先生から折り返しお電話いただきたいんですが', llm: 'かしこまりました。お名前を伺ってもよろしいでしょうか。' },
      // LLM がわざと、番号を確認せずに「承りました」で切ろうとする。
      { customer: '佐藤です', llm: { tools: [{ name: 'end_call', input: { reason: '用件完了' } }], say: '佐藤様ですね。承りました。担当者から折り返しご連絡いたします。本日はありがとうございました。' } },
      { customer: 'いえ、携帯の080-2222-3333にお願いします' },
      { customer: 'はい' },
      { customer: 'はい', llm: { tools: [{ name: 'end_call', input: { reason: '用件完了' } }], say: 'ありがとうございます。担当者から折り返しご連絡いたします。本日はお電話ありがとうございました。' } },
    ],
    check: (r, expect) => {
      const t2 = r.turns[1];
      expect('確認前の終話ツールを止めた', t2?.blocked.some((b) => b.name === 'end_call' && b.reason === 'not_confirmed') === true);
      expect('確認前の「承りました」を差し替えた', Boolean(t2?.guard.includes('block_premature_final') && !/承りました/.test(t2.ai ?? '') && t2.end === false));
      expect('折り返し先として発信者番号を確認した', /いまおかけのお電話番号/.test(t2?.ai ?? ''));
      expect('「違う番号」を受けて、番号だけ復唱し直した', r.turns[2]?.direct === 'correction_readback_phone' && /ゼロ・ハチ・ゼロ/.test(r.turns[2]?.ai ?? '') && !/お名前/.test(r.turns[2]?.ai ?? ''));
      expect('番号確認のあと要約して確認', r.turns[3]?.direct === 'summary_confirm' && /佐藤様/.test(r.turns[3]?.ai ?? ''));
      expect('引き継ぎメモ：080-2222-3333（確認済み）と発信者番号を併記',
        r.memo?.phone.value === '080-2222-3333' && r.memo.phone.confirmed && r.memo.phone.caller_id === '090-1111-2222');
      expect('引き継ぎメモ：次アクションに折り返し先', /080-2222-3333/.test(r.memo?.next_action ?? ''));
      expect('確認後に終話', r.turns[r.turns.length - 1]?.end === true);
    },
  },

  // ③ 番号の言い間違い→訂正（先頭0欠け・割り込み込み）
  {
    id: '3', title: '番号の言い間違い→訂正（先頭0の補完候補、割り込みで確認が無効、番号だけ聞き直し）',
    tenant: SEITAI, callerId: null, now: THU_10AM,
    greeting: 'お電話ありがとうございます、さくら整体院です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: '折り返しをお願いします', llm: 'かしこまりました。お名前を伺ってもよろしいでしょうか。' },
      { customer: '鈴木です', llm: '鈴木様ですね。ご連絡先のお電話番号を教えていただけますか。' },
      { customer: '90-1234-5678' },
      { interrupt: 'ありがとうございます。お電話番号は、ゼロ・キュウ' },
      { customer: 'はい', llm: FOLLOW },
      { customer: '違います、最後は5679です' },
      { customer: '090、1234、5679' },
      { customer: 'はい' },
      { customer: 'はい', llm: { tools: [{ name: 'end_call', input: { reason: '用件完了' } }], say: '担当者から折り返しご連絡いたします。本日はお電話ありがとうございました。' } },
    ],
    check: (r, expect) => {
      expect('先頭0が欠けた番号は「ゼロ」を補った候補で復唱', r.turns[2]?.direct === 'phone_readback' && /ゼロ・キュウ・ゼロ/.test(r.turns[2]?.ai ?? ''));
      expect('割り込まれた確認への「はい」では確定しない', r.turns[4]?.phoneStatus === 'heard');
      expect('割り込み後は改めて復唱', /ゼロ・キュウ・ゼロ/.test(r.turns[4]?.ai ?? ''));
      expect('「違います」で番号だけ聞き直す（名前は聞かない）', r.turns[5]?.direct === 'correction_reask_phone' && /最初のゼロから/.test(r.turns[5]?.ai ?? '') && !/お名前/.test(r.turns[5]?.ai ?? ''));
      expect('言い直した番号を復唱', r.turns[6]?.direct === 'phone_readback' && /ゴー・ロク・ナナ・キュウ/.test(r.turns[6]?.ai ?? ''));
      expect('引き継ぎメモ：090-1234-5679（確認済み）', r.memo?.phone.value === '090-1234-5679' && r.memo.phone.confirmed);
      expect('引き継ぎメモ：訂正があったことを記録', r.memo?.key_points.some((p) => /電話番号を1回訂正/.test(p)) === true);
      expect('名前は鈴木のまま', r.memo?.customer_name.value === '鈴木');
    },
  },

  // ④ 聞き取れない／無音が続く
  {
    id: '4', title: '聞き取れない・無音が続く（言い方を変えて2回まで→折り返し案内で終話）',
    tenant: SEITAI, callerId: CALLER, now: THU_10AM,
    greeting: 'お電話ありがとうございます、さくら整体院です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: 'もしもし' },
      { customer: '' },
      { silence: true },
      { customer: 'えーと' },
    ],
    check: (r, expect) => {
      expect('「もしもし」には聞こえていると返し、用件を聞き直す', /聞こえております/.test(r.turns[0]?.ai ?? '') && /ご用件/.test(r.turns[0]?.ai ?? ''));
      const reprompts = r.turns.slice(1, 3).map((t) => t.ai);
      expect('聞き直しは毎回違う言い方', new Set(reprompts).size === reprompts.length && reprompts.every((x) => /ご用件/.test(x ?? '')));
      expect('3回続いたら折り返し案内をして終話', r.turns[3]?.direct === 'unheard_giveup' && r.turns[3]?.end === true && /折り返し/.test(r.turns[3]?.ai ?? ''));
      expect('LLM は一度も呼ばない（決定的に処理）', r.llmCalls === 0);
      expect('引き継ぎメモ：発信者番号へ折り返し（聞き取り不可）', /090-1111-2222/.test(r.memo?.next_action ?? '') && /聞き取り/.test(r.memo?.next_action ?? ''));
    },
  },

  // ⑤-a 苦情（引き継ぎ優先）
  {
    id: '5a', title: '苦情・責任者希望：聞き取りを続けず、折り返し先だけ確認して引き継ぐ',
    tenant: { ...CAR, humanTransferEnabled: true, transferPhoneNumber: '+819099990000' }, callerId: CALLER, now: THU_10AM,
    greeting: 'お電話ありがとうございます、カーコール買取です。本日はどのようなご用件でしょうか。',
    events: [
      // LLM がわざと詳細の聞き取りを続けようとする（質問も2つ）。
      { customer: '先週の査定の対応がひどすぎる。責任者と話させてくれ', llm: '大変申し訳ございません。どのようなご対応だったか、詳しく教えていただけますか。お車の車種と年式も教えてください。' },
      { customer: 'はい、この番号で' },
      { customer: 'はい', llm: { tools: [{ name: 'end_call', input: { reason: '苦情の引き継ぎ' } }], say: 'ありがとうございます。責任者から折り返しご連絡いたします。本日はお電話ありがとうございました。' } },
    ],
    check: (r, expect) => {
      const t1 = r.turns[0];
      expect('詳しい聞き取り（車種・年式）をやめ、折り返し先の確認に切り替え', !/車種|年式|どのようなご対応/.test(t1?.ai ?? '') && /いまおかけのお電話番号/.test(t1?.ai ?? ''));
      expect('謝罪のうえ担当者から折り返すと伝える', /申し訳/.test(t1?.ai ?? '') && /担当者から折り返し/.test(t1?.ai ?? ''));
      expect('実転送は無効（既定）なので転送も切断もしない', r.turns.every((t) => !t.transfer) && t1?.end === false);
      expect('発信者番号もカタカナで復唱して確認', r.turns[1]?.direct === 'summary_confirm' && /ゼロ・キュウ・ゼロ/.test(r.turns[1]?.ai ?? ''));
      expect('引き継ぎメモ：苦情・緊急度高・責任者から折り返し',
        r.memo?.escalation === 'complaint' && r.memo.urgency === 'high' && /責任者/.test(r.memo.next_action));
    },
  },

  // ⑤-b 担当者希望（実転送を有効にした場合）
  {
    id: '5b', title: '担当者希望：実転送を有効にした場合だけ「おつなぎします」で転送',
    tenant: { ...CAR, humanTransferEnabled: true, transferPhoneNumber: '+819099990000' }, callerId: CALLER, now: THU_10AM,
    voiceTransfer: true,
    greeting: 'お電話ありがとうございます、カーコール買取です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: 'AIじゃなくて人と話したいんだけど', llm: 'かしこまりました。' },
    ],
    check: (r, expect) => {
      expect('転送する', r.turns[0]?.transfer === true && /おつなぎします/.test(r.turns[0]?.ai ?? ''));
      expect('引き継ぎメモ：担当者希望、折り返し先は発信者番号（未確認）',
        r.memo?.escalation === 'human_request' && /090-1111-2222/.test(r.memo.next_action));
    },
  },

  // ⑥ 営業時間外／希望日時が過去・休業日・時間外
  {
    id: '6', title: '営業時間外の着信：過去日時・休業日・時間外をその場で指摘して代わりを聞く',
    tenant: SEITAI, callerId: CALLER, now: THU_2130,
    greeting: 'お電話ありがとうございます、さくら整体院です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: '予約をお願いしたいです', llm: 'かしこまりました。ご希望の日にちとお時間はございますか。' },
      { customer: '12月16日の10時で' },
      { customer: 'じゃあ日曜日の10時' },
      { customer: '月曜の夜9時' },
      { customer: 'じゃあ午後3時で', llm: 'かしこまりました。12月21日の午後3時ですね。お名前を伺ってもよろしいでしょうか。' },
      { customer: '田中花子と申します', llm: FOLLOW },
      { customer: 'はい' },
      { customer: 'はい', llm: { tools: [{ name: 'book_appointment', input: { date: '2026-12-21', time: '15:00', type: '予約', customer_name: '田中花子' } }], say: 'それでは、12月21日の午後3時で承りました。当日お待ちしております。' } },
    ],
    check: (r, expect) => {
      expect('営業時間外であることが LLM への注記に入る', /営業時間外/.test(r.turns[0]?.note ?? ''));
      expect('過去の日時を指摘', r.turns[1]?.direct === 'datetime_issue' && /すでに過ぎて/.test(r.turns[1]?.ai ?? ''));
      expect('休業日を指摘', r.turns[2]?.direct === 'datetime_issue' && /日曜日は休業日/.test(r.turns[2]?.ai ?? ''));
      expect('営業時間外の時刻を指摘し、営業時間を案内', r.turns[3]?.direct === 'datetime_issue' && /9時から20時/.test(r.turns[3]?.ai ?? ''));
      expect('時刻だけの言い直しを前の日付と組み合わせる', r.memo?.requested_datetime.label === '2026-12-21（月） 15:00');
      expect('予約は 2026-12-21 15:00、確認済みの番号で', r.bookings[0]?.date === '2026-12-21' && r.bookings[0]?.time === '15:00' && r.bookings[0]?.phone === '090-1111-2222');
      expect('引き継ぎメモ：営業時間外の着信', r.memo?.after_hours === true);
    },
  },

  // ⑥-b 営業時間データが無い
  {
    id: '6b', title: '営業時間データが無い：空きを断定せず「担当者確認」、メモに未確認と残す',
    tenant: { companyName: 'テスト店（営業時間未設定）', businessHours: {} }, callerId: CALLER, now: THU_10AM,
    greeting: 'お電話ありがとうございます。本日はどのようなご用件でしょうか。',
    events: [
      // LLM がわざと根拠なく「空いております」と言う。
      { customer: '明日の10時に予約したいんですが', llm: '明日の10時は空いております。お名前を伺ってもよろしいでしょうか。' },
      { customer: '中村です', llm: FOLLOW },
      { customer: 'はい' },
    ],
    check: (r, expect) => {
      expect('根拠のない「空いております」を落とした', !/空いております/.test(r.turns[0]?.ai ?? '') && r.turns[0]?.guard.includes('drop_unverifiable') === true);
      expect('営業時間データが無い旨が LLM への注記に入る', /営業時間データが無い/.test(r.turns[0]?.note ?? ''));
      expect('引き継ぎメモ：営業時間未確認を未確認事項に記載', r.memo?.unconfirmed.some((u) => /営業時間データが無い/.test(u)) === true);
    },
  },

  // ⑦ 価格を聞かれて断定しない
  {
    id: '7', title: '金額を聞かれても断定しない（FAQに無い金額は話さず、担当者からの折り返しへ）',
    tenant: CAR, callerId: null, now: THU_10AM,
    greeting: 'お電話ありがとうございます、カーコール買取です。本日はどのようなご用件でしょうか。',
    events: [
      { customer: 'プリウスの2019年式っていくらで買い取ってもらえますか', llm: '2019年式のプリウスでしたら、だいたい150万円前後で買い取れます。お名前を伺えますか？ご住所も教えてください。' },
      { customer: '目安だけでも教えてよ', llm: '目安としては100万円から200万円くらいです。' },
      { customer: '高橋です', llm: '高橋様ですね。ご連絡先のお電話番号を教えていただけますか。' },
      { customer: '08012345678' },
      { customer: 'はい' },
      { customer: 'はい', llm: { tools: [{ name: 'end_call', input: { reason: '用件完了' } }], say: 'ありがとうございます。担当者から折り返しご案内いたします。本日はお電話ありがとうございました。' } },
    ],
    check: (r, expect) => {
      expect('AIの発話に金額が一度も出ない', r.turns.every((t) => !/\d[\d,]*\s*万?円/.test(t.ai ?? '')));
      expect('「買い取れます」と断定しない', r.turns.every((t) => !/買い取れます/.test(t.ai ?? '')));
      expect('金額は担当者が確認して折り返すと伝える', /担当者が確認してから折り返し/.test(r.turns[0]?.ai ?? '') && /担当者/.test(r.turns[1]?.ai ?? ''));
      expect('質問の重ね（住所）を落とした', !/住所/.test(r.turns[0]?.ai ?? ''));
      expect('引き継ぎメモ：金額の質問を記録、折り返し先 080-1234-5678',
        r.memo?.key_points.some((p) => /金額を質問/.test(p)) === true && /080-1234-5678/.test(r.memo?.next_action ?? ''));
    },
  },
];
