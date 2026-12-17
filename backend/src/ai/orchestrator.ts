import { chatJson, chatTextStream, chatAgentStream, llmEnabled, type ToolSpec, type ToolRunner } from './llm.js';
import { buildSystemPrompt, buildReplyPrompt, buildOutboundSystemPrompt } from './prompts.js';
import { schedulingTools, makeSchedulingRunner } from './schedulingTools.js';
import { isAssessmentTenant } from '../calendar/index.js';
import { phoneHeardNote, speakPhoneNumbers } from './phone.js';
import { config } from '../config.js';
import { DialogTracker, hyphenatePhone, type CustomerObservation, type DirectReply, type Intent } from './dialog/tracker.js';
import { guardReply, emptyToolInfo, type TurnToolInfo } from './dialog/guard.js';
import { buildHandoffMemo, type HandoffMemo } from './dialog/handoff.js';
import { jstParts } from './dialog/datetime.js';
import { INJURY_SAFETY } from './dialog/phrases.js';
import type { CallSignals } from './schedulingTools.js';
import type { AiTurnResult, CallCategory, ExtractedFields, TenantContext, TranscriptLine } from '../types.js';

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * 会話の頭脳（LLM）の差し替え口。本番は llm.ts（Claude / OpenAI互換）を使い、
 * テスト・シミュレーションでは台本どおりに返すモックを渡す（課金APIを呼ばない）。
 */
export interface LlmAdapter {
  /** ツール付きで最終返答を生成。onDelta には最終返答、onFiller には中間の繋ぎ言葉。 */
  agentStream(
    messages: Msg[], tools: ToolSpec[], runTool: ToolRunner,
    onDelta: (t: string) => void, onFiller: (t: string) => void,
  ): Promise<string | null>;
  /** ツール無しで返答を生成。 */
  textStream(messages: Msg[], onDelta: (t: string) => void): Promise<string | null>;
}

export const defaultLlm: LlmAdapter = {
  agentStream: (m, tools, run, onDelta, onFiller) => chatAgentStream(m, tools, run, onDelta, 400, onFiller),
  textStream: (m, onDelta) => chatTextStream(m, onDelta),
};

export interface OrchestratorDeps {
  /** LLM の差し替え（未指定なら本番の llm.ts。キー未設定なら LLM なし）。 */
  llm?: LlmAdapter | null;
  /** ツール実行の差し替え（未指定なら DB/カレンダーを使う本番のツール）。 */
  toolRunnerFactory?: (signals: CallSignals) => ToolRunner;
  /** 現在時刻（テストで固定）。 */
  now?: () => Date;
  /** 会話ガードを使うか（未指定なら config.conversationGuardEnabled）。 */
  guard?: boolean;
  /** 実際の電話転送を使うか（未指定なら config.voiceTransferEnabled）。 */
  voiceTransfer?: boolean;
}

export interface TurnResult {
  reply: string;
  should_transfer: boolean;
  should_end_call: boolean;
}

const EMPTY_EXTRACTED: ExtractedFields = {
  customer_name: null,
  company_name: null,
  requested_datetime: null,
  request_detail: null,
  callback_requested: false,
  callback_number_confirmed: false,
};

/**
 * 1通話分の会話を保持し、ターンごとに AI 応答を生成する。
 * Twilio Conversation Relay の1セッション = 1 Orchestrator。
 */
export class ConversationOrchestrator {
  private readonly history: TranscriptLine[] = [];
  private extracted: ExtractedFields = { ...EMPTY_EXTRACTED };
  private lastResult: AiTurnResult | null = null;
  private endCallRequested = false; // end_call ツールで通話終了が要求されたか
  // 履歴の index → AI にだけ渡す注記（電話番号の先頭桁欠け検知など）。
  // 文字起こし・要約（transcript）には混ぜない。
  private readonly notes = new Map<number, string>();

