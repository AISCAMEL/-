// 通話1本分の「聞き取り状態」を決定的に管理する（LLMの判断に頼らないガードレール）。
//
// - 用件・お名前・電話番号・希望日時の4項目を、空 → 聞き取った → 確認済み の3段階で持つ。
// - AIの発話から「何を聞いたか」「何を確認したか」を読み取り、お客様の「はい／違います」で状態を進める。
// - 保存・予約・折り返し確定・終話の前に、要約の確認（お客様の「はい」）が取れているかを判定する。
// - 聞き取れない・同じ質問の繰り返し・訂正の回数に上限を持ち、上限で別の手段に切り替える。
// - 緊急・苦情・担当者希望は「引き継ぎ優先」モードにして、聞き取りを最小限にする。
//
// このファイルは純粋なロジック（DB・外部APIを呼ばない）。テストとシミュレーションで再生できる。

import type { TenantContext } from '../../types.js';
import { inspectHeardPhone, speakPhoneNumbers } from '../phone.js';
import {
  parseJapaneseDateTime, checkDateTime, isOpenNow, hasBusinessHours, formatDateTimeLabel, formatDateTimeDisplay,
  type ParsedDateTime, type DateCheck,
} from './datetime.js';
import {
  ASK_VARIANTS, UNHEARD_PREFIX, UNHEARD_GIVEUP_WITH_CALLER, UNHEARD_GIVEUP_NO_CALLER,
  HELLO_REPLY, ASK_CALLER_ID_OK, CONFIRM_TAIL, WHICH_IS_WRONG, CORRECTION_ACK, CLOSING,
  SLOT_LABEL, type SlotKey,
} from './phrases.js';

export type { SlotKey } from './phrases.js';

export type SlotStatus = 'empty' | 'heard' | 'confirmed';
export type Intent =
  | 'reservation' | 'manage' | 'callback' | 'pricing' | 'inquiry'
  | 'complaint' | 'emergency' | 'human_request' | 'sales' | 'other';
export type Escalation = 'emergency' | 'complaint' | 'human_request';
export type PhoneSource = 'speech' | 'dtmf' | 'caller_id';

export interface Slot {
  value: string | null;
  status: SlotStatus;
  /** AIがこの項目を聞いた回数（言い直し含む）。 */
  askCount: number;
  /** 聞き取りに失敗した回数（番号が不自然・名前が取れない 等）。 */
  failCount: number;
  /** お客様に「違う」と言われた回数。 */
  corrections: number;
  /** 上限に達して、確認できないまま先へ進めたか。 */
  gaveUp: boolean;
}

export interface TrackerOptions {
  /** 発信者番号（+81… / 0…）。非通知なら null。 */
  callerId?: string | null;
  /** 現在時刻（テストで固定する）。 */
  now?: () => Date;
  /** 同じ項目を聞く上限（既定3回）。 */
  maxAsk?: number;
  /** 連続で聞き取れない上限（既定3回）。 */
  maxUnheard?: number;
  /** 同じ項目の訂正の上限（既定2回）。 */
  maxCorrections?: number;
}

export interface CustomerObservation {
  kind: 'unheard' | 'hello' | 'normal';
  yes: boolean;
  no: boolean;
  /** 訂正を受けた項目（特定できなければ 'unknown'）。 */
  corrected: SlotKey | 'unknown' | null;
  /** この発話で新しく聞き取れた項目。 */
  newlyHeard: SlotKey[];
  /** この発話で確認が取れた項目。 */
  newlyConfirmed: SlotKey[];
  /** この発話で引き継ぎ優先になったか。 */
  escalatedNow: Escalation | null;
  /** 根拠データの無いこと（価格・在庫・空き等）を聞かれたか。 */
  askedUnverifiable: 'price' | 'other' | null;
  /** けが人の可能性。 */
  injury: boolean;
  /** 事故の話。 */
  accident: boolean;
  /** 質問を含む発話か（「〜ありますか？」等）。 */
  hasQuestion: boolean;
}

/** LLM を呼ばずに返す決定的な返答。 */
export interface DirectReply {
  reply: string;
  endCall: boolean;
  reason: string;
}

// ---- 発話の判定パターン ----

const YES_RE = /^(?:はい|ええ|うん|そう(?:です|だよ|ね)?|大丈夫|合って|間違いない|お願いします|それで(?:お願い|大丈夫|いい|結構)|オッケー|ok|いいです|結構です|よろしく|そのとおり|その通り)/i;
const NO_RE = /(違い|ちがい|違う|ちゃう|いいえ|^いえ|いや[、,。\s]|^いや$|じゃなく|ではなく|間違って|訂正|そうじゃ|そうではな)/;
const FILLER_ONLY_RE = /^(?:え[ーっ]*|あ[ーっ]*|あの[ーぉ]*|えっと|えーと|うーん|ん[ーっ]*|はあ|う[ーん]*|[、。…・ー\s?？!！])*$/;
const HELLO_RE = /^(?:もしもし|聞こえ(?:ます|てます|ています)か)[、。？?\s]*$/;
const QUESTION_RE = /[？?]|(?:ますか|ですか|でしょうか|ませんか|かな)[。\s]*$|(?:何|いくら|どこ|いつ|どうして|どうやって|どれ)/;

const INJURY_RE = /(怪我|けが|ケガ|負傷|救急車|出血|血が|意識が)/;
const ACCIDENT_RE = /(事故|衝突|ぶつけ|ぶつか|追突|当て(?:られ|ちゃ|て)しま)/;

