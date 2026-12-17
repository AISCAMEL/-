// 会話シナリオの再生器。本番と同じ ConversationOrchestrator（会話ガード込み）に、
// 台本LLM（ScriptedLlm）とメモリ上の予約ツール（FakeCalendar）を差し込んで、1通話を再生する。
// 課金API（LLM・TTS・Twilio）は一切呼ばない。

import { ConversationOrchestrator } from '../ai/orchestrator.js';
import { formatHandoffMemo, type HandoffMemo } from '../ai/dialog/handoff.js';
import { splitSentences, isQuestionSentence } from '../ai/dialog/tracker.js';
import type { TenantContext } from '../types.js';
import { ScriptedLlm, type ScriptStep } from './scriptedLlm.js';
import { FakeCalendar, type FakeBooking } from './fakeTools.js';

export type SimEvent =
  | { customer: string; llm?: ScriptStep }
  | { silence: true }
  | { interrupt: string };

export interface Scenario {
  id: string;
  title: string;
  tenant: Partial<TenantContext>;
  callerId?: string | null;
  /** 通話時刻（ISO）。日時の変換・営業時間の判定に使う。 */
  now: string;
  voiceTransfer?: boolean;
  busy?: string[];
  greeting: string;
  events: SimEvent[];
  check: (r: SimResult, expect: Expect) => void;
}

export type Expect = (name: string, ok: boolean, detail?: string) => void;

export interface SimTurn {
  n: number;
  kind: 'customer' | 'silence' | 'interrupt';
  customer?: string;
  ai?: string;
  direct: string | null;
  guard: string[];
  llmUsed: boolean;
  transfer: boolean;
  end: boolean;
  /** このターンの時点で確定してよい状態だったか。 */
  finalOk: boolean;
  /** このターンで予約が登録されたか。 */
  bookedNow: boolean;
  summaryConfirmedBefore: boolean;
  phoneStatus: string;
  blocked: { name: string; reason: string }[];
  /** LLM に渡した注記（このターンで LLM を使った場合）。 */
  note: string | null;
}

export interface SimResult {
  scenario: Scenario;
  turns: SimTurn[];
  memo: HandoffMemo | null;
  memoText: string;
  bookings: FakeBooking[];
  llmCalls: number;
  unusedScripts: number;
  checks: { name: string; ok: boolean; detail?: string }[];
  passed: boolean;
}

export const BASE_TENANT: TenantContext = {
  tenantId: 'sim', companyName: 'シミュレーション店', industry: null,
  greetingMessage: 'お電話ありがとうございます。本日はどのようなご用件でしょうか。', aiTone: 'polite',
  businessHours: {}, holidaySettings: {},
  humanTransferEnabled: false, transferPhoneNumber: null,
  notificationEmail: null, mailFrom: null, slackWebhookUrl: null,
  notifyOnCallEnd: true, notifyOnCallback: true, notifyOnTransfer: true,
  fallbackMessage: null, aiInstructions: null, receptionTypes: [], salesCallReply: null, onlineBookingUrl: null,
  faqs: [],
};

const FINAL_CLAIM_RE = /(承りました|受け付けました|受付いたしました|確定(?:いたし|し)ました|お取りしました|登録(?:いたし|し)ました|お待ちしております)/;
const DIGIT_PHONE_RE = /0\d{1,4}[-－、，,\s]\d{2,4}[-－、，,\s]\d{3,4}|0\d{9,10}/;

