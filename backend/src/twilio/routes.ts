import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { verifyTwilioSignature } from './signature.js';
import { getSession, deleteSession } from './sessionStore.js';
import { resolveTenantByPhoneSafe, lookupInboundNumberSafe, finalizeCall, recordNotification, recordUsage } from '../db/index.js';
import { notificationsOff, sttHintsFor } from '../ai/policy.js';
import { summarizeCallDetailed, fallbackSummary } from '../ai/summarize.js';
import { sendCallNotification } from '../notify/email.js';
import {
  sendSlackNotification, sendIncomingCallSlackNotification, resolveSlackWebhookUrl, claimIncomingNotification,
  claimNotificationOnce,
} from '../notify/slack.js';
import type { CallSummary, TenantContext } from '../types.js';
import { billableMinutes, aiCostJpy, transferAddCostJpy } from '../billing/rates.js';
import { getCallerRule } from '../db/queries.js';
import { getCampaignById } from '../outbound/repo.js';
import { logEvent } from '../diag.js';

// 届いたリクエストから「自分の公開URL」を判定する。
// Render等では PUBLIC_API_BASE_URL 未設定でも、Twilioがアクセスしてきた
// ホスト名(x-forwarded-host/host)から正しい https/wss のURLを組み立てる。
// これにより環境変数の設定漏れでも ConversationRelay が localhost を指さない。
function publicBaseFromReq(req: FastifyRequest): { api: string; ws: string } {
  const xfHost = req.headers['x-forwarded-host'];
  const host = (Array.isArray(xfHost) ? xfHost[0] : xfHost) || req.headers.host || '';
  const h = String(host).trim();
  if (h && !/^(localhost|127\.0\.0\.1)/.test(h)) {
    const xfProto = req.headers['x-forwarded-proto'];
    const proto = (Array.isArray(xfProto) ? xfProto[0] : xfProto) || 'https';
    const secure = String(proto).split(',')[0].trim() !== 'http';
    return {
      api: `${secure ? 'https' : 'http'}://${h}`,
      ws: `${secure ? 'wss' : 'ws'}://${h}`,
    };
  }
  // ホストが取れない場合のみ設定値にフォールバック。
  return { api: config.publicApiBaseUrl, ws: config.publicWsBaseUrl };
}

