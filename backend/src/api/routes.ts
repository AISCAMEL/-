import type { FastifyInstance } from 'fastify';
import { authenticate, requireSuperAdmin, requireRole, authenticateApiKey } from '../auth/jwt.js';
import * as apikeys from '../apikeys/repo.js';
import * as q from '../db/queries.js';
import { sendCallNotification } from '../notify/email.js';
import { sendSlackNotification, resolveSlackWebhookUrl } from '../notify/slack.js';
import { getSettings } from '../db/queries.js';
import { tenantTestReply, type TestTurn } from '../ai/testchat.js';
import { notificationsOff, parseAiPolicy, validateAiPolicy } from '../ai/policy.js';
import { sendWeeklyDigest } from '../notify/digest.js';
import { getBillingStatus, createOverageInvoice, createMonthlyInvoice } from '../billing/square.js';
import { PLANS, FEATURE_CATALOG, NUMBER_OPTIONS, TRANSFER_OPTIONS } from '../billing/rates.js';
import * as outbound from '../outbound/repo.js';
import { runCampaign } from '../outbound/caller.js';
import { INDUSTRY_TEMPLATES, getTemplate } from '../templates/industry.js';
import * as contacts from '../outbound/contacts.js';
import { chatText } from '../ai/llm.js';
import { llmEnabled } from '../ai/llm.js';
import { config } from '../config.js';
import { sendEmail } from '../notify/email.js';
import { sendSms } from '../notify/sms.js';
import * as calendar from '../calendar/index.js';
import { googleOAuthConfigured, buildGoogleAuthUrl, exchangeCodeForTokens, fetchPrimaryCalendarId } from '../calendar/google.js';
import { signInviteToken } from '../auth/invite.js';
import jwt from 'jsonwebtoken';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// OAuth stateの署名鍵。JWT secret があればそれを、無ければ Google client secret を使う（連携時は必ず存在）。
function oauthStateSecret(): string {
  return config.auth.jwtSecret || config.google.clientSecret || 'aioperator-oauth-state';
}
// 連携後に戻す管理画面(フロント)のURL。PUBLIC_APP_URL 優先、無ければ CORS_ORIGIN の先頭。
function appRedirectBase(): string {
  if (config.appUrl) return config.appUrl.replace(/\/$/, '');
  if (config.corsOrigin && config.corsOrigin !== '*') return config.corsOrigin.split(',')[0].trim().replace(/\/$/, '');
  return '';
}

// 新店舗オーナーへ「パスワード設定リンク」付きの招待メールを送る。
async function sendTenantInvite(email: string, tenantId: string | null, companyName: string):
  Promise<{ sent: boolean; error?: string; link: string }> {
  const token = signInviteToken(email, tenantId);
  const base = appRedirectBase();
  const link = base ? `${base}/accept-invite?token=${token}` : '';
  const subject = '【AIオペレーター24】管理画面アカウント開設のご案内';
  const text =
    `${companyName} 様\n\n` +
    `AIオペレーター24の管理画面アカウントが発行されました。\n` +
    `下記リンクからパスワードを設定し、ログインしてください（${config.auth.inviteTtl}有効）。\n\n` +
    `${link || '(リンク生成にはPUBLIC_APP_URLの設定が必要です)'}\n\n` +
    `ログイン後、AIの挨拶文・FAQ・営業時間などを設定して受付を開始できます。\n` +
    `※お心当たりがない場合はこのメールを破棄してください。`;
  const res = link ? await sendEmail(email, subject, text) : { ok: false, error: 'PUBLIC_APP_URL 未設定' };
  return { sent: res.ok, error: res.error, link };
}

// 設定更新時の入力検証。問題があればエラーメッセージ、なければ null。
function validateSettingsPatch(patch: Record<string, unknown>): string | null {
  const email = patch.notification_email;
  if (typeof email === 'string' && email.trim() && !EMAIL_RE.test(email.trim())) {
    return '通知先メールアドレスの形式が正しくありません。';
  }
  const mailFrom = patch.mail_from;
  if (typeof mailFrom === 'string' && mailFrom.trim()) {
    const m = mailFrom.trim();
    const addr = m.includes('<') ? (m.match(/<([^>]+)>/)?.[1] ?? '') : m;
    if (!EMAIL_RE.test(addr.trim())) {
      return '送信元メールの形式が正しくありません（例：BUYMO <noreply@send.buymo.me>）。';
    }
  }
  const phone = patch.transfer_phone_number;
  if (typeof phone === 'string' && phone.trim()) {
    const digits = phone.replace(/[\s-]/g, '');
    if (!/^\+?\d{10,15}$/.test(digits)) {
      return '転送先電話番号の形式が正しくありません（例: +81901234567 または 0901234567）。';
    }
  }
  const slack = patch.slack_webhook_url;
  if (typeof slack === 'string' && slack.trim() && !/^https:\/\/hooks\.slack\.com\//.test(slack.trim())) {
    return 'Slack Webhook URL は https://hooks.slack.com/ で始まる必要があります。';
  }
  if ('ai_policy' in patch) {
    const e = validateAiPolicy(patch.ai_policy);
    if (e) return e;
  }
  const meeting = patch.online_meeting_url;
  if (typeof meeting === 'string' && meeting.trim() && !/^https:\/\/\S+$/.test(meeting.trim())) {
    return 'オンライン会議URL は https:// で始まるURLを入力してください（例: Zoom の個人ミーティングURL）。';
  }
  return null;
}

