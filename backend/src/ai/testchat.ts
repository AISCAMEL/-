import { llmEnabled } from './llm.js';
import { ConversationOrchestrator } from './orchestrator.js';
import type { ExtractedFields, TenantContext, TranscriptLine } from '../types.js';

const EMPTY: ExtractedFields = {
  customer_name: null, company_name: null, requested_datetime: null,
  request_detail: null, callback_requested: false, callback_number_confirmed: false,
};

export interface TestTurn { role: 'customer' | 'ai'; content: string; }

/** AI応対テストの返答がどこから来たか。llm = 電話と同じ経路のAI応答。 */
export type TestEngine = 'llm' | 'llm_failed' | 'no_llm';

/** LLMに接続できず簡易応答になったことを、画面上で見分けられるようにする目印。 */
export const NO_LLM_MARK = '【AI未接続の簡易応答】';

const TEST_SCREEN_NOTE = /（これはテスト画面です）/g;

/** 画面の会話履歴を、電話の会話履歴と同じ形にする（冒頭のあいさつは電話でも履歴に入らないため除く）。 */
export function testHistoryToTranscript(history: TestTurn[]): TranscriptLine[] {
  const lines = history
    .filter((t) => t && (t.role === 'customer' || t.role === 'ai') && typeof t.content === 'string')
    .map((t) => ({ speaker: t.role, message: t.content.replace(TEST_SCREEN_NOTE, '').trim() }) as TranscriptLine)
    .filter((l) => l.message);
  while (lines.length && lines[0].speaker === 'ai') lines.shift();
  return lines;
}

/**
 * 管理画面の「AI応対テスト」用。電話の着信と同じ経路（同じプロンプト・同じLLM・同じツール・
 * 同じ応対方針〔返答ガード・予約は希望受付のみ 等〕）で1ターンの返答を作る。
 * 予約・変更・キャンセル・SMS送信は行わない（dryRun）。通話履歴・通知も残さない。
 * tenantId が無い（デモ等）ときはツールなしで返答する。
 */
export async function tenantTestReply(
  ctx: TenantContext, history: TestTurn[], message: string, tenantId?: string | null,
): Promise<{
  reply: string; intent: string; should_transfer: boolean; should_end_call: boolean;
  guarded?: string[]; engine: TestEngine;
}> {
  if (!llmEnabled) {
    const fb = fallback(ctx, message);
    return { ...fb, reply: `${NO_LLM_MARK}${fb.reply}`, intent: fb.intent, engine: 'no_llm' };
  }
  const orch = new ConversationOrchestrator(
    ctx, undefined,
    tenantId ? { tenantId, callId: null, callerNumber: null, testMode: true } : undefined,
  );
  orch.seedHistory(testHistoryToTranscript(history));
  const r = await orch.handleUserUtteranceStream(message, () => {});
  if (orch.lastTurnDegraded) {
    return {
      reply: `${NO_LLM_MARK}${r.reply}`, intent: 'fallback',
      should_transfer: false, should_end_call: r.should_end_call, engine: 'llm_failed',
    };
  }
  return {
    reply: r.reply,
    // 電話の経路は分類をしない（通話後の要約で行う）。画面に「分類」札が出なければAI応答。
    intent: '',
    should_transfer: r.should_transfer,
    should_end_call: r.should_end_call,
    guarded: orch.guardedTopics,
    engine: 'llm',
  };
}

// LLM未設定(デモ)時の簡易応答。FAQに一致すればFAQ回答、転送語なら転送。
function fallback(ctx: TenantContext, message: string): { reply: string; intent: string; should_transfer: boolean; should_end_call: boolean } {
  const wantsHuman = /担当|責任者|オペレーター|人に|人と/.test(message);
  if (wantsHuman) {
    return ctx.humanTransferEnabled && ctx.transferPhoneNumber
      ? { reply: '承知しました。担当者におつなぎします。少々お待ちください。', intent: 'transfer', should_transfer: true, should_end_call: false }
      : { reply: ctx.fallbackMessage ?? '申し訳ありません。担当者より折り返しご連絡いたします。', intent: 'callback', should_transfer: false, should_end_call: false };
  }
  // FAQ簡易マッチ（質問文・キーワードの部分一致）
  const hit = ctx.faqs.find((f) => {
    const q = f.question ?? '';
    return q && (message.includes(q.slice(0, 4)) || q.split(/\s|　/).some((w) => w.length >= 2 && message.includes(w)));
  });
  if (hit) return { reply: hit.answer, intent: 'inquiry', should_transfer: false, should_end_call: false };

  if (/予約|取りたい|空いて/.test(message)) {
    return { reply: 'ご予約希望ですね。ご希望の日にちとお時間を教えてください。', intent: 'reservation', should_transfer: false, should_end_call: false };
  }
  if (/折り返し|かけ直し|あとで/.test(message)) {
    return { reply: '折り返しのご希望ですね。お名前とご用件を伺えますか？', intent: 'callback', should_transfer: false, should_end_call: false };
  }
  return {
    reply: '申し訳ありません。こちらで確認できる情報には詳細がありません。担当者より確認してご案内する形でもよろしいでしょうか？',
    intent: 'other', should_transfer: false, should_end_call: false,
  };
}

// 未使用だが将来の拡張用に空のextractedを公開
export const emptyExtracted = EMPTY;