const INTENT_PATTERNS: [Intent, RegExp][] = [
  ['emergency', /(事故|衝突|ぶつけ|ぶつか|追突|火事|レッカー|立ち往生|動けな|至急|緊急|大至急|救急|怪我|けが|ケガ|負傷)/],
  ['complaint', /(クレーム|苦情|ふざけ|最悪|ひど(?:い|すぎ)|いい加減|納得(?:でき|いか)|訴え|返金|謝って|どうなって(?:る|いる)の|話が違う|怒って)/],
  ['human_request', /((?:担当者?|人間|スタッフ|社長|責任者|店長|オペレーター|人)(?:の方|さん)?(?:と|に|を)?(?:話|代わ|かわ|つな|繋|出して))|(?:AI|ＡＩ|機械|ロボット)じゃなく|担当者(?:さん)?(?:いますか|をお願い|お願い)/],
  ['sales', /(営業の(?:お電話|電話|ご案内)|ご提案させて|広告(?:の|を)ご案内|掲載のご案内|SEO|集客(?:の|サービス)|求人広告)/],
  ['callback', /(折り返し|かけ直|電話(?:を)?(?:ください|ほしい|欲しい|もらえ|いただけ)|連絡(?:を)?(?:ください|ほしい|欲しい|もらえ|いただけ))/],
  ['manage', /((?:予約|ご予約)(?:の)?(?:キャンセル|取り消し|変更)|(?:キャンセル|日程(?:の)?変更)(?:したい|お願い))/],
  ['pricing', /(いくら|値段|価格|金額|料金|相場|査定額|買取額|費用|何円|目安)/],
  ['reservation', /(予約|空いて|空き|来店|伺いたい|行きたい|出張|持ち?込み?|査定(?:を|して|の)?(?:お願い|ほしい|欲しい|したい|してもらい|頼み)|見積|見てもらい|診て|施術|受けたい|売りたい|買い取って|買取(?:を)?お願い)/],
  ['inquiry', /(教えて|聞きたい|知りたい|ありますか|できますか|やってますか|営業時間|場所|駐車場|アクセス|問い合わせ)/],
];

const UNVERIFIABLE_RE = /(在庫|空いて|空き|来店でき|行っても(?:いい|大丈夫)|今から(?:行|伺)|買い?取れ|売れ(?:ます|る)|値段(?:が)?つ|対応でき|直(?:せ|り)ます|治(?:せ|り)ます)/;
const PRICE_RE = /(いくら|値段|価格|金額|料金|相場|査定額|買取額|費用|何円|何万|目安)/;

// AIの発話の判定
const CONFIRM_Q_RE = /(よろしいでしょうか|よろしいですか|お間違いない(?:でしょうか|ですか)|間違いございませんか|合っていますか|でよろしい)/;
const KANA_DIGITS_RE = /(?:ゼロ|イチ|ニー|サン|ヨン|ゴー|ロク|ナナ|ハチ|キュウ)・(?:ゼロ|イチ|ニー|サン|ヨン|ゴー|ロク|ナナ|ハチ|キュウ)/;
const CALLER_ID_Q_RE = /(いま|今|現在)おかけ(?:いただいている|の)(?:お電話)?番号/;
const ASK_PATTERNS: [SlotKey, RegExp][] = [
  ['phone', /(電話番号|お電話番号|ご連絡先|番号を|ダイヤルボタン)/],
  ['name', /(お名前|ご氏名|お名字)/],
  ['datetime', /(ご希望の(?:日|お日にち|日時|時間|お時間)|何日|何時|いつ頃|いつが|ご都合|日にち)/],
  ['request', /(ご用件|どのような(?:ご用件|ことで|内容|ご相談))/],
];
const FINAL_RE = /(承りました|受け付けました|受付いたしました|確定(?:いたし|し)ました|お取りしました|登録(?:いたし|し)ました|お待ちしております)/;
const FAREWELL_RE = /(ありがとうございました|失礼いたします|失礼します)/;
const CALLBACK_PROMISE_RE = /(折り返し|ご連絡)(?:を)?(?:いたします|します|させていただきます|差し上げます)/;
const CALLBACK_OFFER_RE = /担当(?:者)?(?:から|より|が)[^。]*(折り返し|ご連絡|ご案内)/;

const TOPIC_RE = /(出張査定|オンライン査定|持込査定|査定|買取|売却|車検|点検|修理|板金|整体|施術|カット|カラー|パーマ|ご相談|お見積り|見積り?|内覧|診察|治療)/;

/** 文を「。？！」で区切る（区切り文字は残す）。 */
export function splitSentences(text: string): string[] {
  return text.split(/(?<=[。！？!?\n])/).map((s) => s).filter((s) => s.trim());
}

export function isQuestionSentence(s: string): boolean {
  const t = s.trim();
  return /[？?]$/.test(t)
    || /(?:でしょうか|ますか|ですか|ませんか|いただけますか|願えますか)[。]?$/.test(t)
    || /(?:教えて|お聞かせ|お知らせ)(?:ください|くださいませ)[。]?$/.test(t);
}

/** +81 9012345678 / 090-1234-5678 → 09012345678。日本の番号でなければ null。 */
export function normalizeCallerId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('+81')) d = '0' + d.slice(3);
  else if (d.startsWith('81') && d.length >= 11) d = '0' + d.slice(2);
  if (!/^0\d{9,10}$/.test(d)) return null;
  return d;
}

/** 0から始まる番号を 090-1234-5678 の形にする。 */
export function hyphenatePhone(d: string): string {
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10 && /^0(120|800)/.test(d)) return `${d.slice(0, 4)}-${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10 && /^0[36]/.test(d)) return `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
}

/** 番号を復唱用のカタカナ読みにする（先頭のゼロを必ず読む）。 */
export function phoneKana(d: string): string {
  return speakPhoneNumbers(hyphenatePhone(d));
}

function emptySlot(): Slot {
  return { value: null, status: 'empty', askCount: 0, failCount: 0, corrections: 0, gaveUp: false };
}

// 名前として受け付けない語（「はい」「違います」等）。
const NOT_NAME_RE = /(はい|いいえ|違|ちが|わかりません|分かりません|結構|大丈夫|お願い|番号|電話|予約|査定|[0-9０-９]|ゼロ|もしもし|教え|目安|いくら|ください|けど|って|ですか|ますか|知りたい|聞きたい|なんで|どうして)/;

/** 「山田です」「山田太郎と申します」「はい、山田です」→ 山田 / 山田太郎。取れなければ null。 */
export function extractName(text: string): string | null {
  let t = text.trim().replace(/^(?:はい|ええ)[、,。\s]*/, '');
  const explicit = t.match(/(?:私は|わたしは|わたくし)?\s*([^\s、。,]{1,12}?)\s*(?:と申します|といいます|と言います|でございます)/);
  if (explicit) t = explicit[1];
  else {
    t = t.replace(/^(?:私は|わたしは|わたくし|名前は|お名前は)\s*/, '')
      .replace(/(?:です|だよ|っす|でーす)?[。、！!？?\s]*$/, '');
  }
  t = t.replace(/(?:様|さま|さん)$/, '').trim();
  if (!t || t.length > 12 || NOT_NAME_RE.test(t)) return null;
  if (!/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々a-zA-Z\s・]+$/u.test(t)) return null;
  return t;
}

