import pg from 'pg';
import { config } from '../config.js';
import type { TenantContext, TranscriptLine, CallSummary } from '../types.js';
import { parseAiPolicy } from '../ai/policy.js';

// DATABASE_URL 未設定時は「DBなしデモモード」で動作（ローカル/PoC 用）。
const enabled = Boolean(config.databaseUrl);
// Supabase等のマネージドPostgresはSSL必須。ローカル以外はSSLを有効化する
// （マネージドDBの証明書チェーンで落ちないよう rejectUnauthorized:false）。
const isLocalDb = /@(localhost|127\.0\.0\.1|\[?::1)/.test(config.databaseUrl);
const pool = enabled
  ? new pg.Pool({
      connectionString: config.databaseUrl,
      ssl: isLocalDb ? undefined : { rejectUnauthorized: false },
    })
  : null;

export const dbEnabled = enabled;

export async function query<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  if (!pool) return [];
  const res = await pool.query(text, params);
  return res.rows as T[];
}

// 起動時の軽量マイグレーション。既存DBに後から追加した列を冪等に足す
// （schema.sql の `create table if not exists` では既存テーブルに列は追加されないため）。
// すべて `if not exists` で安全。失敗しても起動は止めない。
export async function ensureSchema(): Promise<void> {
  if (!pool) return;
  const stmts = [
    `alter table tenant_settings add column if not exists mail_from text`,
    `alter table tenant_settings add column if not exists appraisal_form_url text`,
    // オンライン査定の固定会議URL（Zoom/Meet の常設ルーム）。Google Meet を自動発行できないときに使う。
    `alter table tenant_settings add column if not exists online_meeting_url text`,
    // テナントごとの応対方針（査定ルールの有無・通知の停止・音声認識ヒント・返答ガード等）。
    // 既定 {} ＝従来どおりの挙動（既存テナントに影響しない）。
    `alter table tenant_settings add column if not exists ai_policy jsonb not null default '{}'::jsonb`,
  ];
  for (const sql of stmts) {
    try { await pool.query(sql); }
    catch (err) { console.error('[ensureSchema] failed:', sql, err); }
  }
}

