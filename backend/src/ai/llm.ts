import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import {
  recordLlmFailure, recordLlmSuccess, isAuthBroken, setProviderConfigured,
  type LlmProviderName,
} from './llmStatus.js';

// 会話の頭脳。優先順位: Anthropic(Claude) > OpenAI/OpenRouter。
// ANTHROPIC_API_KEY があれば Claude を使い、無ければ従来の OpenAI互換(OpenRouter等)にフォールバック。
const anthropic = config.anthropic.apiKey
  ? new Anthropic({ apiKey: config.anthropic.apiKey })
  : null;

const openai = config.openai.apiKey
  ? new OpenAI({
      apiKey: config.openai.apiKey,
      baseURL: config.openai.baseUrl || undefined,
      // OpenRouter 推奨ヘッダ（任意）。HTTPヘッダはASCIIのみ可のため英字で指定する。
      defaultHeaders: config.openai.baseUrl.includes('openrouter')
        ? { 'HTTP-Referer': config.publicApiBaseUrl, 'X-Title': 'AI Operator 24' }
        : undefined,
    })
  : null;

export const llmEnabled = Boolean(anthropic || openai);
// いまどのLLMを会話の頭脳に使っているか（/healthで確認できるように公開）。
export const llmProvider = anthropic ? 'anthropic' : openai ? 'openai' : 'none';
setProviderConfigured('anthropic', Boolean(anthropic));
setProviderConfigured('openai', Boolean(openai));

// 認証エラー（キー無効）を検知したプロバイダは一定時間使わない（毎ターン失敗→応答遅延を防ぐ）。
// Anthropic が使えない間は、OpenAI/OpenRouter が設定されていればそちらに切り替える。
function anthropicUsable(): boolean { return Boolean(anthropic) && !isAuthBroken('anthropic'); }
function openaiUsable(): boolean { return Boolean(openai) && !isAuthBroken('openai'); }

/**
 * 起動時のAPIキー検証。モデル一覧の取得のみ（トークンを消費しない＝課金なし）。
 * 結果は llmStatus に記録され /health と起動ログで確認できる。秘密値は出さない。
 */
export async function verifyLlmCredentials(log: (msg: string) => void = console.log): Promise<void> {
  const check = async (p: LlmProviderName, fn: () => Promise<unknown>) => {
    try {
      await fn();
      recordLlmSuccess(p);
      log(`[llm] ${p} APIキー検証OK`);
    } catch (err) {
      const f = recordLlmFailure(p, err, '起動時のAPIキー検証');
      log(`[llm] ${p} APIキー検証NG（kind=${f.kind} status=${f.status ?? '-'}）` +
        (f.kind === 'auth' ? ' → 通話中のAI応答は使えません。有効なキーへの差し替えが必要です。' : ''));
    }
  };
  if (config.anthropic.apiKey && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(config.anthropic.apiKey)) {
    log('[llm] 警告: ANTHROPIC_API_KEY の形式が想定（sk-ant-…）と異なります。値を確認してください。');
  }
  if (anthropic) {
    await check('anthropic', () => anthropic.models.list({ limit: 1 }, { timeout: 10_000, maxRetries: 0 }));
  }
  // OpenRouter 等の互換APIはモデル一覧が認証不要なことがあり検証にならないため、本家OpenAIのみ検証。
  if (openai && !config.openai.baseUrl) {
    await check('openai', () => openai.models.list({ timeout: 10_000, maxRetries: 0 }));
  }
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// ---- Anthropic(Claude) 呼び出し ----
// Claude は system をトップレベルで渡すため、system役を分離して会話(user/assistant)だけを messages にする。
// 電話受付はレイテンシ重視のため thinking を無効化（Haiku 5.5は disabled 可）。
// モデルによっては disabled が不可(400)なので、その場合は thinking無しで再試行する。

// system は配列(text block)にして prompt caching を効かせる。
// 電話は多ターンで同じシステムプロンプトを毎回送るため、2ターン目以降の入力処理が速く・安くなる。
function splitForClaude(messages: ChatMessage[]): {
  system: Anthropic.TextBlockParam[] | undefined;
  convo: { role: 'user' | 'assistant'; content: string }[];
} {
  const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const system: Anthropic.TextBlockParam[] | undefined = systemText
    ? [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }]
    : undefined;
  const convo = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  return { system, convo };
}