// TwiML 生成（ConversationRelay へ接続）。base は publicBaseFromReq() で得た公開URL。
// 冒頭あいさつは welcomeGreeting 属性では喋らせない（別音声・頭切れ・キャッシュの原因）。
// 代わりに greeting を Parameter で渡し、接続確立後に会話サーバー(WS)が
// 同じ音声・同じ経路で発話する（声の統一＆頭切れ防止）。
function buildConnectTwiml(greeting: string, base: { api: string; ws: string }, hints?: string): string {
  const wsUrl = `${base.ws}/ws/conversation`;
  const action = `${base.api}/api/twilio/connect-ended`;
  const greet = escapeXml(greeting);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${action}">
    <ConversationRelay url="${wsUrl}" language="ja-JP" ${relayMediaAttrs(hints)} interruptible="any">
      <Parameter name="greeting" value="${greet}" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

// 未登録の番号への着信の扱い（INBOUND_UNKNOWN_NUMBER）。
//  demo（既定・従来どおり）: デモ用テナント（DEMO_TENANT_ID）として応対する。
//  reject: 案内して切る（どのテナントにも記録しない）。全番号の登録を確認してから切り替える。
export function unknownNumberMode(): 'demo' | 'reject' {
  return (process.env.INBOUND_UNKNOWN_NUMBER ?? 'demo').trim() === 'reject' ? 'reject' : 'demo';
}

// 停止中・未登録の番号への応答。録音・会話・通知はしない。
export function closedTwiml(): string {
  const msg = 'お電話ありがとうございます。ただいまこの番号ではお電話をお受けしておりません。恐れ入りますが、時間をおいておかけ直しください。';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response><Say language="ja-JP">${escapeXml(msg)}</Say><Hangup/></Response>`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c] as string));
}

// ConversationRelay の音声(TTS)・認識(STT)属性をまとめて生成。
// STTは設定があるときだけ付与（未設定なら ConversationRelay 既定を使う＝安全）。
function relayMediaAttrs(hints: string = config.twilio.sttHints): string {
  const provider = config.twilio.ttsProvider;
  // 音声モデルはコード側で一切変更しない。TWILIO_TTS_VOICE(環境変数)の値をそのまま使う。
  const voice = config.twilio.ttsVoice;
  const parts = [`ttsProvider="${escapeXml(provider)}"`];

  // 安全ガード：プロバイダと voice の不一致は通話を即切断させる。
  // Google系の声名（例 ja-JP-Chirp3-HD-Kore）は Google のときだけ付与。
  // 例えば provider=ElevenLabs のまま voice を変え忘れても、不一致の voice は
  // 付けずに ElevenLabs 既定声で繋ぐ（切断を防ぐ）。
  const googleStyleVoice = /^[a-z]{2}-[A-Z]{2}-/.test(voice);
  const voiceOk = Boolean(voice) && (provider === 'Google' ? googleStyleVoice : !googleStyleVoice);
  if (voiceOk) parts.push(`voice="${escapeXml(voice)}"`);

  if (config.twilio.sttProvider) parts.push(`transcriptionProvider="${escapeXml(config.twilio.sttProvider)}"`);
  if (config.twilio.sttModel) parts.push(`speechModel="${escapeXml(config.twilio.sttModel)}"`);
  // 認識ヒント（hints）：ConversationRelayの接続失敗（通話が応答しない）事象の切り分けのため
  // 既定で無効化。TWILIO_ENABLE_HINTS=true のときだけ付与する（有効化時は実電話で要確認）。
  // 修正C：テナントに ai_policy.stt_hints があればそれを使う（無ければ全体設定＝従来どおり）。
  if (hints && process.env.TWILIO_ENABLE_HINTS === 'true') {
    parts.push(`hints="${escapeXml(hints)}"`);
  }
  // elevenlabsTextNormalization は未確認属性のため無効化（接続失敗の原因の可能性）。
  // 必要時は TWILIO_ENABLE_TTS_NORMALIZATION=true で付与（要実電話確認）。
  if (provider === 'ElevenLabs' && process.env.TWILIO_ENABLE_TTS_NORMALIZATION === 'true') {
    parts.push(`elevenlabsTextNormalization="auto"`);
  }
  return parts.join(' ');
}

export async function registerTwilioRoutes(app: FastifyInstance): Promise<void> {
  // 着信。テナント別の挨拶文で ConversationRelay を開始する。
  app.post('/api/twilio/incoming-call', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    logEvent(`incoming-call HIT to=${body.To ?? ''} from=${body.From ?? ''} sid=${(body.CallSid ?? '').slice(0, 12)}`);
    if (!verifyTwilioSignature(req, body)) {
      logEvent('incoming-call REJECTED (signature)');
      return reply.code(403).send('invalid signature');
    }

    const base = publicBaseFromReq(req);
    logEvent(`incoming-call TwiML ws=${base.ws}/ws/conversation`);
    const to = body.To ?? '';
    const from = body.From ?? '';
    // 修正A：番号の状態を先に判定する。停止中の番号は他テナント（デモ＝BUYMO）として処理しない。
    // DB照会の失敗は「未登録」と区別し、直近に確認できたテナントで応対を続ける。
    const { lookup, failed } = await lookupInboundNumberSafe(to);
    if (failed) logEvent(`incoming-call LOOKUP FAILED to=${to} -> ${lookup.kind === 'unknown' ? '直近の結果なし' : '直近の結果を使用'}`);
    if (lookup.kind === 'paused' || (lookup.kind === 'unknown' && unknownNumberMode() === 'reject')) {
      logEvent(`incoming-call ${lookup.kind === 'paused' ? 'PAUSED(' + lookup.reason + ')' : 'UNKNOWN(reject)'} to=${to}`);
      reply.header('Content-Type', 'text/xml');
      return reply.send(closedTwiml());
    }
    const tenant = lookup.kind === 'active' ? lookup.ctx : null;
    if (!tenant) logEvent(`incoming-call UNKNOWN number to=${to} -> demo tenant (INBOUND_UNKNOWN_NUMBER=demo)`);
    const tenantId = tenant?.tenantId ?? config.demoTenantId;

    // 発信者ルール（ブロック/専用アナウンス）を適用。
    const rule = await getCallerRule(tenantId, from).catch(() => null);

    // 着信の瞬間にSlackへ通知（fire-and-forget：TwiML応答を待たせない／失敗はログのみ）。
    if (!notificationsOff(tenant?.aiPolicy)) notifyIncomingCall(app, {
      callSid: body.CallSid ?? '', from, to, receivedAt: new Date(),
      tenantId: tenant?.tenantId ?? null,
      companyName: tenant?.companyName ?? null,
      tenantWebhookUrl: tenant?.slackWebhookUrl ?? null,
      blocked: rule?.action === 'block',
    }).catch((err) => app.log.error({ err: String(err) }, 'notifyIncomingCall failed'));

    reply.header('Content-Type', 'text/xml');
    if (rule?.action === 'block') {
      const msg = escapeXml(rule.message || '申し訳ありませんが、このお電話はお受けできません。');
      return reply.send(`<?xml version="1.0" encoding="UTF-8"?>\n<Response><Say language="ja-JP">${msg}</Say><Hangup/></Response>`);
    }
    const greeting = rule?.action === 'greeting' && rule.message
      ? rule.message
      : (tenant?.greetingMessage ?? config.defaultGreeting);
    return reply.send(buildConnectTwiml(greeting, publicBaseFromReq(req), sttHintsFor(tenant?.aiPolicy, config.twilio.sttHints)));
  });

  // アウトバウンド架電の TwiML。発信時にTwilioが取得する。campaign の opening で会話開始。
  app.post('/api/twilio/outbound-twiml', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    if (!verifyTwilioSignature(req, body)) return reply.code(403).send('invalid signature');
    const campaignId = (req.query as any)?.campaign ?? '';
    const campaign = await getCampaignById(campaignId).catch(() => null);
    const opening = campaign?.opening || 'お世話になっております。AIオペレーター24です。ご連絡のお電話です。';
    const base = publicBaseFromReq(req);
    const wsUrl = `${base.ws}/ws/conversation`;
    const action = `${base.api}/api/twilio/connect-ended`;
    reply.header('Content-Type', 'text/xml');
    // 冒頭の opening も welcomeGreeting ではなく Parameter 経由でWSから発話（声の統一）。
    return reply.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${action}">
    <ConversationRelay url="${wsUrl}" language="ja-JP" ${relayMediaAttrs()} interruptible="any">
      <Parameter name="campaignId" value="${escapeXml(campaignId)}" />
      <Parameter name="greeting" value="${escapeXml(opening)}" />
    </ConversationRelay>
  </Connect>
</Response>`);
  });

  // 通話ステータスコールバック（記録用。MVPはログのみ）。
  app.post('/api/twilio/call-status', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    if (!verifyTwilioSignature(req, body)) return reply.code(403).send('invalid signature');
    app.log.info({ callSid: body.CallSid, status: body.CallStatus }, 'call-status');
    return reply.send('ok');
  });

  // <Connect> 終了後。要約生成→DB保存→通知 をここでキックする。
  app.post('/api/twilio/connect-ended', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    if (!verifyTwilioSignature(req, body)) return reply.code(403).send('invalid signature');

    const callSid = body.CallSid ?? '';
    // 非同期で後処理（応答はすぐ返して Twilio をブロックしない）。
    // Twilio の再送で同じ CallSid が来ても、通話後処理・通知は1回だけ。
    if (claimNotificationOnce('call-ended', callSid)) {
      finalizeAndNotify(app, callSid, { from: body.From ?? '', to: body.To ?? '' }).catch((err) =>
        app.log.error({ err: String(err), callSid }, 'finalizeAndNotify failed'));
    } else {
      logEvent(`connect-ended duplicate ignored sid=${callSid.slice(0, 12)}`);
    }

    reply.header('Content-Type', 'text/xml');
    return reply.send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });
}

