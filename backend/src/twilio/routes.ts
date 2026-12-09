import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { verifyTwilioSignature } from './signature.js';
import { getSession, deleteSession } from './sessionStore.js';
import { resolveTenantByPhone, finalizeCall, recordNotification, recordUsage } from '../db/index.js';
import { summarizeCall } from '../ai/summarize.js';
import { sendCallNotification } from '../notify/email.js';
import { sendSlackNotification } from '../notify/slack.js';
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
function buildConnectTwiml(greeting: string, base: { api: string; ws: string }): string {
  const wsUrl = `${base.ws}/ws/conversation`;
  const action = `${base.api}/api/twilio/connect-ended`;
  const greet = escapeXml(greeting);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${action}">
    <ConversationRelay url="${wsUrl}" language="ja-JP" ${relayMediaAttrs()} interruptible="any">
      <Parameter name="greeting" value="${greet}" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c] as string));
}

// ConversationRelay の音声(TTS)・認識(STT)属性をまとめて生成。
// STTは設定があるときだけ付与（未設定なら ConversationRelay 既定を使う＝安全）。
function relayMediaAttrs(): string {
  const provider = config.twilio.ttsProvider;
  let voice = config.twilio.ttsVoice;
  const parts = [`ttsProvider="${escapeXml(provider)}"`];

  // ElevenLabs のときは、コード側でモデルを強制する（声IDはそのまま、末尾モデルだけ差し替え）。
  // 例: GxhGYQesaQaYKePCZDEC-flash_v2_5 → GxhGYQesaQaYKePCZDEC-multilingual_v2
  // 環境変数(TWILIO_TTS_VOICE)の値に関わらず、ここで指定モデルに揃える。
  if (provider === 'ElevenLabs' && config.twilio.elevenlabsModel && voice) {
    const baseId = voice.split('-')[0]; // 声ID（ElevenLabsのIDはハイフンを含まない）
    if (baseId) voice = `${baseId}-${config.twilio.elevenlabsModel}`;
  }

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
  if (config.twilio.sttHints && process.env.TWILIO_ENABLE_HINTS === 'true') {
    parts.push(`hints="${escapeXml(config.twilio.sttHints)}"`);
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
    const tenant = await resolveTenantByPhone(to).catch(() => null);
    const tenantId = tenant?.tenantId ?? config.demoTenantId;

    // 発信者ルール（ブロック/専用アナウンス）を適用。
    const rule = await getCallerRule(tenantId, from).catch(() => null);
    reply.header('Content-Type', 'text/xml');
    if (rule?.action === 'block') {
      const msg = escapeXml(rule.message || '申し訳ありませんが、このお電話はお受けできません。');
      return reply.send(`<?xml version="1.0" encoding="UTF-8"?>\n<Response><Say language="ja-JP">${msg}</Say><Hangup/></Response>`);
    }
    const greeting = rule?.action === 'greeting' && rule.message
      ? rule.message
      : (tenant?.greetingMessage ?? config.defaultGreeting);
    return reply.send(buildConnectTwiml(greeting, publicBaseFromReq(req)));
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
    finalizeAndNotify(app, callSid).catch((err) =>
      app.log.error({ err, callSid }, 'finalizeAndNotify failed'));

    reply.header('Content-Type', 'text/xml');
    return reply.send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });
}

// 通話後処理: 要約→calls更新→メール通知→通知ログ。
async function finalizeAndNotify(app: FastifyInstance, callSid: string): Promise<void> {
  const session = getSession(callSid);
  if (!session) {
    app.log.warn({ callSid }, 'no session for connect-ended');
    return;
  }

  const lines = session.orchestrator.transcript;
  const durationSec = Math.round((Date.now() - session.startedAt) / 1000);
  const summary = await summarizeCall(lines);

  const last = session.orchestrator.latest;
  const statusLabel = last?.should_transfer
    ? '担当者転送'
    : summary.callback_requested
      ? '折り返し希望'
      : 'AI対応完了';

  if (session.callId) {
    await finalizeCall(session.callId, session.tenantId, summary, durationSec).catch((err) =>
      app.log.error({ err }, 'finalizeCall failed'));

    // 利用量・原価を台帳(usage_records)に記録。
    const minutes = billableMinutes(durationSec);
    if (minutes > 0) {
      await recordUsage({
        tenantId: session.tenantId, callId: session.callId, usageType: 'ai_minutes',
        quantity: minutes, unit: 'minute', costAmount: aiCostJpy(minutes),
        metadata: { duration_sec: durationSec },
      }).catch((err) => app.log.error({ err }, 'recordUsage(ai) failed'));

      if (last?.should_transfer) {
        await recordUsage({
          tenantId: session.tenantId, callId: session.callId, usageType: 'transfer_minutes',
          quantity: minutes, unit: 'minute', costAmount: transferAddCostJpy(minutes),
          metadata: { note: 'transfer outbound leg (estimated, mobile)' },
        }).catch((err) => app.log.error({ err }, 'recordUsage(transfer) failed'));
      }
    }
  }

  // テナント設定（着信先番号から解決）。通知の宛先・ON/OFFフラグを参照。
  const tenant = await resolveTenantByPhone(session.to).catch(() => null);

  // 通知すべきイベントか判定（通話終了 / 折り返し / 転送）。
  const shouldNotify = !tenant
    || (tenant.notifyOnCallEnd)
    || (tenant.notifyOnCallback && summary.callback_requested)
    || (tenant.notifyOnTransfer && Boolean(last?.should_transfer));

  if (shouldNotify) {
    // --- メール通知 ---
    const dest = tenant?.notificationEmail ?? 'owner@example.com';
    const mail = await sendCallNotification(dest, { fromNumber: session.from, summary, statusLabel }, tenant?.mailFrom ?? undefined);
    await recordNotification({
      tenantId: session.tenantId, callId: session.callId, type: 'email', destination: dest,
      status: mail.ok ? 'sent' : 'failed',
      subject: '【AIオペレーター24】新しい電話受付がありました',
      payload: summary, error: mail.error ?? null,
    }).catch((err) => app.log.error({ err }, 'recordNotification(email) failed'));

    // --- Slack通知（Webhook設定時のみ） ---
    if (tenant?.slackWebhookUrl) {
      const slack = await sendSlackNotification(tenant.slackWebhookUrl, { fromNumber: session.from, summary, statusLabel });
      await recordNotification({
        tenantId: session.tenantId, callId: session.callId, type: 'slack', destination: 'slack',
        status: slack.ok ? 'sent' : 'failed', subject: null, payload: summary, error: slack.error ?? null,
      }).catch((err) => app.log.error({ err }, 'recordNotification(slack) failed'));
    }
  }

  deleteSession(callSid);
}