async function claudeComplete(messages: ChatMessage[], maxTokens: number): Promise<string | null> {
  if (!anthropic) return null;
  const { system, convo } = splitForClaude(messages);
  // Claude 5系は temperature 等の非既定値で400になるため指定しない。
  const base = { model: config.anthropic.model, max_tokens: maxTokens, system, messages: convo } as const;
  const extractText = (res: Anthropic.Message): string =>
    res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
  try {
    const res = await anthropic.messages.create({ ...base, thinking: { type: 'disabled' } });
    recordLlmSuccess('anthropic');
    return extractText(res);
  } catch (err1) {
    // thinking:disabled 非対応モデル(400)のときだけ thinking 無しで再試行。認証エラー等は再試行しない。
    const f = recordLlmFailure('anthropic', err1, 'claudeComplete');
    if (f.kind !== 'bad_request') return null;
    try {
      const res = await anthropic.messages.create({ ...base });
      recordLlmSuccess('anthropic');
      return extractText(res);
    } catch (err) {
      recordLlmFailure('anthropic', err, 'claudeComplete(retry)');
      return null;
    }
  }
}

// ストリーミング生成。トークンが届くたび onDelta を呼ぶ（音声は最初の数文字で喋り始められる＝合間が消える）。
// 返り値は生成し終えた全文。失敗時は null。
async function claudeStream(
  messages: ChatMessage[],
  maxTokens: number,
  onDelta: (text: string) => void,
): Promise<string | null> {
  if (!anthropic) return null;
  const { system, convo } = splitForClaude(messages);
  const base = { model: config.anthropic.model, max_tokens: maxTokens, system, messages: convo } as const;
  let emitted = false;
  const run = async (extra: Record<string, unknown>): Promise<string> => {
    const stream = anthropic!.messages.stream({ ...base, ...extra });
    let full = '';
    stream.on('text', (t: string) => { full += t; emitted = true; onDelta(t); });
    await stream.finalMessage();
    return full;
  };
  try {
    const out = await run({ thinking: { type: 'disabled' } });
    recordLlmSuccess('anthropic');
    return out;
  } catch (err) {
    const f = recordLlmFailure('anthropic', err, emitted ? 'claudeStream(途中で失敗)' : 'claudeStream');
    // 途中まで喋ってしまっていたら、二重発話を避けるため再試行しない。
    // thinking:disabled 非対応モデル(400)以外（認証エラー等）は再試行しても直らないので再試行しない。
    if (emitted || f.kind !== 'bad_request') return null;
    try {
      const out = await run({});
      recordLlmSuccess('anthropic');
      return out;
    } catch (err2) {
      recordLlmFailure('anthropic', err2, 'claudeStream(retry)');
      return null;
    }
  }
}

/**
 * 返答をストリーミング生成し、トークンごとに onDelta を呼ぶ（音声の合間を最小化）。
 * 返り値は全文。未設定/失敗時は null（呼び出し側でフォールバック）。
 */
export async function chatTextStream(
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  maxTokens = 220,
): Promise<string | null> {
  if (anthropicUsable()) {
    let emitted = false;
    const r = await claudeStream(messages, maxTokens, (t) => { emitted = true; onDelta(t); });
    // 失敗しても何も喋っていなければ、OpenAI/OpenRouter が使えるならそちらで返答する。
    if (r !== null || emitted || !openaiUsable()) return r;
  }
  // OpenAI/OpenRouter フォールバック（ストリーミング）。
  if (!openaiUsable()) return null;
  try {
    const stream = await openai!.chat.completions.create({
      model: config.openai.model,
      messages,
      temperature: 0.5,
      max_tokens: maxTokens,
      stream: true,
    });
    let full = '';
    for await (const chunk of stream) {
      const t = chunk.choices[0]?.delta?.content ?? '';
      if (t) { full += t; onDelta(t); }
    }
    recordLlmSuccess('openai');
    return full || null;
  } catch (err) {
    recordLlmFailure('openai', err, 'chatTextStream');
    return null;
  }
}

// ---- ツール利用（function calling）付きの会話 ----
export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}
export type ToolRunner = (name: string, input: any) => Promise<unknown>;

/**
 * ツール（空き確認・予約など）を使いながら返答をストリーミング生成する。
 * 1) モデルがツールを要求したら runTool を実行し結果を返して継続、
 * 2) ツール要求が無くなったら最終の返答（音声）を全文返す。
 * onDelta には音声で読み上げるテキストだけが届く（tool_use は読み上げない）。
 * Anthropic未設定時はツール無しのテキストストリームにフォールバック。
 */
