// 稼働監視用エンドポイント（/health・/ready）。
// 秘密情報の「値」は一切返さない。返すのは 設定の有無・稼働時間・バージョン・DB疎通だけ。
//
// /health … 生存確認（liveness）。DBも外部APIも叩かない＝軽い・無料。Render の healthCheckPath 用。
// /ready  … 受付可能か（readiness）。DBへ `select 1` を1回だけ投げ、必須設定の有無を判定する。
//           必須項目が欠けていれば 503。外部監視（GitHub Actions 等）はこちらを叩くと
//           「起きているが電話を受けられない」状態も検知できる。LLM/Twilio 等の課金APIは呼ばない。
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { dbEnabled, pingDb } from './db/index.js';
import { llmEnabled, llmProvider } from './ai/llm.js';

const startedAt = new Date();

let draining = false;
/** シャットダウン開始後は /health・/ready を 503 にする（新規着信を新しいインスタンスへ）。 */
export function setDraining(v: boolean): void { draining = v; }
export function isDraining(): boolean { return draining; }

function pkgVersion(): string {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    return String(JSON.parse(raw).version ?? 'unknown');
  } catch { return 'unknown'; }
}

/** デプロイ中のバージョン情報。Render は RENDER_GIT_COMMIT / RENDER_GIT_BRANCH を自動で入れる。 */
export function versionInfo(): Record<string, string | null> {
  const commit = process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? '';
  return {
    version: pkgVersion(),
    commit: commit ? commit.slice(0, 7) : null,
    branch: process.env.RENDER_GIT_BRANCH ?? process.env.GIT_BRANCH ?? null,
    service: process.env.RENDER_SERVICE_NAME ?? null,
    node: process.version,
  };
}

function uptime() {
  return {
    started_at: startedAt.toISOString(),
    uptime_sec: Math.round(process.uptime()),
  };
}

const isLocal = (u: string) => /localhost|127\.0\.0\.1/.test(u);

/**
 * 必須設定のチェック（値は見せず true/false だけ）。
 * required=true が1つでも false なら /ready は 503。
 */
export function configChecks(): Array<{ name: string; ok: boolean; required: boolean; hint: string }> {
  return [
    { name: 'llm_configured', ok: llmEnabled, required: true,
      hint: 'ANTHROPIC_API_KEY または OPENAI_API_KEY が未設定（AIが定型文しか話せない）' },
    { name: 'twilio_auth_token', ok: Boolean(config.twilio.authToken), required: true,
      hint: 'TWILIO_AUTH_TOKEN が未設定（署名検証で着信が403になる）' },
    { name: 'twilio_signature_validation', ok: config.twilio.validateSignature, required: false,
      hint: 'TWILIO_VALIDATE_SIGNATURE=false（なりすましWebhookを受け付ける）' },
    { name: 'database_configured', ok: dbEnabled, required: false,
      hint: 'DATABASE_URL 未設定＝デモモード（通話・予約が保存されない）' },
    { name: 'auth_production_mode', ok: !config.auth.devMode || !dbEnabled, required: true,
      hint: 'AUTH_DEV_MODE が true（既定値）のまま本番DBに接続している＝管理APIが認証なしで使える' },
    { name: 'auth_jwt_secret', ok: Boolean(config.auth.jwtSecret) || !dbEnabled, required: true,
      hint: 'AUTH_JWT_SECRET（または SUPABASE_JWT_SECRET）が未設定' },
    { name: 'public_api_base_url', ok: !isLocal(config.publicApiBaseUrl), required: false,
      hint: 'PUBLIC_API_BASE_URL が localhost のまま（着信時はリクエストから自動補正されるが、通知リンク等が壊れる）' },
    { name: 'cors_restricted', ok: config.corsOrigin !== '*', required: false,
      hint: 'CORS_ORIGIN が * （管理画面のドメインに限定推奨）' },
    { name: 'mail_configured', ok: Boolean(config.mail.resendApiKey), required: false,
      hint: 'RESEND_API_KEY 未設定（通話後のメール通知が送られない）' },
  ];
}

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (_req, reply) => {
    if (draining) reply.code(503);
    return {
      ok: !draining,
      status: draining ? 'draining' : 'up',
      db: dbEnabled ? 'connected' : 'disabled (demo mode)',
      llm: llmEnabled ? 'enabled' : 'disabled (fallback mode)',
      llm_provider: llmProvider,
      ...versionInfo(),
      ...uptime(),
    };
  });

  app.get('/ready', async (_req, reply) => {
    const db = await pingDb();
    const checks = configChecks();
    const failedRequired = checks.filter((c) => c.required && !c.ok).map((c) => c.name);
    const warnings = checks.filter((c) => !c.required && !c.ok).map((c) => c.name);
    if (db && !db.ok) failedRequired.push('database_reachable');
    const ok = !draining && failedRequired.length === 0;
    reply.code(ok ? 200 : 503);
    return {
      ok,
      status: draining ? 'draining' : ok ? 'ready' : 'not_ready',
      failed: failedRequired,
      warnings,
      db: db ?? 'disabled (demo mode)',
      checks: Object.fromEntries(checks.map((c) => [c.name, c.ok])),
      hints: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.hint}`),
      ...versionInfo(),
      ...uptime(),
    };
  });
}