  // outbound を渡すと「電話をかける側」のプロンプトに切り替わる。
  // runtime にDB上のtenantId/callIdを渡すと、着信時にスケジューリング用ツールを有効化する。
  // 着信の会話ガード（聞き取り状態の管理）。アウトバウンドでは使わない。
  readonly tracker: DialogTracker | null;
  private readonly llm: LlmAdapter | null;
  private readonly now: () => Date;
  private readonly voiceTransfer: boolean;
  /** 直近ターンでガードが行った修正（ログ・テスト用）。 */
  lastGuardActions: string[] = [];
  /** 直近ターンが LLM を使わずに決定的に返答した理由（ログ・テスト用）。 */
  lastDirectReason: string | null = null;
  /** ツールゲートで止めた記録（ログ・テスト用）。 */
  readonly blockedTools: { name: string; reason: string }[] = [];

  constructor(
    private readonly ctx: TenantContext,
    private readonly outbound?: { purpose: string; goal: string },
    private readonly runtime?: { tenantId: string; callId: string | null; callerId?: string | null },
    private readonly deps: OrchestratorDeps = {},
  ) {
    this.now = deps.now ?? (() => new Date());
    this.llm = deps.llm !== undefined ? deps.llm : (llmEnabled ? defaultLlm : null);
    this.voiceTransfer = deps.voiceTransfer ?? config.voiceTransferEnabled;
    const guardOn = deps.guard ?? config.conversationGuardEnabled;
    this.tracker = !outbound && guardOn
      ? new DialogTracker(ctx, { callerId: runtime?.callerId ?? null, now: this.now })
      : null;
  }

  private systemPrompt(): string {
    return this.outbound
      ? buildOutboundSystemPrompt(this.ctx, this.outbound.purpose, this.outbound.goal)
      : buildSystemPrompt(this.ctx);
  }

  // LLM に渡す会話。お客様の発話に注記があれば、その発話の末尾に付けて渡す。
  private llmMessages(system: string): Msg[] {
    const out: Msg[] = [{ role: 'system', content: system }];
    this.history.forEach((l, i) => {
      if (l.speaker === 'system') return;
      const role = (l.speaker === 'customer' ? 'user' : 'assistant') as 'user' | 'assistant';
      const content = this.notes.has(i) ? `${l.message}\n${this.notes.get(i)}` : l.message;
      const prev = out[out.length - 1];
      // 冒頭のあいさつ（AI）だけが先頭に来る場合は渡さない（従来どおり、お客様の発話から始める）。
      if (prev.role === 'system' && role === 'assistant') return;
      // 無音への言い直し等で同じ役割が続いたら1つにまとめる（API が交互を要求するため）。
      if (prev.role === role) prev.content += `\n${content}`;
      else out.push({ role, content });
    });
    return out;
  }

  // お客様の発話を履歴に積み、電話番号の聞き取りに不整合があれば注記を付ける。
  private pushCustomer(text: string): void {
    const prevAi = [...this.history].reverse().find((l) => l.speaker === 'ai')?.message ?? '';
    this.history.push({ speaker: 'customer', message: text });
    // 電話番号の話題のときだけ判定（管理番号・金額などを誤って電話番号扱いしない）。
    const phoneContext = /電話|番号|携帯|連絡先|ご連絡/.test(prevAi) || /電話|番号|携帯|ゼロ|0[5789]0/.test(text);
    if (!phoneContext) return;
    const note = phoneHeardNote(text);
    if (note) this.notes.set(this.history.length - 1, note);
  }

  // 音声用：返答を平文でストリーミング生成し、合間を最小化する。
  // 分類・抽出はここでは行わず（通話後の要約でまとめて行う）、転送判定だけ軽量に行う。
  private replyPrompt(): string {
    return this.outbound
      ? buildOutboundSystemPrompt(this.ctx, this.outbound.purpose, this.outbound.goal)
      : buildReplyPrompt(this.ctx);
  }

