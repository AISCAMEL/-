# USS精算 → 加盟店請求：BUYMO 実装仕様（Muse 着手用）

本書は開発指示書（`USS精算_BUYMO連携_開発指示書.md`）の**実装レベル付録**です。
Muse がそのまま着手できるよう、スタック・DBスキーマ・コアロジック・API・画面・設定を具体化しています。

> 技術スタックは未指定だったため、業務適合性と開発容易性から既定を採用しました（下記）。
> 既存の `gas/USS精算.gs` が**ロジックの正**です。本書はそれを移植した形です。

---

## 0. 採用スタック（既定・変更可）

| レイヤ | 採用 | 理由 |
|---|---|---|
| フロント/API | **Next.js 14 App Router + TypeScript** | UIとサーバー処理を一体で実装、AI実装と相性良 |
| DB | **Supabase（PostgreSQL）** | RLS・ストレージ・定期実行が揃う |
| PDF復号 | **pdf-lib / qpdf（サーバー内）** | 精算書を外部に出さず復号 |
| PDFテキスト/表抽出 | **pdfjs-dist**（＋必要時OCR tesseract.js） | 2段ヘッダ対策に表抽出 |
| 請求書PDF生成 | **Puppeteer（HTML→PDF）** | `請求書_印刷サンプル.html` を雛形に流用 |
| ストレージ | **Supabase Storage** | 請求書PDF・入金CSVを保管 |
| 定期実行 | **Supabase Scheduled / Vercel Cron** | 取込・消込のスケジュール |

> PHP+Laravel+MySQL 等へ移す場合も、§2〜§4の論理は不変（純粋ロジックとSQLはほぼ流用可）。

---

## 1. 未確定事項の既定決定（「お任せ」により確定・あとで変更可）

| # | 項目 | 既定の決定 |
|---|---|---|
| 0 | **取引区分（買い/売り）** | 車両金額がご請求側=**購入**／お支払側=**出品**。購入は固定11,550のみ・加盟店へ全額立替請求、出品は固定＋粗利5%（§3）【第1593回/第954回で確定】 |
| 1 | 流札時の手数料 | **出品料(USS) ＋ 振込550 のみ**。落札11,000・粗利5%は付けない |
| 2 | 仕入れの入力元 | **手入力**（将来：BUYMO在庫/仕入データから自動補完） |
| 3 | 消費税 | 本部手数料は**税込**として扱い、請求書に**10%対象の税額を内訳表示**（インボイス対応・登録番号 T9380003004349 を印字） |
| 4 | USS会員口座 | BUYMOで**繰越・入金・支払・差引・次週繰越まで管理**（参照＋消込） |
| 5 | 帳票様式【確定】 | **買い＝御請求書**（加盟店→アイズ・見本 `docs/請求書_確定様式_インボイス.html`）／**売り＝出品精算書(お支払明細)**（アイズ→加盟店・見本 `docs/請求書_確定様式_出品精算_売り.html`）／**流札＝流札明細書(次週繰越)**（見本 `docs/請求書_確定様式_流札_次週繰越.html`）。ともにインボイス対応・精算書粒度・A4横 |
| 6 | 支払期限【確定】 | **発行日＋7日**（`INV_PAYMENT_DUE_DAYS=7`） |
| 7 | 前回繰越（不足）【確定】 | 前回請求の**未入金残額を今回請求へ自動加算**（入金消し込みの残額）。お支払金額合計＝今回ご請求＋前回繰越 |

---

## 2. DBスキーマ（PostgreSQL / Supabase）

