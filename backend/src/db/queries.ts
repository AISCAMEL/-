import { parseAiPolicy } from '../ai/policy.js';
// 管理画面API用のデータアクセス層。
// DB接続時は PostgreSQL、未接続(デモモード)時はインメモリ fixtures を操作する。
import { dbEnabled, query } from './index.js';
import { summarizeCall } from '../ai/summarize.js';
import {
  demoCalls, demoFaqs, demoSettings, demoPhoneNumbers, demoTenant, demoTenants, demoUsers, demoNotifications, demoCallerRules, newId,
  type DemoCall, type DemoFaq, type DemoUser,
} from '../demo/fixtures.js';
import type { CallSummary, TenantContext } from '../types.js';
import {
  planDef, billableMinutes, aiCostJpy, transferAddCostJpy, revenueJpy,
  AI_COST_USD_PER_MIN, USD_JPY,
} from '../billing/rates.js';

export interface CallListFilter {
  status?: string;
  category?: string;
  q?: string;
  period?: string;     // today / week / month
  attention?: boolean; // 要対応のみ（new/need_human）
  tag?: string;        // タグで絞り込み
  limit?: number;
}

// 期間の開始時刻(ISO)を返す。未指定/不正は null。
function periodStartIso(period?: string): string | null {
  if (!period) return null;
  const now = new Date();
  if (period === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.toISOString(); }
  if (period === 'week') return new Date(now.getTime() - 7 * 86400_000).toISOString();
  if (period === 'month') { const d = new Date(now.getFullYear(), now.getMonth(), 1); return d.toISOString(); }
  return null;
}

const ATTENTION_STATUSES = ['new', 'need_human'];

// ---------------- Dashboard ----------------
export async function getDashboard(tenantId: string) {
  if (!dbEnabled) {
    const all = demoCalls.filter((c) => c.tenant_id === tenantId || tenantId === demoTenant.id);
    const now = Date.now();
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const startOfMonth = new Date(); startOfMonth.setDate(1); startOfMonth.setHours(0, 0, 0, 0);
    const todayIso = startOfToday.toISOString();
    const monthIso = startOfMonth.toISOString();
    const weekAgo = new Date(now - 7 * 86400_000).toISOString();
    const twoWeeksAgo = new Date(now - 14 * 86400_000).toISOString();
    const monthCalls = all.filter((c) => c.started_at >= monthIso);
    const recent = [...all].sort((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, 10);
    const this_week = all.filter((c) => c.started_at >= weekAgo).length;
    const last_week = all.filter((c) => c.started_at >= twoWeeksAgo && c.started_at < weekAgo).length;
    const byCategory: Record<string, number> = {};
    const byHour = Array.from({ length: 24 }, () => 0);
    const byTag: Record<string, number> = {};
    for (const c of monthCalls) {
      if (c.category) byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
      byHour[new Date(c.started_at).getHours()]++;
      for (const t of c.tags ?? []) byTag[t] = (byTag[t] ?? 0) + 1;
    }
    const withDur = monthCalls.filter((c) => c.duration_sec != null);
    return {
      calls_today: all.filter((c) => c.started_at >= todayIso).length,
      calls_this_month: monthCalls.length,
      completed_count: monthCalls.filter((c) => c.status === 'completed').length,
      callback_count: monthCalls.filter((c) => c.status === 'callback_requested').length,
      transfer_count: monthCalls.filter((c) => c.status === 'transferred').length,
      unhandled_count: monthCalls.filter((c) => ['new', 'need_human'].includes(c.status)).length,
      avg_duration_sec: Math.round(withDur.reduce((s, c) => s + (c.duration_sec ?? 0), 0) / (withDur.length || 1)),
      calls_this_week: this_week,
      calls_last_week: last_week,
      by_category: byCategory,
      by_hour: byHour,
      by_tag: byTag,
      recent: recent.map(toCallListItem),
    };
  }
  const [agg] = await query<any>(
    `select
       count(*) filter (where started_at >= date_trunc('day', now()))   as calls_today,
       count(*) filter (where started_at >= date_trunc('month', now())) as calls_this_month,
       count(*) filter (where status = 'completed')          as completed_count,
       count(*) filter (where status = 'callback_requested') as callback_count,
       count(*) filter (where status = 'transferred')        as transfer_count,
       count(*) filter (where status in ('new','need_human'))as unhandled_count,
       count(*) filter (where started_at >= now() - interval '7 days')::int as calls_this_week,
       (count(*) filter (where started_at >= now() - interval '14 days' and started_at < now() - interval '7 days'))::int as calls_last_week,
       coalesce(avg(duration_sec) filter (where started_at >= date_trunc('day', now())),0)::int as avg_duration_sec
     from calls where tenant_id = $1`,
    [tenantId],
  );
  const recent = await query<any>(
    `select id, from_number, customer_name, company_name, category, status, summary, started_at, duration_sec
       from calls where tenant_id = $1 order by started_at desc nulls last limit 10`,
    [tenantId],
  );
  const catRows = await query<any>(
    `select category, count(*)::int as n from calls
      where tenant_id = $1 and category is not null and started_at >= date_trunc('month', now())
      group by category`, [tenantId]);
  const by_category: Record<string, number> = {};
  catRows.forEach((r) => { by_category[r.category] = r.n; });
  const hourRows = await query<any>(
    `select extract(hour from started_at)::int as h, count(*)::int as n from calls
      where tenant_id = $1 and started_at >= date_trunc('month', now()) group by h`, [tenantId]);
  const by_hour = Array.from({ length: 24 }, () => 0);
  hourRows.forEach((r) => { by_hour[r.h] = r.n; });
  const tagRows = await query<any>(
    `select unnest(tags) as tag, count(*)::int as n from calls
      where tenant_id = $1 and started_at >= date_trunc('month', now()) group by tag`, [tenantId]);
  const by_tag: Record<string, number> = {};
  tagRows.forEach((r) => { by_tag[r.tag] = r.n; });
  return { ...agg, by_category, by_hour, by_tag, recent };
}

// ---------------- Calls ----------------
export async function listCalls(tenantId: string, f: CallListFilter) {
  if (!dbEnabled) {
    let rows = demoCalls.filter((c) => c.tenant_id === tenantId || tenantId === demoTenant.id);
    if (f.status) rows = rows.filter((c) => c.status === f.status);
    if (f.attention) rows = rows.filter((c) => ATTENTION_STATUSES.includes(c.status));
    if (f.category) rows = rows.filter((c) => c.category === f.category);
    if (f.tag) rows = rows.filter((c) => (c.tags ?? []).includes(f.tag!));
    const since = periodStartIso(f.period);
    if (since) rows = rows.filter((c) => c.started_at >= since);
    if (f.q) {
      const q = f.q;
      rows = rows.filter((c) =>
        [c.customer_name, c.company_name, c.summary, c.from_number].some((v) => v?.includes(q)));
    }
    return rows
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, f.limit ?? 50)
      .map(toCallListItem);
  }
  const where: string[] = ['tenant_id = $1'];
  const params: unknown[] = [tenantId];
  if (f.status) { params.push(f.status); where.push(`status = $${params.length}`); }
  if (f.attention) where.push(`status in ('new','need_human')`);
  if (f.category) { params.push(f.category); where.push(`category = $${params.length}`); }
  if (f.tag) { params.push(f.tag); where.push(`$${params.length} = any(tags)`); }
  const since = periodStartIso(f.period);
  if (since) { params.push(since); where.push(`started_at >= $${params.length}`); }
  if (f.q) { params.push(`%${f.q}%`); where.push(`(customer_name ilike $${params.length} or company_name ilike $${params.length} or summary ilike $${params.length} or from_number ilike $${params.length})`); }
  params.push(f.limit ?? 50);
  return query<any>(
    `select id, from_number, customer_name, company_name, category, status, summary, started_at, duration_sec, tags
       from calls where ${where.join(' and ')} order by started_at desc nulls last limit $${params.length}`,
    params,
  );
}