export class DialogTracker {
  readonly slots: Record<SlotKey, Slot> = {
    request: emptySlot(), name: emptySlot(), phone: emptySlot(), datetime: emptySlot(),
  };
  intent: Intent | null = null;
  escalation: Escalation | null = null;
  escalationStrong = false;
  injury = false;
  accident = false;
  phoneSource: PhoneSource | null = null;
  /** 先頭の0を補った候補で聞き取っている（復唱で確認が必要）。 */
  phoneZeroAssumed = false;
  datetimeParsed: ParsedDateTime | null = null;
  datetimeCheck: DateCheck | null = null;
  /** AIが直前に確認を求めた項目（'generic' は予約の取消確認など項目外の確認）。 */
  pendingConfirm: SlotKey[] | null = null;
  pendingGeneric = false;
  pendingCallerId = false;
  summaryAsked = false;
  summaryConfirmed = false;
  /** 直前のお客様の発話が、AIの確認への「はい」だったか（取消・変更の同意ゲート）。 */
  consentGiven = false;
  lastAsked: SlotKey | null = null;
  lastAiText = '';
  consecutiveUnheard = 0;
  totalUnheard = 0;
  askedPrice = 0;
  askedOther = 0;
  callbackOffered = false;
  finalized = false;
  booked: { label: string } | null = null;
  bookingFailed = false;
  ended = false;
  /** 直前のAI発話が途中で遮られた。 */
  interrupted = false;
  readonly openAtStart: boolean | null;
  readonly hoursKnown: boolean;
  readonly callerId: string | null;
  private readonly now: () => Date;
  readonly maxAsk: number;
  readonly maxUnheard: number;
  readonly maxCorrections: number;
  readonly firstUtterances: string[] = [];

  constructor(private readonly ctx: TenantContext, opts: TrackerOptions = {}) {
    this.now = opts.now ?? (() => new Date());
    this.callerId = normalizeCallerId(opts.callerId ?? null);
    this.maxAsk = opts.maxAsk ?? 3;
    this.maxUnheard = opts.maxUnheard ?? 3;
    this.maxCorrections = opts.maxCorrections ?? 2;
    this.hoursKnown = hasBusinessHours(ctx.businessHours);
    this.openAtStart = isOpenNow(ctx.businessHours, this.now());
  }

  get mode(): 'collecting' | 'handoff' | 'closing' | 'ended' {
    if (this.ended) return 'ended';
    if (this.escalation) return 'handoff';
    if (this.finalized) return 'closing';
    return 'collecting';
  }

  /** この用件で、確定前に揃えて確認する項目。 */
  requiredSlots(): SlotKey[] {
    if (this.escalation) return ['phone'];
    switch (this.intent) {
      case 'reservation': return ['request', 'name', 'phone', 'datetime'];
      case 'callback': return ['request', 'name', 'phone'];
      case 'pricing':
      case 'inquiry':
        return this.callbackOffered ? ['request', 'name', 'phone'] : [];
      default: return [];
    }
  }

  /** 日時に、確定を止める問題（過去・休業日・時間外・曖昧）があるか。 */
  datetimeIssue(): string | null {
    const p = this.datetimeParsed;
    if (!p) return null;
    if (p.ambiguous.length) return `「${p.ambiguous.join('・')}」が決まっていません`;
    const c = this.datetimeCheck;
    if (c && (c.status === 'past' || c.status === 'closed_day' || c.status === 'outside_hours')) return c.message;
    return null;
  }

  private slotReady(k: SlotKey): boolean {
    const s = this.slots[k];
    if (s.gaveUp) return true;
    if (s.status === 'empty') return false;
    if (k === 'datetime' && this.datetimeIssue()) return false;
    return true;
  }

  /** 未入手（または使えない値）の必須項目。 */
  missingSlots(): SlotKey[] {
    return this.requiredSlots().filter((k) => !this.slotReady(k));
  }

  /** 確定してよいか。理由つき。 */
  canFinalize(): { ok: boolean; reason: string } {
    const req = this.requiredSlots();
    if (req.length === 0) return { ok: true, reason: 'no_required_slots' };
    const missing = this.missingSlots();
    if (missing.length) return { ok: false, reason: `missing:${missing.join(',')}` };
    if (req.includes('phone') && this.slots.phone.status !== 'confirmed' && !this.slots.phone.gaveUp && this.phoneSource !== 'caller_id' && !this.summaryConfirmed) {
      return { ok: false, reason: 'phone_not_readback' };
    }
    if (!this.summaryConfirmed) return { ok: false, reason: 'summary_not_confirmed' };
    return { ok: true, reason: 'confirmed' };
  }

  // ------------------------------------------------------------------
  // お客様の発話を観察
  // ------------------------------------------------------------------

