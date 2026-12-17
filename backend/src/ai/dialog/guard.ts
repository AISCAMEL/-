// AIの返答を、お客様に話す前に決定的にチェック・修正する（出力ガードレール）。
//
// - 1回の発話で質問は1つだけ（2つ目以降の質問文は落とす）。
// - 根拠データ（FAQ・ツール結果）の無い金額・在庫・空き・買取可否などの断定を落とし、担当者確認に倒す。
// - 必要な確認（要約の「はい」）が取れていないのに「承りました」等で確定する文を落とし、確認文に差し替える。
// - 電話番号を聞き取った直後なのに復唱していなければ、復唱確認に差し替える。
// - 同じ質問を上限回数以上くり返す・直前とまったく同じ文を言う、を防ぐ。
// - 不要な個人情報（生年月日・カード番号など）を聞く文を落とす。
// - 専門用語を平易な言葉に置き換える。

import type { TenantContext } from '../../types.js';
import { speakPhoneNumbers } from '../phone.js';
import { DialogTracker, splitSentences, isQuestionSentence, type CustomerObservation } from './tracker.js';
import { PLAIN_WORDS, PRICE_REPLY, UNVERIFIABLE_REPLY, AVAILABILITY_REPLY, INJURY_SAFETY, ACCIDENT_SAFETY, HANDOFF_OPENERS } from './phrases.js';

export interface TurnToolInfo {
  /** このターンで実行されたツール名。 */
  called: Set<string>;
  /** find_available_slots が空き枠を返したか。 */
  slotsFound: boolean;
  /** book_appointment が成功したか。 */
  booked: boolean;
  /** cancel / reschedule が成功したか。 */
  managed: boolean;
}

export function emptyToolInfo(): TurnToolInfo {
  return { called: new Set(), slotsFound: false, booked: false, managed: false };
}

export interface GuardResult {
  text: string;
  /** 何を直したか（ログ・テスト用）。 */
  actions: string[];
}

const AMOUNT_RE = /([0-9０-９][0-9０-９,，.]*\s*(?:円|万円|万|千円))|([一二三四五六七八九十百千]+万円)/g;
const UNVERIFIABLE_ASSERT_RE = /(買い?取れます|買取(?:でき|可能|いたせ)ます|お値段(?:が)?(?:つき|付き)ます|高く(?:買|売)(?:い取|れ)|在庫(?:が|は)?(?:ございます|あります)|空いて(?:おります|います|ございます)|空きがございます|ご来店いただけます|今からお越しいただいて大丈夫|対応(?:でき|可能)(?:です|ます)|直せます|治ります|必ず(?:高く|お値段))/;
const AVAILABILITY_RE = /(空いて(?:おります|います|ございます)|空きがございます|ご来店いただけます)/;
const SENSITIVE_Q_RE = /(生年月日|ご年齢|マイナンバー|クレジットカード|カード番号|口座番号|暗証番号|パスワード|メールアドレス|保険証の番号|免許証の番号)/;
const FINAL_CLAIM_RE = /(承りました|受け付けました|受付いたしました|確定(?:いたし|し)ました|お取りしました|登録(?:いたし|し)ました|お待ちしております)/;
const FAREWELL_RE = /(ありがとうございました|失礼いたします|失礼します)/;
const CALLBACK_PROMISE_RE = /(折り返し|ご連絡)(?:を)?(?:いたします|します|させていただきます|差し上げます)/;
const KANA_READBACK_RE = /(?:ゼロ|イチ|ニー|サン|ヨン|ゴー|ロク|ナナ|ハチ|キュウ)・/;
const ASK_SLOT_RE: [('name' | 'phone' | 'datetime' | 'request'), RegExp][] = [
  ['phone', /(電話番号|お電話番号|ご連絡先|番号を)/],
  ['name', /(お名前|ご氏名|お名字)/],
  ['datetime', /(ご希望の(?:日|お日にち|日時|時間|お時間)|何日|何時|いつ頃|ご都合|日にち)/],
  ['request', /(ご用件|どのような(?:ご用件|ことで|内容))/],
];

function norm(s: string): string {
  return s.replace(/[\s、。！？!?]/g, '');
}

function faqText(ctx: TenantContext): string {
  return (ctx.faqs ?? []).map((f) => `${f.question} ${f.answer}`).join('\n');
}

/** 金額表記がFAQに書かれているか（FAQの金額は答えてよい）。 */
function amountsSupported(sentence: string, faq: string): boolean {
  const amounts = sentence.match(AMOUNT_RE) ?? [];
  if (amounts.length === 0) return true;
  const f = faq.replace(/[\s,，]/g, '');
  return amounts.every((a) => f.includes(a.replace(/[\s,，]/g, '')));
}

