import { assessmentRulesFor } from '../ai/policy.js';
import type { AiPolicy } from '../types.js';
// 予約オーケストレーション：内部予約(買取スケジュール) ＋ Googleカレンダー(スタッフ予定) を
// 掛け合わせて空き枠を出し、重複しないように予約する。
import { getSettings } from '../db/queries.js';
import { availableSlots, hasConflict, type Interval, type Slot } from './slots.js';
import { googleBusy, googleConnFromSettings, googleCreateEvent, googleDeleteEvent } from './google.js';
import { createAppointment, getAppointment, listAppointments, updateAppointment, type AppointmentInput } from './repo.js';

const DEFAULT_DURATION = 45;

// 営業時間が未設定のテナントでも空き枠を出せるよう、既定の営業時間（毎日10:00-19:00）。
// 管理画面で business_hours を設定すればそちらが優先される。
const DEFAULT_BUSINESS_HOURS: Record<string, [string, string][]> = {
  mon: [['10:00', '19:00']], tue: [['10:00', '19:00']], wed: [['10:00', '19:00']],
  thu: [['10:00', '19:00']], fri: [['10:00', '19:00']], sat: [['10:00', '19:00']], sun: [['10:00', '19:00']],
};

function hoursOf(settings: any): Record<string, [string, string][]> {
  const bh = settings?.business_hours;
  const hasAny = bh && typeof bh === 'object' && Object.values(bh).some((v) => Array.isArray(v) && v.length > 0);
  return hasAny ? bh : DEFAULT_BUSINESS_HOURS;
}

// 査定種別の区分。
//  visit=出張査定 / online=オンライン査定(ビデオ通話) / store=持込査定(来店)
//  web=ウェブ査定（ホームページのフォームに入力→後で担当者が返信。日時予約は不要・24時間受付）
export type ApptKind = 'visit' | 'online' | 'store' | 'web';
export function apptKind(type?: string | null): ApptKind {
  const t = String(type ?? '');
  if (/ウェブ査定|web査定|WEB査定|フォーム|画像査定|写真査定/i.test(t)) return 'web';
  if (/オンライン|online|ビデオ|zoom|meet|web会議|ウェブ会議/i.test(t)) return 'online';
  if (/出張/.test(t)) return 'visit';
  return 'store'; // 持込/来店/その他
}

// オンライン査定（ビデオ通話で車を見ながら行う）は、車がはっきり見える明るい時間帯のみ。
// 開始は店舗の開店（10:00）から、終了は日没に合わせて月ごとに設定（福島・いわき周辺の日没を目安）。
// この時間以降（夜）の希望は、24時間受付の「ウェブ査定（フォーム）」へご案内する。
export const ONLINE_START_HHMM = '10:00';
const ONLINE_END_BY_MONTH: Record<number, string> = {
  1: '16:00', 2: '16:30', 3: '17:00', 4: '17:30', 5: '18:00', 6: '18:00',
  7: '18:00', 8: '18:00', 9: '17:00', 10: '16:30', 11: '16:00', 12: '16:00',
};
/** その日（YYYY-MM-DD, JST）のオンライン査定の終了時刻（この時刻までに査定が終わる枠のみ）。 */
export function onlineEndHHMM(dateYmd?: string | null): string {
  const m = dateYmd && /^\d{4}-(\d{2})-\d{2}$/.test(dateYmd)
    ? Number(dateYmd.slice(5, 7))
    : Number(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(5, 7));
  return ONLINE_END_BY_MONTH[m] ?? '17:00';
}

// 種類別の対応日・時間帯（曜日→[開始,終了]）。dateYmd はオンライン査定の季節判定に使う。
//  出張査定：いわき市のみ・土日のみ・10:00-17:00
//  持込査定(来店)：毎日・10:00-18:00
//  オンライン査定：毎日・10:00〜日没目安（月により16:00〜18:00）
//  ウェブ査定：日時予約なし（空なし）
export function typeBusinessHours(kind: ApptKind, dateYmd?: string | null): Record<string, [string, string][]> {
  const every = (r: [string, string][]) => ({ mon: r, tue: r, wed: r, thu: r, fri: r, sat: r, sun: r });
  if (kind === 'visit') return { sat: [['10:00', '17:00']], sun: [['10:00', '17:00']] };
  if (kind === 'online') return every([[ONLINE_START_HHMM, onlineEndHHMM(dateYmd)]]);
  if (kind === 'web') return {};
  return every([['10:00', '18:00']]); // store/来店
}

// 「査定（買取）」業種か判定する。査定業種のみ出張/オンライン/持込の種別別条件を適用し、
// それ以外の業種（美容・歯科・飲食・整体・車検・レッカー等）は通常の営業時間で予約を扱う。
export function isAssessmentTenant(
  industry?: string | null, receptionTypes?: string[] | null, policy?: AiPolicy | null,
): boolean {
  // ai_policy.assessment_rules='off' のテナントは業種に「買取」が入っていても付けない（policy.ts）。
  return assessmentRulesFor(industry, receptionTypes, policy);
}