/** 通話のタグを更新（置き換え）。 */
export async function updateCallTags(tenantId: string, callId: string, tags: string[]) {
  const clean = Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean))).slice(0, 10);
  if (!dbEnabled) {
    const c = demoCalls.find((x) => x.id === callId);
    if (!c) return null;
    c.tags = clean;
    return { id: c.id, tags: c.tags };
  }
  const [row] = await query<any>(
    `update calls set tags = $3 where id = $1 and tenant_id = $2 returning id, tags`,
    [callId, tenantId, clean]);
  return row ?? null;
}

// 週次サマリー（直近7日）の集計を返す。
export async function buildWeeklyDigest(tenantId: string) {  const calls = await listCalls(tenantId, { period: 'week', limit: 1000 });
  const byCategory: Record<string, number> = {};
  let callbacks = 0, transfers = 0, unhandled = 0;
  for (const c of calls) {
    if (c.category) byCategory[c.category] = (byCategory[c.category] ?? 0) + 1;
    if (c.status === 'callback_requested') callbacks++;
    if (c.status === 'transferred') transfers++;
    if (c.status === 'new' || c.status === 'need_human') unhandled++;
  }
  return { total: calls.length, byCategory, callbacks, transfers, unhandled };
}

/** 週次サマリーの送信対象テナント（稼働中・通知先メールあり）。 */
export async function listDigestTargets(): Promise<{ tenantId: string; email: string | null }[]> {
  if (!dbEnabled) {
    return [{ tenantId: demoTenant.id, email: demoSettings.notification_email }];
  }
  const rows = await query<any>(
    `select t.id as tenant_id, s.notification_email as email
       from tenants t join tenant_settings s on s.tenant_id = t.id
      where t.status in ('active','trial') and coalesce(s.notification_email,'') <> ''`);
  return rows.map((r) => ({ tenantId: r.tenant_id, email: r.email }));
}

export async function getCall(tenantId: string, callId: string) {
  if (!dbEnabled) {
    const c = demoCalls.find((x) => x.id === callId);
    if (!c) return null;
    const history = demoCalls
      .filter((x) => x.id !== c.id && x.from_number && x.from_number === c.from_number)
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, 5)
      .map((x) => ({ id: x.id, started_at: x.started_at, category: x.category, status: x.status, summary: x.summary }));
    return {
      ...stripDemoCall(c),
      transcripts: c.transcripts,
      notes: c.notes,
      caller_history: history,
      caller_count: history.length + 1,
    };
  }
  const [call] = await query<any>(`select * from calls where id = $1 and tenant_id = $2`, [callId, tenantId]);
  if (!call) return null;
  const transcripts = await query<any>(
    `select speaker, message, sequence from transcripts where call_id = $1 order by sequence`, [callId]);
  const notes = await query<any>(
    `select id, note, created_at from call_notes where call_id = $1 order by created_at`, [callId]);
  let caller_history: any[] = [];
  let caller_count = 1;
  if (call.from_number) {
    caller_history = await query<any>(
      `select id, started_at, category, status, summary from calls
        where tenant_id = $1 and from_number = $2 and id <> $3
        order by started_at desc nulls last limit 5`,
      [tenantId, call.from_number, callId]);
    const [cnt] = await query<any>(
      `select count(*)::int as n from calls where tenant_id = $1 and from_number = $2`,
      [tenantId, call.from_number]);
    caller_count = cnt?.n ?? 1;
  }
  return { ...call, transcripts, notes, caller_history, caller_count };
}

export async function updateCallStatus(tenantId: string, callId: string, status: string) {
  if (!dbEnabled) {
    const c = demoCalls.find((x) => x.id === callId);
    if (!c) return null;
    c.status = status;
    return stripDemoCall(c);
  }
  const [row] = await query<any>(
    `update calls set status = $3 where id = $1 and tenant_id = $2 returning id, status`,
    [callId, tenantId, status]);
  return row ?? null;
}

export async function addCallNote(tenantId: string, callId: string, userId: string | null, note: string) {
  if (!dbEnabled) {
    const c = demoCalls.find((x) => x.id === callId);
    if (!c) return null;
    const n = { id: newId('note'), note, created_at: new Date().toISOString() };
    c.notes.push(n);
    return n;
  }
  const [row] = await query<any>(
    `insert into call_notes (call_id, tenant_id, user_id, note) values ($1,$2,$3,$4)
     returning id, note, created_at`,
    [callId, tenantId, userId, note]);
  return row ?? null;
}