```sql
-- 列挙
create type deal_kind     as enum ('購入','出品','流札');   -- 買い/売り/流れ
create type line_status   as enum ('成約','流札');
create type pay_status    as enum ('未請求','未入金','消込済');
create type invoice_pay   as enum ('未入金','入金済');
create type match_status  as enum ('消込済','未マッチ');

-- 加盟店マスタ（宛先＋連絡先＋振込先口座：売りのお支払いに使用）
create table partner (
  id          uuid primary key default gen_random_uuid(),
  code        text unique,                  -- 加盟店コード（例 P001）
  name        text not null unique,
  zip         text,
  address     text,
  title       text not null default '御中',
  contact     text,                         -- 担当者
  tel         text,
  email       text,
  bank_name   text,                         -- 振込先銀行（売り精算の支払先）
  bank_branch text,                         -- 支店
  acct_type   text,                         -- 預金種別（普通/当座）
  acct_no     text,                         -- 口座番号
  acct_name   text,                         -- 口座名義
  reg_no      text,                         -- インボイス登録番号（任意）
  tax_type    text not null default '課税',   -- 課税/免税（消費税を付すか判定）
  note        text,
  created_at  timestamptz not null default now()
);

-- 精算書（USS会員口座・1回分）
create table settlement (
  id               uuid primary key default gen_random_uuid(),
  member_no        text not null,                 -- U3472
  venue            text,                          -- USS新潟会場
  round            text,                          -- 第954回 9月大祭Part②
  settled_on       date,
  brought_forward  integer default 0,             -- 前週繰越
  uss_billed       integer default 0,             -- 今回ご請求(USSへ)
  uss_paid         integer default 0,             -- 今回お支払(USSから)
  net_settled      integer default 0,             -- 差引
  carried_forward  integer default 0,             -- 次週繰越
  source_msg_id    text unique,                   -- 取込元メール(冪等)
  created_at       timestamptz not null default now()
);

-- 精算明細（車両1台）
create table settlement_line (
  id             uuid primary key default gen_random_uuid(),
  settlement_id  uuid references settlement(id) on delete cascade,
  occurred_on    date,
  lot_no         text,                            -- 出品番号
  car_name       text,
  body_no        text,                            -- 型式+車体番号
  model_year     text,
  deal           deal_kind not null default '購入', -- 買い/売り/流れ（車両金額がご請求側=購入）
  status         line_status not null default '成約',
  vehicle_price  integer default 0,               -- 車両金額（買い=ご請求/売り=お支払）
  sale_price     integer default 0,               -- 成約金額（売り時のみ＝お支払車両金額）
  uss_shuppin    integer default 0,
  uss_seiyaku    integer default 0,
  uss_rakusatsu  integer default 0,               -- 落札料
  uss_recycle    integer default 0,               -- R預託金（非課税）
  uss_jizei      integer default 0,               -- 自税相当額
  uss_rikusou    integer default 0,               -- 陸送代
  uss_other      integer default 0,               -- その他
  tax            integer default 0,               -- 消費税(10%対象分)
  vehicle_total  integer default 0,               -- 車両分合計(税込)＝買い時の請求ベース
  partner_id     uuid references partner(id),     -- ★手入力
  purchase_cost  integer,                         -- ★手入力(仕入れ)
  gross_profit   integer,                         -- 自動
  fee_fixed      integer,                         -- 自動 11,550
  fee_royalty    integer,                         -- 自動 粗利5%
  fee_total      integer,                         -- 自動
  bill_amount    integer,                         -- 自動 加盟店請求額
  invoice_id     uuid,
  payment_status pay_status not null default '未請求',
  carry_forward  boolean not null default false,  -- 流札→次週繰越
  row_key        text unique,                     -- source_msg_id#lot_no 冪等
  raw_text       text,
  created_at     timestamptz not null default now()
);

-- 請求書
create table invoice (
  id               uuid primary key default gen_random_uuid(),
  no               text not null unique,          -- INV-YYYYMMDD-####
  subject          text,                          -- 件名(会場+回)
  partner_id       uuid references partner(id),
  issued_on        date not null default current_date,
  brought_forward  integer default 0,             -- 前週繰越(前週の流札繰越)
  fee_total        integer default 0,
  tax              integer default 0,             -- 内消費税(10%)
  bill_total       integer default 0,             -- ご請求合計(税込)
  pdf_path         text,                          -- Storage パス
  payment_status   invoice_pay not null default '未入金',
  created_at       timestamptz not null default now()
);

-- 入金消し込み
create table payment (
  id            uuid primary key default gen_random_uuid(),
  deposit_on    date,
  payer_name    text,
  amount        integer not null,
  invoice_id    uuid references invoice(id),
  diff          integer,
  status        match_status not null default '未マッチ',
  source_file   text,
  created_at    timestamptz not null default now()
);

create index on settlement_line(payment_status);
create index on settlement_line(partner_id);
create index on invoice(payment_status);
```

---

## 3. コアロジック（純粋関数・TypeScript）

`lib/uss/fees.ts` — **計算の正**。検証済み（成約47,000/仕入30,000 → 12,400）。