  /**
   * ユーザ発話を受けて、返答を生成する（音声）。
   * 着信では会話ガード（DialogTracker）が聞き取り状態を管理し、
   *  - 聞き取れない／もしもし／訂正／電話番号の復唱／要約確認 は LLM を使わず決定的に返答、
   *  - それ以外は LLM に「状況と次にすること」の注記を渡して返答させ、話す前に出力ガードで検査する。
   * onDelta に届いた分から発話される。
   */
  async handleUserUtteranceStream(text: string, onDelta: (t: string) => void): Promise<TurnResult> {
    if (!this.tracker) return this.legacyStream(text, onDelta);
    const tracker = this.tracker;
    this.lastGuardActions = [];
    this.lastDirectReason = null;

    const obs = tracker.observeCustomer(text);
    this.pushCustomer(text);

    const direct = tracker.directReply(obs);
    if (direct) return this.speakDirect(direct, obs, onDelta);

    // LLM に渡す注記（お客様には読み上げない・文字起こしには残さない）。
    const idx = this.history.length - 1;
    const guidance = tracker.guidanceNote(obs);
    this.notes.set(idx, this.notes.has(idx) ? `${this.notes.get(idx)}\n${guidance}` : guidance);

    const toolInfo = emptyToolInfo();
    let raw: string | null = null;
    if (this.llm) {
      let buf = '';
      const collect = (t: string) => { buf += t; };
      const messages = this.llmMessages(this.replyPrompt());
      const runner = this.gatedRunner(toolInfo);
      raw = runner
        ? await this.llm.agentStream(messages, schedulingTools, runner, collect, onDelta)
        : await this.llm.textStream(messages, collect);
      if (!raw && buf) raw = buf;
    }
    if (!raw || !raw.trim()) {
      raw = tracker.nextQuestion();
      this.lastGuardActions.push('llm_unavailable_fallback');
    }

    const g = guardReply(raw, tracker, this.ctx, obs, toolInfo);
    this.lastGuardActions.push(...g.actions);
    let reply = g.text;

    // 転送判定：担当者希望・苦情・緊急で、実転送が有効・転送先あり・営業時間内のときだけ。
    // それ以外（既定）は折り返しで引き継ぐ（以前は「おつなぎします」と言って切断していた）。
    const should_transfer = this.transferDecision();
    if (should_transfer) reply = `${tracker.injury ? INJURY_SAFETY : ''}担当者におつなぎします。少々お待ちください。`;

    onDelta(reply);
    this.history.push({ speaker: 'ai', message: reply });
    tracker.observeAi(reply);
    const should_end_call = this.endCallRequested;
    if (should_end_call) tracker.ended = true;
    this.updateLatest(reply, should_transfer, should_end_call);
    return { reply, should_transfer, should_end_call };
  }

  private speakDirect(direct: DirectReply, _obs: CustomerObservation, onDelta: (t: string) => void): TurnResult {
    const reply = speakPhoneNumbers(direct.reply);
    this.lastDirectReason = direct.reason;
    onDelta(reply);
    this.history.push({ speaker: 'ai', message: reply });
    this.tracker!.observeAi(reply);
    if (direct.endCall) this.endCallRequested = true;
    this.updateLatest(reply, false, direct.endCall);
    return { reply, should_transfer: false, should_end_call: direct.endCall };
  }

  /** 冒頭のあいさつ（WS が読み上げた分）を履歴と聞き取り状態に反映する。 */
  noteGreeting(text: string): void {
    if (!text.trim()) return;
    this.history.push({ speaker: 'ai', message: text });
    this.tracker?.observeAi(text);
  }

  /** 無音が続いた（WS のタイマーから呼ぶ）。聞き取れないときと同じく言い方を変えて聞き直し、上限で終話。 */
  handleSilence(onDelta: (t: string) => void): TurnResult | null {
    if (!this.tracker || this.tracker.ended) return null;
    const obs = this.tracker.observeSilence();
    return this.speakDirect(this.tracker.unheardReply(), obs, onDelta);
  }

  /** お客様の割り込みで AI の発話が途中で止まった。履歴を実際に聞こえた所までに直す。 */
  handleInterrupt(spoken: string | undefined): void {
    const last = this.history[this.history.length - 1];
    if (last?.speaker === 'ai' && typeof spoken === 'string') {
      last.message = spoken.trim() ? `${spoken.trim()}…（途中で遮られました）` : '（発話は遮られました）';
    }
    this.tracker?.noteInterrupted(spoken ?? '');
  }