export async function resummarizeCall(tenantId: string, callId: string): Promise<CallSummary | null> {
  if (!dbEnabled) {
    const c = demoCalls.find((x) => x.id === callId);
    if (!c) return null;
    const summary = await summarizeCall(c.transcripts.map((t) => ({ speaker: t.speaker as any, message: t.message })));
    c.summary = summary.summary; c.category = summary.category; c.next_action = summary.next_action;
    return summary;
  }
  const detail = await getCall(tenantId, callId);
  if (!detail) return null;
  const summary = await summarizeCall(detail.transcripts.map((t: any) => ({ speaker: t.speaker, message: t.message })));
  await query(
    `update calls set summary=$3, category=$4, next_action=$5, urgency=$6, sentiment=$7 where id=$1 and tenant_id=$2`,
    [callId, tenantId, summary.summary, summary.category, summary.next_action, summary.urgency, summary.sentiment]);
  return summary;
}

// ---------------- FAQ ----------------
export async function listFaqs(tenantId: string) {
  if (!dbEnabled) {
    return demoFaqs
      .filter((f) => f.tenant_id === tenantId || tenantId === demoTenant.id)
      .sort((a, b) => (a.sort_order - b.sort_order) || a.created_at.localeCompare(b.created_at));
  }
  return query<any>(`select * from faqs where tenant_id = $1 order by sort_order, created_at`, [tenantId]);
}

export async function createFaq(tenantId: string, input: Partial<DemoFaq>) {
  if (!dbEnabled) {
    const maxOrder = demoFaqs.filter((f) => f.tenant_id === tenantId || tenantId === demoTenant.id)
      .reduce((m, f) => Math.max(m, f.sort_order), 0);
    const f: DemoFaq = {
      id: newId('faq'), tenant_id: tenantId, question: input.question ?? '', answer: input.answer ?? '',
      category: input.category ?? null, keywords: input.keywords ?? [], is_active: input.is_active ?? true,
      sort_order: maxOrder + 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    demoFaqs.push(f);
    return f;
  }
  const [row] = await query<any>(
    `insert into faqs (tenant_id, question, answer, category, keywords, is_active, sort_order)
     values ($1,$2,$3,$4,$5,$6, coalesce((select max(sort_order)+1 from faqs where tenant_id=$1),1)) returning *`,
    [tenantId, input.question, input.answer, input.category ?? null, input.keywords ?? [], input.is_active ?? true]);
  return row;
}

/** FAQの表示順を上下に入れ替える。 */
export async function moveFaq(tenantId: string, faqId: string, dir: 'up' | 'down') {
  const list = (await listFaqs(tenantId)) as any[];
  const idx = list.findIndex((f) => f.id === faqId);
  if (idx === -1) return false;
  const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= list.length) return true; // 端なら何もしない
  const a = list[idx], b = list[swapIdx];
  if (!dbEnabled) {
    const fa = demoFaqs.find((f) => f.id === a.id)!;
    const fb = demoFaqs.find((f) => f.id === b.id)!;
    const tmp = fa.sort_order; fa.sort_order = fb.sort_order; fb.sort_order = tmp;
    return true;
  }
  await query(`update faqs set sort_order=$3 where id=$1 and tenant_id=$2`, [a.id, tenantId, b.sort_order]);
  await query(`update faqs set sort_order=$3 where id=$1 and tenant_id=$2`, [b.id, tenantId, a.sort_order]);
  return true;
}

export async function updateFaq(tenantId: string, faqId: string, input: Partial<DemoFaq>) {
  if (!dbEnabled) {
    const f = demoFaqs.find((x) => x.id === faqId);
    if (!f) return null;
    Object.assign(f, {
      question: input.question ?? f.question, answer: input.answer ?? f.answer,
      category: input.category ?? f.category, keywords: input.keywords ?? f.keywords,
      is_active: input.is_active ?? f.is_active, updated_at: new Date().toISOString(),
    });
    return f;
  }
  const [row] = await query<any>(
    `update faqs set question=coalesce($3,question), answer=coalesce($4,answer),
        category=$5, keywords=coalesce($6,keywords), is_active=coalesce($7,is_active)
      where id=$1 and tenant_id=$2 returning *`,
    [faqId, tenantId, input.question, input.answer, input.category ?? null, input.keywords, input.is_active]);
  return row ?? null;
}

export async function deleteFaq(tenantId: string, faqId: string) {
  if (!dbEnabled) {
    const i = demoFaqs.findIndex((x) => x.id === faqId);
    if (i === -1) return false;
    demoFaqs.splice(i, 1);
    return true;
  }
  const rows = await query(`delete from faqs where id=$1 and tenant_id=$2 returning id`, [faqId, tenantId]);
  return rows.length > 0;
}

/** テナントのFAQを全削除（業種切り替え時の置き換え用）。削除件数を返す。 */
export async function clearFaqs(tenantId: string): Promise<number> {
  if (!dbEnabled) {
    const before = demoFaqs.length;
    for (let i = demoFaqs.length - 1; i >= 0; i--) {
      if (demoFaqs[i].tenant_id === tenantId || tenantId === demoTenant.id) demoFaqs.splice(i, 1);
    }
    return before - demoFaqs.length;
  }
  const rows = await query(`delete from faqs where tenant_id=$1 returning id`, [tenantId]);
  return rows.length;
}

// ---------------- Settings ----------------
export async function getSettings(tenantId: string) {
  if (!dbEnabled) return demoSettings;
  const [row] = await query<any>(`select * from tenant_settings where tenant_id = $1`, [tenantId]);
  return row ?? null;
}

const SETTING_FIELDS = [
  'business_hours', 'holiday_settings', 'greeting_message', 'ai_tone', 'default_language',
  'recording_enabled', 'human_transfer_enabled', 'transfer_phone_number', 'notification_email', 'mail_from',
  'slack_webhook_url', 'notify_on_call_end', 'notify_on_callback', 'notify_on_transfer', 'fallback_message',
  'google_calendar_id', 'google_refresh_token', 'appointment_duration_min',
  'ai_instructions', 'reception_types', 'sales_call_reply', 'online_booking_url', 'appraisal_form_url',
  'online_meeting_url', 'ai_policy',
] as const;