  observeCustomer(rawText: string): CustomerObservation {
    const text = (rawText ?? '').trim();
    const obs: CustomerObservation = {
      kind: 'normal', yes: false, no: false, corrected: null, newlyHeard: [], newlyConfirmed: [],
      escalatedNow: null, askedUnverifiable: null, injury: false, accident: false, hasQuestion: false,
    };
    this.consentGiven = false;

    if (!text || FILLER_ONLY_RE.test(text)) {
      obs.kind = 'unheard';
      this.consecutiveUnheard++;
      this.totalUnheard++;
      return obs;
    }
    if (HELLO_RE.test(text)) {
      obs.kind = 'hello';
      return obs;
    }
    this.consecutiveUnheard = 0;
    if (this.firstUtterances.length < 3) this.firstUtterances.push(text.slice(0, 80));

    const dtmf = /キーで番号を入力/.test(text);
    obs.hasQuestion = !dtmf && QUESTION_RE.test(text);
    obs.no = !dtmf && NO_RE.test(text);
    obs.yes = !dtmf && !obs.no && YES_RE.test(text);

    // --- 用件・エスカレーション ---
    if (!dtmf) {
      obs.injury = INJURY_RE.test(text);
      obs.accident = ACCIDENT_RE.test(text);
      if (obs.injury) this.injury = true;
      if (obs.accident) this.accident = true;
      const detected = INTENT_PATTERNS.find(([, re]) => re.test(text))?.[0] ?? null;
      if (detected === 'emergency' || detected === 'complaint' || detected === 'human_request') {
        const before = this.escalation;
        if (!before || rank(detected) > rank(before)) {
          this.escalation = detected;
          obs.escalatedNow = detected;
        } else if (before === detected) {
          this.escalationStrong = true; // 同じ希望を繰り返した＝強い希望
        }
        if (/(今すぐ|すぐに|早く|いいから|じゃなく)/.test(text)) this.escalationStrong = true;
        if (!this.slots.request.value) this.setSlot('request', text.slice(0, 60), 'heard', obs);
        this.intent = detected;
      } else if (detected && !this.escalation) {
        const order: Intent[] = ['other', 'inquiry', 'pricing', 'sales', 'callback', 'manage', 'reservation'];
        if (!this.intent || order.indexOf(detected) > order.indexOf(this.intent)) this.intent = detected;
        if (!this.slots.request.value && detected !== 'sales') this.setSlot('request', text.slice(0, 60), 'heard', obs);
      }
      if (PRICE_RE.test(text)) { obs.askedUnverifiable = 'price'; this.askedPrice++; }
      else if (UNVERIFIABLE_RE.test(text) && obs.hasQuestion) { obs.askedUnverifiable = 'other'; this.askedOther++; }
    }

    // --- 確認への答え ---
    if (this.pendingConfirm || this.pendingGeneric || this.pendingCallerId) {
      if (obs.yes) {
        if (this.pendingCallerId && this.callerId) {
          this.setPhone(this.callerId, 'caller_id', obs);
          this.slots.phone.status = 'confirmed';
          obs.newlyConfirmed.push('phone');
        }
        for (const k of this.pendingConfirm ?? []) {
          if (this.slots[k].status === 'heard') {
            this.slots[k].status = 'confirmed';
            obs.newlyConfirmed.push(k);
          }
        }
        if (this.summaryAsked) this.summaryConfirmed = true;
        this.consentGiven = true;
        this.clearPending();
      } else if (obs.no) {
        obs.corrected = this.identifyCorrection(text);
        // 「山田じゃなくて山本です」のように、正しい名前を続けて言われた場合。
        const tail = text.match(/(?:じゃなくて|ではなくて|ではなく|じゃなく)[、,\s]*(.+)$/)?.[1] ?? null;
        const tailName = tail ? extractName(tail) : null;
        if (obs.corrected === 'unknown' && tailName && (this.pendingConfirm ?? []).includes('name')) obs.corrected = 'name';
        if (obs.corrected && obs.corrected !== 'unknown') {
          const s = this.slots[obs.corrected];
          s.corrections++;
          s.status = 'empty';
          s.value = null;
          if (obs.corrected === 'phone') { this.phoneSource = null; this.phoneZeroAssumed = false; }
          if (obs.corrected === 'datetime') { this.datetimeParsed = null; this.datetimeCheck = null; }
          this.lastAsked = obs.corrected;
          if (obs.corrected === 'name' && tailName) this.setSlot('name', tailName, 'heard', obs);
        }
        if (this.pendingCallerId) this.pendingCallerId = false;
        this.summaryConfirmed = false;
        this.summaryAsked = false;
        this.clearPending();
      }
    }

    // --- 値の聞き取り ---
    this.extractValues(text, dtmf, obs);
    return obs;
  }

  private clearPending(): void {
    this.pendingConfirm = null;
    this.pendingGeneric = false;
    this.pendingCallerId = false;
  }

  private identifyCorrection(text: string): SlotKey | 'unknown' {
    if (/(名前|苗字|名字|字が|漢字)/.test(text)) return 'name';
    if (/(番号|電話|ゼロ|[0-9]{3,})/.test(text)) return 'phone';
    if (/(日|時|曜|午前|午後|明日|来週|時間)/.test(text)) return 'datetime';
    if (/(用件|内容|査定じゃ|予約じゃ)/.test(text)) return 'request';
    const pend = this.pendingCallerId ? ['phone' as SlotKey] : (this.pendingConfirm ?? []);
    if (pend.length === 1) return pend[0];
    return 'unknown';
  }

  private setSlot(k: SlotKey, value: string, status: SlotStatus, obs: CustomerObservation): void {
    const s = this.slots[k];
    const changed = s.value !== value;
    s.value = value;
    if (changed || s.status === 'empty') {
      s.status = status;
      if (status === 'heard') obs.newlyHeard.push(k);
      // 値が変わったら、要約の確認は取り直す。
      if (changed && this.summaryConfirmed) { this.summaryConfirmed = false; this.summaryAsked = false; }
    }
  }

  private setPhone(digits: string, source: PhoneSource, obs: CustomerObservation): void {
    this.phoneSource = source;
    this.setSlot('phone', digits, 'heard', obs);
  }