/** 着信先番号(E.164)からテナントを解決し、設定・FAQをまとめて返す。 */
export async function resolveTenantByPhone(toNumber: string): Promise<TenantContext | null> {
  if (!pool) return null;
  const rows = await query<any>(
    `select t.id as tenant_id, t.company_name, t.industry,
            s.greeting_message, s.ai_tone, s.business_hours, s.holiday_settings,
            s.human_transfer_enabled, s.transfer_phone_number, s.fallback_message,
            s.notification_email, s.mail_from, s.slack_webhook_url,
            s.notify_on_call_end, s.notify_on_callback, s.notify_on_transfer,
            s.ai_instructions, s.reception_types, s.sales_call_reply, s.online_booking_url,
            s.appraisal_form_url, to_jsonb(s) -> 'ai_policy' as ai_policy
       from phone_numbers p
       join tenants t        on t.id = p.tenant_id
       left join tenant_settings s on s.tenant_id = t.id
      where p.phone_number = $1 and p.status = 'active'
      limit 1`,
    [toNumber],
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  const faqs = await query<any>(
    `select question, answer, category from faqs
      where tenant_id = $1 and is_active = true order by created_at`,
    [r.tenant_id],
  );
  return {
    tenantId: r.tenant_id,
    companyName: r.company_name,
    industry: r.industry,
    greetingMessage: r.greeting_message ?? config.defaultGreeting,
    aiTone: r.ai_tone ?? 'polite',
    businessHours: r.business_hours ?? {},
    holidaySettings: r.holiday_settings ?? {},
    humanTransferEnabled: r.human_transfer_enabled ?? true,
    transferPhoneNumber: r.transfer_phone_number,
    notificationEmail: r.notification_email,
    mailFrom: r.mail_from ?? null,
    slackWebhookUrl: r.slack_webhook_url,
    notifyOnCallEnd: r.notify_on_call_end ?? true,
    notifyOnCallback: r.notify_on_callback ?? true,
    notifyOnTransfer: r.notify_on_transfer ?? true,
    fallbackMessage: r.fallback_message,
    aiInstructions: r.ai_instructions ?? null,
    receptionTypes: typeof r.reception_types === 'string' && r.reception_types.trim()
      ? r.reception_types.split(/[,、\n]/).map((s: string) => s.trim()).filter(Boolean)
      : (Array.isArray(r.reception_types) ? r.reception_types : []),
    salesCallReply: r.sales_call_reply ?? null,
    onlineBookingUrl: r.online_booking_url ?? null,
    appraisalFormUrl: r.appraisal_form_url ?? null,
    aiPolicy: parseAiPolicy(r.ai_policy),
    faqs,
  };
}

/**
 * 着信先番号の状態（修正A：テナント不明時の扱いを明確にする）。
 * - active : 番号が有効で、テナントも停止されていない → ctx で応対
 * - paused : 番号は登録済みだが停止中（phone_numbers.status≠active、または tenants.status が suspended/closed）
 *            → デモ扱いにせず、案内して切る（他テナントとして記録・通知しない）
 * - unknown: どのテナントにも登録されていない番号
 */
export type InboundLookup =
  | { kind: 'active'; ctx: TenantContext }
  | { kind: 'paused'; tenantId: string; reason: 'number_inactive' | 'tenant_suspended' }
  | { kind: 'unknown' };

/** テナント停止とみなす tenants.status（手動で設定するもののみ。trial/active/inactive は従来どおり）。 */
export const PAUSED_TENANT_STATUSES = ['suspended', 'closed'];

export async function lookupInboundNumber(toNumber: string): Promise<InboundLookup> {
  if (!pool || !toNumber) return { kind: 'unknown' };
  const rows = await query<{ tenant_id: string; number_status: string | null; tenant_status: string | null }>(
    `select p.tenant_id, p.status as number_status, t.status as tenant_status
       from phone_numbers p join tenants t on t.id = p.tenant_id
      where p.phone_number = $1
      order by (p.status = 'active') desc
      limit 1`,
    [toNumber],
  );
  if (rows.length === 0) return { kind: 'unknown' };
  const r = rows[0];
  // デモ用テナント（DEMO_TENANT_ID＝BUYMO が使う既定テナント）の番号は従来の経路のまま
  // （停止判定を当てない）。本番DBの状態をここから確認できないため、BUYMOの挙動を一切変えない。
  if (r.tenant_id === config.demoTenantId) {
    const ctx = await resolveTenantByPhone(toNumber);
    return ctx ? { kind: 'active', ctx } : { kind: 'unknown' };
  }
  if (r.number_status !== 'active') return { kind: 'paused', tenantId: r.tenant_id, reason: 'number_inactive' };
  if (r.tenant_status && PAUSED_TENANT_STATUSES.includes(r.tenant_status)) {
    return { kind: 'paused', tenantId: r.tenant_id, reason: 'tenant_suspended' };
  }
  const ctx = await resolveTenantByPhone(toNumber);
  return ctx ? { kind: 'active', ctx } : { kind: 'unknown' };
}

// ---------------------------------------------------------------------------
// DB照会が一時的に失敗したときの備え。
// 失敗を「未登録番号」と同じに扱うと、他テナント宛ての通話が既定テナント（BUYMO）として
// 応対・記録・通知されてしまう。1回だけ再試行し、だめなら番号ごとに覚えた直近の結果を使う。
// 正常に照会できたときは常にDBの結果を使い、記憶を更新する（設定変更は従来どおり即時に効く）。
// ---------------------------------------------------------------------------
const lastInbound = new Map<string, InboundLookup>();
const RETRY_DELAY_MS = 150;

async function retryOnce<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return fn();
  }
}

/**
 * 着信用の lookupInboundNumber。照会失敗時は直近の結果を返す。
 * 起動後に一度も照会できていない番号は判定できないため unknown（従来どおり）。
 */
export async function lookupInboundNumberSafe(toNumber: string): Promise<{ lookup: InboundLookup; failed: boolean }> {
  try {
    const lookup = await retryOnce(() => lookupInboundNumber(toNumber));
    // 未登録番号は覚えない（登録解除も反映し、記憶が増え続けるのも防ぐ）。
    if (lookup.kind === 'unknown') lastInbound.delete(toNumber);
    else lastInbound.set(toNumber, lookup);
    return { lookup, failed: false };
  } catch {
    return { lookup: lastInbound.get(toNumber) ?? { kind: 'unknown' }, failed: true };
  }
}

