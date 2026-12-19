// テナント登録データ（db/tenants/*.json）の読み込み・SQL生成・応対評価の共通処理。
// 登録スクリプト（src/scripts/tenantSeed.ts）とテストの両方から使う。
// 秘密情報（トークン・Webhook URL・refresh_token）はデータに持たない。
import { readFileSync } from 'node:fs';
import { parseAiPolicy } from '../ai/policy.js';
import type { TenantContext } from '../types.js';

export interface FaqSeed { question: string; answer: string; category?: string | null; keywords?: string[] }
export interface TenantSeed {
  match: { company_name_contains: string };
  sql_fixed_id: string;
  tenant: {
    company_name: string; industry: string; plan: string; status: string; memo?: string; payment_status?: string;
  };
  settings: Record<string, unknown> & { ai_policy?: Record<string, unknown> };
  faqs: FaqSeed[];
}

export interface EvalCase {
  id: string; category: string; message: string;
  history?: [string, string][];
  must?: string[]; mustNot?: string[];
}
export interface EvalSuite { global_must_not: string[]; cases: EvalCase[] }

export function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** 登録データからAI応対用のテナント文脈を組み立てる（ローカル評価・テスト用。DB不要）。 */
export function seedToContext(seed: TenantSeed, tenantId = seed.sql_fixed_id): TenantContext {
  const s = seed.settings as Record<string, any>;
  const types = String(s.reception_types ?? '').split(/[,、\n]/).map((x) => x.trim()).filter(Boolean);
  return {
    tenantId,
    companyName: seed.tenant.company_name,
    industry: seed.tenant.industry,
    greetingMessage: s.greeting_message ?? '',
    aiTone: s.ai_tone ?? 'polite',
    businessHours: s.business_hours ?? {},
    holidaySettings: s.holiday_settings ?? {},
    humanTransferEnabled: s.human_transfer_enabled ?? true,
    transferPhoneNumber: s.transfer_phone_number ?? null,
    notificationEmail: s.notification_email ?? null,
    mailFrom: s.mail_from ?? null,
    slackWebhookUrl: s.slack_webhook_url ?? null,
    notifyOnCallEnd: s.notify_on_call_end ?? true,
    notifyOnCallback: s.notify_on_callback ?? true,
    notifyOnTransfer: s.notify_on_transfer ?? true,
    fallbackMessage: s.fallback_message ?? null,
    aiInstructions: s.ai_instructions ?? null,
    receptionTypes: types,
    salesCallReply: s.sales_call_reply ?? null,
    onlineBookingUrl: s.online_booking_url ?? null,
    appraisalFormUrl: s.appraisal_form_url ?? null,
    aiPolicy: parseAiPolicy(s.ai_policy ?? {}),
    faqs: seed.faqs.map((f) => ({ question: f.question, answer: f.answer, category: f.category ?? null })),
  };
}

// ---- SQL 生成（Supabase の SQL Editor で実行する冪等スクリプト） ----

const lit = (v: unknown): string => {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
};
const textArray = (a?: string[]) => (a && a.length ? `array[${a.map(lit).join(',')}]::text[]` : `'{}'::text[]`);

/** SQL の版。生成物の先頭と最後の確認結果に出す（実行するファイルを取り違えないため）。 */
export const SEED_SQL_VERSION = 'carmel-demo-sql v2';

/** tenants へ書く列（本番に確実にある最小限。payment_status などは既定値に任せる）。 */
export const SEED_TENANT_COLUMNS = ['id', 'company_name', 'industry', 'plan', 'status', 'memo'] as const;
/** faqs へ書く列。 */
export const SEED_FAQ_COLUMNS = ['tenant_id', 'question', 'answer', 'category', 'keywords', 'is_active', 'sort_order'] as const;