export async function updateSettings(tenantId: string, patch: Record<string, unknown>) {
  if (!dbEnabled) {
    for (const k of SETTING_FIELDS) if (k in patch) (demoSettings as any)[k] = patch[k];
    return demoSettings;
  }
  const cols = SETTING_FIELDS.filter((k) => k in patch);
  if (cols.length === 0) return getSettings(tenantId);
  const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
  const values = cols.map((c) => {
    const v = patch[c];
    return (c === 'business_hours' || c === 'holiday_settings' || c === 'ai_policy') ? JSON.stringify(v ?? {}) : v;
  });
  const [row] = await query<any>(
    `insert into tenant_settings (tenant_id) values ($1)
       on conflict (tenant_id) do update set ${sets} returning *`,
    [tenantId, ...values]);
  return row;
}

/** AI応対テスト用に、テナントの設定＋FAQをまとめた会話コンテキストを返す。 */
export async function getTenantAiContext(tenantId: string): Promise<TenantContext> {
  const s = await getSettings(tenantId);
  const faqRows = await listFaqs(tenantId);
  let companyName = demoTenant.company_name;
  let industry: string | null = demoTenant.industry;
  if (dbEnabled) {
    const [t] = await query<any>(`select company_name, industry from tenants where id = $1`, [tenantId]);
    companyName = t?.company_name ?? '（テナント）';
    industry = t?.industry ?? null;
  }
  return {
    tenantId,
    companyName,
    industry,
    greetingMessage: s?.greeting_message ?? 'お電話ありがとうございます。AI受付です。ご用件をお話しください。',
    aiTone: s?.ai_tone ?? 'polite',
    businessHours: s?.business_hours ?? {},
    holidaySettings: s?.holiday_settings ?? {},
    humanTransferEnabled: s?.human_transfer_enabled ?? true,
    transferPhoneNumber: s?.transfer_phone_number ?? null,
    notificationEmail: s?.notification_email ?? null,
    mailFrom: s?.mail_from ?? null,
    slackWebhookUrl: s?.slack_webhook_url ?? null,
    notifyOnCallEnd: s?.notify_on_call_end ?? true,
    notifyOnCallback: s?.notify_on_callback ?? true,
    notifyOnTransfer: s?.notify_on_transfer ?? true,
    fallbackMessage: s?.fallback_message ?? null,
    aiInstructions: s?.ai_instructions ?? null,
    receptionTypes: parseReceptionTypes(s?.reception_types),
    salesCallReply: s?.sales_call_reply ?? null,
    onlineBookingUrl: s?.online_booking_url ?? null,
    appraisalFormUrl: s?.appraisal_form_url ?? null,
    aiPolicy: parseAiPolicy(s?.ai_policy),
    faqs: (faqRows ?? []).filter((f: any) => f.is_active !== false)
      .map((f: any) => ({ question: f.question, answer: f.answer, category: f.category ?? null })),
  };
}

