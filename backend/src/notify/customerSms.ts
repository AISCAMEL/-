// お客様の携帯へ、通話中に約束した案内（会議URL・ウェブ査定フォーム・予約ページ）をSMSで送る。
// 送信は Twilio（notify/sms.ts）。TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_SMS_FROM が
// 未設定ならドライラン（ログ出力のみ・実送信なし）。送信結果は notifications に記録する。
import { sendSms } from './sms.js';
import { recordNotification } from '../db/index.js';
import { isJpMobile, toE164Jp, normalizeJpDigits } from '../ai/phoneJp.js';

export type CustomerSmsKind = 'meeting_url' | 'web_assessment' | 'online_booking_page';

export interface CustomerSmsResult {
  sent: boolean;
  dry_run?: boolean;
  reason?: 'no_phone' | 'not_mobile' | 'no_url' | 'send_failed';
  to_tail?: string;   // 送信先の末尾4桁（AIの確認発話・ログ用）
  error?: string;
}

export interface CustomerSmsInput {
  tenantId: string;
  callId: string | null;
  phone: string | null | undefined;
  companyName: string;
  url: string | null | undefined;
  whenLabel?: string;     // meeting_url 用：予約日時（例 12月20日(土) 14:00）
}

/** SMS本文を組み立てる（テスト用に公開）。 */
export function buildCustomerSmsBody(kind: CustomerSmsKind, input: Pick<CustomerSmsInput, 'companyName' | 'url' | 'whenLabel'>): string {
  const head = `【${input.companyName}】`;
  if (kind === 'meeting_url') {
    return `${head}オンライン査定のご予約ありがとうございます。\n`
      + (input.whenLabel ? `日時：${input.whenLabel}\n` : '')
      + `当日はこちらのURLからビデオ通話にご参加ください。\n${input.url}\n`
      + '※お車の周りが明るく、全体が見える場所でご参加ください。';
  }
  if (kind === 'web_assessment') {
    return `${head}ウェブ査定はこちらのフォームからお申し込みください（24時間受付）。`
      + `お車の情報とお写真をご入力いただくと、担当者が確認してご連絡いたします。\n${input.url}`;
  }
  return `${head}ご予約ページはこちらです。ご都合の良い日時をお選びください。\n${input.url}`;
}

export async function sendCustomerSms(kind: CustomerSmsKind, input: CustomerSmsInput): Promise<CustomerSmsResult> {
  const digits = normalizeJpDigits(input.phone ?? '');
  if (!digits) return { sent: false, reason: 'no_phone' };
  if (!isJpMobile(digits)) return { sent: false, reason: 'not_mobile' };
  const url = String(input.url ?? '').trim();
  if (!/^https?:\/\//.test(url)) return { sent: false, reason: 'no_url' };

  const body = buildCustomerSmsBody(kind, { ...input, url });
  const r = await sendSms(toE164Jp(digits), body);
  const toTail = digits.slice(-4);
  await recordNotification({
    tenantId: input.tenantId, callId: input.callId, type: 'sms', destination: toE164Jp(digits),
    status: r.ok ? 'sent' : 'failed', subject: `customer_sms:${kind}`,
    payload: { kind, url, dry_run: Boolean(r.dryRun) }, error: r.error ?? null,
  }).catch(() => { /* 記録失敗で通話を止めない */ });
  if (!r.ok) return { sent: false, reason: 'send_failed', to_tail: toTail, error: r.error };
  return { sent: true, dry_run: Boolean(r.dryRun), to_tail: toTail };
}