function durationOf(settings: any): number {
  const d = Number(settings?.appointment_duration_min);
  return Number.isFinite(d) && d > 0 ? d : DEFAULT_DURATION;
}

/** 内部予約(cancelled以外) を busy 区間に変換。 */
async function internalBusy(tenantId: string, fromIso: string, toIso: string): Promise<Interval[]> {
  const rows = await listAppointments(tenantId, fromIso, toIso, false);
  return rows.map((a: any) => ({ start: new Date(a.start_at), end: new Date(a.end_at) }));
}

/** 内部予約＋Googleカレンダーの両方を合わせた busy を返す。 */
export async function combinedBusy(tenantId: string, fromIso: string, toIso: string): Promise<Interval[]> {
  const settings = await getSettings(tenantId);
  const internal = await internalBusy(tenantId, fromIso, toIso);
  const conn = googleConnFromSettings(settings);
  const gbusy = conn ? await googleBusy(conn, fromIso, toIso) : [];
  return [...internal, ...gbusy];
}

export async function calendarStatus(tenantId: string) {
  const settings = await getSettings(tenantId);
  const conn = googleConnFromSettings(settings);
  return {
    google_connected: Boolean(conn),
    calendar_id: settings?.google_calendar_id ?? '',
    appointment_duration_min: durationOf(settings),
  };
}

/** 指定日(YYYY-MM-DD, JST)の空き枠を返す。内部予約＋Google予定を除外。
 *  type を渡すと、その査定種別の対応日・時間帯（出張=土日10-17 等）で枠を計算する。 */
export async function findSlots(tenantId: string, dateYmd: string, durationMin?: number, type?: string | null, assessment = true): Promise<Slot[]> {
  const settings = await getSettings(tenantId);
  const duration = durationMin ?? durationOf(settings);
  // その日の JST 00:00〜翌00:00 を UTC で囲って busy を取得
  const dayStart = new Date(`${dateYmd}T00:00:00+09:00`).toISOString();
  const dayEnd = new Date(new Date(`${dateYmd}T00:00:00+09:00`).getTime() + 24 * 3600_000).toISOString();
  const busy = await combinedBusy(tenantId, dayStart, dayEnd);
  // 査定業種のみ、type 指定時に種類別の対応時間（出張=土日10-17 等・休業日無視）を使う。
  // それ以外の業種は通常の営業時間＋休業日で枠を計算する（買取特有の条件を出さない）。
  const useTypeHours = Boolean(type) && assessment;
  const hours = useTypeHours ? typeBusinessHours(apptKind(type), dateYmd) : hoursOf(settings);
  const holiday = useTypeHours ? undefined : settings?.holiday_settings;
  return availableSlots(dateYmd, hours, holiday, busy, duration);
}

export interface BookResult {
  ok: boolean;
  conflict?: boolean;
  appointment?: any;
  google_synced?: boolean;
  meet_url?: string | null;
  error?: string;
}

/**
 * 予約を取る。重複していたら ok:false, conflict:true を返す（ダブルブッキング防止）。
 * Google接続時はイベントも作成する（失敗しても内部予約は確定）。
 */