/**
 * AIの返答を検査・修正する。tracker はこのターンのお客様発話を観察済みであること。
 */
export function guardReply(
  raw: string,
  tracker: DialogTracker,
  ctx: TenantContext,
  obs: CustomerObservation,
  tools: TurnToolInfo = emptyToolInfo(),
): GuardResult {
  const actions: string[] = [];
  let text = (raw ?? '').trim();
  for (const [re, rep] of PLAIN_WORDS) {
    if (re.test(text)) { text = text.replace(re, rep); actions.push('plain_words'); }
    re.lastIndex = 0;
  }
  const faq = faqText(ctx);
  const can = tracker.canFinalize();
  const finalizeAllowed = can.ok || tools.booked || tools.managed;

  const kept: string[] = [];
  let questionKept = false;
  let droppedPrice = false;
  let droppedUnverifiable = false;
  let droppedAvailability = false;
  let blockedFinal = false;

  for (const sentence of splitSentences(text)) {
    const s = sentence.trim();
    if (!s) continue;
    // 金額（FAQに無いもの）
    if (AMOUNT_RE.test(s) && !amountsSupported(s, faq) && !/(折り返し|担当)/.test(s)) {
      AMOUNT_RE.lastIndex = 0;
      droppedPrice = true; actions.push('drop_price'); continue;
    }
    AMOUNT_RE.lastIndex = 0;
    // 在庫・空き・買取可否などの断定（ツールで空きを確認した場合の「空いております」は可）
    const um = s.match(UNVERIFIABLE_ASSERT_RE);
    if (um) {
      const isAvail = AVAILABILITY_RE.test(s);
      const supported = (isAvail && tools.slotsFound) || (!isAvail && faq.includes(um[1].slice(0, 2)));
      if (!supported) {
        droppedUnverifiable = true; if (isAvail) droppedAvailability = true;
        actions.push('drop_unverifiable'); continue;
      }
    }
    // 不要な個人情報を聞く質問
    if (isQuestionSentence(s) && SENSITIVE_Q_RE.test(s)) { actions.push('drop_sensitive_question'); continue; }
    // 確認前の確定表現（以降の文もすべて落とす）
    const finalClaim = FINAL_CLAIM_RE.test(s) || (CALLBACK_PROMISE_RE.test(s) && FAREWELL_RE.test(text) && tracker.requiredSlots().length > 0);
    if (finalClaim && !finalizeAllowed && tracker.mode !== 'handoff') {
      blockedFinal = true; actions.push('block_premature_final'); break;
    }
    if (finalClaim && !finalizeAllowed && tracker.mode === 'handoff' && !can.ok) {
      // 引き継ぎ時：折り返し先の番号確認が取れるまでは「折り返します」で締めない。
      if (FAREWELL_RE.test(s) || FINAL_CLAIM_RE.test(s)) { blockedFinal = true; actions.push('block_premature_final'); break; }
    }
    // 1回の発話で質問は1つだけ
    if (isQuestionSentence(s)) {
      if (questionKept) { actions.push('drop_extra_question'); continue; }
      questionKept = true;
    }
    kept.push(s);
  }

  // 文が多すぎる場合は先頭3文まで（音声なので短く）。
  while (kept.length > 3) {
    // 質問文は残し、それ以外の途中の文から落とす。
    const idx = kept.findIndex((x, i) => i > 0 && !isQuestionSentence(x));
    kept.splice(idx === -1 ? 3 : idx, 1);
    actions.push('trim_length');
  }

  let questionText: string | null = null;
  const replaceQuestion = (q: string, action: string) => {
    for (let i = kept.length - 1; i >= 0; i--) if (isQuestionSentence(kept[i])) kept.splice(i, 1);
    questionText = q; actions.push(action);
  };

  // 電話番号を聞き取ったのに復唱していない → 復唱確認を必ず入れる。
  const phone = tracker.slots.phone;
  if (phone.status === 'heard' && tracker.phoneSource !== 'caller_id' && obs.newlyHeard.includes('phone')
      && !kept.some((k) => KANA_READBACK_RE.test(k))) {
    replaceQuestion(tracker.phoneReadback(), 'force_phone_readback');
  }

  // 同じ項目を上限回数以上聞こうとしている → 別の手段に切り替える。
  const q = kept.find(isQuestionSentence);
  if (!questionText && q) {
    const slot = ASK_SLOT_RE.find(([, re]) => re.test(q))?.[0];
    if (slot && tracker.slots[slot].status === 'empty' && tracker.slots[slot].askCount >= tracker.maxAsk && !tracker.isConfirmQuestion(q)) {
      tracker.slots[slot].gaveUp = true;
      const fallback = slot === 'phone' && tracker.callerId
        ? '折り返しは、いまおかけのお電話番号でよろしいでしょうか。'
        : `承知しました。${slot === 'datetime' ? '日程は' : slot === 'name' ? 'お名前は' : slot === 'phone' ? 'ご連絡先は' : 'ご用件は'}担当者から改めて確認いたします。${tracker.nextQuestion()}`;
      replaceQuestion(fallback, 'ask_limit_fallback');
    } else if (norm(kept.join('')) && norm(kept.join('')) === norm(tracker.lastAiText)) {
      // 直前と同じ文 → 聞き直しなら言い方を変え、確認（復唱）なら前置きを付けて繰り返す。
      if (slot && tracker.slots[slot].status === 'empty' && !tracker.isConfirmQuestion(q)) replaceQuestion(tracker.askText(slot), 'rephrase_repeat');
      else { kept.unshift('念のため、もう一度申し上げます。'); actions.push('repeat_with_preface'); }
    }
  }

  // 確認が取れていないのに確定しようとした → 次の確認（要約 or 足りない項目）に差し替える。
  if (blockedFinal) replaceQuestion(tracker.nextQuestion(), 'insert_confirmation');

  // 根拠の無い断定を落としたら、担当者確認の一言を添える。
  const additions: string[] = [];
  if (droppedPrice && !kept.some((k) => /(担当|折り返し)/.test(k))) additions.push(PRICE_REPLY);
  else if (droppedUnverifiable && !kept.some((k) => /(担当|折り返し)/.test(k))) additions.push(droppedAvailability ? AVAILABILITY_REPLY : UNVERIFIABLE_REPLY);

  // 引き継ぎ優先に切り替わったターン：安全案内と引き継ぎの一言を必ず入れる。
  const safety: string[] = [];
  let opener: string | null = null;
  if (obs.escalatedNow) {
    if (tracker.injury && !kept.some((k) => k.includes('119'))) { safety.push(INJURY_SAFETY); actions.push('add_injury_safety'); }
    else if (obs.accident && tracker.escalation === 'emergency' && !kept.some((k) => /(警察|110)/.test(k))) { safety.push(ACCIDENT_SAFETY); actions.push('add_accident_safety'); }
    if (!kept.some((k) => /(担当|折り返し|引き継)/.test(k))) {
      // すでに謝っている文があれば、謝罪を重ねない。
      opener = kept.some((k) => /申し訳/.test(k)) ? '担当者から折り返しご連絡いたします。' : HANDOFF_OPENERS[obs.escalatedNow];
      if (kept.some((k) => /かしこまりました|承知しました/.test(k))) opener = opener.replace(/^(かしこまりました|承知しました)。/, '');
      actions.push('add_handoff_opener');
    }
    // 引き継ぎでは番号確認以外の聞き取りを続けない。
    const q2 = kept.find(isQuestionSentence);
    if (q2 && !/(番号|おかけ|ゼロ・)/.test(q2) && !questionText) replaceQuestion(tracker.nextQuestion(), 'handoff_minimal_question');
    else if (!q2 && !questionText) { questionText = tracker.nextQuestion(); actions.push('handoff_ask_callback_number'); }
  }

  // 断定を落として質問が無くなったら、次の1問を添える（会話を止めない）。
  if ((droppedPrice || droppedUnverifiable) && !questionText && !kept.some(isQuestionSentence) && tracker.mode !== 'closing') {
    questionText = tracker.nextQuestion();
  }

  // 並べ方：安全案内 → 説明 → 引き継ぎの一言 → 担当者確認の一言 → 質問（最後に1つだけ）
  const statements = kept.filter((k) => !isQuestionSentence(k));
  const keptQuestion = kept.find(isQuestionSentence) ?? null;
  const parts = [...safety, ...statements, ...(opener ? [opener] : []), ...additions];
  const finalQ = questionText ?? keptQuestion;
  if (finalQ) parts.push(finalQ);
  let out = parts.join('');
  if (!out.trim()) { out = tracker.nextQuestion(); actions.push('empty_fallback'); }
  // 質問が2つ以上になっていないか最終確認（追加した確認文を優先）。
  const finalSentences = splitSentences(out);
  const qs = finalSentences.filter(isQuestionSentence);
  if (qs.length > 1) {
    const keepQ = questionText ?? qs[qs.length - 1];
    out = finalSentences.filter((x) => !isQuestionSentence(x) || x === keepQ || (questionText && x.trim() === (questionText as string).trim())).join('');
    const again = splitSentences(out).filter(isQuestionSentence);
    if (again.length > 1) out = splitSentences(out).filter((x) => !isQuestionSentence(x) || x === again[again.length - 1]).join('');
    actions.push('dedupe_questions');
  }
  return { text: speakPhoneNumbers(out), actions: [...new Set(actions)] };
}