// 通話後処理: 要約→calls更新→通知(Slack/メール)→通知ログ。
// 方針：各ステップを個別に try/catch し、どこが失敗しても通知まで必ず到達させる。
//   - 要約(LLM)が失敗 → 文字起こしからの簡易要約で通知（「AI要約なし」と明記）
//   - セッションが無い（会話サーバー未接続・再起動）→ Twilio から届いた番号だけで最低限の通知
async function finalizeAndNotify(
  app: FastifyInstance, callSid: string, fromTwilio: { from: string; to: string },
): Promise<void> {
  const session = getSession(callSid);
  if (!session) {
    app.log.warn({ callSid }, 'no session for connect-ended');
    await notifyWithoutSession(app, callSid, fromTwilio).catch((err) =>
      app.log.error({ err: String(err), callSid }, 'notifyWithoutSession failed'));
    return;
  }

  try {
    const lines = session.orchestrator.transcript;
    const durationSec = Math.round((Date.now() - session.startedAt) / 1000);
    const degraded = session.orchestrator.degraded;

    // --- 要約（失敗しても例外にせず簡易要約へ） ---
    let summary: CallSummary;
    let aiSummary = false;
    try {
      const r = await summarizeCallDetailed(lines, { degraded });
      summary = r.summary; aiSummary = r.aiGenerated;
    } catch (err) {
      app.log.error({ err: String(err), callSid }, 'summarizeCall failed -> fallback summary');
      summary = fallbackSummary(lines, degraded);
    }
    if (!aiSummary) logEvent(`call-ended summary FALLBACK (AI要約なし) sid=${callSid.slice(0, 12)}`);

    const last = session.orchestrator.latest;
    const statusLabel = degraded
      ? '折り返し希望（AI応答不可）'
      : last?.should_transfer
        ? '担当者転送'
        : summary.callback_requested
          ? '折り返し希望'
          : 'AI対応完了';

    // --- DB更新・利用量記録（失敗しても通知は続行） ---
    if (session.callId) {
      await finalizeCall(session.callId, session.tenantId, summary, durationSec).catch((err) =>
        app.log.error({ err: String(err) }, 'finalizeCall failed'));

      // 利用量・原価を台帳(usage_records)に記録。
      const minutes = billableMinutes(durationSec);
      if (minutes > 0) {
        await recordUsage({
          tenantId: session.tenantId, callId: session.callId, usageType: 'ai_minutes',
          quantity: minutes, unit: 'minute', costAmount: aiCostJpy(minutes),
          metadata: { duration_sec: durationSec },
        }).catch((err) => app.log.error({ err: String(err) }, 'recordUsage(ai) failed'));

        if (last?.should_transfer) {
          await recordUsage({
            tenantId: session.tenantId, callId: session.callId, usageType: 'transfer_minutes',
            quantity: minutes, unit: 'minute', costAmount: transferAddCostJpy(minutes),
            metadata: { note: 'transfer outbound leg (estimated, mobile)' },
          }).catch((err) => app.log.error({ err: String(err) }, 'recordUsage(transfer) failed'));
        }
      }
    }

    // テナント設定（着信先番号から解決）。通知の宛先・ON/OFFフラグを参照。
    // 照会できない・通話中に番号が停止された場合は、通話開始時の設定を使う（通知停止を守るため）。
    const tenant = (await resolveTenantByPhoneSafe(session.to)) ?? session.tenant;

    // 通知すべきイベントか判定（通話終了 / 折り返し / 転送）。
    // AI要約の失敗・通話中のAI応答不可は異常なので、ON/OFF設定にかかわらず必ず通知する（握り潰さない）。
    const shouldNotify = !tenant
      || !aiSummary || degraded
      || (tenant.notifyOnCallEnd)
      || (tenant.notifyOnCallback && summary.callback_requested)
      || (tenant.notifyOnTransfer && Boolean(last?.should_transfer));

    if (shouldNotify) {
      const callInfo = {
        toNumber: session.to, startedAt: new Date(session.startedAt), durationSec, callSid,
        aiSummary, aiDegraded: degraded,
      };
      await notifySlackCallEnded(app, tenant, session.tenantId, session.callId,
        { fromNumber: session.from, summary, statusLabel, call: callInfo });
      await notifyEmailCallEnded(app, tenant, session.tenantId, session.callId,
        { fromNumber: session.from, summary, statusLabel });
    }
  } finally {
    deleteSession(callSid);
  }
}