  private extractValues(text: string, dtmf: boolean, obs: CustomerObservation): void {
    // 電話番号：番号を聞いた直後・キー入力・9桁以上の数字があるときだけ見る。
    const digitCount = (text.replace(/ゼロ/g, '0').match(/[0-9０-９]/g) ?? []).length;
    const phoneContext = dtmf || this.lastAsked === 'phone' || digitCount >= 9;
    if (phoneContext) {
      if (dtmf) {
        const d = (text.match(/入力された番号は\s*([0-9]+)/)?.[1] ?? '');
        const r = inspectHeardPhone(d);
        if (r && r.status === 'ok') { this.phoneZeroAssumed = false; this.setPhone(r.digits, 'dtmf', obs); }
        else this.slots.phone.failCount++;
      } else if (/(この番号|今かけて|いまかけて|今おかけ|この電話|今の番号|かけている番号)/.test(text) && this.callerId) {
        this.phoneZeroAssumed = false;
        this.setPhone(this.callerId, 'caller_id', obs);
      } else {
        const r = inspectHeardPhone(text);
        if (r?.status === 'ok') { this.phoneZeroAssumed = false; this.setPhone(r.digits, 'speech', obs); }
        else if (r?.status === 'missing_leading_zero' && r.candidate) {
          this.phoneZeroAssumed = true;
          this.setPhone(r.candidate.replace(/-/g, ''), 'speech', obs);
        } else if (r?.status === 'suspicious' || (this.lastAsked === 'phone' && !obs.yes && !obs.no && digitCount > 0)) {
          this.slots.phone.failCount++;
        } else if (this.lastAsked === 'phone' && !obs.yes && !obs.no && digitCount === 0 && !obs.hasQuestion) {
          this.slots.phone.failCount++;
        }
      }
    }

    if (dtmf) return;

    // 名前：名前を聞いた直後、または「〜と申します」。
    // 質問や金額の話など、名前ではない返事を名前として取らない。
    const nameAnswerLike = !obs.hasQuestion && !obs.askedUnverifiable && !obs.escalatedNow;
    if (nameAnswerLike && (this.lastAsked === 'name' || /(と申します|といいます|と言います)/.test(text))) {
      const n = extractName(text);
      if (n) this.setSlot('name', n, 'heard', obs);
      else if (this.lastAsked === 'name' && !obs.yes && !obs.no) this.slots.name.failCount++;
    }

    // 希望日時：日時を聞いた直後、または日時らしい表現があるとき（予約系の用件のみ）。
    const p = parseJapaneseDateTime(text, this.now());
    if (p && (this.lastAsked === 'datetime' || this.intent === 'reservation' || this.intent === 'manage')) {
      // 「来週」だけ等、既に日付がある状態で曖昧な一言が来た場合は上書きしない。
      if (p.date || p.time || p.period || !this.datetimeParsed) {
        const merged = this.mergeDateTime(p);
        this.datetimeParsed = merged;
        this.datetimeCheck = checkDateTime(merged, this.ctx.businessHours, this.now());
        this.setSlot('datetime', merged.label, 'heard', obs);
      }
    } else if (this.lastAsked === 'datetime' && !p && !obs.yes && !obs.no && !obs.hasQuestion) {
      this.slots.datetime.failCount++;
    }
  }

  // 「明日」→（次の発話）「3時」のように分けて言われたら、前の日付と組み合わせる。
  private mergeDateTime(p: ParsedDateTime): ParsedDateTime {
    const prev = this.datetimeParsed;
    if (!prev || this.slots.datetime.status === 'empty') return p;
    const build = (date: string | null, time: string | null, period: ParsedDateTime['period'], base: ParsedDateTime): ParsedDateTime => ({
      ...base,
      date, time, period,
      label: formatDateTimeLabel(date, time, period),
      display: formatDateTimeDisplay(date, time, period),
      ambiguous: base.ambiguous.filter((a) => a !== '日にち'),
      assumptions: [...new Set([...prev.assumptions.filter((a) => !/時→/.test(a) || !time), ...p.assumptions])],
      source: `${prev.source}／${p.source}`,
      relative: prev.relative || p.relative,
    });
    // 時刻だけ言い直した → 日付は前のまま。
    if (!p.date && prev.date && (p.time || p.period)) return build(prev.date, p.time, p.time ? null : p.period, p);
    // 日付だけ言い直した → 時刻は前のまま。
    if (p.date && !p.time && !p.period && (prev.time || prev.period)) return build(p.date, prev.time, prev.period, p);
    return p;
  }

  // ------------------------------------------------------------------
  // AIの発話を観察
  // ------------------------------------------------------------------

  observeAi(text: string): void {
    const t = text ?? '';
    this.lastAiText = t;
    this.interrupted = false;
    const sentences = splitSentences(t);
    const lastQ = [...sentences].reverse().find(isQuestionSentence) ?? '';

    if (!this.ended && CALLBACK_OFFER_RE.test(t) && (!this.intent || ['inquiry', 'pricing', 'other'].includes(this.intent))) {
      this.callbackOffered = true;
      if (!this.intent || this.intent === 'other') this.intent = 'callback';
    }

    const mentioned = lastQ ? this.mentionedSlots(t) : [];
    const callerQ = Boolean(lastQ) && CALLER_ID_Q_RE.test(lastQ) && Boolean(this.callerId);
    const asked = lastQ ? (ASK_PATTERNS.find(([, re]) => re.test(lastQ))?.[0] ?? null) : null;
    // 「お名前を伺ってもよろしいでしょうか」は確認ではなく質問。値が含まれる確認文だけを確認として扱う。
    const isConfirm = Boolean(lastQ) && CONFIRM_Q_RE.test(lastQ) && (mentioned.length > 0 || callerQ || !asked);
    if (isConfirm) {
      this.pendingCallerId = callerQ;
      this.pendingConfirm = mentioned.length ? mentioned : null;
      this.pendingGeneric = mentioned.length === 0 && !callerQ;
      const req = this.requiredSlots();
      const coversAll = req.length > 0 && req.every((k) => mentioned.includes(k) || this.slots[k].gaveUp);
      this.summaryAsked = coversAll && (mentioned.length >= 2 || req.length === 1);
      if (mentioned.includes('phone') || callerQ) this.lastAsked = 'phone';
      else if (mentioned.length === 1) this.lastAsked = mentioned[0];
      if (callerQ) this.slots.phone.askCount++;
    } else if (lastQ) {
      this.clearPending();
      this.summaryAsked = false;
      this.lastAsked = asked;
      if (asked) this.slots[asked].askCount++;
    } else {
      this.clearPending();
      this.summaryAsked = false;
      this.lastAsked = null;
    }

    const finalizing = FINAL_RE.test(t) || (CALLBACK_PROMISE_RE.test(t) && FAREWELL_RE.test(t));
    if (finalizing && this.canFinalize().ok) this.finalized = true;
  }

  /** AIの確認文に、どの項目の値が含まれているか。 */
  /** 確認（復唱）の質問か：「よろしいでしょうか」等で、聞き取った値を含むもの（「お名前を伺ってもよろしいでしょうか」は質問）。 */
  isConfirmQuestion(q: string): boolean {
    return CONFIRM_Q_RE.test(q) && (this.mentionedSlots(q).length > 0 || (CALLER_ID_Q_RE.test(q) && Boolean(this.callerId)));
  }