// 管理画面 API（docs/api.md 準拠）。全エンドポイントは JWT(またはdevモード) 認証必須。
export async function registerApiRoutes(app: FastifyInstance): Promise<void> {
  // テナント未解決(super_admin が tenant 指定なし)の保護
  const needTenant = (tenantId: string | null | undefined): tenantId is string => Boolean(tenantId);
  // owner/admin/super_admin のみ操作可（架電・連絡先など）
  const manageOutbound = requireRole(['owner', 'admin', 'super_admin']);

  // ---- 料金プラン（機能別・公開） ----
  app.get('/api/plans', async () => {
    const order = ['starter', 'business', 'pro'];
    const plans = order.map((key) => {
      const p = PLANS[key];
      return {
        key, label: p.label, tagline: p.tagline,
        base_jpy: p.baseJpy, per_call_jpy: p.perCallJpy, overage_jpy_per_min: p.overageJpyPerMin,
        features: p.features,
      };
    });
    return { plans, feature_catalog: FEATURE_CATALOG, number_options: NUMBER_OPTIONS, transfer_options: TRANSFER_OPTIONS };
  });

  // ---- me ----
  app.get('/api/me', { preHandler: authenticate }, async (req) => {
    const p = req.principal!;
    return { auth_user_id: p.authUserId, tenant_id: p.tenantId, role: p.role, email: p.email };
  });

  // ---- APIキー管理（管理画面ログインが必要。owner/admin のみ） ----
  app.get('/api/api-keys', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return apikeys.listKeys(p.tenantId);
  });
  app.post('/api/api-keys', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { name } = (req.body ?? {}) as { name?: string };
    if (!name) return reply.code(400).send({ error: 'キーの名前を入力してください' });
    // key は発行時のみ返す（以後は取得不可）
    return apikeys.createKey(p.tenantId, name);
  });
  app.delete('/api/api-keys/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const ok = await apikeys.revokeKey(p.tenantId, (req.params as any).id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });

  // ================= 外部連携API v1（APIキー認証）=================
  // 例: 御社サイトの査定フォーム → POST /api/v1/inquiries で査定依頼を登録
  app.post('/api/v1/inquiries', { preHandler: authenticateApiKey }, async (req, reply) => {
    const p = req.principal!;
    const b = (req.body ?? {}) as any;
    if (!b.name && !b.phone && !b.email) return reply.code(400).send({ error: 'name / phone / email のいずれかは必須です' });
    // 車情報などをメモにまとめる
    const carParts = [b.car, b.make, b.model, b.year, b.mileage, b.note].filter(Boolean);
    const note = [b.message, carParts.length ? `車両: ${carParts.join(' / ')}` : ''].filter(Boolean).join('\n') || null;
    const [contact] = await contacts.createContacts(p.tenantId!, [{
      name: b.name ?? null, company: b.company ?? null, phone_number: b.phone ?? null, email: b.email ?? null,
      category: b.category ?? '査定見込み', note,
    }]);
    if (contact) await contacts.logActivity(p.tenantId!, contact.id, 'note', '外部フォームから査定依頼を受信');
    // 担当へメール通知（設定があれば）
    const s = await getSettings(p.tenantId!);
    if (s?.notification_email) {
      await sendEmail(s.notification_email, '【査定依頼】外部フォームから新規受付',
        [`お名前: ${b.name ?? '—'}`, `電話: ${b.phone ?? '—'}`, `メール: ${b.email ?? '—'}`, note ? `内容:\n${note}` : ''].filter(Boolean).join('\n'));
    }
    return reply.code(201).send({ ok: true, contact_id: contact?.id ?? null });
  });
  // 連絡先の作成（汎用）
  app.post('/api/v1/contacts', { preHandler: authenticateApiKey }, async (req, reply) => {
    const p = req.principal!;
    const b = (req.body ?? {}) as any;
    const items = Array.isArray(b.contacts) ? b.contacts : [b];
    const created = await contacts.createContacts(p.tenantId!, items);
    return reply.code(201).send({ ok: true, created: created.length, ids: created.map((c: any) => c.id) });
  });
  // 連絡先の取得（読み取り連携）
  app.get('/api/v1/contacts', { preHandler: authenticateApiKey }, async (req) => {
    const p = req.principal!;
    const { category, q, status } = req.query as Record<string, string>;
    return contacts.listContacts(p.tenantId!, { category, q, status });
  });
  // AI/外部から自動予約（空き枠に仮予約）。査定タイプ・希望日時を渡すと最短枠に入る
  app.post('/api/v1/appointments/auto-book', { preHandler: authenticateApiKey }, async (req, reply) => {
    const p = req.principal!;
    const r = await calendar.autoBook(p.tenantId!, { ...(req.body ?? {}) as any, source: 'ai_inbound' });
    if (!r.ok) return reply.code(409).send({ ok: false, error: r.error, alternatives: r.alternatives });
    return reply.code(201).send(r);
  });

  // 画像査定フォームのURLを、お客様の携帯にSMS送信して誘導する
  async function sendAppraisalSms(tenantId: string, phone: string, name?: string) {
    const s = await getSettings(tenantId);
    const url = s?.appraisal_form_url;
    if (!phone) return { ok: false, error: '電話番号がありません' };
    if (!url) return { ok: false, error: '査定フォームURLが未設定です（AI設定で登録してください）' };
    const body = `${name ? name + '様 ' : ''}お車の査定フォームはこちらです。写真とお車の情報をご入力ください。\n${url}`;
    const r = await sendSms(phone, body);
    return { ...r, url };
  }
  app.post('/api/appraisal/send-sms', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { phone, name } = (req.body ?? {}) as { phone?: string; name?: string };
    const r = await sendAppraisalSms(p.tenantId, phone ?? '', name);
    if (!r.ok) return reply.code(400).send(r);
    return r;
  });
  app.post('/api/v1/appraisal/send-sms', { preHandler: authenticateApiKey }, async (req, reply) => {
    const p = req.principal!;
    const { phone, name } = (req.body ?? {}) as { phone?: string; name?: string };
    const r = await sendAppraisalSms(p.tenantId!, phone ?? '', name);
    if (!r.ok) return reply.code(400).send(r);
    return r;
  });

  // ---- dashboard ----
  app.get('/api/dashboard', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const [dash, contactSummary] = await Promise.all([
      q.getDashboard(p.tenantId),
      contacts.contactStatusSummary(p.tenantId),
    ]);
    return { ...dash, contacts_summary: contactSummary };
  });

  // ---- 開業セットアップ状況（接続チェック＆設定チェックリスト） ----
  app.get('/api/setup/status', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const [s, faqs, cal, tenant] = await Promise.all([
      getSettings(p.tenantId),
      q.listFaqs(p.tenantId),
      calendar.calendarStatus(p.tenantId),
      q.getTenantDetail(p.tenantId).catch(() => null),
    ]);
    const provider = !config.openai.apiKey ? 'none' : (config.openai.baseUrl.includes('openrouter') ? 'openrouter' : (config.openai.baseUrl ? 'custom' : 'openai'));
    const phoneCount = (tenant as any)?.phone_numbers?.length ?? 0;
    return {
      // 接続（環境変数）
      integrations: {
        ai: { connected: llmEnabled, provider, model: config.openai.model },
        email: { connected: Boolean(config.mail.resendApiKey), from: config.mail.from },
        phone: { connected: Boolean(config.twilio.accountSid), numbers: phoneCount },
        calendar: { connected: cal.google_connected, calendar_id: cal.calendar_id },
      },
      // 自社設定（画面で入れる項目）
      config: {
        industry: (tenant as any)?.tenant?.industry ?? s?.industry ?? null,
        greeting_set: Boolean(s?.greeting_message),
        business_hours_set: Boolean(s?.business_hours && Object.keys(s.business_hours).length > 0),
        faq_count: Array.isArray(faqs) ? faqs.length : 0,
        notification_email_set: Boolean(s?.notification_email),
        transfer_set: Boolean(s?.transfer_phone_number),
      },
      demo_mode: !config.databaseUrl,
    };
  });

  // ---- calls ----
  app.get('/api/calls', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { status, category, q: qs, period, attention, tag, limit } = req.query as Record<string, string>;
    return q.listCalls(p.tenantId, {
      status, category, q: qs, period, tag, attention: attention === '1' || attention === 'true',
      limit: limit ? Number(limit) : undefined,
    });
  });

  // 通話履歴CSV（フィルタ対応・UTF-8 BOM）。:id ルートより前に定義する。
  app.get('/api/calls/export', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { status, category, q: qs, period, attention } = req.query as Record<string, string>;
    const items = await q.listCalls(p.tenantId, {
      status, category, q: qs, period, attention: attention === '1' || attention === 'true', limit: 1000,
    });
    const csv = '﻿' + q.callsToCsv(items);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="calls.csv"');
    return reply.send(csv);
  });

  app.get('/api/calls/:id', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const call = await q.getCall(p.tenantId, (req.params as any).id);
    if (!call) return reply.code(404).send({ error: 'not found' });
    return call;
  });

  app.patch('/api/calls/:id/status', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { status } = (req.body ?? {}) as { status?: string };
    if (!status) return reply.code(400).send({ error: 'status required' });
    const row = await q.updateCallStatus(p.tenantId, (req.params as any).id, status);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  app.patch('/api/calls/:id/tags', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { tags } = (req.body ?? {}) as { tags?: string[] };
    if (!Array.isArray(tags)) return reply.code(400).send({ error: 'tags array required' });
    const row = await q.updateCallTags(p.tenantId, (req.params as any).id, tags);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  app.post('/api/calls/:id/notes', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { note } = (req.body ?? {}) as { note?: string };
    if (!note) return reply.code(400).send({ error: 'note required' });
    const row = await q.addCallNote(p.tenantId, (req.params as any).id, p.authUserId, note);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  app.post('/api/calls/:id/summarize', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const summary = await q.resummarizeCall(p.tenantId, (req.params as any).id);
    if (!summary) return reply.code(404).send({ error: 'not found' });
    return summary;
  });

  app.post('/api/calls/:id/notify', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const call = await q.getCall(p.tenantId, (req.params as any).id);
    if (!call) return reply.code(404).send({ error: 'not found' });
    const settings = await getSettings(p.tenantId);
    if (notificationsOff(parseAiPolicy(settings?.ai_policy))) {
      return reply.code(409).send({ ok: false, error: 'このテナントは通知を停止しています（ai_policy.notifications=off）。' });
    }
    const dest = settings?.notification_email ?? 'owner@example.com';
    const summary = {
      summary: call.summary ?? '', category: call.category ?? 'other',
      customer_name: call.customer_name ?? null, company_name: call.company_name ?? null,
      requested_datetime: call.requested_datetime ?? null, request_detail: call.request_detail ?? null,
      next_action: call.next_action ?? null, urgency: call.urgency ?? 'normal',
      sentiment: call.sentiment ?? 'neutral', callback_requested: call.status === 'callback_requested',
      should_follow_up: false,
    } as const;
    const result = await sendCallNotification(dest, { fromNumber: call.from_number ?? '', summary, statusLabel: '再通知' }, settings?.mail_from ?? undefined);
    await q.addNotification({
      tenantId: p.tenantId, callId: call.id, type: 'email', destination: dest,
      status: result.ok ? 'sent' : 'failed', subject: '【AIオペレーター24】通知の再送', error: result.error ?? null,
    });
    // Slack Webhook 設定時はSlackにも通知する（テナント設定 → 環境変数 SLACK_WEBHOOK_URL の順）
    let slack: { ok: boolean; error?: string } | null = null;
    const slackUrl = resolveSlackWebhookUrl(settings?.slack_webhook_url);
    if (slackUrl) {
      slack = await sendSlackNotification(slackUrl, { fromNumber: call.from_number ?? '', summary, statusLabel: '再通知' });
      await q.addNotification({
        tenantId: p.tenantId, callId: call.id, type: 'slack', destination: 'Slack',
        status: slack.ok ? 'sent' : 'failed', subject: null, error: slack.error ?? null,
      });
    }
    return { ok: result.ok, destination: dest, error: result.error, slack };
  });

  // ---- FAQ ----
  app.get('/api/faqs', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.listFaqs(p.tenantId);
  });

  app.post('/api/faqs', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as any;
    if (!body.question || !body.answer) return reply.code(400).send({ error: 'question and answer required' });
    return q.createFaq(p.tenantId, body);
  });

  app.put('/api/faqs/:id', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const row = await q.updateFaq(p.tenantId, (req.params as any).id, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  app.delete('/api/faqs/:id', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const ok = await q.deleteFaq(p.tenantId, (req.params as any).id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
  app.post('/api/faqs/:id/move', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { dir } = (req.body ?? {}) as { dir?: string };
    if (dir !== 'up' && dir !== 'down') return reply.code(400).send({ error: 'dir must be up or down' });
    await q.moveFaq(p.tenantId, (req.params as any).id, dir);
    return { ok: true };
  });

  // ---- settings ----
  app.get('/api/settings/ai', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.getSettings(p.tenantId);
  });
  app.put('/api/settings/ai', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateSettingsPatch(body);
    if (err) return reply.code(400).send({ error: err });
    return q.updateSettings(p.tenantId, body);
  });
  app.get('/api/settings/notification', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.getSettings(p.tenantId);
  });
  app.get('/api/notifications', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.listNotifications(p.tenantId);
  });
  app.put('/api/settings/notification', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateSettingsPatch(body);
    if (err) return reply.code(400).send({ error: err });
    return q.updateSettings(p.tenantId, body);
  });
  // メール本番化の動作確認用：保存済みの通知先へテストメールを1通送る。
  app.post('/api/settings/notification/test', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const s = await q.getSettings(p.tenantId);
    const to = (s?.notification_email ?? '').trim();
    if (!to) return reply.code(400).send({ error: '通知先メールアドレスが未設定です。先に保存してください。' });
    const from = (s?.mail_from && String(s.mail_from).trim()) ? String(s.mail_from).trim() : undefined;
    const subject = '【AIオペレーター24】テスト送信';
    const text = [
      'これはメール通知の送信テストです。',
      'このメールが届いていれば、メール通知は正常に動作しています。',
      '',
      `送信元: ${from ?? '（全体の既定）'}`,
      `宛先: ${to}`,
    ].join('\n');
    const r = await sendEmail(to, subject, text, from);
    await q.addNotification({
      tenantId: p.tenantId, callId: null, type: 'email', destination: to,
      status: r.ok ? 'sent' : 'failed', subject, error: r.error ?? null,
    }).catch(() => {});
    if (!r.ok) return reply.code(502).send({ error: r.error ?? '送信に失敗しました。' });
    return { ok: true, destination: to };
  });

  // ---- 発信者ルール（ブロック/専用アナウンス） ----
  app.get('/api/caller-rules', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.listCallerRules(p.tenantId);
  });
  app.post('/api/caller-rules', { preHandler: requireRole(['owner', 'admin', 'super_admin']) }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as any;
    if (!body.phone_number) return reply.code(400).send({ error: '電話番号を入力してください' });
    if (body.action !== 'block' && body.action !== 'greeting') return reply.code(400).send({ error: 'action は block か greeting' });
    return q.createCallerRule(p.tenantId, body);
  });
  app.delete('/api/caller-rules/:id', { preHandler: requireRole(['owner', 'admin', 'super_admin']) }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const ok = await q.deleteCallerRule(p.tenantId, (req.params as any).id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });

  // ---- phone numbers ----
  app.get('/api/phone-numbers', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.listPhoneNumbers(p.tenantId);
  });
  app.patch('/api/phone-numbers/:id', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const row = await q.updatePhoneNumber(p.tenantId, (req.params as any).id, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  // ---- AI応対テスト（テナントの設定/FAQで会話を試す） ----
  app.post('/api/ai-test', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as { message?: string; history?: TestTurn[] };
    const message = (body.message ?? '').toString().slice(0, 1000).trim();
    if (!message) return reply.code(400).send({ error: 'message required' });
    const ctx = await q.getTenantAiContext(p.tenantId);
    const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
    const result = await tenantTestReply(ctx, history, message, p.tenantId);
    return result;
  });

  // ---- 週次サマリーメール（手動送信） ----
  app.post('/api/digest/weekly', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return sendWeeklyDigest(p.tenantId);
  });

  // ---- 請求（Square） ----
  app.get('/api/billing', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return getBillingStatus(p.tenantId);
  });
  app.post('/api/billing/invoice-overage', { preHandler: requireRole(['owner', 'admin', 'super_admin']) }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { month } = (req.body ?? {}) as { month?: string };
    return createOverageInvoice(p.tenantId, month);
  });

  // ---- usage / 原価モニタリング ----
  app.get('/api/usage', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { month } = req.query as Record<string, string>;
    return q.getUsageSummary(p.tenantId, month);
  });

  // 請求書データ（JSON）。フロントで印刷/PDF化する。
  app.get('/api/usage/invoice', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { month } = req.query as Record<string, string>;
    return q.getInvoice(p.tenantId, month);
  });

  // 通話明細CSV（Excel向けにUTF-8 BOM付き）。
  app.get('/api/usage/export', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { month } = req.query as Record<string, string>;
    const items = await q.getCallLineItems(p.tenantId, month);
    const csv = '﻿' + q.lineItemsToCsv(items);
    const fname = `usage_${month ?? 'current'}.csv`;
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${fname}"`);
    return reply.send(csv);
  });

  // ---- ユーザー管理（owner / admin / super_admin のみ） ----
  const manageUsers = requireRole(['owner', 'admin', 'super_admin']);

  app.get('/api/users', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return q.listUsers(p.tenantId);
  });

  app.post('/api/users', { preHandler: manageUsers }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as { name?: string; email?: string; role?: string };
    if (!body.email) return reply.code(400).send({ error: 'email required' });
    const res = await q.createUser(p.tenantId, { name: body.name, email: body.email, role: body.role ?? 'staff' });
    if ('error' in res) return reply.code(409).send({ error: 'このメールアドレスは既に登録されています' });
    return res.user;
  });

  app.patch('/api/users/:id', { preHandler: manageUsers }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const id = (req.params as any).id;
    const body = (req.body ?? {}) as { role?: string; is_active?: boolean; name?: string };
    // 最後のownerを降格/無効化しないよう保護。
    const demotingOwner = (body.role && body.role !== 'owner') || body.is_active === false;
    if (demotingOwner && (await q.countActiveOwners(p.tenantId, id)) === 0) {
      return reply.code(400).send({ error: 'オーナーは最低1人必要です' });
    }
    const row = await q.updateUser(p.tenantId, id, body);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  app.delete('/api/users/:id', { preHandler: manageUsers }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const id = (req.params as any).id;
    if ((await q.countActiveOwners(p.tenantId, id)) === 0) {
      return reply.code(400).send({ error: 'オーナーは最低1人必要です' });
    }
    const ok = await q.deleteUser(p.tenantId, id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });

  // ---- 連絡先リスト（見込み客CRM） ----
  app.get('/api/contacts', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { category, q: qs, status } = req.query as Record<string, string>;
    return contacts.listContacts(p.tenantId, { category, q: qs, status });
  });
  app.get('/api/contacts/:id/activities', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return contacts.listActivities(p.tenantId, (req.params as any).id);
  });
  app.get('/api/contacts/categories', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return contacts.contactCategories(p.tenantId);
  });
  app.post('/api/contacts', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as any;
    const items = Array.isArray(body.contacts) ? body.contacts : [body];
    return contacts.createContacts(p.tenantId, items);
  });
  app.patch('/api/contacts/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const row = await contacts.updateContact(p.tenantId, (req.params as any).id, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });
  app.delete('/api/contacts/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const ok = await contacts.deleteContact(p.tenantId, (req.params as any).id);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
  // 連絡先へ一斉メール送信（カテゴリ絞り込み可。{{name}}/{{company}}差し込み）
  app.post('/api/contacts/bulk-email', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { subject, body: text, category } = (req.body ?? {}) as { subject?: string; body?: string; category?: string };
    if (!subject || !text) return reply.code(400).send({ error: '件名と本文を入力してください' });
    const list = await contacts.listContacts(p.tenantId, { category });
    const targets = list.filter((c: any) => c.email && c.status !== 'do_not_contact');
    let sent = 0, failed = 0;
    for (const c of targets) {
      const personalize = (s: string) => s.replace(/\{\{name\}\}/g, c.name || 'ご担当者').replace(/\{\{company\}\}/g, c.company || '');
      const r = await sendEmail(c.email, personalize(subject), personalize(text));
      if (r.ok) { sent++; await contacts.logActivity(p.tenantId, c.id, 'email_sent', `一斉メール：${subject}`); }
      else failed++;
    }
    return { ok: true, total: targets.length, sent, failed };
  });

  // 連絡先（カテゴリ）から架電キャンペーンを作成
  app.post('/api/contacts/to-campaign', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const body = (req.body ?? {}) as any;
    if (!body.name) return reply.code(400).send({ error: 'キャンペーン名を入力してください' });
    return contacts.campaignFromContacts(p.tenantId, body);
  });
  // 連絡先へメール送信（個別）
  app.post('/api/contacts/:id/email', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { subject, body: text } = (req.body ?? {}) as { subject?: string; body?: string };
    if (!subject || !text) return reply.code(400).send({ error: 'subject and body required' });
    const list = await contacts.listContacts(p.tenantId);
    const c = list.find((x: any) => x.id === (req.params as any).id);
    if (!c?.email) return reply.code(400).send({ error: 'この連絡先にメールアドレスがありません' });
    const r = await sendEmail(c.email, subject, text);
    if (r.ok) await contacts.logActivity(p.tenantId, c.id, 'email_sent', subject);
    return { ok: r.ok, destination: c.email, error: r.error };
  });

  // ---- 予約（査定・来店など）。Googleカレンダーと突合し重複を防ぐ ----
  app.get('/api/calendar/status', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return calendar.calendarStatus(p.tenantId);
  });
  // Googleカレンダー連携の設定（calendar_id / refresh_token / 所要時間）
  app.put('/api/calendar/settings', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const b = (req.body ?? {}) as any;
    const patch: Record<string, unknown> = {};
    if ('google_calendar_id' in b) patch.google_calendar_id = String(b.google_calendar_id ?? '');
    if ('google_refresh_token' in b) patch.google_refresh_token = String(b.google_refresh_token ?? '');
    if ('appointment_duration_min' in b) patch.appointment_duration_min = Number(b.appointment_duration_min) || 45;
    await q.updateSettings(p.tenantId, patch);
    return calendar.calendarStatus(p.tenantId);
  });

  // Googleワンクリック連携①：同意画面URLを発行（管理者のみ）。stateにテナントを署名して載せる。
  app.get('/api/calendar/oauth/start', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    if (!googleOAuthConfigured()) {
      return reply.code(400).send({ error: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET が未設定です。' });
    }
    const state = jwt.sign({ t: p.tenantId, purpose: 'gcal' }, oauthStateSecret(), { expiresIn: '10m' });
    return { url: buildGoogleAuthUrl(state) };
  });

  // Googleワンクリック連携②：Googleからのコールバック。認可コードをトークンに交換して保存し、管理画面へ戻す。
  // ブラウザ経由でGoogleがリダイレクトしてくるため、ここは公開エンドポイント（stateの署名で正当性を担保）。
  app.get('/api/calendar/oauth/callback', async (req, reply) => {
    const { code, state, error } = req.query as Record<string, string>;
    const base = appRedirectBase();
    const back = (status: string) => base
      ? reply.redirect(`${base}/appointments?google=${status}`)
      : reply.type('text/html').send(`<html lang="ja"><body style="font-family:sans-serif;padding:2rem">Googleカレンダー連携：<b>${status === 'connected' ? '成功しました' : '失敗しました（' + status + '）'}</b>。管理画面の「予約管理」に戻ってください。</body></html>`);
    if (error) return back('denied');
    if (!code || !state) return back('invalid');
    let tenantId: string;
    try {
      const claims = jwt.verify(state, oauthStateSecret()) as any;
      if (claims.purpose !== 'gcal' || !claims.t) return back('invalid');
      tenantId = claims.t;
    } catch { return back('expired'); }
    const tokens = await exchangeCodeForTokens(code);
    if (!tokens?.refreshToken) return back('notoken'); // 再同意が必要（prompt=consentで通常は取得できる）
    const calendarId = tokens.accessToken ? await fetchPrimaryCalendarId(tokens.accessToken) : 'primary';
    await q.updateSettings(tenantId, { google_refresh_token: tokens.refreshToken, google_calendar_id: calendarId });
    return back('connected');
  });
  // 指定日の空き枠（内部予約＋Google予定を除外）
  app.get('/api/appointments/slots', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { date, duration } = req.query as Record<string, string>;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply.code(400).send({ error: 'date(YYYY-MM-DD)が必要です' });
    const slots = await calendar.findSlots(p.tenantId, date, duration ? Number(duration) : undefined);
    return { date, slots };
  });
  // 予約一覧（?from=&to= ISO、既定は今日以降30日）
  app.get('/api/appointments', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { from, to } = req.query as Record<string, string>;
    return calendar.listAppointments(p.tenantId, from, to, false);
  });
  // AI自動予約：希望日（または最短）の空き枠に仮予約する
  app.post('/api/appointments/auto-book', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const r = await calendar.autoBook(p.tenantId, (req.body ?? {}) as any);
    if (!r.ok) return reply.code(409).send({ error: r.error, alternatives: r.alternatives });
    return r;
  });
  // 予約を取る（重複時は409）
  app.post('/api/appointments', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const b = (req.body ?? {}) as any;
    if (!b.start_at || !b.end_at) return reply.code(400).send({ error: '開始・終了時刻が必要です' });
    const r = await calendar.book(p.tenantId, b);
    if (!r.ok) return reply.code(r.conflict ? 409 : 400).send({ error: r.error, conflict: r.conflict });
    return r;
  });
  // 予約のステータス変更（confirmed/cancelled/done）
  app.patch('/api/appointments/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { status } = (req.body ?? {}) as { status?: string };
    if (!status) return reply.code(400).send({ error: 'status required' });
    const row = await calendar.changeStatus(p.tenantId, (req.params as any).id, status);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });

  // AIで営業メール/トーク文面を作成（会社データは作らない。文面作成のみ）
  app.post('/api/ai/draft', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { kind, product, target, tone } = (req.body ?? {}) as { kind?: string; product?: string; target?: string; tone?: string };
    if (!product) return reply.code(400).send({ error: '商品・サービスの説明を入力してください' });
    const isEmail = kind !== 'call';
    const sys = `あなたは日本のBtoB営業アシスタントです。${isEmail ? '丁寧な営業メールの件名と本文' : '電話の営業トークスクリプト'}を作成します。誇大表現や虚偽は書かない。簡潔に。`;
    const usr = `商品/サービス: ${product}\n想定の相手: ${target || '中小企業のご担当者'}\nトーン: ${tone || '丁寧'}\n${isEmail ? '件名と本文を作って。' : '最初の挨拶〜用件〜打診の短いトークを作って。'}`;
    const text = await chatText([{ role: 'system', content: sys }, { role: 'user', content: usr }]);
    if (text) return { ok: true, text };
    // フォールバック（LLM未接続）
    const fb = isEmail
      ? `件名：【ご案内】${product}のご提案\n\nお世話になっております。〇〇です。\n${product}についてご案内したくご連絡しました。貴社の業務効率化にお役立ていただける内容です。\nもしご関心がございましたら、5分ほどお打合せのお時間をいただけますでしょうか。\nどうぞよろしくお願いいたします。`
      : `お世話になっております、〇〇です。${product}のご案内でお電話しました。少しだけお時間よろしいでしょうか。実は〜という課題を解決できるサービスでして、もしご関心あれば担当より詳しくご説明します。`;
    return { ok: true, text: fb, fallback: true };
  });

  // ---- アウトバウンド架電（AI営業/催促 等） ----
  app.get('/api/campaigns', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return outbound.listCampaigns(p.tenantId);
  });
  app.get('/api/campaigns/:id', { preHandler: authenticate }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const c = await outbound.getCampaign(p.tenantId, (req.params as any).id);
    if (!c) return reply.code(404).send({ error: 'not found' });
    return c;
  });
  app.post('/api/campaigns', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    return outbound.createCampaign(p.tenantId, (req.body ?? {}) as any);
  });
  app.patch('/api/campaigns/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const row = await outbound.updateCampaign(p.tenantId, (req.params as any).id, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });
  app.post('/api/campaigns/:id/targets', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const { targets } = (req.body ?? {}) as { targets?: any[] };
    if (!Array.isArray(targets) || targets.length === 0) return reply.code(400).send({ error: 'targets required' });
    return outbound.addTargets(p.tenantId, (req.params as any).id, targets);
  });
  app.patch('/api/targets/:id', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const row = await outbound.updateTarget(p.tenantId, (req.params as any).id, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });
  app.post('/api/campaigns/:id/run', { preHandler: manageOutbound }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    await outbound.updateCampaign(p.tenantId, (req.params as any).id, { status: 'running' });
    return runCampaign(p.tenantId, (req.params as any).id);
  });

  // ---- 業種テンプレート ----
  app.get('/api/industry-templates', { preHandler: authenticate }, async () =>
    INDUSTRY_TEMPLATES.map((t) => ({ key: t.key, label: t.label, summary: t.summary, faq_count: t.faqs.length, campaign_count: t.campaigns.length })));

  app.post('/api/industry-templates/:key/apply', { preHandler: requireRole(['owner', 'admin', 'super_admin']) }, async (req, reply) => {
    const p = req.principal!;
    if (!needTenant(p.tenantId)) return reply.code(400).send({ error: 'tenant required' });
    const tpl = getTemplate((req.params as any).key);
    if (!tpl) return reply.code(404).send({ error: 'template not found' });
    const opts = (req.body ?? {}) as { faqs?: boolean; campaigns?: boolean; settings?: boolean; replace?: boolean };

    if (opts.settings !== false) {
      // 業種別の初期設定（挨拶・トーンに加え、営業時間・受付タイプ・方針・所要時間）を反映。
      // テンプレートに値があるものだけ patch に含める（既存値を空で上書きしない）。
      const patch: Record<string, unknown> = { greeting_message: tpl.greeting, ai_tone: tpl.ai_tone };
      if (tpl.business_hours) patch.business_hours = tpl.business_hours;
      if (tpl.holiday_settings) patch.holiday_settings = tpl.holiday_settings;
      if (tpl.reception_types) patch.reception_types = tpl.reception_types;
      if (tpl.ai_instructions) patch.ai_instructions = tpl.ai_instructions;
      if (typeof tpl.appointment_duration_min === 'number') patch.appointment_duration_min = tpl.appointment_duration_min;
      await q.updateSettings(p.tenantId, patch);
      await q.updateTenant(p.tenantId, { industry: tpl.industry });
    }
    // replace=true なら業種を「切り替える」＝既存のFAQ・下書きシナリオを消してから入れる
    let cleared_faqs = 0, cleared_campaigns = 0;
    if (opts.replace) {
      if (opts.faqs !== false) cleared_faqs = await q.clearFaqs(p.tenantId);
      if (opts.campaigns !== false) cleared_campaigns = await outbound.clearDraftCampaigns(p.tenantId);
    }
    let faqs = 0, campaigns = 0;
    if (opts.faqs !== false) {
      for (const f of tpl.faqs) { await q.createFaq(p.tenantId, f); faqs++; }
    }
    if (opts.campaigns !== false) {
      for (const c of tpl.campaigns) { await outbound.createCampaign(p.tenantId, c); campaigns++; }
    }
    return { ok: true, replaced: opts.replace === true, applied: { settings: opts.settings !== false, faqs, campaigns, cleared_faqs, cleared_campaigns } };
  });

  // ---- super admin ----
  app.get('/api/admin/tenants', { preHandler: requireSuperAdmin }, async () => q.listTenants());
  app.post('/api/admin/tenants', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const body = (req.body ?? {}) as any;
    if (!body.company_name) return reply.code(400).send({ error: 'company_name required' });
    const tenant = await q.createTenant(body);
    let owner: any = null;
    let invite: { sent: boolean; error?: string; link: string } | null = null;
    // オーナーのメールが指定されたら、オーナーアカウント作成＋招待メール送信まで一気に行う。
    if (body.owner_email && EMAIL_RE.test(String(body.owner_email).trim())) {
      const email = String(body.owner_email).trim();
      const r = await q.createUser(tenant.id, { name: body.owner_name, email, role: 'owner' });
      owner = 'error' in r ? null : r.user;
      invite = await sendTenantInvite(email, tenant.id, body.company_name);
    }
    return { tenant, owner, invite };
  });

  // 既存店舗のオーナーへ招待（パスワード設定リンク）を送る/再送する。
  app.post('/api/admin/tenants/:id/invite', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = (req.params as any).id as string;
    const { email, name } = (req.body ?? {}) as { email?: string; name?: string };
    if (!email || !EMAIL_RE.test(email.trim())) return reply.code(400).send({ error: '有効なメールアドレスを指定してください。' });
    const detail = await q.getTenantDetail(id);
    if (!detail) return reply.code(404).send({ error: 'not found' });
    const companyName = (detail as any)?.tenant?.company_name ?? (detail as any)?.company_name ?? 'ご担当者';
    // オーナーが未登録なら作る（重複は無視）。
    await q.createUser(id, { name, email: email.trim(), role: 'owner' });
    const invite = await sendTenantInvite(email.trim(), id, companyName);
    return { ok: invite.sent, invite };
  });

  // 指定店舗の当月フル請求書（基本料＋従量＋税）をSquareで発行し、お客様へ決済リンクを送る。
  app.post('/api/admin/tenants/:id/invoice', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = (req.params as any).id as string;
    const { month } = (req.body ?? {}) as { month?: string };
    const detail = await q.getTenantDetail(id);
    if (!detail) return reply.code(404).send({ error: 'not found' });
    return createMonthlyInvoice(id, month);
  });
  app.get('/api/admin/tenants/:id', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const detail = await q.getTenantDetail((req.params as any).id);
    if (!detail) return reply.code(404).send({ error: 'not found' });
    return detail;
  });
  app.patch('/api/admin/tenants/:id', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const res = await q.updateTenant((req.params as any).id, (req.body ?? {}) as Record<string, unknown>);
    if (!res) return reply.code(404).send({ error: 'not found' });
    if ('error' in res) return reply.code(400).send({ error: res.error });
    return res.tenant;
  });
  // ---- 運営（super_admin）が特定テナントを代行操作する ----
  // 店舗側にログインアカウントを発行せず、運営だけで設定・FAQ・応対テストを行うための入口。
  // どれも :id のテナントにだけ作用する（他テナントのデータには触れない）。
  const adminTenant = async (req: any, reply: any): Promise<string | null> => {
    const id = String(req.params?.id ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(id)) { reply.code(400).send({ error: 'invalid tenant id' }); return null; }
    if (!(await q.tenantExists(id))) { reply.code(404).send({ error: 'not found' }); return null; }
    return id;
  };
  app.get('/api/admin/tenants/:id/settings', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    return q.getSettings(id);
  });
  app.put('/api/admin/tenants/:id/settings', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateSettingsPatch(body);
    if (err) return reply.code(400).send({ error: err });
    return q.updateSettings(id, body);
  });
  app.get('/api/admin/tenants/:id/faqs', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    return q.listFaqs(id);
  });
  app.post('/api/admin/tenants/:id/faqs', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    const body = (req.body ?? {}) as any;
    if (!body.question || !body.answer) return reply.code(400).send({ error: 'question and answer required' });
    return q.createFaq(id, body);
  });
  app.put('/api/admin/tenants/:id/faqs/:faqId', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    const row = await q.updateFaq(id, (req.params as any).faqId, (req.body ?? {}) as any);
    if (!row) return reply.code(404).send({ error: 'not found' });
    return row;
  });
  app.delete('/api/admin/tenants/:id/faqs/:faqId', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    const ok = await q.deleteFaq(id, (req.params as any).faqId);
    if (!ok) return reply.code(404).send({ error: 'not found' });
    return { ok: true };
  });
  // 応対テスト（そのテナントの設定・FAQで1ターン応答を生成。通話・記録・通知はしない）。
  app.post('/api/admin/tenants/:id/ai-test', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    const body = (req.body ?? {}) as { message?: string; history?: TestTurn[] };
    const message = (body.message ?? '').toString().slice(0, 1000).trim();
    if (!message) return reply.code(400).send({ error: 'message required' });
    const ctx = await q.getTenantAiContext(id);
    const history = Array.isArray(body.history) ? body.history.slice(-12) : [];
    return tenantTestReply(ctx, history, message, id);
  });
  // 分離確認用：そのテナントの件数だけ返す（中身・個人情報は返さない）。
  app.get('/api/admin/tenants/:id/isolation', { preHandler: requireSuperAdmin }, async (req, reply) => {
    const id = await adminTenant(req, reply); if (!id) return;
    return q.tenantIsolationCounts(id);
  });

  app.get('/api/admin/calls', { preHandler: requireSuperAdmin }, async (req) => {
    const { limit } = req.query as Record<string, string>;
    return q.listAllCalls({ limit: limit ? Number(limit) : undefined });
  });
  app.get('/api/admin/usage', { preHandler: requireSuperAdmin }, async (req) => {
    const { month } = req.query as Record<string, string>;
    return q.getAdminUsageSummary(month);
  });
}
