import Fastify, { type FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';
import websocket from '@fastify/websocket';
import cors from '@fastify/cors';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { timingSafeEqual } from 'node:crypto';
import { dbEnabled, ensureSchema, closeDb } from './db/index.js';
import { llmEnabled, llmProvider } from './ai/llm.js';
import { registerTwilioRoutes } from './twilio/routes.js';
import { registerConversationWs, activeCallCount } from './ws/conversation.js';
import { registerHealthRoutes, setDraining } from './health.js';
import { registerApiRoutes } from './api/routes.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerLeadRoutes } from './leads/routes.js';
import { registerStaffPhoneRoutes } from './voice/staffPhone.js';
import { registerCostRoutes } from './billing/costDashboard.js';
import { registerStaffOutboundRoutes } from './outbound/staffOutbound.js';
import { registerStaffHome } from './staffHome.js';
import { processDueEmails } from './leads/repo.js';
import { runWeeklyDigests } from './notify/digest.js';

// アプリ本体を組み立てて返す（listen はしない）。テストから inject で利用する。
export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });

  // 起動時マイグレーション（既存DBへの列追加を冪等に適用）。DB未接続なら何もしない。
  await ensureSchema();

  // 本文なしのPOST（通知再送など）で Content-Type: application/json が付いても
  // エラーにせず空オブジェクトとして扱う（FST_ERR_CTP_EMPTY_JSON_BODY 回避）。
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const s = (body as string).trim();
    if (!s) return done(null, {});
    try { done(null, JSON.parse(s)); } catch (err) { done(err as Error); }
  });

  // 管理画面フロントからのアクセスを許可（CORS）。
  await app.register(cors, { origin: config.corsOrigin });
  // Twilio Webhook は application/x-www-form-urlencoded。
  await app.register(formbody);
  await app.register(websocket);

  // エラーのログ整備：5xx は必ずスタックごと記録（レスポンス内容は Fastify 既定のまま変えない）。
  // リクエスト本文は個人情報（電話番号・氏名）を含み得るので記録しない。
  app.addHook('onError', async (req, reply, err) => {
    const status = (err as { statusCode?: number }).statusCode ?? reply.statusCode ?? 500;
    if (status >= 500) {
      req.log.error({ err, method: req.method, url: req.url.split('?')[0], status }, 'request failed');
    } else {
      req.log.warn({ code: (err as { code?: string }).code, msg: err.message, url: req.url.split('?')[0], status }, 'request rejected');
    }
  });

  // /health（生存確認・軽量）と /ready（DB疎通＋必須設定の有無）。src/health.ts
  await registerHealthRoutes(app);

  // Claude＋日程調整の疎通確認（?key=<DIAG_KEY>）。
  // 注意：このエンドポイントは直近通話の文字起こし・発信者番号を返し、毎回 LLM（従量課金）を呼ぶ。
  // 以前はキーがソースに直書き（公開リポジトリ）だったため、環境変数 DIAG_KEY を必須にした。
  // DIAG_KEY 未設定なら常に無効（404）。
  app.get('/api/debug/scheduling', async (req, reply) => {
    const expected = process.env.DIAG_KEY ?? '';
    const given = String((req.query as any)?.key ?? '');
    const okKey = expected.length >= 16 && given.length === expected.length
      && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!okKey) return reply.code(404).send({ ok: false, error: 'not_found' });
    // 返す文字列から秘密っぽい値を除去（保険）。
    const scrub = (s: string) => s.replace(/sk-ant-[A-Za-z0-9_-]+/g, '***').slice(0, 200);
    const { chatAgentStream } = await import('./ai/llm.js');
    const { schedulingTools, makeSchedulingRunner } = await import('./ai/schedulingTools.js');
    const tenantId = config.demoTenantId;
    const out: Record<string, unknown> = { llm_provider: llmProvider };
    // 着信・WS処理イベント（着信が会話サーバーに届いているか／どこで失敗したか）。
    try { const { getEvents } = await import('./diag.js'); out.ws_events = getEvents(); }
    catch (e) { out.ws_events_err = String(e); }
    // スケジュール調整が見ているGoogleカレンダー。
    try {
      const { calendarStatus } = await import('./calendar/index.js');
      out.calendar_status = await calendarStatus(config.demoTenantId);
    } catch (e) { out.calendar_status_err = String(e); }
    // 現在のテナント設定ダンプ（会社名・業種・名乗り・方針・FAQ・査定種別が何になっているか）。
    try {
      const { resolveTenantByPhone } = await import('./db/index.js');
      const t = await resolveTenantByPhone('+815017215674');
      out.tenant = t ? {
        companyName: t.companyName,
        industry: t.industry,
        greeting: t.greetingMessage,
        aiInstructions: (t.aiInstructions ?? '').slice(0, 400),
        receptionTypes: t.receptionTypes,
        faqCount: t.faqs.length,
        faqQuestions: t.faqs.map((f) => f.question),
      } : null;
    } catch (e) { out.tenant_err = String(e); }
    // 現在の音声(TTS)・認識(STT)設定（通話が始まらない不具合の切り分け用）。
    out.media = {
      ttsProvider: config.twilio.ttsProvider,
      ttsVoice: config.twilio.ttsVoice,
      sttProvider: config.twilio.sttProvider,
      sttModel: config.twilio.sttModel,
    };
    // Twilio署名検証まわり（着信が403で弾かれていないかの切り分け用・秘密値は出さない）。
    out.twilio = {
      validateSignature: config.twilio.validateSignature,
      publicApiBaseUrl: config.publicApiBaseUrl,
      expectedIncomingUrl: `${config.publicApiBaseUrl}/api/twilio/incoming-call`,
      authTokenSet: Boolean(config.twilio.authToken),
      accountSidSet: Boolean(config.twilio.accountSid),
      // スタッフ発信（折り返し方式）の準備状況。
      callerIdSet: Boolean(config.twilio.callerId),
      callerIdTail: config.twilio.callerId ? config.twilio.callerId.slice(-4) : '',
      staffCallbackReady: Boolean(config.twilio.accountSid && config.twilio.authToken && config.twilio.callerId),
    };
    try {
      let toolCalled: string | null = null;
      const base = makeSchedulingRunner(tenantId, null);
      const runner = async (name: string, input: any) => { toolCalled = name; return base(name, input); };
      const text = await chatAgentStream(
        [
          { role: 'system', content: '受付テスト。find_available_slots ツールで明日以降の空きを調べ、最初の候補を一言で述べよ。' },
          { role: 'user', content: '出張査定の空きを教えて' },
        ],
        schedulingTools, runner, () => {}, 300,
      );
      out.agent = { ok: Boolean(text), tool_called: toolCalled, reply: text ? scrub(text) : null };
    } catch (e) { out.agent = { ok: false, error: scrub(String(e)) }; }
    // サーバー現在時刻（コールドスタート/時刻ずれ確認用）。
    out.server_time = new Date().toISOString();
    // 直近5件の通話（今日の通話が記録されているか＝接続確認用）。
    try {
      const { query } = await import('./db/index.js');
      const calls = await query<{ id: string; started_at: string; from_number: string }>(
        `select id, started_at, from_number from calls where tenant_id = $1 order by started_at desc nulls last limit 5`,
        [tenantId],
      );
      // 直近5件すべての文字起こしを添付（テストで上書きされても実通話を追える）。
      const rc: Array<{ started_at: string; from: string; turns: Array<{ who: string; text: string }> }> = [];
      for (const c of calls) {
        const ls = await query<{ speaker: string; message: string }>(
          `select speaker, message from transcripts where call_id = $1 order by sequence`,
          [c.id],
        );
        rc.push({
          started_at: c.started_at,
          from: c.from_number,
          turns: ls.map((l) => ({ who: l.speaker, text: scrub(l.message).slice(0, 200) })),
        });
      }
      out.recent_calls = rc;
      // 最新の通話の文字起こし（STTが何を拾ったか）。
      if (calls[0]) {
        const lines = await query<{ speaker: string; message: string }>(
          `select speaker, message from transcripts where call_id = $1 order by sequence`,
          [calls[0].id],
        );
        out.last_call = {
          started_at: calls[0].started_at,
          turns: lines.map((l) => ({ who: l.speaker, text: scrub(l.message).slice(0, 160) })),
        };
      } else {
        out.last_call = null;
      }
    } catch (e) { out.last_call_err = scrub(String(e)); }
    return out;
  });

  await registerTwilioRoutes(app);
  await registerConversationWs(app);
  await registerAuthRoutes(app);
  await registerApiRoutes(app);
  await registerLeadRoutes(app);
  await registerStaffPhoneRoutes(app);
  await registerCostRoutes(app);
  await registerStaffOutboundRoutes(app);
  await registerStaffHome(app);

  return app;
}

