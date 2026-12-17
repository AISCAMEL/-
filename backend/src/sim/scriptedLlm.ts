// 課金APIを呼ばない「台本LLM」。会話シミュレーションとテストで本物の LLM の代わりに使う。
//
// 各ターンの返答を台本で決める：
//  - 文字列          … そのまま返す（わざと悪い返答を入れて、ガードが直すことを確かめられる）
//  - { tools, say }  … ツールを順に実行してから say を返す（say は結果を見て組み立てる関数でもよい）
//  - FOLLOW          … 会話ガードの注記「次にすること」をそのまま話す（素直な LLM の代わり）
// 台本が尽きたら FOLLOW と同じ動きをする。

import type { LlmAdapter } from '../ai/orchestrator.js';
import type { ToolSpec, ToolRunner } from '../ai/llm.js';

export const FOLLOW = Symbol('follow-guidance');

export interface ToolCall { name: string; input: Record<string, unknown>; }
export type ScriptStep =
  | string
  | typeof FOLLOW
  | { tools?: ToolCall[]; say: string | ((results: unknown[]) => string) };

type Msg = { role: 'system' | 'user' | 'assistant'; content: string };

/** 注記の「次にすること（1つだけ、短く）：…」を取り出す。 */
export function followGuidance(messages: Msg[]): string {
  const last = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const m = last.match(/次にすること（1つだけ、短く）：([\s\S]*)）\s*$/);
  return m ? m[1].trim() : '恐れ入ります、もう一度お願いできますか。';
}

export class ScriptedLlm implements LlmAdapter {
  /** LLM が呼ばれた回数（決定的に返答したターンでは増えない）。 */
  calls = 0;
  /** 各呼び出しで渡されたメッセージ（注記が入っているかの確認用）。 */
  readonly received: Msg[][] = [];
  private i = 0;
  private next: ScriptStep | null = null;
  /** setNext で渡したが、そのターンで LLM が呼ばれず使われなかった台本。 */
  unused = 0;

  constructor(private readonly steps: ScriptStep[] = []) {}

  /** 次の1回分の返答を指定する（シミュレーションのターンごとに使う）。 */
  setNext(step: ScriptStep | null): void {
    if (this.next !== null) this.unused++;
    this.next = step;
  }

  /** ターンの終わりに呼ぶ。使われなかった台本を数える。 */
  endTurn(): void {
    if (this.next !== null) { this.unused++; this.next = null; }
  }

  private async run(messages: Msg[], runTool: ToolRunner | null, onDelta: (t: string) => void, onFiller: (t: string) => void): Promise<string> {
    this.calls++;
    this.received.push(messages.map((m) => ({ ...m })));
    let step: ScriptStep;
    if (this.next !== null) { step = this.next; this.next = null; }
    else step = this.i < this.steps.length ? this.steps[this.i++] : FOLLOW;
    let text: string;
    if (step === FOLLOW) text = followGuidance(messages);
    else if (typeof step === 'string') text = step;
    else {
      const results: unknown[] = [];
      if (step.tools?.length) {
        onFiller('少々お待ちください。');
        for (const t of step.tools) {
          results.push(runTool ? await runTool(t.name, { ...t.input }) : { error: 'no tool runner' });
        }
      }
      text = typeof step.say === 'function' ? step.say(results) : step.say;
    }
    onDelta(text);
    return text;
  }

  agentStream(messages: Msg[], _tools: ToolSpec[], runTool: ToolRunner, onDelta: (t: string) => void, onFiller: (t: string) => void): Promise<string | null> {
    return this.run(messages, runTool, onDelta, onFiller);
  }

  textStream(messages: Msg[], onDelta: (t: string) => void): Promise<string | null> {
    return this.run(messages, null, onDelta, onDelta);
  }
}