// カンマ/読点/改行区切りの文字列を配列に。空なら既定の来店/折り返し系。
function parseReceptionTypes(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.split(/[,、\n]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

// ---------------- 発信者ルール（ブロック/専用アナウンス） ----------------
export async function getCallerRule(tenantId: string, phoneNumber: string) {
  if (!phoneNumber) return null;
  if (!dbEnabled) {
    return demoCallerRules.find((r) => (r.tenant_id === tenantId || tenantId === demoTenant.id) && r.phone_number === phoneNumber) ?? null;
  }
  const [row] = await query<any>(
    `select * from caller_rules where tenant_id = $1 and phone_number = $2 limit 1`,
    [tenantId, phoneNumber]);
  return row ?? null;
}

export async function listCallerRules(tenantId: string) {
  if (!dbEnabled) return demoCallerRules.filter((r) => r.tenant_id === tenantId || tenantId === demoTenant.id);
  return query<any>(`select * from caller_rules where tenant_id = $1 order by created_at desc`, [tenantId]);
}

export async function createCallerRule(tenantId: string, input: { phone_number: string; action: string; message?: string; label?: string }) {
  const action = input.action === 'block' ? 'block' : 'greeting';
  if (!dbEnabled) {
    const existing = demoCallerRules.find((r) => (r.tenant_id === tenantId || tenantId === demoTenant.id) && r.phone_number === input.phone_number);
    if (existing) { existing.action = action as any; existing.message = input.message ?? null; existing.label = input.label ?? null; return existing; }
    const r = { id: newId('cr'), tenant_id: tenantId, phone_number: input.phone_number, action: action as any, message: input.message ?? null, label: input.label ?? null, created_at: new Date().toISOString() };
    demoCallerRules.push(r);
    return r;
  }
  const [row] = await query<any>(
    `insert into caller_rules (tenant_id, phone_number, action, message, label)
     values ($1,$2,$3,$4,$5)
     on conflict (tenant_id, phone_number) do update set action=excluded.action, message=excluded.message, label=excluded.label
     returning *`,
    [tenantId, input.phone_number, action, input.message ?? null, input.label ?? null]);
  return row;
}

export async function deleteCallerRule(tenantId: string, id: string) {
  if (!dbEnabled) {
    const i = demoCallerRules.findIndex((r) => r.id === id && (r.tenant_id === tenantId || tenantId === demoTenant.id));
    if (i === -1) return false;
    demoCallerRules.splice(i, 1);
    return true;
  }
  const rows = await query(`delete from caller_rules where id=$1 and tenant_id=$2 returning id`, [id, tenantId]);
  return rows.length > 0;
}

// ---------------- 通知ログ ----------------
export async function listNotifications(tenantId: string, limit = 50) {
  if (!dbEnabled) {
    return demoNotifications
      .filter((n) => n.tenant_id === tenantId || tenantId === demoTenant.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }
  return query<any>(
    `select id, call_id, type, destination, status, subject, error_message, created_at, sent_at
       from notifications where tenant_id = $1 order by created_at desc limit $2`,
    [tenantId, limit],
  );
}

/** 実際の通知送信結果を送信ログに記録する（デモ時はメモリ配列の先頭へ、DB時はテーブルへ）。 */
export async function addNotification(input: {
  tenantId: string; callId: string | null; type: string; destination: string | null;
  status: 'sent' | 'failed'; subject: string | null; error?: string | null;
}): Promise<void> {
  const now = new Date().toISOString();
  if (!dbEnabled) {
    demoNotifications.unshift({
      id: newId('ntf'), tenant_id: input.tenantId, call_id: input.callId, type: input.type,
      destination: input.destination, status: input.status, subject: input.subject,
      error_message: input.error ?? null, created_at: now,
      sent_at: input.status === 'sent' ? now : null,
    });
    // メモリ肥大を防ぐため直近100件に制限。
    if (demoNotifications.length > 100) demoNotifications.length = 100;
    return;
  }
  await query(
    `insert into notifications (tenant_id, call_id, type, destination, status, subject, error_message, sent_at)
     values ($1,$2,$3,$4,$5,$6,$7, case when $5='sent' then now() else null end)`,
    [input.tenantId, input.callId, input.type, input.destination, input.status, input.subject, input.error ?? null],
  );
}

// ---------------- Auth (email/password login) ----------------
/** ログイン用にメールでユーザーを1件引く（パスワードハッシュ込み）。無ければ null。 */
export async function getUserForLogin(email: string): Promise<any | null> {
  const e = email.trim().toLowerCase();
  if (!dbEnabled) {
    const u = demoUsers.find((x) => x.email.toLowerCase() === e);
    return u ? { ...u, password_hash: null } : null;
  }
  const [row] = await query<any>(
    `select id, tenant_id, name, email, role, is_active, password_hash
       from app_users where lower(email) = $1 limit 1`, [e]);
  return row ?? null;
}

/** 初回パスワード設定/リセット。対象ユーザーが居れば true。 */
export async function setUserPassword(email: string, passwordHash: string): Promise<boolean> {
  const e = email.trim().toLowerCase();
  if (!dbEnabled) return false;
  const rows = await query(
    `update app_users set password_hash = $2 where lower(email) = $1 returning id`, [e, passwordHash]);
  return rows.length > 0;
}

// ---------------- Phone numbers ----------------
export async function listPhoneNumbers(tenantId: string) {
  if (!dbEnabled) return demoPhoneNumbers.filter((p) => p.tenant_id === tenantId || tenantId === demoTenant.id);
  return query<any>(`select * from phone_numbers where tenant_id = $1 order by created_at`, [tenantId]);
}

export async function updatePhoneNumber(tenantId: string, id: string, patch: { status?: string; type?: string }) {
  if (!dbEnabled) {
    const p = demoPhoneNumbers.find((x) => x.id === id);
    if (!p) return null;
    if (patch.status) p.status = patch.status;
    if (patch.type) p.type = patch.type;
    return p;
  }
  const [row] = await query<any>(
    `update phone_numbers set status=coalesce($3,status), type=coalesce($4,type)
      where id=$1 and tenant_id=$2 returning *`,
    [id, tenantId, patch.status, patch.type]);
  return row ?? null;
}

// ---------------- 利用量・原価モニタリング ----------------
// 'YYYY-MM' → [開始, 翌月開始) のISO範囲。未指定は当月。
function monthRange(month?: string): { from: Date; to: Date; key: string } {
  const now = new Date();
  const [y, m] = month
    ? month.split('-').map(Number)
    : [now.getUTCFullYear(), now.getUTCMonth() + 1];
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  return { from, to, key: `${y}-${String(m).padStart(2, '0')}` };
}

function buildSummary(
  plan: string | null, calls: number, billableMin: number, transferMin: number, monthKey: string,
) {
  const p = planDef(plan);
  const costAi = aiCostJpy(billableMin);
  const costTransfer = transferAddCostJpy(transferMin);
  const totalCost = round2(costAi + costTransfer);
  const callCharge = calls * p.perCallJpy;          // 着信対応料
  const minuteCharge = billableMin * p.overageJpyPerMin; // 通話料
  const revenue = revenueJpy(p, calls, billableMin);
  const margin = round2(revenue - totalCost);
  return {
    month: monthKey,
    plan: { key: plan ?? 'starter', label: p.label, allowance_min: p.allowanceMin, base_jpy: p.baseJpy, per_call_jpy: p.perCallJpy, overage_jpy_per_min: p.overageJpyPerMin },
    calls,
    billable_minutes: billableMin,
    transfer_minutes: transferMin,
    overage_minutes: Math.max(0, billableMin - p.allowanceMin),
    call_charge_jpy: callCharge,
    minute_charge_jpy: minuteCharge,
    cost: { ai_jpy: costAi, transfer_jpy: costTransfer, total_jpy: totalCost },
    revenue_jpy: revenue,
    margin_jpy: margin,
    margin_rate: revenue > 0 ? Math.round((margin / revenue) * 1000) / 10 : 0,
    ai_cost_per_min_jpy: round2(AI_COST_USD_PER_MIN * USD_JPY),
    usd_jpy: USD_JPY,
  };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }

export async function getUsageSummary(tenantId: string, month?: string) {
  const { from, to, key } = monthRange(month);
  if (!dbEnabled) {
    const rows = demoCalls.filter((c) => {
      const t = new Date(c.started_at);
      return (c.tenant_id === tenantId || tenantId === demoTenant.id) && t >= from && t < to;
    });
    const billable = rows.reduce((s, c) => s + billableMinutes(c.duration_sec), 0);
    const transfer = rows.filter((c) => c.status === 'transferred')
      .reduce((s, c) => s + billableMinutes(c.duration_sec), 0);
    return buildSummary(demoTenant.plan, rows.length, billable, transfer, key);
  }
  const [agg] = await query<any>(
    `select count(*)::int as calls,
            coalesce(sum(ceil(duration_sec/60.0)),0)::int as billable_min,
            coalesce(sum(ceil(duration_sec/60.0)) filter (where status='transferred'),0)::int as transfer_min
       from calls where tenant_id = $1 and started_at >= $2 and started_at < $3`,
    [tenantId, from.toISOString(), to.toISOString()],
  );
  const [tenant] = await query<any>(`select plan from tenants where id = $1`, [tenantId]);
  return buildSummary(tenant?.plan ?? 'starter', agg.calls, agg.billable_min, agg.transfer_min, key);
}

export async function getAdminUsageSummary(month?: string) {
  const { from, to, key } = monthRange(month);
  if (!dbEnabled) {
    // デモ：先頭テナントは実通話から、その他はプランから利用量を合成して横断集計を作る。
    const synthMin: Record<string, number> = { starter: 70, business: 320, pro: 1100, enterprise: 800 };
    const tenants = demoTenants.map((dt, i) => {
      if (dt.id === demoTenant.id) {
        const t0 = buildSummary(dt.plan, demoCalls.length, demoCalls.reduce((s, c) => s + billableMinutes(c.duration_sec), 0), 0, key);
        return { tenant_id: dt.id, company_name: dt.company_name, ...t0 };
      }
      const min = synthMin[dt.plan] ?? 100;
      const t = buildSummary(dt.plan, Math.round(min / 4), min, Math.round(min * 0.1), key);
      return { tenant_id: dt.id, company_name: dt.company_name, ...t };
    });
    const totals = tenants.reduce(
      (acc, t) => ({
        calls: acc.calls + t.calls, billable_minutes: acc.billable_minutes + t.billable_minutes,
        cost_jpy: round2(acc.cost_jpy + t.cost.total_jpy), revenue_jpy: acc.revenue_jpy + t.revenue_jpy,
        margin_jpy: round2(acc.margin_jpy + t.margin_jpy),
      }),
      { calls: 0, billable_minutes: 0, cost_jpy: 0, revenue_jpy: 0, margin_jpy: 0 },
    );
    return { month: key, tenants, totals };
  }
  const rows = await query<any>(
    `select t.id as tenant_id, t.company_name, t.plan,
            count(c.*)::int as calls,
            coalesce(sum(ceil(c.duration_sec/60.0)),0)::int as billable_min,
            coalesce(sum(ceil(c.duration_sec/60.0)) filter (where c.status='transferred'),0)::int as transfer_min
       from tenants t
       left join calls c on c.tenant_id = t.id and c.started_at >= $1 and c.started_at < $2
      group by t.id, t.company_name, t.plan
      order by billable_min desc`,
    [from.toISOString(), to.toISOString()],
  );
  const tenants = rows.map((r) => ({
    tenant_id: r.tenant_id, company_name: r.company_name,
    ...buildSummary(r.plan, r.calls, r.billable_min, r.transfer_min, key),
  }));
  const totals = tenants.reduce(
    (acc, t) => ({
      calls: acc.calls + t.calls, billable_minutes: acc.billable_minutes + t.billable_minutes,
      cost_jpy: round2(acc.cost_jpy + t.cost.total_jpy), revenue_jpy: acc.revenue_jpy + t.revenue_jpy,
      margin_jpy: round2(acc.margin_jpy + t.margin_jpy),
    }),
    { calls: 0, billable_minutes: 0, cost_jpy: 0, revenue_jpy: 0, margin_jpy: 0 },
  );
  return { month: key, tenants, totals };
}

// ---------------- ユーザー管理（テナント内スタッフ） ----------------
const ASSIGNABLE_ROLES = ['owner', 'admin', 'staff'] as const;
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export function isAssignableRole(r: string): r is AssignableRole {
  return (ASSIGNABLE_ROLES as readonly string[]).includes(r);
}

export async function listUsers(tenantId: string) {
  if (!dbEnabled) {
    return demoUsers.filter((u) => u.tenant_id === tenantId || tenantId === demoTenant.id);
  }
  return query<any>(
    `select id, name, email, role, is_active, created_at
       from app_users where tenant_id = $1 order by created_at`,
    [tenantId],
  );
}

export async function createUser(tenantId: string, input: { name?: string; email: string; role: string }) {
  const role = isAssignableRole(input.role) ? input.role : 'staff';
  if (!dbEnabled) {
    if (demoUsers.some((u) => u.tenant_id === tenantId && u.email === input.email)) {
      return { error: 'duplicate' as const };
    }
    const u: DemoUser = {
      id: newId('user'), tenant_id: tenantId, name: input.name ?? '', email: input.email,
      role, is_active: true, created_at: new Date().toISOString(),
    };
    demoUsers.push(u);
    return { user: u };
  }
  try {
    const [row] = await query<any>(
      `insert into app_users (tenant_id, name, email, role, is_active)
       values ($1,$2,$3,$4,true)
       returning id, name, email, role, is_active, created_at`,
      [tenantId, input.name ?? null, input.email, role],
    );
    return { user: row };
  } catch (err: any) {
    if (String(err?.code) === '23505') return { error: 'duplicate' as const };
    throw err;
  }
}

export async function updateUser(
  tenantId: string, userId: string, patch: { role?: string; is_active?: boolean; name?: string },
) {
  const role = patch.role && isAssignableRole(patch.role) ? patch.role : undefined;
  if (!dbEnabled) {
    const u = demoUsers.find((x) => x.id === userId && (x.tenant_id === tenantId || tenantId === demoTenant.id));
    if (!u) return null;
    if (role) u.role = role;
    if (patch.is_active !== undefined) u.is_active = patch.is_active;
    if (patch.name !== undefined) u.name = patch.name;
    return u;
  }
  const [row] = await query<any>(
    `update app_users set role = coalesce($3, role), is_active = coalesce($4, is_active),
        name = coalesce($5, name)
      where id = $1 and tenant_id = $2
      returning id, name, email, role, is_active, created_at`,
    [userId, tenantId, role ?? null, patch.is_active ?? null, patch.name ?? null],
  );
  return row ?? null;
}

export async function deleteUser(tenantId: string, userId: string) {
  if (!dbEnabled) {
    const i = demoUsers.findIndex((x) => x.id === userId && (x.tenant_id === tenantId || tenantId === demoTenant.id));
    if (i === -1) return false;
    demoUsers.splice(i, 1);
    return true;
  }
  const rows = await query(`delete from app_users where id = $1 and tenant_id = $2 returning id`, [userId, tenantId]);
  return rows.length > 0;
}

/** テナントの owner が最低1人残るかをチェック（最後の owner の降格/無効化/削除を防ぐ）。 */
export async function countActiveOwners(tenantId: string, excludeUserId?: string): Promise<number> {
  if (!dbEnabled) {
    return demoUsers.filter((u) =>
      (u.tenant_id === tenantId || tenantId === demoTenant.id) &&
      u.role === 'owner' && u.is_active && u.id !== excludeUserId).length;
  }
  const [r] = await query<any>(
    `select count(*)::int as n from app_users
      where tenant_id = $1 and role = 'owner' and is_active = true and id <> $2`,
    [tenantId, excludeUserId ?? '00000000-0000-0000-0000-000000000000'],
  );
  return r?.n ?? 0;
}

// ---------------- 請求書・明細 ----------------
const TAX_RATE = 0.1; // 消費税10%

/** 顧客向け請求書データ（charges のみ。原価・粗利は含めない）。 */
export async function getInvoice(tenantId: string, month?: string) {
  const summary = await getUsageSummary(tenantId, month);
  const tenant = await getTenantBilling(tenantId);
  const p = summary.plan;

  const lines: { desc: string; qty: number; unit: string; unitPrice: number; amount: number }[] = [
    { desc: `基本料金（${p.label} / システム利用料）`, qty: 1, unit: '式', unitPrice: p.base_jpy, amount: p.base_jpy },
  ];
  if (summary.calls > 0) {
    lines.push({ desc: '着信対応料', qty: summary.calls, unit: '件', unitPrice: p.per_call_jpy, amount: summary.calls * p.per_call_jpy });
  }
  if (summary.billable_minutes > 0) {
    lines.push({ desc: '通話料（従量）', qty: summary.billable_minutes, unit: '分', unitPrice: p.overage_jpy_per_min, amount: summary.billable_minutes * p.overage_jpy_per_min });
  }
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const tax = Math.round(subtotal * TAX_RATE);
  const total = subtotal + tax;

  return {
    invoice_no: `INV-${summary.month.replace('-', '')}-${tenantId.slice(0, 8)}`,
    issued_date: new Date().toISOString().slice(0, 10),
    month: summary.month,
    tenant,
    plan: p,
    usage: { calls: summary.calls, billable_minutes: summary.billable_minutes, overage_minutes: summary.overage_minutes },
    lines,
    subtotal,
    tax_rate: TAX_RATE,
    tax,
    total,
    currency: 'JPY',
  };
}

async function getTenantBilling(tenantId: string) {
  if (!dbEnabled) {
    return {
      company_name: demoTenant.company_name,
      billing_email: 'owner@example.com',
      address: '東京都〇〇区サンプル1-2-3',
    };
  }
  const [t] = await query<any>(`select company_name, billing_email, address from tenants where id = $1`, [tenantId]);
  return t ?? { company_name: '—', billing_email: null, address: null };
}

/** Square 顧客ID（請求書の宛先）を取得。未登録なら null。 */
export async function getTenantSquareCustomerId(tenantId: string): Promise<string | null> {
  if (!dbEnabled) return null;
  const [t] = await query<any>(`select square_customer_id from tenants where id = $1`, [tenantId]);
  return t?.square_customer_id ?? null;
}

/** Square 顧客IDを保存する。 */
export async function setTenantSquareCustomerId(tenantId: string, customerId: string): Promise<void> {
  if (!dbEnabled) return;
  await query(`update tenants set square_customer_id = $2 where id = $1`, [tenantId, customerId]);
}

/** 通話明細（CSV用の行データ）。 */
export async function getCallLineItems(tenantId: string, month?: string) {
  const { from, to } = monthRange(month);
  if (!dbEnabled) {
    return demoCalls
      .filter((c) => {
        const t = new Date(c.started_at);
        return (c.tenant_id === tenantId || tenantId === demoTenant.id) && t >= from && t < to;
      })
      .sort((a, b) => a.started_at.localeCompare(b.started_at))
      .map((c) => lineItem(c.started_at, c.from_number, c.customer_name, c.company_name, c.category, c.status, c.duration_sec));
  }
  const rows = await query<any>(
    `select started_at, from_number, customer_name, company_name, category, status, duration_sec
       from calls where tenant_id = $1 and started_at >= $2 and started_at < $3 order by started_at`,
    [tenantId, from.toISOString(), to.toISOString()],
  );
  return rows.map((c) => lineItem(c.started_at, c.from_number, c.customer_name, c.company_name, c.category, c.status, c.duration_sec));
}

function lineItem(
  startedAt: string, from: string | null, customer: string | null, company: string | null,
  category: string | null, status: string, durationSec: number | null,
) {
  const min = billableMinutes(durationSec);
  return {
    started_at: startedAt,
    from_number: from ?? '',
    customer_name: customer ?? '',
    company_name: company ?? '',
    category: category ?? '',
    status,
    duration_sec: durationSec ?? 0,
    billable_minutes: min,
    est_cost_jpy: aiCostJpy(min),
  };
}

/** 明細をCSV文字列に整形（Excel向けにBOM付与は呼び出し側で）。 */
export function lineItemsToCsv(items: Awaited<ReturnType<typeof getCallLineItems>>): string {
  const header = ['通話日時', '発信者番号', '顧客名', '会社名', '要件', 'ステータス', '通話秒数', '課金分', '推定原価(円)'];
  const rows = items.map((i) => [
    i.started_at, i.from_number, i.customer_name, i.company_name, i.category, i.status,
    String(i.duration_sec), String(i.billable_minutes), String(i.est_cost_jpy),
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** 通話履歴をCSV化（フィルタ適用済みの一覧から）。 */
export function callsToCsv(items: any[]): string {
  const header = ['通話日時', '発信者番号', '顧客名', '会社名', '要件', 'ステータス', '通話秒数', '要約'];
  const rows = items.map((c) => [
    c.started_at ?? '', c.from_number ?? '', c.customer_name ?? '', c.company_name ?? '',
    c.category ?? '', c.status ?? '', String(c.duration_sec ?? 0), c.summary ?? '',
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ---------------- Super Admin ----------------
export async function listTenants() {
  if (!dbEnabled) return demoTenants;
  return query<any>(`select id, company_name, industry, plan, status, trial_ends_at, contract_started_at, payment_status, created_at from tenants order by created_at desc`);
}

export async function createTenant(input: { company_name: string; industry?: string; plan?: string }) {
  if (!dbEnabled) return { ...demoTenant, ...input, id: newId('tenant') };
  const [row] = await query<any>(
    `insert into tenants (company_name, industry, plan) values ($1,$2,$3) returning *`,
    [input.company_name, input.industry ?? null, input.plan ?? 'starter']);
  return row;
}

/** テナント詳細（契約情報＋設定＋番号＋当月利用＋ユーザ数）。super_admin用。 */
export async function getTenantDetail(tenantId: string) {
  const usage = await getUsageSummary(tenantId).catch(() => null);
  if (!dbEnabled) {
    const isDemo = tenantId === demoTenant.id;
    const base = demoTenants.find((t) => t.id === tenantId) ?? demoTenant;
    return {
      tenant: {
        ...base,
        billing_email: 'owner@example.com', phone: '+815000000000',
        address: '東京都〇〇区サンプル1-2-3', memo: '',
      },
      settings: demoSettings,
      phone_numbers: demoPhoneNumbers.filter((p) => isDemo || p.tenant_id === tenantId),
      user_count: 2,
      usage,
    };
  }
  const [tenant] = await query<any>(`select * from tenants where id = $1`, [tenantId]);
  if (!tenant) return null;
  const [settings] = await query<any>(`select * from tenant_settings where tenant_id = $1`, [tenantId]);
  const phone_numbers = await query<any>(`select * from phone_numbers where tenant_id = $1 order by created_at`, [tenantId]);
  const [uc] = await query<any>(`select count(*)::int as n from app_users where tenant_id = $1`, [tenantId]);
  return { tenant, settings: settings ?? null, phone_numbers, user_count: uc?.n ?? 0, usage };
}

export async function tenantExists(tenantId: string): Promise<boolean> {
  if (!dbEnabled) return true;
  const [r] = await query<any>(`select 1 as ok from tenants where id = $1`, [tenantId]);
  return Boolean(r);
}

/** テナントに紐づく件数（分離確認用。中身は返さない）。 */
export async function tenantIsolationCounts(tenantId: string) {
  if (!dbEnabled) return { tenant_id: tenantId, db: false };
  const n = async (table: string) => {
    const [r] = await query<any>(`select count(*)::int as n from ${table} where tenant_id = $1`, [tenantId]);
    return r?.n ?? 0;
  };
  const [s] = await query<any>(
    `select coalesce(nullif(slack_webhook_url, ''), '') <> '' as has_slack,
            coalesce(nullif(notification_email, ''), '') <> '' as has_email,
            coalesce(nullif(google_calendar_id, ''), '') <> '' as has_calendar_id,
            coalesce(nullif(google_refresh_token, ''), '') <> '' as has_calendar_token,
            to_jsonb(tenant_settings) -> 'ai_policy' as ai_policy
       from tenant_settings where tenant_id = $1`, [tenantId]);
  return {
    tenant_id: tenantId,
    phone_numbers: await n('phone_numbers'),
    app_users: await n('app_users'),
    faqs: await n('faqs'),
    calls: await n('calls'),
    notifications: await n('notifications'),
    appointments: await n('appointments'),
    settings: s ? {
      has_slack_webhook: Boolean(s.has_slack), has_notification_email: Boolean(s.has_email),
      has_google_calendar_id: Boolean(s.has_calendar_id), has_google_token: Boolean(s.has_calendar_token),
      ai_policy: parseAiPolicy(s.ai_policy),
    } : null,
  };
}

const TENANT_FIELDS = ['company_name', 'industry', 'plan', 'status', 'billing_email', 'phone', 'address', 'memo', 'trial_ends_at', 'contract_started_at', 'payment_status'] as const;
const PLAN_VALUES = ['starter', 'business', 'pro', 'enterprise'];
const STATUS_VALUES = ['active', 'inactive', 'suspended', 'trial', 'closed'];

export async function updateTenant(tenantId: string, patch: Record<string, unknown>) {
  if (patch.plan && !PLAN_VALUES.includes(String(patch.plan))) return { error: 'invalid plan' as const };
  if (patch.status && !STATUS_VALUES.includes(String(patch.status))) return { error: 'invalid status' as const };
  if (!dbEnabled) {
    const t = demoTenants.find((x) => x.id === tenantId) ?? (tenantId === demoTenant.id ? demoTenant : null);
    if (t) { for (const k of TENANT_FIELDS) if (k in patch) (t as any)[k] = patch[k]; }
    return { tenant: { ...(t ?? demoTenant) } };
  }
  const cols = TENANT_FIELDS.filter((k) => k in patch);
  if (cols.length === 0) {
    const [row] = await query<any>(`select * from tenants where id = $1`, [tenantId]);
    return row ? { tenant: row } : null;
  }
  const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
  const [row] = await query<any>(
    `update tenants set ${sets} where id = $1 returning *`,
    [tenantId, ...cols.map((c) => patch[c])]);
  return row ? { tenant: row } : null;
}

export async function listAllCalls(filter: CallListFilter) {
  if (!dbEnabled) return demoCalls.map(toCallListItem);
  const params: unknown[] = [filter.limit ?? 100];
  return query<any>(
    `select id, tenant_id, from_number, customer_name, category, status, summary, started_at
       from calls order by started_at desc nulls last limit $1`, params);
}

// ---------------- helpers ----------------
function toCallListItem(c: DemoCall) {
  return {
    id: c.id, from_number: c.from_number, customer_name: c.customer_name, company_name: c.company_name,
    category: c.category, status: c.status, summary: c.summary, started_at: c.started_at,
    duration_sec: c.duration_sec, tags: c.tags ?? [],
  };
}

function stripDemoCall(c: DemoCall) {
  const { transcripts, notes, ...rest } = c;
  return rest;
}
