import { chatJson, llmEnabled } from './llm.js';
import { buildSummaryPrompt } from './prompts.js';
import { config } from '../config.js';
import type { CallSummary, TranscriptLine } from '../types.js';

/** 通話ログから要約JSONを生成する。LLM未設定・失敗時は文字起こしから作った要約を返す（例外は投げない）。 */
export async function summarizeCall(lines: TranscriptLine[]): Promise<CallSummary> {
  return (await summarizeCallDetailed(lines)).summary;
}

export interface SummarizeResult {
  summary: CallSummary;
  aiGenerated: boolean;   // false = AI要約に失敗/未設定で、文字起こしからの簡易要約
}

/**
 * 要約を生成し、AI要約に成功したかも返す。通話後通知で「AI要約なし」を明示するために使う。
 * degraded=true（通話中にAIが応答できず折り返し案内をした）なら、折り返し希望として扱う。
 */
export async function summarizeCallDetailed(
  lines: TranscriptLine[],
  opts: { degraded?: boolean } = {},
): Promise<SummarizeResult> {
  const transcriptText = lines
    .map((l) => `${speakerLabel(l.speaker)}: ${l.message}`)
    .join('\n');

  // 会話が無ければ LLM を呼ばない（無駄な呼び出し・課金を避ける）。
  if (llmEnabled && lines.length > 0) {
    try {
      const raw = await chatJson<Partial<CallSummary>>(
        [
          { role: 'system', content: buildSummaryPrompt() },
          { role: 'user', content: `通話ログ:\n${transcriptText}` },
        ],
        config.openai.summaryModel,
      );
      if (raw) {
        const summary = normalizeSummary(raw);
        if (opts.degraded) summary.callback_requested = true;
        return { summary, aiGenerated: true };
      }
    } catch (err) {
      console.error('[summarize] 要約生成で例外（文字起こしから簡易要約を作成します）:', String(err).slice(0, 200));
    }
  }
  return { summary: fallbackSummary(lines, Boolean(opts.degraded)), aiGenerated: false };
}

function speakerLabel(s: TranscriptLine['speaker']): string {
  return s === 'customer' ? 'お客様' : s === 'ai' ? 'AI' : s === 'agent' ? '担当者' : 'システム';
}

function normalizeSummary(raw: Partial<CallSummary>): CallSummary {
  return {
    summary: raw.summary ?? '要約を生成できませんでした。',
    category: raw.category ?? 'other',
    customer_name: raw.customer_name ?? null,
    company_name: raw.company_name ?? null,
    requested_datetime: raw.requested_datetime ?? null,
    request_detail: raw.request_detail ?? null,
    next_action: raw.next_action ?? null,
    urgency: raw.urgency ?? 'normal',
    sentiment: raw.sentiment ?? 'neutral',
    callback_requested: Boolean(raw.callback_requested),
    should_follow_up: Boolean(raw.should_follow_up),
  };
}

/** AI要約が使えないときの簡易要約。お客様の発話を抜粋して、通知で内容が分かるようにする。 */
export function fallbackSummary(lines: TranscriptLine[], degraded = false): CallSummary {
  const customer = lines.filter((l) => l.speaker === 'customer').map((l) => l.message.trim()).filter(Boolean);
  let summary: string;
  if (customer.length === 0) {
    summary = lines.length === 0 ? '通話内容なし（会話の記録がありません）' : '（お客様の発話は記録されていません）';
  } else {
    const excerpt = customer.join(' / ');
    summary = `（AI要約なし・お客様の発話の抜粋）${excerpt.length > 400 ? excerpt.slice(0, 400) + '…' : excerpt}`;
  }
  return {
    summary,
    category: degraded ? 'callback' : 'other',
    customer_name: null, company_name: null,
    requested_datetime: null, request_detail: customer.length ? customer.join(' / ').slice(0, 200) : null,
    next_action: degraded ? '担当者から折り返し連絡（通話中にAIが応答できなかったため）' : '通話内容を確認し、必要なら折り返し連絡',
    urgency: 'normal', sentiment: 'neutral',
    callback_requested: degraded, should_follow_up: true,
  };
}
