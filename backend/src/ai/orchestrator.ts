import { chatJson, chatTextStream, chatAgentStream, llmEnabled } from './llm.js';
import { buildSystemPrompt, buildReplyPrompt, buildOutboundSystemPrompt } from './prompts.js';
import { schedulingTools, makeSchedulingRunner } from './schedulingTools.js';
import { isAssessmentTenant } from '../calendar/index.js';
import { createGuardedDelta, guardReply, redactCreditInfo } from './policy.js';
import type { AiTurnResult, ExtractedFields, TenantContext, TranscriptLine } from '../types.js';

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
  // 縮退（AI応答不可）モードで応答した回数。同じ案内を繰り返さず、折り返し案内で自然に終えるために使う。
  private degradedTurns = 0;
  // 返答ガードで差し替えた種類（運用確認用）。
  private readonly guardHits: string[] = [];

  // outbound を渡すと「電話をかける側」のプロンプトに切り替わる。
  // runtime にDB上のtenantId/callIdを渡すと、着信時にスケジューリング用ツールを有効化する。
  constructor(
    private readonly ctx: TenantContext,
    private readonly outbound?: { purpose: string; goal: string },
    private readonly runtime?: {
      tenantId: string; callId: string | null; callerNumber?: string | null;
      // 管理画面の「AI応対テスト」。電話と同じ経路で返答し、予約・SMSなどの書き込みだけ行わない。
      testMode?: boolean;
    },
  ) {}

  /** AI応対テスト用：画面側で保持している会話履歴を入れる（電話では使わない）。 */
  seedHistory(lines: TranscriptLine[]): void {
    this.history.push(...lines);
  }

  // 直近のターンがAI応答を得られず縮退応答になったか（AI応対テストで「LLM未使用」を示すため）。
  private lastDegraded = false;
  get lastTurnDegraded(): boolean {
    return this.lastDegraded;
  }

  private systemPrompt(): string {
    return this.outbound
      ? buildOutboundSystemPrompt(this.ctx, this.outbound.purpose, this.outbound.goal)
      : buildSystemPrompt(this.ctx);
  }

  // 音声用：返答を平文でストリーミング生成し、合間を最小化する。
  // 分類・抽出はここでは行わず（通話後の要約でまとめて行う）、転送判定だけ軽量に行う。
  private replyPrompt(): string {
    return this.outbound
      ? buildOutboundSystemPrompt(this.ctx, this.outbound.purpose, this.outbound.goal)
      : buildReplyPrompt(this.ctx, { callerNumber: this.runtime?.callerNumber ?? null });
  }

  /**
   * ユーザ発話を受けて、返答をストリーミング生成する（音声の合間を最小化）。
   * onDelta にトークンが届くたびに即発話できる。返り値は確定した返答全文等。
   */
  async handleUserUtteranceStream(
    text: string,
    onDelta: (t: string) => void,
  ): Promise<{ reply: string; should_transfer: boolean; should_end_call: boolean }> {
    this.history.push({ speaker: 'customer', message: text });
    this.lastDegraded = false;

    let reply: string | null = null;
    // reply_guard のテナントは、文単位で検査してから読み上げに流す（無効なら素通し）。
    const guarded = createGuardedDelta(onDelta, this.ctx.aiPolicy);
    if (llmEnabled && !this.outbound) {
      const messages = [
        { role: 'system' as const, content: this.replyPrompt() },
        ...this.history.map((l) => ({
          role: (l.speaker === 'customer' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: l.message,
        })),
      ];
      // DB上のtenantIdがあれば、空き確認・仮予約・通話終了ツールを使えるようにする。
      const tid = this.runtime?.tenantId;
      if (tid) {
        const signals = { endCall: false };
        const assessment = isAssessmentTenant(this.ctx.industry, this.ctx.receptionTypes, this.ctx.aiPolicy);
        const runner = makeSchedulingRunner(tid, this.runtime?.callId ?? null, signals, assessment, {
          callerNumber: this.runtime?.callerNumber ?? null, companyName: this.ctx.companyName,
          requestOnly: this.ctx.aiPolicy?.booking === 'request_only',
          dryRun: Boolean(this.runtime?.testMode),
        });
        reply = await chatAgentStream(messages, schedulingTools, runner, guarded.push);
        if (signals.endCall) this.endCallRequested = true;
      } else {
        reply = await chatTextStream(messages, guarded.push);
      }
      guarded.flush();
      // 履歴（文字起こし）にも、実際に読み上げた内容（差し替え後）を残す。
      if (reply) reply = guardReply(reply, this.ctx.aiPolicy).text;
      if (guarded.hits().length) this.guardHits.push(...guarded.hits());
    } else if (llmEnabled && this.outbound) {
      // アウトバウンドは従来のJSON経路（能動発話・判定が必要なため）。
      const r = await this.callLlm();
      if (r) { reply = r.reply; onDelta(r.reply); this.lastResult = r; }
    }

    if (!reply || !reply.trim()) {
      // AI応答が得られなかった（APIキー無効・障害・未設定）。同じ定型文を繰り返さず、
      // 1回目は謝罪＋お名前とご用件の確認、2回目で折り返しをお約束して通話を終える。
      const fb = this.degradedTurn();
      this.lastDegraded = true;
      reply = fb.reply;
      onDelta(reply);
      this.lastResult = fb;
      this.history.push({ speaker: 'ai', message: reply });
      this.redactLastCustomer();
      if (fb.should_end_call) this.endCallRequested = true;
      return { reply, should_transfer: false, should_end_call: fb.should_end_call };
    }
    this.history.push({ speaker: 'ai', message: reply });
    this.redactLastCustomer();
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

  /** 信用情報の記録省略（redact_credit_info のテナントのみ）。応答生成のあとで、直近のお客様の発言と
   *  AIの返答（お客様の話を復唱してしまった場合）を履歴上で置き換える。次のターン以降の会話・要約・記録に残さない。 */
  private redactLastCustomer(): void {
    if (!this.ctx.aiPolicy?.redact_credit_info) return;
    let aiDone = false;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const sp = this.history[i].speaker;
      if (sp === 'ai' && !aiDone) {
        aiDone = true;
        this.history[i] = { ...this.history[i], message: redactCreditInfo(this.history[i].message, this.ctx.aiPolicy) };
      } else if (sp === 'customer') {
        this.history[i] = { ...this.history[i], message: redactCreditInfo(this.history[i].message, this.ctx.aiPolicy) };
        return;
      }
    }
  }

  /** 保存用の文字起こし（信用情報の記録省略を適用）。 */
  redactForRecord(text: string): string {
    return redactCreditInfo(text, this.ctx.aiPolicy);
  }

  /** この通話で返答ガードが差し替えた種類（重複なし）。 */
  get guardedTopics(): string[] {
    return [...new Set(this.guardHits)];
  }

  get transcript(): TranscriptLine[] {
    return this.history;
  }

  get latest(): AiTurnResult | null {
    return this.lastResult;
  }

  /** この通話でAI応答が使えず縮退応答（折り返し案内）をしたか。通話後の通知・要約で使う。 */
  get degraded(): boolean {
    return this.degradedTurns > 0;
  }

  /** ユーザ発話を受けて AI のターン結果を返す。履歴も内部に蓄積する。 */
  async handleUserUtterance(text: string): Promise<AiTurnResult> {
    this.history.push({ speaker: 'customer', message: text });

    const result = (await this.callLlm()) ?? this.fallback(text);

    // 判明済みフィールドは保持しつつ更新（null で上書きしない）。
    this.extracted = mergeExtracted(this.extracted, result.extracted);
    result.extracted = this.extracted;

    this.history.push({ speaker: 'ai', message: result.reply });
    this.lastResult = result;
    return result;
  }

  private async callLlm(): Promise<AiTurnResult | null> {
    if (!llmEnabled) return null;
    const messages = [
      { role: 'system' as const, content: this.systemPrompt() },
      ...this.history.map((l) => ({
        role: (l.speaker === 'customer' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: l.message,
      })),
    ];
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
    return this.degradedTurn();
  }

  /**
   * AIが応答できないときの会話（縮退モード）。無限ループさせず最大2ターンで締める。
   * 実転送は未実装（転送＝切断になる）ため、案内は「担当者から折り返し」に統一する。
   *  1回目: 謝罪 → お名前とご用件を伺う
   *  2回目以降: 折り返しをお約束 → 通話終了（should_end_call）
   * 締めの文言はテナント設定の「フォールバック文」(fallback_message) があればそれを使う。
   */
  private degradedTurn(): AiTurnResult {
    this.degradedTurns++;
    const base = {
      intent: 'callback' as const, extracted: this.extracted, should_transfer: false,
      next_action: '担当者から折り返し連絡（AI応答不可のため）', confidence: 0.1,
    };
    if (this.outbound) {
      // 発信（こちらから架電）の場合は、改めて連絡する旨を伝えて終える。
      return {
        ...base, state: 'closing' as const, should_end_call: true,
        reply: '申し訳ございません。ただいまシステムの都合でご案内ができないため、改めてご連絡いたします。失礼いたします。',
      };
    }
    if (this.degradedTurns === 1) {
      return {
        ...base, state: 'callback_collect_name' as const, should_end_call: false,
        reply: '申し訳ございません。ただいまシステムの都合で、詳しいご案内ができない状態です。'
          + '担当者から折り返しお電話いたしますので、お名前とご用件を簡単にお話しください。',
      };
    }
    const custom = (this.ctx.fallbackMessage ?? '').trim();
    return {
      ...base, state: 'closing' as const, should_end_call: true,
      reply: custom || 'ありがとうございます。承知いたしました。担当者より、おかけいただいたお電話番号へ'
        + '折り返しご連絡いたします。お電話ありがとうございました。失礼いたします。',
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