  // ツール実行の前に、確認が取れているかを決定的に検査する（取れていなければ実行しない）。
  private gatedRunner(info: TurnToolInfo): ToolRunner | null {
    const tid = this.runtime?.tenantId;
    if (!this.deps.toolRunnerFactory && !tid) return null;
    const signals: CallSignals = { endCall: false };
    const assessment = isAssessmentTenant(this.ctx.industry, this.ctx.receptionTypes);
    const inner = this.deps.toolRunnerFactory
      ? this.deps.toolRunnerFactory(signals)
      : makeSchedulingRunner(tid!, this.runtime?.callId ?? null, signals, assessment);
    const tracker = this.tracker!;
    return async (name, input) => {
      info.called.add(name);
      const blocked = this.gateTool(name, input ?? {});
      if (blocked) {
        this.blockedTools.push({ name, reason: String(blocked.reason) });
        return blocked;
      }
      // 予約には「確認済みの」お名前・電話番号を使う（先頭0欠けなどの取り違え防止）。
      if (name === 'book_appointment' && input) {
        const { name: n, phone: p } = tracker.slots;
        if (p.value && (p.status === 'confirmed' || tracker.summaryConfirmed)) input.phone = hyphenatePhone(p.value);
        if (n.value && (n.status === 'confirmed' || tracker.summaryConfirmed)) input.customer_name = n.value;
      }
      const out = await inner(name, input);
      tracker.noteTool(name, out);
      const o = (out ?? {}) as Record<string, unknown>;
      if (name === 'find_available_slots' && Array.isArray(o.slots) && o.slots.length > 0) info.slotsFound = true;
      if (name === 'book_appointment' && o.booked === true) info.booked = true;
      if ((name === 'cancel_appointment' && o.cancelled === true) || (name === 'reschedule_appointment' && o.rescheduled === true)) info.managed = true;
      if (name === 'end_call' && signals.endCall) this.endCallRequested = true;
      return out;
    };
  }