async function main() {
  const app = await buildApp();

  // ステップメール worker（予定時刻を過ぎたメールを定期送信）。
  if (config.leadWorkerIntervalSec > 0) {
    const tick = () => processDueEmails()
      .then((n) => { if (n > 0) app.log.info(`[lead-worker] sent ${n} emails`); })
      .catch((err) => app.log.error({ err }, 'lead-worker failed'));
    setInterval(tick, config.leadWorkerIntervalSec * 1000).unref();
  }

  // 週次サマリー自動送信（opt-in）。毎時チェックし、月曜の指定時刻(UTC)に送る。
  if (config.weeklyDigestEnabled) {
    const checkWeekly = () => {
      const now = new Date();
      if (now.getUTCDay() === 1 && now.getUTCHours() === config.weeklyDigestHourUtc) {
        runWeeklyDigests((m) => app.log.info(`[weekly-digest] ${m}`))
          .catch((err) => app.log.error({ err }, 'weekly-digest failed'));
      }
    };
    setInterval(checkWeekly, 60 * 60 * 1000).unref();
    app.log.info('[weekly-digest] enabled');
  }

  installProcessHandlers(app);

  try {
    await app.listen({ port: config.port, host: '0.0.0.0' });
    app.log.info(
      `AIオペレーター24 backend listening on :${config.port} ` +
      `(db=${dbEnabled ? 'on' : 'off'}, llm=${llmEnabled ? 'on' : 'off'})`,
    );
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// ---- グレースフルシャットダウン／プロセス異常のログ ----
// Render は再デプロイ・再起動・free のスリープ時に SIGTERM を送り、猶予後に強制終了する。
// 1) /health・/ready を 503（draining）にして新規着信を新インスタンスへ回す
// 2) 通話中（WS接続中）があれば最大 SHUTDOWN_GRACE_MS 待つ（既定25秒）
// 3) サーバーとDBプールを閉じて終了
function installProcessHandlers(app: FastifyInstance): void {
  let shuttingDown = false;
  const graceMs = Number(process.env.SHUTDOWN_GRACE_MS ?? 25_000);

  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      app.log.warn(`[shutdown] ${signal} again -> force exit`);
      process.exit(1);
    }
    shuttingDown = true;
    setDraining(true);
    app.log.info(`[shutdown] ${signal} received; active calls=${activeCallCount()}`);
    const deadline = Date.now() + graceMs;
    while (activeCallCount() > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
    }
    if (activeCallCount() > 0) app.log.warn(`[shutdown] grace expired with ${activeCallCount()} active calls`);
    try { await app.close(); } catch (err) { app.log.error({ err }, '[shutdown] app.close failed'); }
    await closeDb();
    app.log.info('[shutdown] done');
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });

  // 拾われなかった Promise の失敗で通話中のプロセスごと落とさない（ログに残して継続）。
  process.on('unhandledRejection', (reason) => {
    app.log.error({ err: reason }, '[process] unhandledRejection (continuing)');
  });
  // 同期例外は状態が壊れている可能性があるため、ログを残して終了（Render が自動再起動する）。
  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, '[process] uncaughtException -> exit');
    setTimeout(() => process.exit(1), 200).unref();
  });
}

// 直接実行時のみ起動（テストで import した場合は起動しない）。
const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) main();
