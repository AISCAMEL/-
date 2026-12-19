// テナント（例：カーメル デモ）の登録・検証・応対評価スクリプト。運営（super_admin）専用。
//
//   npx tsx src/scripts/tenantSeed.ts <command> [--seed db/tenants/carmel-demo.json] [--eval db/tenants/carmel-demo-eval.json]
//
// command:
//   emit-sql    登録データから冪等SQL（db/tenants/<name>.sql）を生成する（ネットワーク不要）
//   check       本番の管理APIで同名テナントの有無を確認する（読み取りのみ）
//   register    管理APIで冪等に登録する（テナント作成→状態→設定→FAQ同期）。招待・番号登録はしない
//   verify      分離状態を確認する（件数のみ。電話番号0・ユーザー0・通知停止 など）
//   eval        管理APIの ai-test で評価ケースを流し、結果を JSON/Markdown に保存する
//   local-eval  ローカルで評価する（ANTHROPIC_API_KEY 等のLLM設定が必要。DB不要）
//
// 認証：環境変数 ADMIN_TOKEN（運営アカウントのログイントークン）を Authorization: Bearer で送る。
//       未設定なら Authorization を付けない（Claude Code の環境に保存したトークンはプロキシが付与する）。
//       トークンの値は表示・保存しない。
// 接続先：BACKEND_BASE_URL（既定 https://aioperator-backend-eks8.onrender.com）
import { writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import {
  loadJson, seedToSql, seedToContext, evaluateReply, historyOf,
  type TenantSeed, type EvalSuite, type EvalResult,
} from '../tenants/seedTenant.js';

const args = process.argv.slice(2);
const cmd = args[0] ?? 'help';
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const seedPath = resolve(opt('seed', 'db/tenants/carmel-demo.json'));
const evalPath = resolve(opt('eval', 'db/tenants/carmel-demo-eval.json'));
const BASE = (process.env.BACKEND_BASE_URL ?? 'https://aioperator-backend-eks8.onrender.com').replace(/\/+$/, '');

const seed = loadJson<TenantSeed>(seedPath);

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = (process.env.ADMIN_TOKEN ?? '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // 応答本文に秘密は含まれない想定だが、念のため短く切る。
    throw new Error(`${method} ${path} -> HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

/** 同名テナントの一覧（id・会社名・状態だけ）。 */
async function findMatches(): Promise<{ id: string; company_name: string; status: string }[]> {
  const list = await api<any[]>('GET', '/api/admin/tenants');
  return (list ?? [])
    .filter((t) => String(t.company_name ?? '').includes(seed.match.company_name_contains))
    .map((t) => ({ id: t.id, company_name: t.company_name, status: t.status }));
}

async function resolveTenantId(): Promise<string> {
  const m = await findMatches();
  if (m.length === 0) throw new Error(`「${seed.match.company_name_contains}」のテナントがありません。先に register を実行してください。`);
  if (m.length > 1) throw new Error(`「${seed.match.company_name_contains}」のテナントが ${m.length} 件あります（重複）。手で確認してください: ${m.map((x) => x.id).join(', ')}`);
  return m[0].id;
}

async function cmdCheck() {
  const m = await findMatches();
  console.log(JSON.stringify({ base: BASE, match: seed.match.company_name_contains, found: m }, null, 2));
}

async function cmdRegister() {
  const m = await findMatches();
  if (m.length > 1) throw new Error(`同名テナントが複数あります。登録を中止: ${m.map((x) => x.id).join(', ')}`);
  let id: string;
  if (m.length === 1) {
    id = m[0].id;
    console.log(`既存テナントを更新します: ${id}`);
  } else {
    // owner_email を渡さない＝ログインアカウント作成・招待メール送信をしない。
    const r = await api<any>('POST', '/api/admin/tenants', {
      company_name: seed.tenant.company_name, industry: seed.tenant.industry, plan: seed.tenant.plan,
    });
    id = r.tenant.id;
    console.log(`テナントを作成しました: ${id}（招待なし）`);
  }
  await api('PATCH', `/api/admin/tenants/${id}`, {
    company_name: seed.tenant.company_name, industry: seed.tenant.industry, plan: seed.tenant.plan,
    status: seed.tenant.status, memo: seed.tenant.memo ?? null, payment_status: seed.tenant.payment_status ?? 'none',
  });
  await api('PUT', `/api/admin/tenants/${id}/settings`, seed.settings);
  // FAQ 同期：同じ質問文は更新、無いものは追加。既存の他のFAQは消さない。
  const existing = await api<any[]>('GET', `/api/admin/tenants/${id}/faqs`);
  let created = 0, updated = 0;
  for (const [i, f] of seed.faqs.entries()) {
    const hit = (existing ?? []).find((e) => e.question === f.question);
    const body = { question: f.question, answer: f.answer, category: f.category ?? null, keywords: f.keywords ?? [], is_active: true, sort_order: i + 1 };
    if (hit) { await api('PUT', `/api/admin/tenants/${id}/faqs/${hit.id}`, body); updated++; }
    else { await api('POST', `/api/admin/tenants/${id}/faqs`, body); created++; }
  }
  console.log(JSON.stringify({ tenant_id: id, status: seed.tenant.status, faqs_created: created, faqs_updated: updated }, null, 2));
}

async function cmdVerify() {
  const id = await resolveTenantId();
  const iso = await api<any>('GET', `/api/admin/tenants/${id}/isolation`);
  const policy = iso?.settings?.ai_policy ?? {};
  const checks: [string, boolean][] = [
    ['電話番号が未登録（phone_numbers=0）', iso.phone_numbers === 0],
    ['ログインアカウントなし（app_users=0）', iso.app_users === 0],
    ['通知停止（ai_policy.notifications=off）', policy.notifications === 'off'],
    ['Slack Webhook 未設定', iso.settings?.has_slack_webhook === false],
    ['通知メール未設定', iso.settings?.has_notification_email === false],
    ['Googleカレンダー未連携（ID・トークンとも無し）', iso.settings?.has_google_calendar_id === false && iso.settings?.has_google_token === false],
    ['買取・査定（BUYMO型）ルールなし（assessment_rules=off）', policy.assessment_rules === 'off'],
    ['予約は希望受付のみ（booking=request_only）', policy.booking === 'request_only'],
    ['返答ガード有効（reply_guard=true）', policy.reply_guard === true],
    [`FAQ件数 >= ${seed.faqs.length}`, iso.faqs >= seed.faqs.length],
  ];
  const t = (await api<any>('GET', `/api/admin/tenants/${id}`))?.tenant ?? {};
  checks.push([`状態が ${seed.tenant.status}`, t.status === seed.tenant.status]);
  for (const [label, ok] of checks) console.log(`${ok ? 'OK ' : 'NG '} ${label}`);
  console.log(JSON.stringify({ tenant_id: id, status: t.status, counts: {
    phone_numbers: iso.phone_numbers, app_users: iso.app_users, faqs: iso.faqs, calls: iso.calls,
    notifications: iso.notifications, appointments: iso.appointments,
  } }, null, 2));
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
}

function report(results: EvalResult[], mode: string) {
  const pass = results.filter((r) => r.pass).length;
  const outDir = resolve(opt('out', 'db/tenants/eval-results'));
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${basename(seedPath, '.json')}-${mode}-${stamp}`;
  writeFileSync(resolve(outDir, `${name}.json`), JSON.stringify({ mode, base: mode === 'api' ? BASE : 'local', pass, total: results.length, results }, null, 2));
  const md = [`# 応対評価 ${mode} ${new Date().toISOString()}`, '', `合格 ${pass} / ${results.length}`, '',
    '| ID | 区分 | 判定 | ガード | 返答 |', '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.category} | ${r.pass ? '合格' : '不合格: ' + r.failures.join(' / ')} | ${r.guarded.join(',') || '-'} | ${r.reply.replace(/\|/g, '｜').replace(/\n/g, ' ')} |`)].join('\n');
  writeFileSync(resolve(outDir, `${name}.md`), md + '\n');
  console.log(`合格 ${pass} / ${results.length} → ${resolve(outDir, name)}.{json,md}`);
  for (const r of results.filter((x) => !x.pass)) console.log(`不合格 ${r.id} ${r.category}: ${r.failures.join(' / ')} :: ${r.reply}`);
  if (pass !== results.length) process.exitCode = 1;
}

async function cmdEval() {
  const suite = loadJson<EvalSuite>(evalPath);
  const id = await resolveTenantId();
  const results: EvalResult[] = [];
  for (const c of suite.cases) {
    const r = await api<any>('POST', `/api/admin/tenants/${id}/ai-test`, { message: c.message, history: historyOf(c) });
    results.push(evaluateReply(suite, c, String(r?.reply ?? ''), r?.guarded ?? []));
  }
  report(results, 'api');
}

async function cmdLocalEval() {
  const suite = loadJson<EvalSuite>(evalPath);
  const { tenantTestReply } = await import('../ai/testchat.js');
  const { llmEnabled } = await import('../ai/llm.js');
  if (!llmEnabled) throw new Error('LLMが未設定です（ANTHROPIC_API_KEY など）。ローカル評価にはLLMが必要です。');
  const ctx = seedToContext(seed);
  const results: EvalResult[] = [];
  for (const c of suite.cases) {
    const r = await tenantTestReply(ctx, historyOf(c), c.message);
    results.push(evaluateReply(suite, c, r.reply, r.guarded ?? []));
  }
  report(results, 'local');
}

function cmdEmitSql() {
  const out = resolve(dirname(seedPath), `${basename(seedPath, '.json')}.sql`);
  writeFileSync(out, seedToSql(seed, `db/tenants/${basename(seedPath)}`));
  console.log(`生成しました: ${out}`);
}

const commands: Record<string, () => unknown> = {
  'emit-sql': cmdEmitSql, check: cmdCheck, register: cmdRegister, verify: cmdVerify, eval: cmdEval, 'local-eval': cmdLocalEval,
};
const fn = commands[cmd];
if (!fn) {
  console.log('usage: npx tsx src/scripts/tenantSeed.ts <emit-sql|check|register|verify|eval|local-eval> [--seed <json>] [--eval <json>]');
  process.exitCode = cmd === 'help' ? 0 : 1;
} else {
  Promise.resolve(fn()).catch((err) => { console.error(String(err?.message ?? err)); process.exitCode = 1; });
}