export async function book(tenantId: string, input: AppointmentInput): Promise<BookResult> {
  const start = new Date(input.start_at), end = new Date(input.end_at);
  if (!(start < end)) return { ok: false, error: '開始・終了時刻が不正です' };
  // 重複チェック（内部＋Google）
  const busy = await combinedBusy(tenantId, input.start_at, input.end_at);
  if (hasConflict(start, end, busy)) return { ok: false, conflict: true, error: 'その時間帯は既に予約・予定が入っています' };

  const settings = await getSettings(tenantId);
  const conn = googleConnFromSettings(settings);
  // オンライン査定（ビデオ通話）→ Google Meet を自動発行
  const wantsMeet = apptKind(input.type) === 'online';
  let googleEventId: string | null = null;
  let meetUrl: string | null = null;
  if (conn) {
    const created = await googleCreateEvent(conn, {
      summary: input.title || `${input.type ?? '査定'}：${input.customer_name ?? ''}`.trim(),
      description: [input.note, input.phone_number].filter(Boolean).join('\n'),
      startIso: input.start_at, endIso: input.end_at, withMeet: wantsMeet,
    });
    if (created) { googleEventId = created.eventId; meetUrl = created.meetUrl; }
  }
  // Google Meet を発行できなかった（カレンダー未連携等）オンライン査定は、
  // テナント設定の固定会議URL（Zoom/Meet の常設ルーム等）を使う。
  if (wantsMeet && !meetUrl) {
    const fixed = String(settings?.online_meeting_url ?? '').trim();
    if (/^https:\/\//.test(fixed)) meetUrl = fixed;
  }
  const appointment = await createAppointment(tenantId, { ...input, google_event_id: googleEventId, meet_url: meetUrl });
  return { ok: true, appointment, google_synced: Boolean(googleEventId), meet_url: meetUrl };
}

export interface AutoBookOpts {
  type?: string; customer_name?: string | null; phone_number?: string | null; note?: string | null;
  contact_id?: string | null; call_id?: string | null; source?: string;
  date?: string;          // YYYY-MM-DD 希望日（無ければ最短の空き）
  preferredHHMM?: string; // "14:00" 希望時刻（近い枠を優先）
  withinDays?: number;    // 希望日に空きが無い場合、何日先まで探すか（既定14）
  durationMin?: number;
  status?: string;        // 既定 tentative（仮予約）
}

/**
 * AIが通話中に使う自動予約。希望日（または最短）の空き枠を探して仮予約する。
 * 空きが無ければ候補を返す（予約はしない）。オンライン査定など出張不要でも同じ枠管理でOK。
 */
export async function autoBook(tenantId: string, opts: AutoBookOpts): Promise<BookResult & { slot?: Slot; alternatives?: Slot[] }> {
  const settings = await getSettings(tenantId);
  const duration = opts.durationMin ?? durationOf(settings);
  const within = opts.withinDays ?? 14;
  // 起点日（希望日 or 明日）から順に、空き枠が見つかる日まで探す
  const startDate = opts.date ? new Date(`${opts.date}T00:00:00+09:00`) : new Date(Date.now() + 24 * 3600_000);
  let chosen: Slot | undefined;
  let firstDaySlots: Slot[] = [];
  for (let i = 0; i <= within && !chosen; i++) {
    const d = new Date(startDate.getTime() + i * 24 * 3600_000);
    const ymd = d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }); // YYYY-MM-DD(JST)
    const slots = await findSlots(tenantId, ymd, duration);
    if (i === 0) firstDaySlots = slots;
    if (slots.length === 0) continue;
    // 希望時刻に最も近い枠を選ぶ
    if (opts.preferredHHMM && i === 0) {
      const target = new Date(`${ymd}T${opts.preferredHHMM}:00+09:00`).getTime();
      chosen = slots.slice().sort((a, b) => Math.abs(new Date(a.start).getTime() - target) - Math.abs(new Date(b.start).getTime() - target))[0];
    } else {
      chosen = slots[0];
    }
  }
  if (!chosen) return { ok: false, error: '空き枠が見つかりませんでした', alternatives: firstDaySlots };
  const r = await book(tenantId, {
    type: opts.type ?? '査定', title: `${opts.type ?? '査定'}：${opts.customer_name ?? ''}`.trim(),
    customer_name: opts.customer_name, phone_number: opts.phone_number, note: opts.note,
    contact_id: opts.contact_id, call_id: opts.call_id, source: opts.source ?? 'ai_inbound',
    status: opts.status ?? 'tentative', start_at: chosen.start, end_at: chosen.end,
  });
  return { ...r, slot: chosen };
}

// ISO(UTC) → JSTの YYYY-MM-DD
function ymdJst(iso: string): string {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}
const normName = (s: unknown): string => String(s ?? '').replace(/[\s　]/g, '').toLowerCase();
const normPhone = (s: unknown): string => String(s ?? '').replace(/\D/g, '');

/**
 * 既存予約を検索する（今後60日・cancelled除く）。氏名・電話・日付で絞り込む。
 * キャンセル/変更時に対象を特定するために使う。
 */
export async function findAppointments(
  tenantId: string,
  opts: { customer_name?: string | null; phone?: string | null; date?: string | null; withinDays?: number },
): Promise<any[]> {
  const within = opts.withinDays ?? 60;
  const now = new Date();
  const fromIso = now.toISOString();
  const toIso = new Date(now.getTime() + within * 24 * 3600_000).toISOString();
  let rows = await listAppointments(tenantId, fromIso, toIso, false);
  if (opts.customer_name) {
    const q = normName(opts.customer_name);
    if (q) rows = rows.filter((r) => { const n = normName(r.customer_name); return n && (n.includes(q) || q.includes(n)); });
  }
  if (opts.phone) {
    const q = normPhone(opts.phone).slice(-10);
    if (q) rows = rows.filter((r) => { const p = normPhone(r.phone_number).slice(-10); return p && (p.includes(q) || q.includes(p)); });
  }
  if (opts.date) rows = rows.filter((r) => ymdJst(r.start_at) === opts.date);
  return rows;
}

/** 予約のステータス変更（confirmed/cancelled/done）。キャンセル時はGoogleイベントも削除。 */
export async function changeStatus(tenantId: string, id: string, status: string): Promise<any | null> {
  const appt = await getAppointment(tenantId, id);
  if (!appt) return null;
  if (status === 'cancelled' && appt.google_event_id) {
    const settings = await getSettings(tenantId);
    const conn = googleConnFromSettings(settings);
    if (conn) await googleDeleteEvent(conn, appt.google_event_id);
  }
  return updateAppointment(tenantId, id, { status });
}

export { listAppointments, getAppointment };
