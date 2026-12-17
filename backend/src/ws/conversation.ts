import type { FastifyInstance } from 'fastify';
import type { WebSocket } from '@fastify/websocket';
import { config } from '../config.js';
import { ConversationOrchestrator } from '../ai/orchestrator.js';
import { putSession, getSession } from '../twilio/sessionStore.js';
import { resolveTenantByPhone, createCall, saveTranscriptLine } from '../db/index.js';
import { getTenantAiContext } from '../db/queries.js';
import { getCampaignById, getTargetByPhone } from '../outbound/repo.js';
import { logEvent as logWs } from '../diag.js';
import type { TenantContext } from '../types.js';

// Twilio Conversation Relay から届くメッセージ種別（主要なもの）。
interface SetupMsg { type: 'setup'; callSid: string; sessionId?: string; from?: string; to?: string; customParameters?: Record<string, string>; }
interface PromptMsg { type: 'prompt'; voicePrompt: string; last?: boolean; }
interface InterruptMsg { type: 'interrupt'; utteranceUntilInterrupt?: string; durationUntilInterruptMs?: number; }
type IncomingMsg = SetupMsg | PromptMsg | InterruptMsg | { type: string; [k: string]: unknown };

// DBが無い/テナント未解決時のデモ用フォールバックコンテキスト。
function demoContext(): TenantContext {
  return {
    tenantId: 'demo', companyName: 'AIオペレーター24 デモ', industry: null,
    greetingMessage: config.defaultGreeting, aiTone: 'polite',
    businessHours: {}, holidaySettings: {},
    humanTransferEnabled: true, transferPhoneNumber: '+810000000000',
    notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
    notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
    fallbackMessage: null,
    aiInstructions: null, receptionTypes: [], salesCallReply: null, onlineBookingUrl: null,
    faqs: [
      { question: '営業時間を教えてください', answer: '営業時間は平日10時から18時までです。土日祝日はお休みです。', category: '営業案内' },
    ],
  };
}

// 通話中（WS接続中）の数。グレースフルシャットダウンで「通話が終わるまで待つ」ために使う。
let activeCalls = 0;
export function activeCallCount(): number { return activeCalls; }