  private gateTool(name: string, input: Record<string, any>): Record<string, unknown> | null {
    const tracker = this.tracker!;
    if (name === 'book_appointment') {
      const can = tracker.canFinalize();
      if (!can.ok) {
        return { booked: false, reason: 'needs_confirmation',
          message: `まだお客様の確認が取れていないため予約しません。次の一文だけをお客様に伝えてください：「${tracker.nextQuestion()}」` };
      }
      const date = String(input.date ?? ''); const time = String(input.time ?? '');
      const p = jstParts(this.now());
      const today = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
      const nowHm = `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
      const t2 = /^\d{1,2}:\d{2}$/.test(time) ? time.padStart(5, '0') : time;
      if (date && (date < today || (date === today && t2 && t2 <= nowHm))) {
        return { booked: false, reason: 'past_datetime', message: 'その日時はすでに過ぎています。お客様に別の日時を伺ってください。' };
      }
      const dt = tracker.datetimeParsed;
      if (dt && ((dt.date && date && dt.date !== date) || (dt.time && t2 && dt.time !== t2))) {
        return { booked: false, reason: 'datetime_mismatch',
          message: `お客様に確認した日時（${dt.label}）と違います。確認した日時で予約するか、改めてお客様に確認してください。` };
      }
    }
    if ((name === 'cancel_appointment' || name === 'reschedule_appointment') && !tracker.consentGiven) {
      return { [name === 'cancel_appointment' ? 'cancelled' : 'rescheduled']: false, reason: 'needs_consent',
        message: '対象のご予約を読み上げて、お客様の「はい」をいただいてから実行してください。' };
    }
    if (name === 'end_call' && !tracker.canFinalize().ok) {
      return { ended: false, reason: 'not_confirmed',
        message: `まだ確認が済んでいないため通話を終えません。次の一文をお客様に伝えてください：「${tracker.nextQuestion()}」` };
    }
    return null;
  }

  private transferDecision(): boolean {
    const t = this.tracker!;
    if (!t.escalation) return false;
    if (!this.voiceTransfer) return false;
    if (!(this.ctx.humanTransferEnabled && this.ctx.transferPhoneNumber)) return false;
    if (t.openAtStart === false) return false; // 営業時間外は折り返し
    // つながらなかった時に折り返せるよう、番号の確認（または発信者番号）があること。
    return t.canFinalize().ok || Boolean(t.callerId);
  }

  private updateLatest(reply: string, should_transfer: boolean, should_end_call: boolean): void {
    const t = this.tracker!;
    const s = t.slots;
    const extracted: ExtractedFields = {
      customer_name: s.name.value,
      company_name: null,
      requested_datetime: t.datetimeParsed?.display ?? null,
      request_detail: s.request.value,
      callback_requested: Boolean(t.escalation) || t.intent === 'callback' || t.callbackOffered,
      callback_number_confirmed: s.phone.status === 'confirmed' || (Boolean(s.phone.value) && t.summaryConfirmed),
    };
    this.extracted = extracted;
    this.lastResult = {
      reply, intent: intentToCategory(t.escalation ?? t.intent), state: t.mode === 'handoff' ? 'transfer_precheck' : t.finalized ? 'closing' : 'intent_detected',
      extracted, should_transfer: should_transfer || Boolean(this.lastResult?.should_transfer),
      should_end_call: should_end_call || Boolean(this.lastResult?.should_end_call),
      next_action: null, confidence: 0.8,
    };
  }

  /** 担当者向けの引き継ぎメモ（構造化）。着信の会話ガードが無ければ null。 */
  handoffMemo(): HandoffMemo | null {
    if (!this.tracker) return null;
    return buildHandoffMemo(this.tracker.snapshot(), this.history, this.now());
  }

  /**
   * ユーザ発話を受けて、返答をストリーミング生成する（音声の合間を最小化）。
   * onDelta にトークンが届くたびに即発話できる。返り値は確定した返答全文等。
   */
  private async legacyStream(text: string, onDelta: (t: string) => void): Promise<TurnResult> {
    this.pushCustomer(text);

    let reply: string | null = null;
    if (this.llm && !this.outbound) {
      const messages = this.llmMessages(this.replyPrompt());
      // DB上のtenantIdがあれば、空き確認・仮予約・通話終了ツールを使えるようにする。
      const tid = this.runtime?.tenantId;
      if (tid) {
        const signals = { endCall: false };
        const assessment = isAssessmentTenant(this.ctx.industry, this.ctx.receptionTypes);
        const runner = makeSchedulingRunner(tid, this.runtime?.callId ?? null, signals, assessment);
        reply = await this.llm.agentStream(messages, schedulingTools, runner, onDelta, onDelta);
        if (signals.endCall) this.endCallRequested = true;
      } else {
        reply = await this.llm.textStream(messages, onDelta);
      }
    } else if (this.llm && this.outbound) {
      // アウトバウンドは従来のJSON経路（能動発話・判定が必要なため）。
      const r = await this.callLlm();
      if (r) { reply = r.reply; onDelta(r.reply); this.lastResult = r; }
    }

    if (!reply || !reply.trim()) {
      const fb = this.fallback(text);
      reply = fb.reply;
      onDelta(reply);
      this.lastResult = fb;
    }

    this.history.push({ speaker: 'ai', message: reply });
    // 軽量な転送判定（実発話の転送はMVP未実装のため、基本は折り返し運用＝自動切断しない）。
    const wantsHuman = /担当者と|担当の方|人と話|責任者|オペレーター|クレーム/.test(text);
    const canTransfer = Boolean(this.ctx.humanTransferEnabled && this.ctx.transferPhoneNumber);
    const should_transfer = wantsHuman && canTransfer;
    // end_call ツールが呼ばれたターンのみ通話終了（営業お断り後／用件完了の締め後）。
    const should_end_call = this.endCallRequested;
    if (!this.lastResult) {
      this.lastResult = {
        reply, intent: 'other', state: 'initial', extracted: this.extracted,
        should_transfer, should_end_call, next_action: null, confidence: 0.5,
      };
    } else {
      this.lastResult.should_transfer = this.lastResult.should_transfer || should_transfer;
      this.lastResult.should_end_call = this.lastResult.should_end_call || should_end_call;
    }
    return { reply, should_transfer, should_end_call };
  }

  get transcript(): TranscriptLine[] {
    return this.history;
  }

  /** テスト・診断用：AI にだけ渡した注記（履歴 index → 注記）。 */
  get aiNotes(): ReadonlyMap<number, string> {
    return this.notes;
  }

  get latest(): AiTurnResult | null {
    return this.lastResult;
  }

  /** ユーザ発話を受けて AI のターン結果を返す。履歴も内部に蓄積する。 */
  async handleUserUtterance(text: string): Promise<AiTurnResult> {
    this.pushCustomer(text);

    const result = (await this.callLlm()) ?? this.fallback(text);

    // 判明済みフィールドは保持しつつ更新（null で上書きしない）。
    this.extracted = mergeExtracted(this.extracted, result.extracted);
    result.extracted = this.extracted;

    this.history.push({ speaker: 'ai', message: result.reply });
    this.lastResult = result;
    return result;
  }

  private async callLlm(): Promise<AiTurnResult | null> {
    if (!llmEnabled || this.deps.llm === null) return null;
    const messages = this.llmMessages(this.systemPrompt());
    const raw = await chatJson<Partial<AiTurnResult>>(messages);
    return raw ? normalize(raw) : null;
  }

  /** LLM が使えない/失敗時の最低限の応答（デモが止まらないように）。 */
  private fallback(text: string): AiTurnResult {
    const t = text.toLowerCase();
    const wantsHuman = /担当|人|責任者|オペレーター/.test(text);
    if (wantsHuman && this.ctx.humanTransferEnabled && this.ctx.transferPhoneNumber) {
      return {
        reply: '承知しました。担当者におつなぎします。少々お待ちください。',
        intent: 'transfer', state: 'transfer_ready', extracted: this.extracted,
        should_transfer: true, should_end_call: false, next_action: '担当者へ転送', confidence: 0.5,
      };
    }
    return {
      reply: 'ご用件をお伺いします。ご予約、お問い合わせ、折り返しのご希望など、ご用件をお話しください。',
      intent: 'other', state: 'initial', extracted: this.extracted,
      should_transfer: false, should_end_call: false, next_action: null, confidence: 0.2,
    };
  }
}

function mergeExtracted(prev: ExtractedFields, next: ExtractedFields): ExtractedFields {
  return {
    customer_name: next.customer_name ?? prev.customer_name,
    company_name: next.company_name ?? prev.company_name,
    requested_datetime: next.requested_datetime ?? prev.requested_datetime,
    request_detail: next.request_detail ?? prev.request_detail,
    callback_requested: next.callback_requested || prev.callback_requested,
    callback_number_confirmed: next.callback_number_confirmed || prev.callback_number_confirmed,
  };
}

// LLM 出力の欠損を補い、型を安全化する。
function normalize(raw: Partial<AiTurnResult>): AiTurnResult {
  return {
    reply: typeof raw.reply === 'string' && raw.reply.trim()
      ? raw.reply
      : '申し訳ありません。もう一度お願いできますか？',
    intent: raw.intent ?? 'other',
    state: raw.state ?? 'initial',
    extracted: { ...EMPTY_EXTRACTED, ...(raw.extracted ?? {}) },
    should_transfer: Boolean(raw.should_transfer),
    should_end_call: Boolean(raw.should_end_call),
    next_action: raw.next_action ?? null,
    confidence: typeof raw.confidence === 'number' ? raw.confidence : 0,
  };
}

function intentToCategory(i: Intent | null): CallCategory {
  switch (i) {
    case 'reservation': case 'manage': return 'reservation';
    case 'callback': return 'callback';
    case 'pricing': return 'pricing';
    case 'inquiry': return 'inquiry';
    case 'complaint': return 'complaint';
    case 'emergency': case 'human_request': return 'transfer';
    default: return 'other';
  }
}