  private mentionedSlots(text: string): SlotKey[] {
    const out: SlotKey[] = [];
    const { name, phone, datetime, request } = this.slots;
    if (phone.value && (KANA_DIGITS_RE.test(text) || text.includes(phone.value) || text.includes(hyphenatePhone(phone.value)))) out.push('phone');
    if (name.value && text.includes(name.value)) out.push('name');
    if (datetime.value && this.datetimeParsed) {
      const p = this.datetimeParsed;
      const [, m, d] = (p.date ?? '0-0-0').split('-').map(Number);
      if (text.includes(datetime.value) || (p.date && text.includes(`${m}月${d}日`))) out.push('datetime');
    }
    if (request.value && (text.includes('ご用件') || (TOPIC_RE.exec(request.value)?.[1] && text.includes(TOPIC_RE.exec(request.value)![1])) || /(ご予約|折り返し)/.test(text))) {
      if (out.length >= 1) out.push('request');
    }
    return out;
  }

  /** 途中で遮られた。確認の質問が最後まで届いていなければ、その確認は無効にする。 */
  noteInterrupted(spoken: string): void {
    this.interrupted = true;
    if ((this.pendingConfirm || this.pendingGeneric || this.pendingCallerId) && !CONFIRM_Q_RE.test(spoken ?? '')) {
      this.clearPending();
      this.summaryAsked = false;
    }
  }

  /** ツールの実行結果を記録する（予約できたか等）。 */
  noteTool(name: string, output: unknown): void {
    const o = (output ?? {}) as Record<string, unknown>;
    if (name === 'book_appointment') {
      if (o.booked === true) {
        this.booked = { label: String(o.when ?? this.datetimeParsed?.label ?? '') };
        this.finalized = true;
      } else if (o.reason === 'conflict' || o.reason === 'day_not_allowed' || o.reason === 'time_not_allowed') {
        // 希望日時が取れなかった → 日時だけ取り直し。
        this.slots.datetime.status = 'empty';
        this.slots.datetime.value = null;
        this.datetimeParsed = null;
        this.datetimeCheck = null;
        this.summaryConfirmed = false;
        this.summaryAsked = false;
      } else if (o.reason !== 'needs_confirmation' && o.reason !== 'past_datetime' && o.reason !== 'datetime_mismatch') {
        this.bookingFailed = true;
      }
    }
    if ((name === 'cancel_appointment' && o.cancelled === true) || (name === 'reschedule_appointment' && o.rescheduled === true)) {
      this.finalized = true;
    }
  }

  // ------------------------------------------------------------------
  // 決定的な返答
  // ------------------------------------------------------------------

  /** 項目を聞く文（同じ文を繰り返さないよう、回数で言い方を変える）。 */
  askText(k: SlotKey): string {
    const s = this.slots[k];
    const variants = ASK_VARIANTS[k];
    let i = Math.min(Math.max(s.askCount, s.failCount, s.corrections), variants.length - 1);
    // 電話番号のダイヤルボタン案内は、失敗が続いたときだけ。
    if (k === 'phone' && s.failCount < 2 && i === 2) i = 1;
    return variants[i];
  }

  /** 電話番号の復唱確認文（カタカナで先頭のゼロから）。 */
  phoneReadback(): string {
    const d = this.slots.phone.value ?? '';
    return `お電話番号は、${phoneKana(d)}、${CONFIRM_TAIL}`;
  }

  /** 用件の短い言い方（「お車の査定のご予約」等）。 */
  requestShort(): string {
    const v = this.slots.request.value ?? '';
    const topic = TOPIC_RE.exec(v)?.[1] ?? null;
    switch (this.intent) {
      case 'reservation': return topic ? `${topic}のご予約` : 'ご予約';
      case 'callback': case 'pricing': case 'inquiry':
        return topic ? `${topic}の件で、担当者からの折り返し` : '担当者からの折り返し';
      case 'complaint': case 'emergency': case 'human_request':
        return '担当者からの折り返し';
      default: return topic ? `${topic}の件` : 'ご用件';
    }
  }

  /** 確定前の要約確認文。 */
  summaryText(): string {
    const parts: string[] = [];
    const req = this.requiredSlots();
    const { name, phone } = this.slots;
    if (name.value) parts.push(`${name.value}様`);
    if (req.includes('phone') && phone.value) parts.push(`お電話番号は${phoneKana(phone.value)}`);
    if (req.includes('datetime') && this.datetimeParsed) parts.push(`ご希望は${this.datetimeParsed.label}`);
    if (req.includes('request')) parts.push(this.requestShort());
    if (this.escalation && !req.includes('request')) parts.push('担当者からの折り返し');
    return `確認いたします。${parts.join('、')}、${CONFIRM_TAIL}`;
  }

  /** 日時に問題があるときの返答。 */
  datetimeIssueText(): string | null {
    const p = this.datetimeParsed;
    const c = this.datetimeCheck;
    if (!p) return null;
    if (p.ambiguous.length) {
      if (p.ambiguous.includes('週末（土曜か日曜か）')) return '土曜日と日曜日、どちらがよろしいですか。';
      if (p.ambiguous.includes('来週の何曜日か')) return '来週の、何曜日がよろしいですか。';
      if (p.ambiguous.includes('日にち')) return '何日がよろしいですか。';
    }
    if (!c) return null;
    if (c.status === 'past') return `恐れ入ります、${p.label}は、すでに過ぎております。別の日にちでご希望はございますか。`;
    if (c.status === 'closed_day') return `恐れ入ります、${c.message}。別の日にちでご希望はございますか。`;
    if (c.status === 'outside_hours') return `恐れ入ります、その時間は営業時間外です。${c.hoursLabel}の間で、ご希望のお時間はございますか。`;
    return null;
  }

  /** いま次にすべき1つの質問・確認（LLM失敗時・ガード差し替え時に使う）。 */
  nextQuestion(): string {
    if (this.mode === 'handoff') return this.handoffNext();
    const req = this.requiredSlots();
    if (req.length === 0) {
      if (!this.slots.request.value) return this.askText('request');
      return 'ほかに、ご不明な点はございますか。';
    }
    const p = this.slots.phone;
    if (req.includes('phone') && p.status === 'heard' && this.phoneSource !== 'caller_id' && !this.summaryConfirmed) {
      return this.phoneReadback();
    }
    const issue = req.includes('datetime') ? this.datetimeIssueText() : null;
    for (const k of (['request', 'name', 'phone', 'datetime'] as SlotKey[])) {
      if (!req.includes(k) || this.slotReady(k)) continue;
      if (k === 'datetime' && issue) return issue;
      if (k === 'phone' && this.callerId && p.askCount === 0 && p.failCount === 0) return ASK_CALLER_ID_OK;
      return this.askText(k);
    }
    if (!this.summaryConfirmed) return this.summaryText();
    return 'ほかに、ご不明な点はございますか。';
  }

