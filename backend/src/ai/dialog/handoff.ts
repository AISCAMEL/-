// 担当者向けの「引き継ぎメモ」を、聞き取り状態から決定的に作る（LLMを使わない）。
// 通話後の通知メール・通知ログ・通話記録（文字起こしの system 行）に同じ内容を残す。

import type { TranscriptLine } from '../../types.js';
import { hyphenatePhone, type TrackerSnapshot, type SlotKey } from './tracker.js';
import { SLOT_LABEL } from './phrases.js';

export interface HandoffMemo {
  /** 作成日時（日本時間 ISO）。 */
  created_at: string;
  /** 用件の種別（予約希望 / 折り返し希望 / 苦情 など）。 */
  category: string;
  /** 用件（お客様の言葉を短く）。 */
  request: string | null;
  customer_name: { value: string | null; confirmed: boolean };
  phone: {
    value: string | null;            // 090-1234-5678
    confirmed: boolean;               // お客様に復唱して「はい」をもらったか
    source: 'speech' | 'dtmf' | 'caller_id' | null;
    caller_id: string | null;         // 発信者番号（参考）
    leading_zero_assumed: boolean;    // 先頭の0を補った候補だったか
  };
  requested_datetime: {
    label: string | null;             // 2026-12-18（金）15:00
    source: string | null;            // お客様の言い方（「明日の3時」）
    confirmed: boolean;
    check: string | null;             // ok / past / closed_day / outside_hours / unknown_hours
    note: string | null;
  };
  urgency: 'high' | 'normal' | 'low';
  escalation: 'emergency' | 'complaint' | 'human_request' | null;
  key_points: string[];
  next_action: string;
  unconfirmed: string[];
  after_hours: boolean | null;
  booking: string | null;             // 仮予約できた日時
  callback_needed: boolean;
}

const CATEGORY: Record<string, string> = {
  reservation: '予約希望', manage: '予約の変更・キャンセル', callback: '折り返し希望', pricing: '金額のお問い合わせ',
  inquiry: 'お問い合わせ', complaint: '苦情', emergency: '緊急・事故', human_request: '担当者希望',
  sales: '営業電話', other: 'その他',
};

function jstIso(d: Date): string {
  const j = new Date(d.getTime() + 9 * 3600_000);
  return j.toISOString().replace('Z', '+09:00').replace(/\.\d{3}/, '');
}