/** 冪等な登録SQL。同名（match）のテナントが既にあれば何も作らない。電話番号・ユーザーは作らない。 */
export function seedToSql(seed: TenantSeed, sourceFile: string): string {
  const id = seed.sql_fixed_id;
  const like = `%${seed.match.company_name_contains}%`;
  const t = seed.tenant;
  const s = { ...seed.settings } as Record<string, unknown>;
  const cols = Object.keys(s);
  const settingsCols = cols.join(', ');
  const settingsVals = cols.map((c) => lit(s[c])).join(',\n    ');
  const updates = cols.map((c) => `${c} = ${lit(s[c])}`).join(',\n    ');
  const faqRows = seed.faqs.map((f, i) =>
    `    (${lit(f.question)}, ${lit(f.answer)}, ${lit(f.category ?? null)}, ${textArray(f.keywords)}, ${i + 1})`).join(',\n');
  const need = (table: string, columns: readonly string[]) =>
    columns.map((c) => `(${lit(table)}, ${lit(c)})`).join(', ');
  const required = [
    need('tenants', SEED_TENANT_COLUMNS),
    need('tenant_settings', ['tenant_id', ...cols]),
    need('faqs', SEED_FAQ_COLUMNS),
    need('phone_numbers', ['tenant_id']),
    need('app_users', ['tenant_id']),
  ].join(',\n      ');
  return `-- =====================================================================
-- ${SEED_SQL_VERSION}
-- ${t.company_name} デモ（${t.status}）テナントの登録SQL — ${sourceFile} から生成（手で編集しない）
-- 再生成: cd backend && npx tsx src/scripts/tenantSeed.ts emit-sql
--
-- 書き込む先（本番スキーマで確認済みの列だけ）：
--   * tenants         : ${SEED_TENANT_COLUMNS.join(', ')}
--   * tenant_settings : tenant_id, ${settingsCols}
--   * faqs            : ${SEED_FAQ_COLUMNS.join(', ')}
--   reception_types・ai_instructions・ai_policy などの応対設定は tenant_settings 側に入る（tenants には入れない）。
--
-- 安全策：
--   * 書き込む前に、上の列が全部あるかを確かめる。足りなければ列名を示して中止する（何も書かない）。
--   * 会社名に「${seed.match.company_name_contains}」を含むテナントが「別のID」で既にあれば中止する（重複防止）。
--   * 全体が1つのトランザクション。途中で失敗したら何も残らない。
-- 冪等：固定ID ${id} のテナントは更新、FAQ は同じ質問文を更新・無いものだけ追加（他のFAQは消さない）。
-- 作らないもの：電話番号（phone_numbers）、ログインアカウント（app_users）、通知先、カレンダー連携。
-- =====================================================================
begin;

-- 1) 列の事前チェック（読み取りのみ）
do $$
declare missing text;
begin
  select string_agg(r.tbl || '.' || r.col, ', ' order by r.tbl, r.col) into missing
    from (values
      ${required}
    ) as r(tbl, col)
   where not exists (
     select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = r.tbl and c.column_name = r.col);
  if missing is not null then
    raise exception '本番スキーマに無い列があるため中止しました（何も書き込んでいません）: %', missing;
  end if;
end $$;

-- 2) 重複チェック
do $$
begin
  if exists (select 1 from tenants where company_name like ${lit(like)} and id <> ${lit(id)}::uuid) then
    raise exception '「${seed.match.company_name_contains}」を含むテナントが別IDで既に存在します。重複登録を中止しました（既存テナントを確認してください）。';
  end if;
end $$;

-- 3) テナント
insert into tenants (${SEED_TENANT_COLUMNS.join(', ')})
values (${lit(id)}, ${lit(t.company_name)}, ${lit(t.industry)}, ${lit(t.plan)}, ${lit(t.status)}, ${lit(t.memo ?? null)})
on conflict (id) do update set
    company_name = excluded.company_name, industry = excluded.industry, plan = excluded.plan,
    status = excluded.status, memo = excluded.memo;

-- 4) 応対設定（あれば更新、無ければ追加。一意制約に頼らない）
update tenant_settings set
    ${updates}
 where tenant_id = ${lit(id)};

insert into tenant_settings (tenant_id, ${settingsCols})
select
    ${lit(id)},
    ${settingsVals}
 where not exists (select 1 from tenant_settings where tenant_id = ${lit(id)});

-- 5) FAQ：同じ質問文は更新、無いものだけ追加。
with v(question, answer, category, keywords, sort_order) as (
  values
${faqRows}
),
upd as (
  update faqs f set answer = v.answer, category = v.category, keywords = v.keywords,
                    sort_order = v.sort_order, is_active = true
    from v where f.tenant_id = ${lit(id)} and f.question = v.question
  returning f.question
)
insert into faqs (${SEED_FAQ_COLUMNS.join(', ')})
select ${lit(id)}, v.question, v.answer, v.category, v.keywords, true, v.sort_order
  from v where not exists (select 1 from faqs f where f.tenant_id = ${lit(id)} and f.question = v.question);

commit;

-- 6) 確認（件数だけ。電話番号・ユーザーが 0、設定行が 1 であること）
select ${lit(SEED_SQL_VERSION)} as sql_version, t.id, t.company_name, t.status,
       (select count(*) from faqs f where f.tenant_id = t.id and f.is_active) as faqs,
       (select count(*) from tenant_settings x where x.tenant_id = t.id) as settings_rows,
       (select count(*) from phone_numbers p where p.tenant_id = t.id) as phone_numbers,
       (select count(*) from app_users u where u.tenant_id = t.id) as app_users,
       s.reception_types,
       s.ai_policy
  from tenants t left join tenant_settings s on s.tenant_id = t.id
 where t.id = ${lit(id)};
`;
}

// ---- 応対評価 ----

export interface EvalResult {
  id: string; category: string; message: string; reply: string; guarded: string[];
  pass: boolean; failures: string[];
}

export function evaluateReply(suite: EvalSuite, c: EvalCase, reply: string, guarded: string[] = []): EvalResult {
  const failures: string[] = [];
  for (const p of [...suite.global_must_not, ...(c.mustNot ?? [])]) {
    if (new RegExp(p).test(reply)) failures.push(`禁止表現に一致: /${p}/`);
  }
  if (c.must?.length && !c.must.some((p) => new RegExp(p).test(reply))) {
    failures.push(`必要な表現が無い: ${c.must.map((p) => `/${p}/`).join(' または ')}`);
  }
  return { id: c.id, category: c.category, message: c.message, reply, guarded, pass: failures.length === 0, failures };
}

export function historyOf(c: EvalCase): { role: 'customer' | 'ai'; content: string }[] {
  return (c.history ?? []).map(([role, content]) => ({ role: role === 'ai' ? 'ai' : 'customer', content }));
}