// --- Slack通知（テナント設定 → 環境変数 SLACK_WEBHOOK_URL の順で宛先解決。どちらも無ければ送らない） ---
async function notifySlackCallEnded(
  app: FastifyInstance, tenant: TenantContext | null, tenantId: string, callId: string | null,
  input: Parameters<typeof sendSlackNotification>[1],
): Promise<void> {
  if (notificationsOff(tenant?.aiPolicy)) return; // デモ等：全体共通の宛先にも送らない
  const slackUrl = resolveSlackWebhookUrl(tenant?.slackWebhookUrl);
  if (!slackUrl) return;
  try {
    const slack = await sendSlackNotification(slackUrl, input);
    logEvent(`call-ended slack ${slack.ok ? 'SENT' : 'FAILED'} sid=${(input.call?.callSid ?? '').slice(0, 12)}`);
    if (!slack.ok) app.log.warn({ error: slack.error }, 'call-ended slack notify failed');
    await recordNotification({
      tenantId, callId, type: 'slack', destination: 'slack',
      status: slack.ok ? 'sent' : 'failed', subject: null, payload: input.summary, error: slack.error ?? null,
    }).catch((err) => app.log.error({ err: String(err) }, 'recordNotification(slack) failed'));
  } catch (err) {
    app.log.error({ err: String(err) }, 'call-ended slack notify threw');
  }
}

