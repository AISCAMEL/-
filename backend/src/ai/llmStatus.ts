// LLM（Anthropic / OpenAI互換）の稼働状態を追跡する。
// - 失敗を種類（認証エラー/レート制限/過負荷/ネットワーク…）に分類して分かりやすくログ出力
// - 認証エラー（APIキー無効）は再試行しても直らないので、一定時間そのプロバイダを使わない
//   （毎ターン失敗する呼び出しで通話の応答が遅れるのを防ぐ）
// - /health で状態を確認できるようにする（秘密値は一切含めない）

export type LlmProviderName = 'anthropic' | 'openai';
export type LlmFailureKind =
  | 'auth' | 'permission' | 'rate_limit' | 'overloaded' | 'bad_request' | 'not_found' | 'network' | 'other';

export interface LlmFailure {
  kind: LlmFailureKind;
  status: number | null;
  type: string | null;       // APIが返したエラー種別（例 authentication_error）
  message: string;           // 秘密値をマスクした短いメッセージ
  at: string;                // ISO8601
}

interface ProviderState {
  configured: boolean;
  verified: 'unverified' | 'ok' | 'failed';  // 起動時チェック or 実呼び出しの結果
  lastSuccessAt: string | null;
  lastFailure: LlmFailure | null;
  authBrokenUntil: number;    // epoch ms。これより前は認証エラーとしてスキップ
}

// 認証エラー後にそのプロバイダを使わない時間。キー差し替え＝再デプロイ（プロセス再起動）で解除される。
// 万一の一時的な401に備え、時間経過で1回だけ再試行する。
export const AUTH_BACKOFF_MS = 5 * 60 * 1000;
// 同種のエラーログを連続で大量に出さないための間隔。
const LOG_INTERVAL_MS = 60 * 1000;

const state: Record<LlmProviderName, ProviderState> = {
  anthropic: blank(),
  openai: blank(),
};
const lastLoggedAt: Record<string, number> = {};

function blank(): ProviderState {
  return { configured: false, verified: 'unverified', lastSuccessAt: null, lastFailure: null, authBrokenUntil: 0 };
}

export function setProviderConfigured(p: LlmProviderName, configured: boolean): void {
  state[p].configured = configured;
}

/** 秘密値（APIキーらしき文字列）をマスクする。 */
export function scrubSecrets(s: string): string {
  return s
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-***')
    .replace(/sk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{12,}/g, 'sk-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***');
}

/** SDKの例外を種類に分類する（Anthropic / OpenAI SDK とも status と error.type を持つ）。 */
export function classifyLlmError(err: unknown): LlmFailure {
  const e = err as any;
  const status: number | null = typeof e?.status === 'number' ? e.status : null;
  const type: string | null = e?.error?.error?.type ?? e?.error?.type ?? (typeof e?.type === 'string' ? e.type : null);
  const rawMsg: string = e?.error?.error?.message ?? e?.error?.message ?? e?.message ?? String(err);
  let kind: LlmFailureKind = 'other';
  if (status === 401 || type === 'authentication_error') kind = 'auth';
  else if (status === 403 || type === 'permission_error') kind = 'permission';
  else if (status === 429 || type === 'rate_limit_error') kind = 'rate_limit';
  else if (status === 529 || status === 503 || type === 'overloaded_error') kind = 'overloaded';
  else if (status === 400 || type === 'invalid_request_error') kind = 'bad_request';
  else if (status === 404 || type === 'not_found_error') kind = 'not_found';
  else if (status === null && /fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|socket|network|timed? ?out|Connection error/i.test(rawMsg)) kind = 'network';
  return { kind, status, type, message: scrubSecrets(String(rawMsg)).slice(0, 200), at: new Date().toISOString() };
}

const HINT: Partial<Record<LlmFailureKind, Record<LlmProviderName, string>>> = {
  auth: {
    anthropic: 'ANTHROPIC_API_KEY が無効です（期限切れ・削除・貼り間違い）。Render の環境変数を有効なキーに差し替えて再デプロイしてください。',
    openai: 'OPENAI_API_KEY が無効です。Render の環境変数を有効なキーに差し替えて再デプロイしてください。',
  },
  permission: {
    anthropic: 'APIキーにこのモデル/機能の利用権限がありません（ANTHROPIC_MODEL かキーの権限を確認）。',
    openai: 'APIキーにこのモデルの利用権限がありません（OPENAI_MODEL かキーの権限を確認）。',
  },
  not_found: {
    anthropic: 'モデルが見つかりません。ANTHROPIC_MODEL の値を確認してください。',
    openai: 'モデルが見つかりません。OPENAI_MODEL の値を確認してください。',
  },
};

/** 失敗を記録し、分類結果を返す。分かりやすいログを（間引きつつ）出す。 */
export function recordLlmFailure(provider: LlmProviderName, err: unknown, where: string): LlmFailure {
  const f = classifyLlmError(err);
  const s = state[provider];
  s.lastFailure = f;
  if (f.kind === 'auth') {
    s.verified = 'failed';
    s.authBrokenUntil = Date.now() + AUTH_BACKOFF_MS;
  }
  const key = `${provider}:${f.kind}`;
  const now = Date.now();
  if (!lastLoggedAt[key] || now - lastLoggedAt[key] > LOG_INTERVAL_MS) {
    lastLoggedAt[key] = now;
    const hint = HINT[f.kind]?.[provider];
    console.error(
      `[llm] ${provider} ${where} 失敗: kind=${f.kind} status=${f.status ?? '-'} type=${f.type ?? '-'} msg="${f.message}"` +
      (hint ? `\n[llm] 対処: ${hint}` : ''),
    );
  }
  return f;
}

export function recordLlmSuccess(provider: LlmProviderName): void {
  const s = state[provider];
  s.verified = 'ok';
  s.lastSuccessAt = new Date().toISOString();
  s.authBrokenUntil = 0;
}

/** 認証エラーで一時停止中か（キー無効のまま毎ターン呼ばない）。 */
export function isAuthBroken(provider: LlmProviderName, now: number = Date.now()): boolean {
  return state[provider].authBrokenUntil > now;
}

export function isAuthError(err: unknown): boolean {
  return classifyLlmError(err).kind === 'auth';
}

/** /health 用の状態（秘密値は含めない）。 */
export function llmHealth(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of ['anthropic', 'openai'] as const) {
    const s = state[p];
    if (!s.configured) continue;
    out[p] = {
      status: isAuthBroken(p) || (s.verified === 'failed' && s.lastFailure?.kind === 'auth')
        ? 'auth_error'
        : s.verified,
      last_success_at: s.lastSuccessAt,
      last_error: s.lastFailure
        ? { kind: s.lastFailure.kind, status: s.lastFailure.status, type: s.lastFailure.type, at: s.lastFailure.at }
        : null,
    };
  }
  return out;
}

/** テスト用：状態を初期化する。 */
export function resetLlmStatusForTest(): void {
  for (const p of ['anthropic', 'openai'] as const) {
    const configured = state[p].configured;
    state[p] = blank();
    state[p].configured = configured;
  }
  for (const k of Object.keys(lastLoggedAt)) delete lastLoggedAt[k];
}
