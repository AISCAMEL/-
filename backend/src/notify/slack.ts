import type { CallSummary } from '../types.js';
import { CATEGORY_LABEL } from './email.js';

export interface SlackNotificationInput {
  fromNumber: string;
  summary: CallSummary;
  statusLabel: string;
  // 通話の付帯情報（通話終了通知で使用。再通知など無い場合は省略可）
  call?: {
    toNumber?: string;
    startedAt?: Date;
    durationSec?: number;
    callSid?: string;
    aiSummary?: boolean;   // false = AI要約に失敗し、文字起こしからの簡易要約
    aiDegraded?: boolean;  // true = 通話中にAIが応答できず、折り返し案内で終話
    note?: string;         // その他の注記
  };
}

export type SlackResult = { ok: boolean; error?: string };

/**
 * Slack通知の宛先を決める。
 * テナント設定 slack_webhook_url を優先し、未設定なら環境変数 SLACK_WEBHOOK_URL を使う。
 * どちらも無ければ空文字（＝送信しない）。
 */
export function resolveSlackWebhookUrl(tenantWebhookUrl?: string | null): string {
  const tenant = (tenantWebhookUrl ?? '').trim();
  if (tenant) return tenant;
  return (process.env.SLACK_WEBHOOK_URL ?? '').trim();
}

/** Slack Incoming Webhook に通話結果を通知する。 */
export async function sendSlackNotification(
  webhookUrl: string,
  input: SlackNotificationInput,
): Promise<SlackResult> {
  return postToSlack(webhookUrl, { blocks: buildBlocks(input), text: '新しい電話受付がありました' });
}

async function postToSlack(webhookUrl: string, payload: unknown): Promise<SlackResult> {
  if (!webhookUrl) return { ok: false, error: 'no webhook url' };
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `Slack ${res.status}: ${await res.text()}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export function buildBlocks({ fromNumber, summary, statusLabel, call }: SlackNotificationInput) {
  const v = (x: string | null) => x ?? '—';
  const fields = [
    ['顧客名', v(summary.customer_name)],
    ['会社名', v(summary.company_name)],
    ['電話番号', fromNumber || '—'],
    ['要件', CATEGORY_LABEL[summary.category] ?? 'その他'],
    ['希望日時', v(summary.requested_datetime)],
    ['対応結果', statusLabel],
  ];
  if (call?.toNumber) fields.push(['着信先番号', call.toNumber]);
  if (call?.startedAt) fields.push(['着信時刻(JST)', formatJst(call.startedAt)]);
  if (typeof call?.durationSec === 'number') fields.push(['通話時間', formatDuration(call.durationSec)]);

  const warnings: string[] = [];
  if (call?.aiDegraded) warnings.push('⚠️ 通話中にAIが応答できず、折り返し案内で終話しました（LLMのAPIキー・障害を確認してください）。');
  if (call?.aiSummary === false) warnings.push('⚠️ AI要約を生成できなかったため、お客様の発話を抜粋しています。');
  if (call?.note) warnings.push(`⚠️ ${call.note}`);

  return [
    { type: 'header', text: { type: 'plain_text', text: '📞 新しい電話受付がありました', emoji: true } },
    {
      type: 'section',
      fields: fields.map(([k, val]) => ({ type: 'mrkdwn', text: `*${k}*\n${val}` })),
    },
    ...(warnings.length ? [{ type: 'section', text: { type: 'mrkdwn', text: warnings.join('\n') } }] : []),
    { type: 'section', text: { type: 'mrkdwn', text: `*通話要約*\n${truncate(summary.summary || '—', 2800)}` } },
    ...(summary.next_action
      ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: `🔸 次の対応: ${summary.next_action}` }] }]
      : []),
    ...(call?.callSid
      ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: `CallSid: \`${call.callSid}\`` }] }]
      : []),
  ];
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`;
}

// Slack の section text 上限(3000字)を超えないように切り詰める。
function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// ---------------------------------------------------------------------------
// 着信の瞬間通知
// ---------------------------------------------------------------------------

export interface IncomingCallSlackInput {
  callSid: string;
  fromNumber: string;
  toNumber: string;
  receivedAt: Date;
  companyName?: string | null;  // 着信先テナント名（解決できた場合）
  note?: string | null;         // 補足（例：発信者ルールでブロック）
}

/** Slack Incoming Webhook に「着信がありました」を即時通知する。 */
export async function sendIncomingCallSlackNotification(
  webhookUrl: string,
  input: IncomingCallSlackInput,
): Promise<SlackResult> {
  const from = input.fromNumber || '非通知';
  return postToSlack(webhookUrl, {
    blocks: buildIncomingBlocks(input),
    text: `📲 着信がありました（${from}）`,
  });
}

/** 日時を JST の「YYYY/MM/DD HH:mm:ss」で表す。 */
export function formatJst(d: Date): string {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${g('year')}/${g('month')}/${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
}

export function buildIncomingBlocks(input: IncomingCallSlackInput) {
  const fields = [
    ['発信者番号', input.fromNumber || '非通知'],
    ['着信先番号', input.toNumber || '—'],
    ['着信時刻(JST)', formatJst(input.receivedAt)],
    ['着信先', input.companyName || '—'],
  ];
  return [
    { type: 'header', text: { type: 'plain_text', text: '📲 着信がありました（AIオペレーター応答中）', emoji: true } },
    { type: 'section', fields: fields.map(([k, v]) => ({ type: 'mrkdwn', text: `*${k}*\n${v}` })) },
    ...(input.note ? [{ type: 'section', text: { type: 'mrkdwn', text: `⚠️ ${input.note}` } }] : []),
    { type: 'context', elements: [{ type: 'mrkdwn', text: `CallSid: \`${input.callSid || '—'}\`` }] },
  ];
}

// --- 同一CallSidの重複通知防止（Twilioのwebhook再送対策） ---
// 単一プロセス前提のインメモリ（sessionStore と同じ前提）。再起動を跨いだ重複は防げない。
const DEDUP_TTL_MS = 10 * 60 * 1000;
const DEDUP_MAX = 5000;
const claimed = new Map<string, number>();

/**
 * 「この種類(kind)の通知を、この CallSid について今送ってよいか」を判定し、よければ記録する。
 * 同じ kind+CallSid で TTL 内に再度呼ばれたら false。CallSid が空なら常に true。
 */
export function claimNotificationOnce(kind: string, callSid: string, now: number = Date.now()): boolean {
  if (!callSid) return true;
  const key = `${kind}:${callSid}`;
  for (const [k, at] of claimed) {
    if (now - at < DEDUP_TTL_MS && claimed.size <= DEDUP_MAX) break;
    claimed.delete(k);  // 古い順に掃除（Map は挿入順）
  }
  const prev = claimed.get(key);
  if (prev !== undefined && now - prev < DEDUP_TTL_MS) return false;
  claimed.delete(key);
  claimed.set(key, now);
  return true;
}

/** 着信通知用（同一CallSidの着信通知は1回だけ）。 */
export function claimIncomingNotification(callSid: string, now: number = Date.now()): boolean {
  return claimNotificationOnce('incoming', callSid, now);
}