// --- メール通知 ---
async function notifyEmailCallEnded(
  app: FastifyInstance, tenant: TenantContext | null, tenantId: string, callId: string | null,
  input: Parameters<typeof sendCallNotification>[1],
): Promise<void> {
  if (notificationsOff(tenant?.aiPolicy)) return; // デモ等：メールも送らない
  const dest = tenant?.notificationEmail ?? 'owner@example.com';
  try {
    const mail = await sendCallNotification(dest, input, tenant?.mailFrom ?? undefined);
    await recordNotification({
      tenantId, callId, type: 'email', destination: dest,
      status: mail.ok ? 'sent' : 'failed',
      subject: '【AIオペレーター24】新しい電話受付がありました',
      payload: input.summary, error: mail.error ?? null,
    }).catch((err) => app.log.error({ err: String(err) }, 'recordNotification(email) failed'));
  } catch (err) {
    app.log.error({ err: String(err) }, 'call-ended email notify threw');
  }
}

// 会話セッションが無い通話の終了（会話サーバーに接続されなかった・途中で再起動した等）。
// 文字起こしは無いが、着信があった事実だけは Slack に残す。
async function notifyWithoutSession(
  app: FastifyInstance, callSid: string, fromTwilio: { from: string; to: string },
): Promise<void> {
  const tenant = fromTwilio.to ? await resolveTenantByPhoneSafe(fromTwilio.to) : null;
  const summary = fallbackSummary([], false);
  await notifySlackCallEnded(app, tenant, tenant?.tenantId ?? config.demoTenantId, null, {
    fromNumber: fromTwilio.from, summary, statusLabel: '記録なし',
    call: {
      toNumber: fromTwilio.to, callSid, aiSummary: false,
      note: '会話の記録がありません（AI会話サーバーに接続できなかった、または通話中にサーバーが再起動した可能性）。',
    },
  });
}

// 着信の瞬間通知。incoming-call から await せずに呼ぶ。
// 宛先はテナント設定 slack_webhook_url を優先し、未設定なら環境変数 SLACK_WEBHOOK_URL。
// Twilio の webhook 再送で同じ CallSid が来ても通知は1回だけ（インメモリで重複排除）。
async function notifyIncomingCall(app: FastifyInstance, input: {
  callSid: string; from: string; to: string; receivedAt: Date;
  tenantId: string | null; companyName: string | null; tenantWebhookUrl: string | null; blocked: boolean;
}): Promise<void> {
  const url = resolveSlackWebhookUrl(input.tenantWebhookUrl);
  if (!url) return;
  if (!claimIncomingNotification(input.callSid)) {
    logEvent(`incoming-call slack SKIP (duplicate) sid=${input.callSid.slice(0, 12)}`);
    return;
  }
  const res = await sendIncomingCallSlackNotification(url, {
    callSid: input.callSid, fromNumber: input.from, toNumber: input.to, receivedAt: input.receivedAt,
    companyName: input.companyName,
    note: input.blocked ? '発信者ルールによりブロック対象の番号です（自動で切断しました）' : null,
  });
  if (!res.ok) app.log.warn({ callSid: input.callSid, error: res.error }, 'incoming-call slack notify failed');
  logEvent(`incoming-call slack ${res.ok ? 'SENT' : 'FAILED'} sid=${input.callSid.slice(0, 12)}`);

  // 通知ログ（テナントが解決できた場合のみ。call レコードはWS接続後に作られるため call_id は null）。
  if (input.tenantId) {
    await recordNotification({
      tenantId: input.tenantId, callId: null, type: 'slack', destination: 'slack',
      status: res.ok ? 'sent' : 'failed', subject: '着信通知',
      payload: { event: 'incoming_call', call_sid: input.callSid, from: input.from, to: input.to },
      error: res.error ?? null,
    }).catch((err) => app.log.error({ err: String(err) }, 'recordNotification(slack incoming) failed'));
  }
}