export function buildHandoffMemo(
  snap: TrackerSnapshot,
  transcript: TranscriptLine[] = [],
  now: Date = new Date(),
): HandoffMemo {
  const s = snap.slots;
  const phoneVal = s.phone.value ? hyphenatePhone(s.phone.value) : null;
  const phoneConfirmed = s.phone.status === 'confirmed' || (Boolean(phoneVal) && snap.summaryConfirmed);
  const nameConfirmed = s.name.status === 'confirmed' || (Boolean(s.name.value) && snap.summaryConfirmed);
  const dtConfirmed = s.datetime.status === 'confirmed' || (Boolean(s.datetime.value) && snap.summaryConfirmed);
  const required = snap.required;

  const urgency: HandoffMemo['urgency'] = snap.escalation === 'emergency' || snap.injury
    ? 'high'
    : snap.escalation === 'complaint' || snap.escalationStrong ? 'high' : snap.escalation ? 'normal' : 'normal';

  // 要点
  const points: string[] = [];
  if (snap.firstUtterances[0]) points.push(`最初のお話：「${snap.firstUtterances[0]}」`);
  if (snap.injury) points.push('けが人の可能性あり（119番を案内済み）');
  else if (snap.accident) points.push('事故の連絡');
  if (snap.escalation === 'complaint') points.push('苦情：AIでは判断・謝罪以上の対応をしていない');
  if (snap.escalation === 'human_request') points.push(`担当者と直接話したい${snap.escalationStrong ? '（強い希望）' : ''}`);
  if (snap.askedPrice) points.push('金額を質問された（その場では回答していない）');
  if (snap.askedOther) points.push('在庫・空き・対応可否などを質問された（断定していない）');
  for (const k of ['name', 'phone', 'datetime'] as SlotKey[]) {
    if (s[k].corrections) points.push(`${SLOT_LABEL[k]}を${s[k].corrections}回訂正された`);
  }
  if (snap.phoneZeroAssumed) points.push('電話番号は先頭の0が聞き取れず、補った候補で確認した');
  if (snap.totalUnheard) points.push(`聞き取れない・無音が${snap.totalUnheard}回`);
  if (snap.openAtStart === false) points.push('営業時間外の着信');
  if (snap.bookingFailed) points.push('予約の登録に失敗（担当者が日程確定の連絡をする）');

  // 未確認事項
  const unconfirmed: string[] = [];
  const need = new Set<SlotKey>([...required, ...(snap.escalation ? [] : [])]);
  if ((need.has('name') || s.name.value) && !nameConfirmed) unconfirmed.push(s.name.value ? 'お名前（聞き取ったが未確認）' : 'お名前');
  if ((need.has('phone') || phoneVal) && !phoneConfirmed) unconfirmed.push(phoneVal ? '電話番号（聞き取ったが未確認）' : '電話番号');
  if ((need.has('datetime') || s.datetime.value) && !dtConfirmed) unconfirmed.push(s.datetime.value ? '希望日時（聞き取ったが未確認）' : '希望日時');
  if (snap.datetimeCheck?.status === 'unknown_hours') unconfirmed.push('営業時間データが無いため、希望日時の可否は未確認');
  if (snap.datetime?.ambiguous.length) unconfirmed.push(`日時の曖昧な点：${snap.datetime.ambiguous.join('、')}`);
  if (snap.datetimeCheck && ['past', 'closed_day', 'outside_hours'].includes(snap.datetimeCheck.status)) {
    unconfirmed.push(`希望日時に問題：${snap.datetimeCheck.message}`);
  }

  // 次アクション
  const callTo = phoneVal ?? (snap.callerId ? `${hyphenatePhone(snap.callerId)}（発信者番号・未確認）` : '番号不明');
  let next: string;
  let callback = true;
  if (snap.escalation === 'emergency') next = `至急 ${callTo} へ折り返し（緊急・事故）`;
  else if (snap.escalation === 'complaint') next = `責任者から ${callTo} へ折り返し（苦情）`;
  else if (snap.escalation === 'human_request') next = `担当者から ${callTo} へ折り返し（担当者希望）`;
  else if (snap.booked) next = `仮予約（${snap.booked.label}）を確認し、確定のご連絡を ${callTo} へ`;
  else if (snap.intent === 'reservation') next = `${snap.datetime?.display ?? '日程未定'} の希望で日程調整の折り返しを ${callTo} へ`;
  else if (snap.intent === 'callback' || snap.callbackOffered || snap.intent === 'pricing') next = `${callTo} へ折り返し：${snap.requestShort}`;
  else if (snap.ended && snap.totalUnheard) next = `${callTo} へ折り返し（聞き取りができず終話）`;
  else if (snap.intent === 'sales') { next = '対応不要（営業電話）'; callback = false; }
  else { next = '対応不要（AIで案内済み）。必要なら内容を確認'; callback = false; }

  void transcript;
  return {
    created_at: jstIso(now),
    category: CATEGORY[snap.escalation ?? snap.intent ?? 'other'] ?? 'その他',
    request: s.request.value,
    customer_name: { value: s.name.value, confirmed: nameConfirmed },
    phone: {
      value: phoneVal, confirmed: phoneConfirmed, source: snap.phoneSource,
      caller_id: snap.callerId ? hyphenatePhone(snap.callerId) : null,
      leading_zero_assumed: snap.phoneZeroAssumed,
    },
    requested_datetime: {
      label: snap.datetime?.display ?? null,
      source: snap.datetime?.source ?? null,
      confirmed: dtConfirmed,
      check: snap.datetimeCheck?.status ?? null,
      note: snap.datetimeCheck?.message ?? null,
    },
    urgency,
    escalation: snap.escalation,
    key_points: points,
    next_action: next,
    unconfirmed,
    after_hours: snap.openAtStart === null ? null : !snap.openAtStart,
    booking: snap.booked?.label ?? null,
    callback_needed: callback,
  };
}

const URGENCY_LABEL = { high: '高（至急）', normal: '通常', low: '低' } as const;

/** 人が読む形のメモ（メール本文・通話記録に入れる）。 */
export function formatHandoffMemo(m: HandoffMemo): string {
  const yes = (b: boolean) => (b ? '確認済み' : '未確認');
  const phoneSrc = m.phone.source === 'dtmf' ? 'キー入力' : m.phone.source === 'caller_id' ? '発信者番号' : m.phone.source === 'speech' ? '音声' : '';
  return [
    '【引き継ぎメモ】',
    `用件：${m.category}${m.request ? `／${m.request}` : ''}`,
    `お名前：${m.customer_name.value ? `${m.customer_name.value} 様（${yes(m.customer_name.confirmed)}）` : '未取得'}`,
    `電話番号：${m.phone.value ? `${m.phone.value}（${yes(m.phone.confirmed)}${phoneSrc ? `・${phoneSrc}` : ''}）` : '未取得'}${m.phone.caller_id && m.phone.caller_id !== m.phone.value ? `／発信者番号 ${m.phone.caller_id}` : ''}`,
    `希望日時：${m.requested_datetime.label ? `${m.requested_datetime.label}（「${m.requested_datetime.source}」から変換・${yes(m.requested_datetime.confirmed)}）` : 'なし'}`,
    `緊急度：${URGENCY_LABEL[m.urgency]}`,
    `要点：${m.key_points.length ? m.key_points.join('／') : '特記なし'}`,
    `次アクション：${m.next_action}`,
    `未確認事項：${m.unconfirmed.length ? m.unconfirmed.join('／') : 'なし'}`,
  ].join('\n');
}