/** 通話中・通話後用の resolveTenantByPhone。照会失敗時は直近の着信で確認できた設定を返す。 */
export async function resolveTenantByPhoneSafe(toNumber: string): Promise<TenantContext | null> {
  try {
    return await retryOnce(() => resolveTenantByPhone(toNumber));
  } catch {
    const last = lastInbound.get(toNumber);
    return last?.kind === 'active' ? last.ctx : null;
  }
}

/** 着信時に call レコードを作成し id を返す。 */
export async function createCall(input: {
  tenantId: string;
  callSid: string;
  sessionId: string | null;
  from: string;
  to: string;
}): Promise<string | null> {
  if (!pool) return null;
  const rows = await query<{ id: string }>(
    `insert into calls (tenant_id, twilio_call_sid, twilio_session_id, from_number, to_number, status, started_at)
     values ($1,$2,$3,$4,$5,'in_progress', now())
     on conflict (twilio_call_sid) do update set twilio_session_id = excluded.twilio_session_id
     returning id`,
    [input.tenantId, input.callSid, input.sessionId, input.from, input.to],
  );
  return rows[0]?.id ?? null;
}

export async function saveTranscriptLine(
  callId: string,
  tenantId: string,
  line: TranscriptLine,
  sequence: number,
): Promise<void> {
  if (!pool) return;
  await query(
    `insert into transcripts (call_id, tenant_id, speaker, message, sequence)
     values ($1,$2,$3,$4,$5)
     on conflict (call_id, sequence) do nothing`,
    [callId, tenantId, line.speaker, line.message, sequence],
  );
}

export async function getTranscript(callSid: string): Promise<{
  callId: string; tenantId: string; lines: TranscriptLine[];
} | null> {
  if (!pool) return null;
  const call = await query<{ id: string; tenant_id: string }>(
    `select id, tenant_id from calls where twilio_call_sid = $1`,
    [callSid],
  );
  if (call.length === 0) return null;
  const lines = await query<TranscriptLine>(
    `select speaker, message from transcripts where call_id = $1 order by sequence`,
    [call[0].id],
  );
  return { callId: call[0].id, tenantId: call[0].tenant_id, lines };
}

/** 通話終了時: 要約・分類・所要時間を calls に書き戻す。 */
export async function finalizeCall(
  callId: string, tenantId: string, summary: CallSummary, durationSec: number,
): Promise<void> {
  if (!pool) return;
  await query(
    `update calls set
        status = case when $3 then 'callback_requested' else 'completed' end,
        category = $4, summary = $5, customer_name = $6, company_name = $7,
        requested_datetime = $8, request_detail = $9, next_action = $10,
        urgency = $11, sentiment = $12, duration_sec = $13, ended_at = now()
      where id = $1 and tenant_id = $2`,
    [
      callId, tenantId, summary.callback_requested, summary.category,
      summary.summary, summary.customer_name, summary.company_name,
      summary.requested_datetime, summary.request_detail, summary.next_action,
      summary.urgency, summary.sentiment, durationSec,
    ],
  );
}

export async function recordNotification(input: {
  tenantId: string; callId: string | null; type: string; destination: string | null;
  status: 'pending' | 'sent' | 'failed'; subject: string | null; payload: unknown; error?: string | null;
}): Promise<void> {
  if (!pool) return;
  await query(
    `insert into notifications (tenant_id, call_id, type, destination, status, subject, payload, error_message, sent_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8, case when $5='sent' then now() else null end)`,
    [input.tenantId, input.callId, input.type, input.destination, input.status,
     input.subject, JSON.stringify(input.payload ?? {}), input.error ?? null],
  );
}

/** 利用量・原価を usage_records に記録（課金・原価モニタリングの台帳）。 */
export async function recordUsage(input: {
  tenantId: string; callId: string | null; usageType: string;
  quantity: number; unit: string; costAmount: number; currency?: string; metadata?: unknown;
}): Promise<void> {
  if (!pool) return;
  await query(
    `insert into usage_records (tenant_id, call_id, usage_type, quantity, unit, cost_amount, currency, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [input.tenantId, input.callId, input.usageType, input.quantity, input.unit,
     input.costAmount, input.currency ?? 'JPY', JSON.stringify(input.metadata ?? {})],
  );
}