export async function chatAgentStream(
  messages: ChatMessage[],
  tools: ToolSpec[],
  runTool: ToolRunner,
  onDelta: (t: string) => void,
  maxTokens = 400,
): Promise<string | null> {
  if (!anthropicUsable()) return chatTextStream(messages, onDelta, maxTokens);
  const { system, convo } = splitForClaude(messages);
  const msgs: Anthropic.MessageParam[] = convo.map((m) => ({ role: m.role, content: m.content }));
  let finalText = '';
  let spokeFiller = false;
  try {
    // 最大4ステップ（ツール→応答）までで打ち切り、無限ループを防ぐ。
    // 重要：ツールを呼ぶ「中間ターン」のテキスト（途中経過・独り言・ツール名・再試行の実況）は
    // 発話しない。各ターンのテキストはいったんバッファし、ツール要求が無い「最終ターン」のテキスト
    // だけをサニタイズして発話する。中間は固定の「少々お待ちください」だけを一度流す。
    for (let step = 0; step < 4; step++) {
      const stream = anthropic!.messages.stream({
        model: config.anthropic.model,
        max_tokens: maxTokens,
        system,
        messages: msgs,
        tools: tools as unknown as Anthropic.Tool[],
        thinking: { type: 'disabled' },
      });
      let stepText = '';
      stream.on('text', (t: string) => { stepText += t; }); // バッファのみ（まだ発話しない）
      const final = await stream.finalMessage();
      const toolUses = final.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      if (toolUses.length === 0) {
        // 最終ターン：内部用語を除去したうえで、ここだけ発話する。
        finalText = sanitizeSpeech(stepText);
        if (finalText) onDelta(finalText);
        break;
      }
      // end_call（通話終了）を含むターンは特別扱い：このターンのテキスト（お断り／お見送りの
      // 言葉）がそのまま締めになるので、発話してからツールを実行し、ループを打ち切る。
      const terminal = toolUses.some((t) => t.name === 'end_call');
      if (terminal) {
        finalText = sanitizeSpeech(stepText);
        if (finalText) onDelta(finalText);
        for (const tu of toolUses) {
          try { await runTool(tu.name, tu.input); } catch (e) { console.error('[llm] end tool failed:', e); }
        }
        break;
      }
      // 中間ターン：モデルのテキスト(stepText)は発話しない。
      // 処理に時間がかかるので、繋ぎの定型句だけ一度流す（無音回避）。
      if (!spokeFiller) { onDelta('少々お待ちください。'); spokeFiller = true; }
      // アシスタントのツール要求を会話に積む。
      msgs.push({ role: 'assistant', content: final.content });
      // 各ツールを実行し、結果をまとめて返す。
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        let out: unknown;
        try { out = await runTool(tu.name, tu.input); }
        catch (e) { out = { error: String(e) }; }
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
      }
      msgs.push({ role: 'user', content: results });
    }
    recordLlmSuccess('anthropic');
    return finalText || null;
  } catch (err) {
    recordLlmFailure('anthropic', err, 'chatAgentStream');
    // まだ発話していなければ、ツール無しで素直に返答を試みる
    // （認証エラー時は Anthropic を飛ばし、OpenAI/OpenRouter があればそちらで返答）。
    if (!spokeFiller && !finalText) return chatTextStream(messages, onDelta, maxTokens);
    return finalText || null;
  }
}

// 発話テキストの保険的サニタイズ：ツール名・内部識別子を含む文を除去する。
// 本来は中間ターンを発話しないことで防げるが、最終ターンに内部用語が混じった場合の保険。
// 数字→カタカナ（電話番号の読み上げ用）。TTSが数字を英語読みするのを防ぐ。
const DIGIT_KANA: Record<string, string> = {
  '0': 'ゼロ', '1': 'イチ', '2': 'ニー', '3': 'サン', '4': 'ヨン',
  '5': 'ゴー', '6': 'ロク', '7': 'ナナ', '8': 'ハチ', '9': 'キュウ',
};
// 全角数字→半角。
function toHalfWidthDigits(s: string): string {
  return s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}
// 電話番号らしい数字列（区切り含めて合計7桁以上）をカタカナ読みに変換する。
// 時刻・日付・金額（2桁程度、または「年/月/日/時/分/円」等が続くもの）は対象外。
function speakPhoneNumbers(text: string): string {
  // 数字と一般的な区切り（-, ー, 空白, 中黒, 括弧）からなる連続トークンを抽出。
  const token = /[0-9０-９][0-9０-９\-－−ー ・()（）]*[0-9０-９]/g;
  // 直後にこれらが続く数字は金額・数量・日時なので電話番号ではない＝変換しない。
  const counter = /^(円|万|億|千|年|月|日|時|分|秒|歳|才|番|号|台|件|人|点|個|キロ|km|kg|cc|cm|m|℃|度|%|％|丁目|番地)/;
  return text.replace(token, (m, offset: number, full: string) => {
    const after = full.slice(offset + m.length);
    if (counter.test(after)) return m; // 金額・数量・日時はそのまま
    const digits = toHalfWidthDigits(m).replace(/[^0-9]/g, '');
    if (digits.length < 7) return m; // 短い数字（時刻・金額等）はそのまま
    return digits.split('').map((d) => DIGIT_KANA[d] ?? d).join('・');
  });
}