```ts
export const FEES = { rakusatsu: 11000, furikomi: 550, royaltyRate: 0.05 } as const;
export const FIXED = FEES.rakusatsu + FEES.furikomi;    // 11,550

/** 取引区分：精算書の車両金額がご請求側=買い / お支払側=売り */
export type Deal = '購入' | '出品' | '流札';

/** 売り（出品代行）：帳票＝お支払明細（アイズ→加盟店）。本部手数料＝固定(11,550)＋粗利×5%
 *  payIn    = 成約金額＋R預託金＋消費税（加盟店へ渡る受取原資・税込）
 *  ussCost  = 出品料＋成約料＋落札料＋消費税（加盟店負担のUSS実費・税込）
 *  payout   = payIn − ussCost − 本部手数料(税込) ＝ 加盟店へお支払いする額 */
export function calcSold(salePrice: number, purchaseCost: number, payIn: number, ussCost: number) {
  const gross = salePrice - (purchaseCost ?? 0);
  const royalty = Math.round(Math.max(gross, 0) * FEES.royaltyRate);
  const feeTotal = FIXED + royalty;                    // 本部手数料(税込)
  const payout = payIn - ussCost - feeTotal;           // 加盟店へのお支払額
  return { gross, royalty, fixed: FIXED, feeTotal, payout };
}

/** 買い（購入代行）【第1593回で確定】：粗利5%なし。加盟店へは車両代金＋USS実費＋固定11,550の全額 */
export function calcBuy(vehicleTotalInclTax: number) {
  // vehicleTotalInclTax = 車両金額+R預託金+自税+落札料+陸送代+その他+消費税
  const feeTotal = FIXED;
  return { fixed: FIXED, feeTotal, billAmount: vehicleTotalInclTax + FIXED };
}

/** 流札車：出品料(USS実費)＋振込550。落札・粗利5%なし → 次週繰越 */
export function calcRyusatsu(ussShuppin: number) {
  return { billAmount: (ussShuppin ?? 0) + FEES.furikomi, carryForward: true };
}

/** 税込金額から内消費税(10%)を算出（インボイス内訳用） */
export function innerTax10(amountInclTax: number) {
  return Math.round(amountInclTax - amountInclTax / 1.1);
}
```

`lib/uss/parse.ts` — 精算書テキストから**車両明細のみ**抽出（`parseUssText_` 移植）。

```ts
const SKIP = /(前回|繰越|入金|小計|合計|差引|御中|会員|登録番号|振込|口座|精算|以下当回|AA分|課税|税抜|消費税|ページ|ﾍﾟｰｼﾞ)/;

export type ParsedLine = {
  lotNo: string; carName: string; bodyNo: string; salePrice: number; raw: string;
};

export function parseSettlementText(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  const lines = (text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s) continue;
    const md = s.match(/^(\d{2}\/\d{2}\/\d{2})\s+(\d{3,6})\s+(.+)$/);  // 発生日+出品番号+残り
    if (!md || SKIP.test(s)) continue;
    const rest = md[3];
    const amts = [...rest.matchAll(/([0-9]{1,3}(?:,[0-9]{3})+|[0-9]{3,})/g)]
      .map(m => parseInt(m[1].replace(/,/g, ""), 10));
    if (!amts.length) continue;
    const salePrice = Math.max(...amts);               // お支払 車両金額＝最大
    const carName = (rest.match(/^([^\d,]+)/)?.[1] ?? "").replace(/\s+/g, " ").trim();
    let bodyNo = "";
    const mb = lines[i + 1]?.match(/([A-Za-z]{2,}[A-Za-z0-9\-]*)\s+([0-9]{5,7})/);  // 次行の型式+車体番号
    if (mb) bodyNo = `${mb[1]} ${mb[2]}`;
    out.push({ lotNo: md[2], carName, bodyNo, salePrice, raw: s });
  }
  return out;
}

/** 本文から会場・回・日付 → 件名 */
export function extractSubject(text: string): string {
  const t = text ?? "";
  const venue = (t.match(/USS[^\s　\n]*会場/)?.[0] ?? "").replace(/会場$/, "");
  const kai = t.match(/第\s*([0-9０-９]{1,5})\s*回\s*([^\n]{0,20})/);
  const d = t.match(/([0-9]{4})\s*年\s*([0-9]{1,2})\s*月\s*([0-9]{1,2})\s*日/);
  const kaiStr = kai ? `第${kai[1]}回 ${(kai[2] ?? "").trim()}` : "";
  const dateStr = d ? `(${d[1]}/${("0"+d[2]).slice(-2)}/${("0"+d[3]).slice(-2)})` : "";
  return [venue, kaiStr, dateStr].filter(Boolean).join(" ").trim();
}
```

---

## 4. サーバー処理（API / Server Actions）

```
app/api/uss/ingest/route.ts   POST  … メール取込→復号→パース→settlement/line upsert
app/api/invoices/generate     POST  … 件名×加盟店で請求書＋PDF生成
app/api/payments/reconcile    POST  … 入金CSV取込→金額一致で突合
app/(dashboard)/…             画面（§5）
```

### 4.1 取込 `ingestSettlements()`
1. 新着メール取得（差出人/件名フィルタ、処理済みフラグで冪等）
2. 添付PDFを `U3472` で復号 → テキスト/表化
3. `extractSubject` で件名、`parseSettlementText` で明細
4. `settlement`（source_msg_id）と `settlement_line`（row_key=source_msg_id#lot_no）を upsert
5. 既定 status は成約。流札判定は「成約金額なし＋出品料のみ」で `流札`＋`carry_forward=true`