export async function registerConversationWs(app: FastifyInstance): Promise<void> {
  app.get('/ws/conversation', { websocket: true }, (socket: WebSocket) => {
    activeCalls++;
    // 1接続 = 1通話。setup を受けて状態を確定する。
    let callSid = '';
    let sequence = 0;
    // DTMF（電話キー入力）の桁を貯めるバッファと、入力終了を見るタイマー。
    let dtmfBuffer = '';
    let dtmfTimer: ReturnType<typeof setTimeout> | undefined;
    // 無音の聞き直しタイマー（CONVERSATION_SILENCE_MS>0 のときだけ）。
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const clearSilence = () => { if (silenceTimer) { clearTimeout(silenceTimer); silenceTimer = undefined; } };
    // AIの返答を送り終えたら、読み上げ時間＋待ち時間の後に無音チェックを仕掛ける。
    // ConversationRelay は読み上げ終了を通知しないので、1文字あたり約150msで読み上げ時間を見込む。
    const armSilence = (spoken: string) => {
      clearSilence();
      if (!config.silenceRepromptMs || ended) return;
      const wait = config.silenceRepromptMs + Math.min(20_000, spoken.length * 150);
      silenceTimer = setTimeout(() => {
        const session = getSession(callSid);
        if (!session || ended) return;
        const r = session.orchestrator.handleSilence((tok) => send(socket, { type: 'text', token: tok, last: false }));
        if (!r) return;
        send(socket, { type: 'text', token: '', last: true });
        logWs(`silence reprompt -> ${r.should_end_call ? 'end' : 'reprompt'}`);
        if (session.callId) {
          void saveTranscriptLine(session.callId, session.tenantId, { speaker: 'ai', message: r.reply }, sequence++).catch(() => {});
        }
        if (r.should_end_call) { ended = true; setTimeout(() => send(socket, { type: 'end' }), 3500); }
        else armSilence(r.reply);
      }, wait);
    };
    logWs('ws OPEN (ConversationRelay connected)');
    socket.on('error', (e: Error) => logWs('ws ERROR: ' + String(e?.message ?? e).slice(0, 120)));

    socket.on('message', (data: Buffer) => {
      handleMessage(data).catch((err) => {
        // 1ターンの失敗で通話全体を落とさない。原因を追えるようログに残し、お客様には聞き直す。
        logWs('ws handler ERROR: ' + String((err as Error)?.message ?? err).slice(0, 160));
        app.log.error({ err, callSid }, 'ws message handler failed');
        send(socket, { type: 'text', token: '申し訳ありません、もう一度お願いできますか。', last: true });
      });
    });

    const handleMessage = async (data: Buffer): Promise<void> => {
      let msg: IncomingMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }

      switch (msg.type) {
        case 'setup': {
          const m = msg as SetupMsg;
          callSid = m.callSid;
          const to = m.to ?? '';
          const from = m.from ?? '';
          logWs(`setup callSid=${callSid} to=${to} from=${from}`);

          // アウトバウンド架電なら campaignId が渡る → 発信側プロンプトに切替。
          const campaignId = m.customParameters?.campaignId;
          let tenant: TenantContext;
          let outbound: { purpose: string; goal: string } | undefined;
          if (campaignId) {
            const campaign = await getCampaignById(campaignId).catch(() => null);
            const tId = campaign?.tenant_id ?? config.demoTenantId;
            tenant = await getTenantAiContext(tId).catch(() => demoContext());
            // 相手（架電先=to）を特定し、入金案内なら金額・期日を文脈に追加。
            const target = await getTargetByPhone(campaignId, to).catch(() => null);
            let goal = campaign?.goal_prompt ?? '';
            if (target) {
              const bits: string[] = [];
              if (target.name) bits.push(`相手のお名前: ${target.name}`);
              if (target.company) bits.push(`会社: ${target.company}`);
              if (target.amount != null) bits.push(`未収金額: ${target.amount}円`);
              if (target.due_date) bits.push(`お支払期日: ${target.due_date}`);
              if (bits.length) goal += `\n# 今回の相手の情報\n${bits.join('、')}`;
            }
            outbound = { purpose: campaign?.purpose ?? 'sales', goal };
          } else {
            tenant = (await resolveTenantByPhone(to).catch(() => null)) ?? demoContext();
          }
          // セッションには DB 上の tenant_id を保持（デモは seed の固定 UUID にマップ）。
          const tenantId = dbTenant(tenant.tenantId);
          const callId = await createCall({
            tenantId,
            callSid: m.callSid,
            sessionId: m.sessionId ?? null,
            from, to,
          }).catch((e) => { logWs('createCall ERROR: ' + String(e?.message ?? e).slice(0, 140)); return null; });
          logWs(`setup done tenant=${tenant.companyName} callId=${callId ?? 'NULL'}`);

          putSession({
            callSid: m.callSid,
            sessionId: m.sessionId ?? null,
            tenantId,
            callId,
            from, to,
            startedAt: Date.now(),
            // 着信時は空き確認・仮予約ツールを有効化（DB上のtenantId/callIdを渡す）。
            orchestrator: new ConversationOrchestrator(tenant, outbound, { tenantId, callId, callerId: from }),
          });
          app.log.info({ callSid, from, to, tenant: tenant.companyName, outbound: Boolean(outbound) }, 'ws setup');

          // 冒頭あいさつ：接続確立後に、会話と同じ音声・同じ経路で発話する。
          // （welcomeGreeting属性を使わないことで「冒頭だけ別音声／頭切れ」を解消）
          const greeting = (m.customParameters?.greeting ?? '').trim();
          if (greeting) {
            logWs(`greeting speak: "${greeting.slice(0, 40)}"`);
            send(socket, { type: 'text', token: greeting, last: true });
            // 会話ガードに「最初に用件を聞いた」ことを伝える（聞き直し・無音対応の基準になる）。
            getSession(m.callSid)?.orchestrator.noteGreeting(greeting);
            armSilence(greeting);
          }
          break;
        }

        case 'prompt': {
          const m = msg as PromptMsg;
          clearSilence();
          const session = getSession(callSid);
          if (!session) { logWs('prompt but NO SESSION'); break; }
          // STT が空の prompt は従来どおり無視する（雑音で頻発すると聞き直しがうるさくなるため）。
          // 「えーと」等の言葉にならない発話は会話ガードが「聞き取れない」として言い直す。
          // 黙ったままの場合は無音タイマー（CONVERSATION_SILENCE_MS）で扱う。
          if (!m.voicePrompt) { logWs('prompt EMPTY (STT空)'); armSilence(''); break; }
          logWs(`prompt: "${(m.voicePrompt ?? '').slice(0, 50)}"`);

          // 返答をストリーミング生成：トークンが届くたびに即発話（合間を最小化）。
          // Conversation Relay は last:false のtextを順次受け取り、届いた分から読み上げる。
          const result = await session.orchestrator.handleUserUtteranceStream(
            m.voicePrompt ?? '',
            (delta) => send(socket, { type: 'text', token: delta, last: false }),
          );
          // 生成完了を通知（これで読み上げが確定する）。
          send(socket, { type: 'text', token: '', last: true });
          logWs(`reply: "${(result.reply ?? '').slice(0, 50)}"`);
          const o = session.orchestrator;
          if (o.lastDirectReason || o.lastGuardActions.length) {
            logWs(`guard: ${o.lastDirectReason ? 'direct=' + o.lastDirectReason + ' ' : ''}${o.lastGuardActions.join(',')}`.slice(0, 160));
          }

          // 文字起こしは発話を止めないよう、await せずに永続化（遅延の原因にしない）。
          if (session.callId) {
            const cid = session.callId, tid = session.tenantId;
            void saveTranscriptLine(cid, tid, { speaker: 'customer', message: m.voicePrompt || '（聞き取れず）' }, sequence++).catch(() => {});
            void saveTranscriptLine(cid, tid, { speaker: 'ai', message: result.reply }, sequence++).catch(() => {});
          }

          // 転送指示があれば end して TwiML 側の転送に委ねる。
          if (result.should_transfer) {
            ended = true;
            // 「おつなぎします」を言い終えてから切り替える（connect-ended で <Dial>）。
            setTimeout(() => send(socket, { type: 'end' }), 2500);
          } else if (result.should_end_call) {
            ended = true;
            // 通話終了（営業お断り後／用件完了の締め後）。締めの発話が切れないよう
            // 少し待ってから end を送る。
            logWs('end_call requested -> ending after farewell');
            setTimeout(() => send(socket, { type: 'end' }), 3500);
          } else {
            armSilence(result.reply);
          }
          break;
        }

        case 'dtmf': {
          // 電話のキー入力（プッシュボタン）。音声で番号が安定しない時の確実な入力手段。
          const raw = String((msg as { digit?: unknown }).digit ?? '');
          clearSilence();
          const d = raw.replace(/[^0-9]/g, '');
          if (d) dtmfBuffer += d;
          if (dtmfTimer) clearTimeout(dtmfTimer);
          const flushDtmf = async (): Promise<void> => {
            const digits = dtmfBuffer; dtmfBuffer = '';
            if (!digits) return;
            const session = getSession(callSid);
            if (!session) return;
            logWs(`dtmf flush: ${digits.length}桁`);
            // キー入力された番号をAIに渡し、復唱確認させる。
            const text = `（お客様が電話のキーで番号を入力されました）入力された番号は ${digits} です。3〜4桁ずつ区切って復唱し、お間違いないか確認してください。`;
            const result = await session.orchestrator.handleUserUtteranceStream(
              text, (tok) => send(socket, { type: 'text', token: tok, last: false }),
            );
            send(socket, { type: 'text', token: '', last: true });
            armSilence(result.reply);
            if (session.callId) {
              const cid = session.callId, tid = session.tenantId;
              void saveTranscriptLine(cid, tid, { speaker: 'customer', message: `[キー入力] ${digits}` }, sequence++).catch(() => {});
              void saveTranscriptLine(cid, tid, { speaker: 'ai', message: result.reply }, sequence++).catch(() => {});
            }
          };
          // '#' で即確定。それ以外は入力が途切れて約2.8秒で確定。
          if (raw.includes('#')) { await flushDtmf(); }
          else { dtmfTimer = setTimeout(() => { flushDtmf().catch((e) => logWs('dtmf ERROR: ' + String(e?.message ?? e).slice(0, 120))); }, 2800); }
          break;
        }

        case 'interrupt': {
          // お客様の割り込みで AI の発話が途中で止まった。実際に聞こえた所までを履歴に残し、
          // 確認の質問が最後まで届いていなければ、その確認は無効にする（次の「はい」で確定しない）。
          clearSilence();
          const im = msg as InterruptMsg;
          getSession(callSid)?.orchestrator.handleInterrupt(im.utteranceUntilInterrupt);
          logWs(`interrupt after ${im.durationUntilInterruptMs ?? '?'}ms`);
          break;
        }

        default:
          break;
      }
    };

    socket.on('close', (code: number) => {
      ended = true;
      clearSilence();
      if (dtmfTimer) clearTimeout(dtmfTimer);
      activeCalls = Math.max(0, activeCalls - 1);
      logWs(`ws CLOSE code=${code} callSid=${callSid || '(none)'}`);
      app.log.info({ callSid }, 'ws closed');
    });
  });
}

function send(socket: WebSocket, payload: unknown): void {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    /* socket closed */
  }
}

// デモテナントは固定 UUID（seed.sql）にマップして DB 書き込みを成立させる。
function dbTenant(tenantId: string): string {
  return tenantId === 'demo' ? '00000000-0000-0000-0000-000000000001' : tenantId;
}