function sanitizeSpeech(text: string): string {
  if (!text) return text;
  const internal = /(find_available_slots|book_appointment|find_appointment|cancel_appointment|reschedule_appointment|appointment_id|tool_use|ツールを(?:呼|実行)|ID指定|ID を指定|IDを指定|再試行|リトライ|パラメータ|関数)/i;
  // AIの内部判断・メタ説明を含む文も落とす（例「これは営業・勧誘と判断します」
  //「紛らわしい点はないので…終話します」等が声に出るのを防ぐ）。お客様向けの
  //「お断りしております」等は残す（「終話」「判断し」「紛らわし」はメタ専用語）。
  const meta = /(と判断し|判断します|判断しました|終話|紛らわし|営業・勧誘|営業や勧誘|勧誘の電話|お断りして(?:、)?(?:終話|対応)|丁寧にお断りし(?:て|ます)|ふりをし|ふりで|と思われ(?:ます|る)|の電話と|内部的に|システム上|次のように|以下のように)/;
  // 句点・改行で文に分割し、内部用語・メタ説明を含む文を落とす。
  const parts = text.split(/(?<=[。！？\n])/);
  const kept = parts.filter((s) => s.trim() && !internal.test(s) && !meta.test(s));
  let out = kept.join('').trim();
  // 電話番号の数字列をカタカナ読みに変換（英語発音の防止）。
  out = speakPhoneNumbers(out);
  // すべて落ちてしまった場合は安全な定型句にフォールバック（無言を避ける）。
  if (!out) return '承知しました。';
  return out;
}

/**
 * JSON応答を強制してチャット補完を呼ぶ。
 * 失敗や未設定時は null を返し、呼び出し側でフォールバックさせる。
 */
export async function chatJson<T>(messages: ChatMessage[], model?: string): Promise<T | null> {
  // --- Claude 優先 ---
  if (anthropicUsable()) {
    const msgs: ChatMessage[] = [
      ...messages,
      { role: 'system', content: '出力は必ず有効なJSONオブジェクトのみ。前後に説明文やコードブロック(```)を付けない。' },
    ];
    const text = await claudeComplete(msgs, 1024);
    if (text) return parseJsonLoose<T>(text);
    if (!openaiUsable()) return null; // Claude失敗時、OpenAI系があればそちらで再試行
  }
  // --- OpenAI/OpenRouter フォールバック ---
  if (!openaiUsable()) return null;
  const oa = openai!;
  const useModel = model ?? config.openai.model;
  try {
    const res = await oa.chat.completions.create({
      model: useModel,
      messages,
      temperature: 0.3,
      response_format: { type: 'json_object' },
    });
    const text = res.choices[0]?.message?.content;
    recordLlmSuccess('openai');
    if (!text) return null;
    return parseJsonLoose<T>(text);
  } catch (err) {
    const f = recordLlmFailure('openai', err, 'chatJson');
    if (f.kind === 'auth') return null; // キー無効は再試行しても直らない
    // 一部のOpenRouter無料モデル等は JSON モード(response_format)に非対応。
    // その場合は response_format なしで再試行し、本文からJSONを抽出する。
    try {
      const res = await oa.chat.completions.create({
        model: useModel,
        messages: [...messages, { role: 'system', content: '出力は必ず有効なJSONオブジェクトのみ。前後に説明文やコードブロックを付けない。' }],
        temperature: 0.3,
      });
      const text = res.choices[0]?.message?.content;
      if (text) { const v = parseJsonLoose<T>(text); if (v) { recordLlmSuccess('openai'); return v; } }
    } catch (err2) { recordLlmFailure('openai', err2, 'chatJson(retry)'); }
    return null;
  }
}

/** モデルが ```json ... ``` で包んだり前後にテキストを付けても、JSON部分を取り出して解析する。 */
function parseJsonLoose<T>(text: string): T | null {
  try { return JSON.parse(text) as T; } catch { /* try extract */ }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try { return JSON.parse(candidate) as T; } catch { return null; }
}

/** プレーンテキスト応答を返すチャット補完（チャットボット用）。未設定/失敗時は null。 */
export async function chatText(messages: ChatMessage[], model?: string): Promise<string | null> {
  if (anthropicUsable()) {
    const text = await claudeComplete(messages, 512);
    if (text !== null || !openaiUsable()) return text;
  }
  if (!openaiUsable()) return null;
  try {
    const res = await openai!.chat.completions.create({
      model: model ?? config.openai.model,
      messages,
      temperature: 0.5,
      max_tokens: 400,
    });
    recordLlmSuccess('openai');
    return res.choices[0]?.message?.content ?? null;
  } catch (err) {
    recordLlmFailure('openai', err, 'chatText');
    return null;
  }
}