  private handoffNext(): string {
    const p = this.slots.phone;
    if (p.status === 'empty' && !p.gaveUp) {
      if (this.callerId && !this.pendingCallerId && p.askCount === 0) return ASK_CALLER_ID_OK;
      return this.askText('phone');
    }
    if (p.status === 'heard' && this.phoneSource !== 'caller_id' && !this.summaryConfirmed) return this.phoneReadback();
    if (!this.summaryConfirmed && !p.gaveUp) return this.summaryText();
    return `内容は担当者に引き継ぎ、折り返しご連絡いたします。${CLOSING}`;
  }

  /**
   * LLM を呼ばずに返答すべきターンなら、その返答を返す（聞き取れない・もしもし・訂正・番号の復唱・要約確認）。
   * null なら LLM に任せる。
   */
  directReply(obs: CustomerObservation): DirectReply | null {
    if (obs.kind === 'unheard') return this.unheardReply();
    if (obs.kind === 'hello') {
      const q = this.lastAiQuestion() ?? this.nextQuestion();
      return { reply: `${HELLO_REPLY}${q}`, endCall: false, reason: 'hello' };
    }
    // 訂正：該当項目だけ聞き直す。
    if (obs.corrected === 'unknown') return { reply: WHICH_IS_WRONG, endCall: false, reason: 'correction_unknown' };
    if (obs.corrected) {
      const k = obs.corrected;
      const s = this.slots[k];
      if (k === 'phone' && s.corrections > this.maxCorrections) {
        s.failCount = Math.max(s.failCount, 2);
        return { reply: `${CORRECTION_ACK}${ASK_VARIANTS.phone[2]}`, endCall: false, reason: 'correction_limit_phone' };
      }
      if (s.status === 'heard') return { reply: `${CORRECTION_ACK}${this.readbackOf(k)}`, endCall: false, reason: `correction_readback_${k}` };
      return { reply: `${CORRECTION_ACK}${this.askText(k)}`, endCall: false, reason: `correction_reask_${k}` };
    }
    // 電話番号：聞き取った直後は必ずカタカナで復唱して確認。不自然なら最初のゼロから聞き直し。
    if (obs.newlyHeard.includes('phone') && this.phoneSource !== 'caller_id') {
      return { reply: `ありがとうございます。${this.phoneReadback()}`, endCall: false, reason: 'phone_readback' };
    }
    if (this.lastAsked === 'phone' && !obs.newlyHeard.includes('phone') && this.slots.phone.status === 'empty' && this.slots.phone.failCount > 0 && !obs.yes && !obs.hasQuestion && !obs.escalatedNow) {
      const p = this.slots.phone;
      if (p.failCount >= this.maxAsk) {
        p.gaveUp = true;
        if (this.callerId) return { reply: ASK_CALLER_ID_OK, endCall: false, reason: 'phone_giveup_callerid' };
        return { reply: `承知しました。番号は担当者から改めて確認いたします。${this.nextQuestion()}`, endCall: false, reason: 'phone_giveup' };
      }
      return { reply: this.askText('phone'), endCall: false, reason: 'phone_reask' };
    }
    // 日時：問題（過去・休業日・時間外・曖昧）はその場で指摘して代わりを聞く。
    if (obs.newlyHeard.includes('datetime') && !obs.hasQuestion) {
      const issue = this.datetimeIssueText();
      if (issue) return { reply: issue, endCall: false, reason: 'datetime_issue' };
    }
    // 必須項目がそろい、番号の確認も済んだら、要約して確認（ここで「はい」をもらうまで確定しない）。
    if (!obs.hasQuestion && !obs.escalatedNow && this.requiredSlots().length > 0 && !this.summaryConfirmed
        && this.missingSlots().length === 0 && !this.summaryAsked
        && (this.slots.phone.status === 'confirmed' || this.phoneSource === 'caller_id' || this.slots.phone.gaveUp || !this.requiredSlots().includes('phone'))
        && (obs.newlyHeard.length > 0 || obs.newlyConfirmed.length > 0)) {
      return { reply: this.summaryText(), endCall: false, reason: 'summary_confirm' };
    }
    return null;
  }

  private readbackOf(k: SlotKey): string {
    if (k === 'phone') return this.phoneReadback();
    if (k === 'name') return `${this.slots.name.value}様、${CONFIRM_TAIL}`;
    if (k === 'datetime') return this.datetimeIssueText() ?? `${this.datetimeParsed?.label}、${CONFIRM_TAIL}`;
    return `${this.requestShort()}、${CONFIRM_TAIL}`;
  }

  private lastAiQuestion(): string | null {
    const q = [...splitSentences(this.lastAiText)].reverse().find(isQuestionSentence);
    return q ? q.trim() : null;
  }

  /** 聞き取れない・無音のときの返答。上限で折り返し案内をして終話。 */
  unheardReply(): DirectReply {
    const n = this.consecutiveUnheard;
    if (n >= this.maxUnheard) {
      this.ended = true;
      return {
        reply: this.callerId ? UNHEARD_GIVEUP_WITH_CALLER : UNHEARD_GIVEUP_NO_CALLER,
        endCall: true, reason: 'unheard_giveup',
      };
    }
    const prefix = UNHEARD_PREFIX[Math.min(n - 1, UNHEARD_PREFIX.length - 1)] ?? UNHEARD_PREFIX[0];
    // 直前と同じ質問は繰り返さず、回数ごとに言い方を変える（1回目→言い換え、2回目→さらに簡単に）。
    const k = this.lastAsked;
    let q: string;
    if (k) {
      q = ASK_VARIANTS[k][Math.min(n, ASK_VARIANTS[k].length - 1)];
    } else {
      const last = this.lastAiQuestion();
      q = last && CONFIRM_Q_RE.test(last) ? this.rephrase(last) : this.nextQuestion();
      if (norm(q) === norm(last ?? '') && n >= 2) q = ASK_VARIANTS.request[2];
    }
    return { reply: `${prefix}${q}`, endCall: false, reason: `unheard_${n}` };
  }

  private rephrase(q: string): string {
    if (CONFIRM_Q_RE.test(q)) return '合っていれば「はい」、違っていれば「違う」とお答えください。';
    return q;
  }