### 4.2 手数料再計算（明細保存時トリガ or Server Action）
```ts
// partner_id / purchase_cost 更新時
if (line.status === '成約') {
  const r = calcSold(line.sale_price, line.purchase_cost ?? 0);
  update(line, { gross_profit:r.gross, fee_royalty:r.royalty, fee_fixed:r.fixed,
                 fee_total:r.feeTotal, bill_amount:r.billAmount });
} else { // 流札
  const r = calcRyusatsu(line.uss_shuppin);
  update(line, { bill_amount:r.billAmount, carry_forward:true });
}
```

### 4.3 請求書生成 `generateInvoices()` 【確定様式】
1. 対象＝`partner_id`（と売り時は `purchase_cost`）入力済み かつ `invoice_id` 未設定の明細
2. `件名 × partner` でグループ化、Invoice 採番（INV-YYYYMMDD-####）
3. **支払期限 ＝ 発行日＋7日**（`INV_PAYMENT_DUE_DAYS`）
4. **前回繰越（不足）**：当該加盟店の前回請求の未入金残額を取得し、お支払金額合計に加算
   `お支払金額合計 = 今回ご請求(税込) + 前回繰越`
5. **確定様式（適格請求書）で描画**：見本 `docs/請求書_確定様式_インボイス.html` をテンプレートに値差し込み
   → Puppeteer で **A4横** PDF → Storage 保存 → `invoice.pdf_path`
   - 明細は**USS精算書と同粒度**（車両代金/R預託金/自税相当額/出品料/成約料/落札料/陸送代/その他/委託手数料）、**1台2行（税抜＋内消費税）**
   - **消費税区分**：10%対象（税抜・消費税）／非課税（R預託金）／税込合計
   - ヘッダに**登録番号 `INV_REG_NO`（T9380003004349）・支払期限**を印字
6. 明細へ `invoice_id` 刻印、`payment_status='未入金'`

> 税計算：委託手数料11,550は**税込**（内消費税＝round(11,550−11,550/1.1)=1,050）。
> 10%対象税抜 ＝ 車両代金+自税+出品料+成約料+落札料+陸送代+その他+委託手数料(税抜)。R預託金は非課税。

### 4.4 入金消し込み `reconcile(csv)`
1. 銀行CSVを取込（列揺れ吸収：日付/振込人/入金額）
2. 未入金 invoice の `bill_total` と**金額一致**（許容誤差設定可）で突合
3. 一致 → `payment(消込済)` 記録、`invoice.payment_status='入金済'`、該当 line も消込
4. 不一致 → `未マッチ`（要確認）

---

## 5. 画面（Next.js ルート）

| ルート | 画面 | 要点 |
|---|---|---|
| `/settlements` | 精算明細 | 加盟店・仕入れを入力→粗利5%・請求額をライブ計算（モックアップ準拠） |
| `/invoices` | 請求書 | 発行ボタン、一覧、PDFプレビュー/DL、入金状況チップ |
| `/payments` | 入金消込 | CSVアップロード、突合結果、手動マッチ補正 |
| `/uss-account` | USS会員口座 | 前週繰越/今回ご請求/今回お支払/差引/次週繰越 |
| `/partners` | 加盟店マスタ | 宛先情報 |

UIの見た目・配色・状態チップは、本セッションで作成したモックアップ／請求書PDFサンプルを基準にする。

---

## 6. 設定（環境変数）

```
USS_PDF_PASSWORD=U3472         # 精算書PDFパスワード（会員No.）
USS_FEE_RAKUSATSU=11000
USS_FEE_FURIKOMI=550
USS_ROYALTY_RATE=0.05
USS_MAIL_FROM=uss              # 差出人フィルタ
USS_MAIL_SUBJECT=精算          # 件名フィルタ
INV_ISSUER_* / INV_BANK_*      # 発行元・振込先（請求書印字）
```
※ パスワード・APIキー類は Supabase Secrets / Vault に保存（コードに直書きしない）。

---

## 7. 実装順序（マイルストーン）

1. DBスキーマ（§2）＋ 加盟店マスタ画面
2. コアロジック（§3）＋ 単体テスト（calcSold/parseSettlementText）
3. 取込API（§4.1）＋ 精算明細画面（仕入れ入力→ライブ計算）
4. 請求書生成（§4.3）＋ PDF（雛形流用）
5. 入金消込（§4.4）＋ USS会員口座サマリー
6. 流札→次週繰越の結線、スケジュール実行

各ステップの受け入れ条件は開発指示書 §7 を参照。
```
検証用データ：第954回 USS新潟 / 出品8573 ｱﾙﾄ / 成約47,000 / 仕入30,000 → 本部手数料12,400
```