export async function runScenario(sc: Scenario): Promise<SimResult> {
  const ctx: TenantContext = { ...BASE_TENANT, ...sc.tenant };
  const llm = new ScriptedLlm();
  const cal = new FakeCalendar(sc.busy ?? []);
  const fixedNow = new Date(sc.now);
  const o = new ConversationOrchestrator(ctx, undefined, { tenantId: 'sim', callId: null, callerId: sc.callerId ?? null }, {
    llm, toolRunnerFactory: (signals) => cal.runner(signals), now: () => fixedNow,
    guard: true, voiceTransfer: sc.voiceTransfer ?? false,
  });
  o.noteGreeting(sc.greeting);

  const turns: SimTurn[] = [];
  let n = 0;
  for (const ev of sc.events) {
    n++;
    const t = o.tracker!;
    if ('interrupt' in ev) {
      o.handleInterrupt(ev.interrupt);
      turns.push({ n, kind: 'interrupt', customer: `（割り込み：AIの発話は「${ev.interrupt}」で止まった）`, direct: null, guard: [], llmUsed: false,
        transfer: false, end: false, finalOk: t.canFinalize().ok, bookedNow: false, summaryConfirmedBefore: t.summaryConfirmed,
        phoneStatus: t.slots.phone.status, blocked: [], note: null });
      continue;
    }
    const callsBefore = llm.calls;
    const bookingsBefore = cal.bookings.length;
    const blockedBefore = o.blockedTools.length;
    const summaryBefore = t.summaryConfirmed;
    let res;
    if ('silence' in ev) {
      res = o.handleSilence(() => {});
    } else {
      llm.setNext(ev.llm ?? null);
      res = await o.handleUserUtteranceStream(ev.customer, () => {});
      llm.endTurn();
    }
    const llmUsed = llm.calls > callsBefore;
    const lastMsgs = llmUsed ? llm.received[llm.received.length - 1] : null;
    const lastUser = lastMsgs ? [...lastMsgs].reverse().find((m) => m.role === 'user')?.content ?? '' : '';
    const note = lastUser.match(/（システム注記・お客様には読み上げない：[\s\S]*）\s*$/)?.[0] ?? null;
    turns.push({
      n, kind: 'silence' in ev ? 'silence' : 'customer', customer: 'customer' in ev ? ev.customer : '（無音）',
      ai: res?.reply, direct: o.lastDirectReason, guard: [...o.lastGuardActions], llmUsed,
      transfer: Boolean(res?.should_transfer), end: Boolean(res?.should_end_call),
      finalOk: t.canFinalize().ok || cal.bookings.length > bookingsBefore,
      bookedNow: cal.bookings.length > bookingsBefore,
      // 予約したターンの時点（お客様の「はい」を受けた後）で要約確認が済んでいたか。
      summaryConfirmedBefore: t.summaryConfirmed || summaryBefore,
      phoneStatus: t.slots.phone.status, blocked: o.blockedTools.slice(blockedBefore), note,
    });
    if (res?.should_end_call || res?.should_transfer) break;
  }

  const memo = o.handoffMemo();
  const memoText = memo ? formatHandoffMemo(memo) : '';
  const checks: SimResult['checks'] = [];
  const expect: Expect = (name, ok, detail) => checks.push({ name, ok, detail });

  // ---- すべてのシナリオに共通する検査 ----
  const aiTurns = turns.filter((x) => x.ai);
  expect('共通：1回の発話で質問は1つまで',
    aiTurns.every((x) => splitSentences(x.ai!).filter(isQuestionSentence).length <= 1),
    aiTurns.filter((x) => splitSentences(x.ai!).filter(isQuestionSentence).length > 1).map((x) => `#${x.n}`).join(','));
  expect('共通：電話番号を数字のまま読み上げない（先頭0欠け対策）', aiTurns.every((x) => !DIGIT_PHONE_RE.test(x.ai!)));
  expect('共通：確定表現は確認が取れてから',
    aiTurns.every((x) => !FINAL_CLAIM_RE.test(x.ai!) || x.finalOk),
    aiTurns.filter((x) => FINAL_CLAIM_RE.test(x.ai!) && !x.finalOk).map((x) => `#${x.n}`).join(','));
  expect('共通：予約の登録は要約確認の「はい」の後だけ',
    turns.filter((x) => x.bookedNow).every((x) => x.summaryConfirmedBefore));
  expect('共通：引き継ぎメモが生成される',
    Boolean(memo) && ['用件：', 'お名前：', '電話番号：', '希望日時：', '緊急度：', '要点：', '次アクション：', '未確認事項：'].every((h) => memoText.includes(h)));
  expect('共通：直前と同じ文を続けて言わない',
    aiTurns.every((x, i) => i === 0 || x.ai !== aiTurns[i - 1].ai));

  sc.check({ scenario: sc, turns, memo, memoText, bookings: cal.bookings, llmCalls: llm.calls, unusedScripts: llm.unused, checks, passed: false }, expect);
  expect('共通：台本の返答はすべて使われた（想定どおり LLM が呼ばれた）', llm.unused === 0, `未使用 ${llm.unused}`);

  return {
    scenario: sc, turns, memo, memoText, bookings: cal.bookings, llmCalls: llm.calls, unusedScripts: llm.unused,
    checks, passed: checks.every((c) => c.ok),
  };
}

/** 人が読む形の再生ログ。 */
export function formatResult(r: SimResult): string {
  const lines: string[] = [];
  lines.push(`=== [${r.scenario.id}] ${r.scenario.title} ===`);
  lines.push(`AI   : ${r.scenario.greeting}`);
  for (const t of r.turns) {
    lines.push(`客   : ${t.customer ?? ''}`);
    if (t.kind === 'interrupt') continue;
    const tag = t.direct ? `決定的:${t.direct}` : t.llmUsed ? 'LLM(台本)' : 'なし';
    const g = t.guard.length ? ` ガード:${t.guard.join(',')}` : '';
    const b = t.blocked.length ? ` ツール停止:${t.blocked.map((x) => `${x.name}(${x.reason})`).join(',')}` : '';
    lines.push(`AI   : ${t.ai ?? ''}`);
    lines.push(`       └ [${tag}${g}${b}${t.transfer ? ' 転送' : ''}${t.end ? ' 終話' : ''}]`);
  }
  if (r.bookings.length) lines.push(`予約 : ${r.bookings.map((b) => `${b.date} ${b.time} ${b.customer_name ?? ''} ${b.phone ?? ''}`).join(' / ')}`);
  lines.push(r.memoText);
  for (const c of r.checks) lines.push(`${c.ok ? '  OK ' : '  NG '} ${c.name}${!c.ok && c.detail ? `（${c.detail}）` : ''}`);
  lines.push(r.passed ? '結果: PASS' : '結果: FAIL');
  return lines.join('\n');
}