  /** 無音（一定時間お客様が何も言わない）。聞き取れないと同じ扱い。 */
  observeSilence(): CustomerObservation {
    this.consecutiveUnheard++;
    this.totalUnheard++;
    return {
      kind: 'unheard', yes: false, no: false, corrected: null, newlyHeard: [], newlyConfirmed: [],
      escalatedNow: null, askedUnverifiable: null, injury: false, accident: false, hasQuestion: false,
    };
  }

  // ------------------------------------------------------------------
  // LLM への注記（お客様には読み上げない）
  // ------------------------------------------------------------------

  guidanceNote(obs: CustomerObservation): string {
    const lines: string[] = [];
    const st = (k: SlotKey): string => {
      const s = this.slots[k];
      if (s.gaveUp && s.status !== 'confirmed') return '未確認（聞き取り上限・担当者確認へ）';
      if (s.status === 'empty') return '未';
      const v = k === 'phone' ? hyphenatePhone(s.value ?? '') : k === 'datetime' ? (this.datetimeParsed?.display ?? s.value) : s.value;
      return `${v}（${s.status === 'confirmed' ? '確認済み' : '未確認'}）`;
    };
    lines.push(`聞き取り状況：用件=${st('request')}／お名前=${st('name')}／電話番号=${st('phone')}／希望日時=${st('datetime')}／要約確認=${this.summaryConfirmed ? '済み' : 'まだ'}`);
    if (this.datetimeParsed) {
      const p = this.datetimeParsed;
      const c = this.datetimeCheck;
      const bits = [`「${p.source}」→ ${p.display}`];
      if (p.assumptions.length) bits.push(`仮定：${p.assumptions.join('、')}（復唱で確認）`);
      if (c?.status === 'unknown_hours') bits.push('営業時間データが無いため、可否は断定せず「担当者が確認してご連絡」とする');
      if (c?.message && c.status !== 'unknown_hours') bits.push(c.message);
      lines.push(`希望日時の変換：${bits.join('／')}`);
    }
    if (this.openAtStart === false) lines.push('いまは営業時間外。担当者への転送はせず、折り返しで受け付ける。');
    if (this.mode === 'handoff') {
      const label = this.escalation === 'emergency' ? '緊急・事故' : this.escalation === 'complaint' ? '苦情' : '担当者希望';
      lines.push(`引き継ぎ優先（${label}）：聞き取りを無理に続けない。言い訳・判断はしない。折り返し先の電話番号の確認だけ行い、担当者から折り返すと伝える。`);
      if (this.injury) lines.push('けが人の可能性：最初に「お怪我をされた方がいらっしゃる場合は、すぐに119番へ」と案内する。');
    }
    if (obs.askedUnverifiable === 'price') lines.push('金額を聞かれた：FAQに書かれた金額以外は言わない。目安も言わない。「担当者が確認して折り返しご案内」とする。');
    if (obs.askedUnverifiable === 'other') lines.push('在庫・空き・来店可否・対応可否などを聞かれた：FAQかツールの結果に無いことは断定・約束しない。分からなければ担当者から折り返し。');
    for (const k of (['name', 'phone', 'datetime', 'request'] as SlotKey[])) {
      const s = this.slots[k];
      if (s.askCount >= this.maxAsk && s.status === 'empty' && !s.gaveUp) {
        lines.push(`${SLOT_LABEL[k]}を${s.askCount}回聞いても取れていない：同じ質問を繰り返さない。担当者確認に回して先へ進む。`);
      }
    }
    if (this.interrupted) lines.push('直前のあなたの発話は途中で遮られた。お客様の話を優先し、確認は改めて行う。');
    const can = this.canFinalize();
    if (!can.ok) lines.push('まだ確定しない：「承りました」「確定しました」「お待ちしております」等は言わない。');
    lines.push(`次にすること（1つだけ、短く）：${this.nextQuestion()}`);
    return `（システム注記・お客様には読み上げない：${lines.join(' ')}）`;
  }

  // ------------------------------------------------------------------
  // スナップショット（テスト・引き継ぎメモ用）
  // ------------------------------------------------------------------

  snapshot(): TrackerSnapshot {
    return {
      intent: this.intent,
      escalation: this.escalation,
      escalationStrong: this.escalationStrong,
      injury: this.injury,
      accident: this.accident,
      slots: JSON.parse(JSON.stringify(this.slots)),
      phoneSource: this.phoneSource,
      phoneZeroAssumed: this.phoneZeroAssumed,
      callerId: this.callerId,
      datetime: this.datetimeParsed ? { ...this.datetimeParsed } : null,
      datetimeCheck: this.datetimeCheck ? { ...this.datetimeCheck } : null,
      summaryConfirmed: this.summaryConfirmed,
      callbackOffered: this.callbackOffered,
      booked: this.booked,
      bookingFailed: this.bookingFailed,
      finalized: this.finalized,
      ended: this.ended,
      openAtStart: this.openAtStart,
      hoursKnown: this.hoursKnown,
      totalUnheard: this.totalUnheard,
      askedPrice: this.askedPrice,
      askedOther: this.askedOther,
      required: this.requiredSlots(),
      firstUtterances: [...this.firstUtterances],
      requestShort: this.requestShort(),
    };
  }
}

export interface TrackerSnapshot {
  intent: Intent | null;
  escalation: Escalation | null;
  escalationStrong: boolean;
  injury: boolean;
  accident: boolean;
  slots: Record<SlotKey, Slot>;
  phoneSource: PhoneSource | null;
  phoneZeroAssumed: boolean;
  callerId: string | null;
  datetime: ParsedDateTime | null;
  datetimeCheck: DateCheck | null;
  summaryConfirmed: boolean;
  callbackOffered: boolean;
  booked: { label: string } | null;
  bookingFailed: boolean;
  finalized: boolean;
  ended: boolean;
  openAtStart: boolean | null;
  hoursKnown: boolean;
  totalUnheard: number;
  askedPrice: number;
  askedOther: number;
  required: SlotKey[];
  firstUtterances: string[];
  requestShort: string;
}

function norm(s: string): string {
  return s.replace(/[\s、。！？!?]/g, '');
}

function rank(e: Escalation): number {
  return e === 'emergency' ? 3 : e === 'complaint' ? 2 : 1;
}
