// 通話中のAIが使う「スケジューリング用ツール」。
// 空き枠の確認(find_available_slots)と仮予約(book_appointment)を提供する。
// 実データは Googleカレンダー＋内部予約（calendar/index.ts）から取得する。
import type { ToolSpec, ToolRunner } from './llm.js';
import {
  findSlots, book, calendarStatus, findAppointments, changeStatus, getAppointment, apptKind, typeBusinessHours,
  onlineEndHHMM, ONLINE_START_HHMM,
} from '../calendar/index.js';
import { jstWallToDate, type Slot } from '../calendar/slots.js';
import { getSettings } from '../db/queries.js';
import { sendCustomerSms, type CustomerSmsResult } from '../notify/customerSms.js';
import { logEvent } from '../diag.js';

const WD = ['日', '月', '火', '水', '木', '金', '土'];

// JSTの YYYY-MM-DD（今日）。モデルが相対日付を絶対日付へ変換する基準に使う。
export function todayYmdJst(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

function ymdPlusDays(ymd: string, days: number): string {
  const base = new Date(`${ymd}T00:00:00+09:00`);
  return new Date(base.getTime() + days * 24 * 3600_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

// ISO(UTC) → 「11月20日(木) 14:00」形式（JST）。
function labelJst(iso: string): string {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  // 曜日はJSTで算出（UTC+9してからgetUTCDay）。
  const jstWd = new Date(d.getTime() + 9 * 3600_000).getUTCDay();
  return `${get('month')}月${get('day')}日(${WD[jstWd]}) ${get('hour')}:${get('minute')}`;
}

// ISO(UTC) → JSTの "HH:MM"
function hhmmJst(iso: string): string {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${get('hour')}:${get('minute')}`;
}

// AIに渡すツールの定義。
export const schedulingTools: ToolSpec[] = [
  {
    name: 'find_available_slots',
    description:
      '出張査定・オンライン査定などの「空いている日時」を調べる。希望日や時間帯があれば指定する。' +
      '結果の候補をお客様に2〜3件、口頭で提案すること。日付は必ず YYYY-MM-DD（例 2026-11-20）で渡す。',
    input_schema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: '査定種別：出張査定／オンライン査定／持込査定（来店）。種別で対応日・時間帯が変わるため必ず渡す。ウェブ査定は日時予約が不要なので使わない（send_link_sms を使う）。' },
        date: { type: 'string', description: '希望日 YYYY-MM-DD。無指定なら直近の空きを探す。' },
        preferred_time: { type: 'string', description: '希望時刻 HH:MM（任意）。近い枠を優先する。' },
      },
    },
  },
  {
    name: 'book_appointment',
    description:
      'お客様と合意した日時で「仮予約」を取る。find_available_slots で提示した候補の中からお客様が選んだ枠にのみ使う。' +
      'オンライン査定の場合は、予約できるとビデオ通話のURLをお客様の携帯へSMSで自動送信する（結果の meeting_url を見て伝え方を決める）。' +
      '予約後は日時・お名前を1回だけ復唱すること。',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '予約日 YYYY-MM-DD' },
        time: { type: 'string', description: '予約時刻 HH:MM（24時間制, JST）' },
        type: { type: 'string', description: '査定種別（例: 出張査定 / オンライン査定）' },
        customer_name: { type: 'string', description: 'お客様のお名前' },
        phone: { type: 'string', description: '連絡先電話番号' },
        note: { type: 'string', description: '車種・住所・要望などのメモ' },
      },
      required: ['date', 'time'],
    },
  },
  {
    name: 'find_appointment',
    description:
      '既存の予約を検索する。キャンセルや日程変更の前に、必ずこれで対象の予約を特定する。お名前か電話番号で検索（分かれば日付も）。' +
      '結果（日時・種別・お名前）をお客様に復唱して本人確認してから、キャンセル／変更に進むこと。',
    input_schema: {
      type: 'object',
      properties: {
        customer_name: { type: 'string', description: 'お名前' },
        phone: { type: 'string', description: '電話番号' },
        date: { type: 'string', description: '予約日 YYYY-MM-DD（任意）' },
      },
    },
  },
  {
    name: 'cancel_appointment',
    description:
      '予約をキャンセルする（Googleカレンダーのイベントも削除し、DBも更新）。必ず先に find_appointment で特定し、' +
      '日時・お名前を復唱してお客様の同意を得てから使う。お名前か電話番号は必須。該当が複数ある場合は候補を返すのでお客様に選んでもらう。',
    input_schema: {
      type: 'object',
      properties: {
        appointment_id: { type: 'string', description: 'find_appointmentで得たID（同一通話内で分かれば最優先で指定）' },
        customer_name: { type: 'string', description: 'お名前' },
        phone: { type: 'string', description: '電話番号' },
        date: { type: 'string', description: '予約日 YYYY-MM-DD（任意）' },
      },
    },
  },
  {
    name: 'reschedule_appointment',
    description:
      '予約の日程を変更する。旧予約を特定し、新しい日時で取り直す（旧イベントは削除され、新日時の1件だけが残る）。' +
      '必ず先に find_appointment で特定し、新日時は find_available_slots で空きを確認してから、復唱確認のうえ使う。',
    input_schema: {
      type: 'object',
      properties: {
        appointment_id: { type: 'string', description: 'find_appointmentで得たID（同一通話内で分かれば最優先で指定）' },
        customer_name: { type: 'string', description: 'お名前' },
        phone: { type: 'string', description: '電話番号' },
        new_date: { type: 'string', description: '新しい予約日 YYYY-MM-DD' },
        new_time: { type: 'string', description: '新しい時刻 HH:MM（24時間制, JST）' },
      },
      required: ['new_date', 'new_time'],
    },
  },
  {
    name: 'send_link_sms',
    description:
      'お客様の携帯電話にSMSでURLを送る。kind=web_assessment：ウェブ査定（ホームページの査定フォーム。24時間受付・入力後に担当者が確認して返信）。' +
      '夜などオンライン査定ができない時間の希望、まだ売るか迷っている・目安だけ知りたい方に使う。' +
      'kind=online_booking_page：お客様がご自身で予約ページから日時を選びたい場合のみ。' +
      '送る前に「こちらの携帯番号にショートメールでお送りしてよろしいですか」と同意を得ること。URLは電話口で読み上げない。',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['web_assessment', 'online_booking_page', 'meeting_url'], description: '送るURLの種類（meeting_url はこの通話で予約したオンライン査定の会議URLを、別の携帯番号へ送り直すとき）' },
        phone: { type: 'string', description: '送信先の携帯番号（省略時は今おかけいただいている番号）' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'end_call',
    description:
      '通話を終了する。使う場面は1つだけ：お客様のご用件が全て済み、まとめ・確認・お見送りの挨拶（「本日はお電話ありがとうございました」等）まで述べた後。' +
      'お客様のご用件がまだ残っている場合や、確認の途中では絶対に使わない。このツールを呼ぶターンでは、締めの挨拶を言い切ってから呼ぶこと。' +
      '【重要】営業・勧誘の電話では使わない。お断りだけして、こちらからは切らず相手が切るのを待つ（誤判定で本当のお客様を切らないため）。',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '終了理由（例: 営業電話のお断り / 用件完了）' },
      },
    },
  },
];

// 通話制御のシグナル（end_call で通話終了を要求する等）。orchestrator が各ターンで読み取る。
export interface CallSignals { endCall: boolean; }

// 通話の付帯情報（SMS送信先の既定＝発信者番号、SMSの差出人表記＝会社名）。
export interface CallInfo {
  callerNumber?: string | null; companyName?: string | null;
  // true: 予約・変更・キャンセル・SMSを実行せず「希望として承り、担当者が折り返して確定」にする
  // （営業時間が未確認のテナント・デモ運用。tenant_settings.ai_policy.booking='request_only'）。
  requestOnly?: boolean;
  // true: 管理画面の「AI応対テスト」。読み取り（空き枠・予約照会）は実際に行うが、
  // 書き込み（予約・変更・キャンセル）とSMS送信は行わない。
  dryRun?: boolean;
}

export const DRY_RUN_NOTE = '（AI応対テストのため、実際には登録・送信していません）';

export const REQUEST_ONLY_MESSAGE =
  'この店舗は電話で日時を確定しません。ご希望の日時・ご用件・お名前・ご連絡先を「ご希望」として承り、' +
  '「担当者が確認のうえ折り返しご連絡いたします」と伝えてください。空いている・承りました・確定しました、とは言わないこと。';

/** tenant・通話に紐づくツール実行関数を作る。signals にend_call等の要求を書き込む。 */
export function makeSchedulingRunner(
  tenantId: string, callId: string | null, signals?: CallSignals, assessment = true, call: CallInfo = {},
): ToolRunner {
  const run = runnerImpl(tenantId, callId, signals, assessment, call);
  return async (name, input) => {
    const out = await run(name, input);
    try {
      const o = out as Record<string, unknown>;
      const flag = ['booked', 'cancelled', 'rescheduled', 'found', 'sent'].find((k) => k in o);
      const summary = flag ? `${flag}=${o[flag]}${o.reason ? ' reason=' + o.reason : ''}` : (o.slots ? `slots=${(o.slots as unknown[]).length}` : 'ok');
      logEvent(`tool ${name} -> ${summary}`);
    } catch { /* ignore */ }
    return out;
  };
}

function runnerImpl(tenantId: string, callId: string | null, signals?: CallSignals, assessment = true, call: CallInfo = {}): ToolRunner {
  const companyName = (call.companyName ?? '').trim() || '査定受付';
  // この通話で直近に予約したオンライン査定（会議URLの送り直し用）。
  let lastMeeting: { url: string | null; when: string } | null = null;
  return async (name, input) => {
    if (name === 'end_call') {
      if (signals) signals.endCall = true;
      return { ended: true };
    }
    if (call.requestOnly) {
      // 予約系・SMS系のツールは実行しない（DB・カレンダー・SMSに一切書かない）。
      if (name === 'find_available_slots') return { slots: [], request_only: true, message: REQUEST_ONLY_MESSAGE };
      if (name === 'book_appointment') return { booked: false, request_only: true, message: REQUEST_ONLY_MESSAGE };
      if (name === 'reschedule_appointment') return { rescheduled: false, request_only: true, message: REQUEST_ONLY_MESSAGE };
      if (name === 'cancel_appointment') return { cancelled: false, request_only: true, message: 'キャンセルのご希望として承り、担当者が確認のうえ折り返しご連絡すると伝えてください。' };
      if (name === 'find_appointment') return { found: false, request_only: true, message: 'ご予約の照会は担当者が確認のうえ折り返しご連絡すると伝えてください。' };
      if (name === 'send_link_sms') return { sent: false, request_only: true, message: 'この店舗ではSMSでのご案内は行っていません。担当者から折り返しご案内すると伝えてください。' };
    }
    if (call.dryRun) {
      // テスト画面：書き込み系は実行せず、本番と同じ流れで会話を続けられる結果を返す。
      if (name === 'book_appointment') {
        return { booked: true, test_mode: true, when: `${input?.date ?? ''} ${input?.time ?? ''}`.trim(),
          note: `仮予約として登録しました。担当者が確認のうえ最終確定します。${DRY_RUN_NOTE}` };
      }
      if (name === 'reschedule_appointment') return { rescheduled: true, test_mode: true, note: DRY_RUN_NOTE };
      if (name === 'cancel_appointment') return { cancelled: true, test_mode: true, note: DRY_RUN_NOTE };
      if (name === 'send_link_sms') return { sent: true, test_mode: true, note: DRY_RUN_NOTE };
    }
    if (name === 'find_available_slots') {
      const start = typeof input?.date === 'string' && input.date ? input.date : ymdPlusDays(todayYmdJst(), 1);
      const within = 14;
      const max = 4;
      const out: { date: string; time: string; label: string }[] = [];
      for (let i = 0; i <= within && out.length < max; i++) {
        const ymd = ymdPlusDays(start, i);
        let slots: Slot[];
        try { slots = await findSlots(tenantId, ymd, undefined, input?.type, assessment); }
        catch { slots = []; }
        // 1日あたり最大2件まで提示（朝/午後が散るように先頭と中間）。
        const picks = slots.length <= 2 ? slots : [slots[0], slots[Math.floor(slots.length / 2)]];
        for (const s of picks) {
          if (out.length >= max) break;
          out.push({ date: ymd, time: hhmmJst(s.start), label: labelJst(s.start) });
        }
      }
      const kind = assessment ? apptKind(input?.type) : null;
      if (kind === 'web') {
        return { slots: [], message: 'ウェブ査定は日時の予約が不要です（24時間受付のフォーム）。send_link_sms（kind=web_assessment）でフォームのURLをお送りしてください。' };
      }
      const hoursNote = kind === 'online'
        ? `オンライン査定は車がよく見える明るい時間帯のみ（${ONLINE_START_HHMM}〜${onlineEndHHMM(start)}）。夜のご希望はウェブ査定をご案内する。`
        : kind === 'store' ? '持込査定（来店）は毎日10時〜18時。' : kind === 'visit' ? '出張査定はいわき市のみ・土日10時〜17時。' : undefined;
      if (out.length === 0) {
        return { slots: [], hours: hoursNote, message: '直近に空き枠が見つかりませんでした。担当者から折り返し日程調整する案内をしてください。' };
      }
      return hoursNote ? { slots: out, hours: hoursNote } : { slots: out };
    }

    if (name === 'send_link_sms' && input?.kind === 'meeting_url') {
      if (!lastMeeting) return { sent: false, reason: 'no_meeting', message: 'この通話ではオンライン査定の予約がありません。先に book_appointment で予約してください。' };
      const r = await sendCustomerSms('meeting_url', {
        tenantId, callId, phone: input?.phone || call.callerNumber, companyName, url: lastMeeting.url, whenLabel: lastMeeting.when,
      });
      return { ...r, message: meetingGuidance(r) };
    }

    if (name === 'send_link_sms') {
      const kind = input?.kind === 'online_booking_page' ? 'online_booking_page' : 'web_assessment';
      let url: string | null = null;
      try {
        const st = await getSettings(tenantId);
        url = kind === 'web_assessment' ? (st?.appraisal_form_url ?? null) : (st?.online_booking_url ?? null);
      } catch { /* url null */ }
      const r = await sendCustomerSms(kind, {
        tenantId, callId, phone: input?.phone || call.callerNumber, companyName, url,
      });
      return { ...r, message: smsGuidance(kind, r) };
    }

    if (name === 'book_appointment') {
      const date = String(input?.date ?? '');
      const time = String(input?.time ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time)) {
        return { booked: false, reason: 'invalid_datetime', message: '日付か時刻の形式が不正です。' };
      }
      // 種類別の対応日・時間帯のガード（出張=土日10-17 / 来店=毎日10-18 / オンライン=24時間）。
      // 査定系テナント（買取/査定）のみ適用。それ以外のジャンルは種別固定ルールを課さず、
      // 営業時間の判定は findSlots（店舗の営業時間）側に委ねる。
      if (assessment) {
        const apptType = String(input?.type ?? '出張査定');
        const kind = apptKind(apptType);
        if (kind === 'web') {
          return { booked: false, reason: 'no_booking_needed', message: 'ウェブ査定は日時の予約が不要です。send_link_sms（kind=web_assessment）でフォームのURLをお送りしてください。' };
        }
        const WDKEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
        const dow = new Date(`${date}T12:00:00+09:00`).getUTCDay();
        const ranges = typeBusinessHours(kind, date)[WDKEY[dow]] ?? [];
        const [hh, mm] = time.split(':');
        const t2 = `${hh.padStart(2, '0')}:${mm}`;
        if (ranges.length === 0) {
          const msg = kind === 'visit'
            ? '出張査定は土日のみです。平日はオンライン査定か来店をご案内し、出張は土日の空き枠を提案してください。'
            : 'その曜日は対応しておりません。別の日をご提案ください。';
          return { booked: false, reason: 'day_not_allowed', message: msg };
        }
        if (!ranges.some(([o, c]) => t2 >= o && t2 < c)) {
          if (kind === 'online') {
            const end = onlineEndHHMM(date);
            const night = t2 >= end;
            return {
              booked: false, reason: night ? 'too_dark' : 'time_not_allowed',
              message: night
                ? `オンライン査定は車がよく見える明るい時間帯のみです（${ONLINE_START_HHMM}〜${end}）。夜は暗くお車が見えないため承れません。`
                  + '明るい時間帯の空き枠を提案するか、24時間受付のウェブ査定（send_link_sms, kind=web_assessment）をご案内してください。'
                : `オンライン査定は${ONLINE_START_HHMM}〜${end}です。この時間内の空き枠をご提案ください。`,
            };
          }
          const label = kind === 'visit' ? '土日10時〜17時' : '10時〜18時';
          return { booked: false, reason: 'time_not_allowed', message: `その時間は対応時間外です（${label}）。対応時間内の空き枠をご提案ください。` };
        }
      }
      let durationMin = 45;
      try { durationMin = (await calendarStatus(tenantId)).appointment_duration_min || 45; } catch { /* default */ }
      const startD = jstWallToDate(date, time);
      const endD = new Date(startD.getTime() + durationMin * 60_000);
      const defaultType = assessment ? '出張査定' : '予約';
      const apptTypeLabel = String(input?.type ?? defaultType);
      const r = await book(tenantId, {
        type: apptTypeLabel,
        title: `${apptTypeLabel}：${input?.customer_name ?? ''}`.trim(),
        customer_name: input?.customer_name ?? null,
        phone_number: input?.phone ?? null,
        note: input?.note ?? null,
        call_id: callId,
        source: 'ai_inbound',
        status: 'tentative',
        start_at: startD.toISOString(),
        end_at: endD.toISOString(),
      });
      if (!r.ok) {
        return { booked: false, reason: r.conflict ? 'conflict' : 'error', message: r.error ?? '予約できませんでした。別の候補を提案してください。' };
      }
      const when = labelJst(startD.toISOString());
      const result: Record<string, unknown> = {
        booked: true,
        when,
        google_synced: Boolean(r.google_synced),
        note: '仮予約として登録しました。担当者が確認のうえ最終確定します。',
      };
      // オンライン査定：決定したら、こちらからビデオ通話（Google Meet／Zoom）のURLをSMSで送る。
      if (assessment && apptKind(apptTypeLabel) === 'online') {
        lastMeeting = { url: r.meet_url ?? null, when };
        const sms = await sendCustomerSms('meeting_url', {
          tenantId, callId, phone: input?.phone || call.callerNumber, companyName, url: r.meet_url, whenLabel: when,
        });
        result.meeting_url = { ...sms, message: meetingGuidance(sms) };
      }
      return result;
    }

    if (name === 'find_appointment') {
      const rows = await findAppointments(tenantId, {
        customer_name: input?.customer_name, phone: input?.phone, date: input?.date,
      });
      if (rows.length === 0) return { found: false, message: '該当するご予約が見つかりませんでした。' };
      return { found: true, count: rows.length, appointments: rows.slice(0, 5).map(fmtAppt) };
    }

    if (name === 'cancel_appointment') {
      const target = await resolveTarget(tenantId, input);
      if (target.error) return { cancelled: false, ...target };
      const done = await changeStatus(tenantId, target.appt.id, 'cancelled');
      if (!done) return { cancelled: false, reason: 'error', message: 'キャンセル処理に失敗しました。' };
      return {
        cancelled: true,
        when: labelJst(target.appt.start_at),
        type: target.appt.type,
        customer_name: target.appt.customer_name,
        note: 'ご予約をキャンセルし、カレンダーからも削除しました。',
      };
    }

    if (name === 'reschedule_appointment') {
      const nd = String(input?.new_date ?? ''); const nt = String(input?.new_time ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nd) || !/^\d{1,2}:\d{2}$/.test(nt)) {
        return { rescheduled: false, reason: 'invalid_datetime', message: '新しい日時の形式が不正です。' };
      }
      const target = await resolveTarget(tenantId, input);
      if (target.error) return { rescheduled: false, ...target };
      const old = target.appt;
      // 先に新しい日時を確保してから旧予約を消す（新規が取れなければ旧を残す）。
      let durationMin = 45;
      try { durationMin = (await calendarStatus(tenantId)).appointment_duration_min || 45; } catch { /* default */ }
      const startD = jstWallToDate(nd, nt);
      const endD = new Date(startD.getTime() + durationMin * 60_000);
      const nb = await book(tenantId, {
        type: old.type ?? '出張査定',
        title: `${old.type ?? '出張査定'}：${old.customer_name ?? ''}`.trim(),
        customer_name: old.customer_name ?? null, phone_number: old.phone_number ?? null, note: old.note ?? null,
        call_id: callId, source: 'ai_inbound_reschedule', status: 'tentative',
        start_at: startD.toISOString(), end_at: endD.toISOString(),
      });
      if (!nb.ok) {
        return { rescheduled: false, reason: nb.conflict ? 'conflict' : 'error', message: nb.error ?? 'その時間は予約できません。別の候補をご提案ください（旧予約はそのまま残しています）。' };
      }
      // 新規確保OK → 旧予約をキャンセル（Googleイベント削除）。
      await changeStatus(tenantId, old.id, 'cancelled');
      return {
        rescheduled: true,
        from: labelJst(old.start_at),
        to: labelJst(startD.toISOString()),
        customer_name: old.customer_name,
        note: '日程を変更し、旧予約はカレンダーから削除しました。新しい日時の1件のみが残ります。',
      };
    }

    return { error: `unknown tool: ${name}` };
  };
}

// 予約候補をAIに返す形に整形。
function fmtAppt(a: any): Record<string, unknown> {
  return { id: a.id, when: labelJst(a.start_at), type: a.type ?? '査定', customer_name: a.customer_name ?? null, note: a.note ?? null };
}

// キャンセル/変更の対象予約を特定する。appointment_id 優先、無ければ氏名/電話で検索。
// 返り値：{appt} または {error, reason, ...}
async function resolveTarget(
  tenantId: string,
  input: any,
): Promise<{ appt?: any; error?: boolean; reason?: string; candidates?: unknown[]; message?: string }> {
  if (input?.appointment_id) {
    const a = await getAppointment(tenantId, String(input.appointment_id));
    if (a && a.status !== 'cancelled') return { appt: a };
  }
  if (!input?.customer_name && !input?.phone) {
    return { error: true, reason: 'need_identity', message: 'お名前か電話番号で特定してください。' };
  }
  const rows = await findAppointments(tenantId, { customer_name: input?.customer_name, phone: input?.phone, date: input?.date });
  if (rows.length === 0) return { error: true, reason: 'not_found', message: '該当するご予約が見つかりませんでした。' };
  if (rows.length > 1) return { error: true, reason: 'multiple', candidates: rows.slice(0, 5).map(fmtAppt), message: 'ご予約が複数見つかりました。どちらか選んでいただいてください。' };
  return { appt: rows[0] };
}

// SMS送信結果に応じて、AIがお客様へどう伝えるかの指示。
function smsGuidance(kind: 'web_assessment' | 'online_booking_page', r: CustomerSmsResult): string {
  const what = kind === 'web_assessment' ? 'ウェブ査定フォームのURL' : '予約ページのURL';
  if (r.sent) return `${what}を末尾${r.to_tail}の携帯にSMSでお送りしました、と伝える。URLは読み上げない。`;
  if (r.reason === 'no_url') return `${what}が未登録のため送れません。「ホームページの査定フォームからお申し込みいただけます」と口頭で案内する（URLは読み上げない）。`;
  if (r.reason === 'not_mobile' || r.reason === 'no_phone') return 'SMSは携帯電話にしか送れません。携帯番号を伺って phone に入れて再度送るか、ホームページのフォームからの申し込みを口頭で案内する。';
  return '送信に失敗しました。「担当者から改めてご案内します」と伝える。';
}

function meetingGuidance(r: CustomerSmsResult): string {
  if (r.sent) return `ビデオ通話のURLを末尾${r.to_tail}の携帯にSMSでお送りしました、当日はそのURLからご参加ください、と伝える。`;
  if (r.reason === 'no_url') return '会議URLは担当者から後ほどSMSでお送りします、と伝える（URLはまだ発行されていない）。';
  if (r.reason === 'not_mobile' || r.reason === 'no_phone') return 'URLをSMSで送るため携帯番号を伺い、send_link_sms（kind=meeting_url, phone）で送る。携帯が無い場合は「担当者から会議URLのご案内をいたします」と伝える。';
  return '会議URLは担当者から改めてお送りします、と伝える。';
}
