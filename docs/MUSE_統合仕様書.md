# USS精算 → 加盟店請求 自動化システム 統合仕様書（Muse 学習用・自己完結版）

本書は、合同会社アイズ の「USS精算書 自動取込 → 加盟店向け帳票 → 入金消し込み／BUYMO」システムの**完全仕様**です。
Muse はこの1本で全体を把握し、BUYMO（別リポジトリ）へ実装できます。既存の実装（ロジックの正）は
GitHub `AISCAMEL/-` の `gas/USS精算.gs`。本書の数値・式はすべて確定済み・検算一致です。

---

## 0. 前提・事業背景
- 事業者：**合同会社アイズ**（USSオークション会員 No. **U3472**）。フランチャイズ本部＋加盟店。
- USS＝中古車オークション会場（USS東京／USS新潟 等）。精算書はパスワード付きPDFで届く（パスワード＝会員No. U3472）。
- 本システムは「USS精算書の自動取込 → 手数料計算 → 加盟店向け帳票 → 入金消し込み」を自動化する。

---

## 1. 全体フロー
```
[1] USS精算書メール受信
      ↓ 差出人/件名フィルタ、処理済みラベルで冪等化
[2] 添付PDFを U3472 で自動開封（復号）→ テキスト/表(CSV)化
[3] パース：口座行を除外し「車両明細行」だけ抽出。会場・回・日付→件名
[4] 明細を保存（取引区分=買い/売り/流札、成約金額、USS各手数料）
      ↓ スタッフが「加盟店」「仕入れ」を入力（売り/BUYMO時）
[5] 料金プランに応じて手数料/分配を自動計算
[6] 件名×加盟店ごとに帳票PDFを生成 → 加盟店別フォルダに保存
[7] 銀行入金CSVと突合して入金消し込み。請求書控え・USS会員口座を管理
```

---

## 2. 用語
| 語 | 意味 |
|---|---|
| 精算書 | USS→アイズの口座精算（繰越/入金/成約/流札が混在） |
| 成約金額 | 車両の落札/成約価格（精算書の「車両金額」） |
| 買い（購入） | アイズがUSSで車を落札購入（車両金額が精算書「ご請求」側） |
| 売り（出品） | アイズが車をUSSで売却（車両金額が精算書「お支払」側） |
| 流札（流れ） | 出品したが売れず、出品料のみ発生 → 次週繰越 |
| 仕入れ | 加盟店/本部の車両原価（精算書に載らない。加盟店情報から転用 or 手入力） |
| 粗利/利益 | 成約金額 − 仕入れ（− 経費） |
| 本部手数料 | 本部（アイズ）の取り分 |

---

## 3. 料金プラン（4種・すべて確定）

| プラン | 対象 | 本部収益 | 加盟店 | 加盟店向け帳票 |
|---|---|---|---|---|
| **① 通常** | 通常の代行 | **固定 11,550円**（落札11,000＋振込550） | — | 御請求書／出品精算書 |
| **② 買取専用FC（BUYMO）** | 加盟店資金で買取→出品 | **11,550 ＋ 利益の5%**（固定は別途収受） | **利益の95%** | 精算書 |
| **③ 買い専用（購入代行）** | 落札購入の代行 | **価格帯別手数料のみ**（下表、利益5%・固定11,550は取らない） | — | 御請求書 |
| **④ 資金立替** | 本部が資金立替・個人仕入れ→出品 | **利益の65%** | **利益の35%** | 精算書 |

### 3.1 計算式（確定）
```
# 共通：利益（税抜）＝ 成約金額 − 仕入れ − 落札料 − 手数料 − 諸経費(オークション側)
#   経費ルール：オークション側の請求はそのまま／自社分は仕入れのみ（他は含めない）
#   陸送はオークション手配時のみ見積通りに計上

① 通常     ：本部手数料 = 11,550（固定）
② BUYMO    ：本部収益 = 11,550 + round(max(利益,0)×5%) ／ 加盟店 = max(利益,0) − round(max(利益,0)×5%)（≒95%）
③ 買い専用 ：手数料 = 価格帯別（下表）。利益5%・固定11,550は無し
④ 資金立替 ：本部 = round(max(利益,0)×65%) ／ 加盟店 = max(利益,0) − 本部（≒35%）

# 売り（出品）のお支払額（アイズ→加盟店）＝ (成約金額+R預託金+消費税) − USS実費(税込) − 本部手数料(税込)
# 買い（購入）の加盟店請求 ＝ 車両分合計(税込) + 固定11,550（全額立替請求）
# 流札の加盟店請求 ＝ USS出品料 + 振込550（落札11,000・粗利5%なし）→ 次週繰越（翌週の前週繰越へ）
```

### 3.2 買い専用：価格帯別手数料（料金一覧A-1準拠）
| 落札価格帯 | 手数料 |
|---|---|
| 〜50万円 | ¥39,800 |
| 50〜100万円 | ¥49,800 |
| 100〜150万円 | ¥59,800 |
| 150〜200万円 | ¥69,800 |
| 200〜300万円 | ¥79,800 |
| 300万円〜 | 落札価格の 3% |
- クラス別割増・預り金（軽/コンパクトは+¥0）は A-2 に準拠して適用。

### 3.3 コアロジック（TypeScript・移植の正）
```ts
export const FIXED = 11550;                 // 落札11,000 + 振込550
export const BUYMO_HQ_RATE = 0.05;          // BUYMO 本部=利益5%
export const ADVANCE_HQ_RATE = 0.65;        // 資金立替 本部=利益65%

export function profit(p:{sale:number;cost:number;rakusatsu?:number;ussFees?:number;other?:number}){
  return p.sale - p.cost - (p.rakusatsu??0) - (p.ussFees??0) - (p.other??0); // 税抜
}
// ① 通常
export const feeNormal = () => FIXED;
// ② BUYMO（本部=11,550+利益5%、加盟店=利益95%）
export function calcBuymo(prof:number){ const b=Math.max(prof,0),r=Math.round(b*BUYMO_HQ_RATE);
  return {hqRoyalty:r, hqTotal:FIXED+r, partnerShare:b-r}; }
// ③ 買い専用（価格帯別）
export function tieredBuyFee(price:number){ return price<=500000?39800:price<=1000000?49800:
  price<=1500000?59800:price<=2000000?69800:price<=3000000?79800:Math.round(price*0.03); }
// ④ 資金立替（本部65%/加盟店35%）
export function calcAdvance(prof:number){ const b=Math.max(prof,0),hq=Math.round(b*ADVANCE_HQ_RATE);
  return {hqShare:hq, partnerShare:b-hq}; }
```
**検算**：利益155,000 → ② 本部19,300/加盟店147,250 ／ ④ 本部100,750/加盟店54,250。
第1593回(買い) タント350,550+11,550=362,100 等、実精算書と一致。

---

## 4. 取引区分の判定
精算書の「車両金額」がどちら側に載るかで判定：
- **ご請求側に車両金額 → 購入（買い）**（例：第1593回）
- **お支払側に車両金額 → 出品（売り）**（例：第954回 出品8573 ｱﾙﾄ 成約47,000）
- **成約金額なし＋出品料のみ → 流札**

---

## 5. データモデル（PostgreSQL / Supabase）
```sql
create type deal_kind   as enum ('購入','出品','流札');
create type line_status as enum ('成約','流札');
create type pay_status  as enum ('未請求','未入金','消込済');

-- 加盟店マスタ（宛先＋連絡先＋振込先口座＋課税区分）
create table partner (
  id uuid primary key default gen_random_uuid(),
  code text unique, name text not null unique, zip text, address text,
  title text not null default '御中', contact text, tel text, email text,
  bank_name text, bank_branch text, acct_type text, acct_no text, acct_name text,
  reg_no text,                              -- インボイス登録番号
  tax_type text not null default '課税',    -- 課税/免税（消費税を付すか判定）
  note text, created_at timestamptz not null default now()
);

-- 精算書（USS会員口座・1回分）
create table settlement (
  id uuid primary key default gen_random_uuid(),
  member_no text, venue text, round text, settled_on date,
  brought_forward int default 0, uss_billed int default 0, uss_paid int default 0,
  net_settled int default 0, carried_forward int default 0,
  source_msg_id text unique, created_at timestamptz not null default now()
);

-- 精算明細（車両1台）
create table settlement_line (
  id uuid primary key default gen_random_uuid(),
  settlement_id uuid references settlement(id) on delete cascade,
  occurred_on date, lot_no text, car_name text, body_no text, model_year text,
  deal deal_kind not null default '購入', status line_status not null default '成約',
  vehicle_price int default 0, sale_price int default 0,
  uss_shuppin int default 0, uss_seiyaku int default 0, uss_rakusatsu int default 0,
  uss_recycle int default 0, uss_jizei int default 0, uss_rikusou int default 0,
  uss_other int default 0, tax int default 0, vehicle_total int default 0,
  partner_id uuid references partner(id),   -- 手入力
  purchase_cost int,                        -- 手入力（仕入れ）
  gross_profit int, fee_fixed int, fee_royalty int, fee_total int, bill_amount int,
  invoice_id uuid, payment_status pay_status not null default '未請求',
  carry_forward boolean not null default false, row_key text unique, raw_text text
);

-- 請求書/精算書（帳票）
create table invoice (
  id uuid primary key default gen_random_uuid(), no text not null unique,
  subject text, partner_id uuid references partner(id),
  issued_on date not null default current_date, due_on date,   -- 支払期限=発行+7日
  brought_forward_unpaid int default 0,                        -- 前回繰越(未入金)
  fee_total int default 0, tax int default 0, bill_total int default 0,
  pdf_path text, payment_status text not null default '未入金'
);

-- 入金消し込み
create table payment (
  id uuid primary key default gen_random_uuid(),
  deposit_on date, payer_name text, amount int not null,
  invoice_id uuid references invoice(id), diff int, status text not null default '未マッチ',
  source_file text
);
```

---

## 6. 処理パイプライン（実装手順）
1. **取込**：新着メール取得→添付PDFを U3472 で復号→テキスト/表化。`settlement`/`settlement_line` を upsert（row_key=源メールID#出品番号で冪等）。
2. **パース要点**：口座行（前回/繰越/入金/小計/合計/差引/AA分/課税/税抜/消費税）を除外。車両行＝「発生日(dd/dd/dd)+出品番号(3〜6桁)+車名…」。成約金額＝行内最大金額。車体番号(2行目英数字+6桁)を金額と誤認しない。会場/回/日付→件名。
3. **計算**：プラン（`FEE_PLAN`）と取引区分で §3 の式を適用。売り/BUYMO/資金立替は `purchase_cost`（仕入れ=加盟店情報から転用）入力後に確定。
4. **帳票生成**：件名×加盟店でグループ化、採番（INV-YYYYMMDD-####）、支払期限=発行+7日、前回未入金を前回繰越に加算。HTMLテンプレート（§7）→ HTML→PDF（Puppeteer）→ **加盟店別サブフォルダに保存**。
5. **入金消し込み**：銀行CSV（日付/振込人/入金額）を取込、金額一致で突合、`消込済`/`未マッチ` 更新。

---

## 7. 帳票仕様（確定・テンプレートは AISCAMEL/- の docs/請求書_確定様式_*.html）
共通：適格請求書（インボイス）対応、登録番号 **T9380003004349** 印字、A4、USS精算書と同粒度、1台2行（税抜＋内消費税）、支払期限/お振込予定＝発行＋7日、振込先 PayPay銀行 普通 3196378。

| プラン/区分 | 帳票 | 方向 | 内容 |
|---|---|---|---|
| 買い | 御請求書 | 加盟店→アイズ | 車両代金＋USS実費＋固定11,550 を全額請求 |
| 売り | 出品精算書 | アイズ→加盟店 | お支払＝(成約+R預託+税)−USS実費−本部手数料(固定+粗利5%) |
| 流札 | 流札明細書 | 加盟店→アイズ(翌週) | 出品料＋振込550 を次週繰越 |
| ② BUYMO | 精算書 | アイズ→加盟店 | **受取額と正当な内訳のみ**（取扱手数料に本部分を中立表記で集約） |
| ④ 資金立替 | 精算書 | アイズ→加盟店 | 販売・仕入れ立替・経費・利益・**加盟店取り分35%**（**本部分65%は非表示**） |

**表示原則（重要）**：加盟店向け書面は原則 **利益額・本部取り分・分配比率を出さない**。
②は「取扱手数料」に集約、④は加盟店35%と利益は表示するが本部65%は非表示。利益・分配の内訳は本部内部シートで管理。

---

## 8. 加盟店マスタ・保存
- 項目：加盟店コード/名称/〒/住所/敬称/担当者/TEL/メール/振込先(銀行・支店・種別・口座番号・名義)/登録番号/**課税区分**/備考。
- **消費税**：利益・分配は税抜で計算し、加盟店へは**税込**で支払/請求。**課税区分**（課税=付す／免税=付さない）で自動判定。例：取り分147,250→税込161,975。
- **仕入れ**：加盟店情報（在庫/出品データ）から転用して帳票に表記（都度手入力しない。無ければ手入力）。
- **保存先**：帳票PDFは出力フォルダ直下に**加盟店名サブフォルダ**を自動作成して保存（例 `USS請求書PDF/フロックス/INV-….pdf`）。

---

## 9. 設定（環境変数／Config）
```
USS_PDF_PASSWORD=U3472           # 精算書PDFパスワード（会員No.）
USS_MAIL_FROM=uss / USS_MAIL_SUBJECT=精算
FEE_PLAN = normal | buymo | buy_only | advance
FIXED_FEE=11550  BUYMO_HQ_RATE=0.05  ADVANCE_HQ_RATE=0.65
INV_PAYMENT_DUE_DAYS=7  INV_REG_NO=T9380003004349  INV_TAX_RATE=0.10
INV_ISSUER_* / INV_BANK_*        # 発行元・振込先（請求書印字）
PURCHASE_COST_SOURCE=partner     # 仕入れの取得元
```
発行元：合同会社アイズ／〒979-0204 福島県いわき市四倉町細谷字大町1番／TEL 050-1722-3365／FAX 0246-38-4643／登録番号 T9380003004349。
振込先：PayPay銀行 ビジネス営業部 普通 3196378 ／ ド）アイズ ダイヒョウシャイン ヨシダイッペイ。

---

## 10. 技術スタック（推奨）と連携点
| レイヤ | 採用 |
|---|---|
| フロント/API | Next.js 14 (App Router) + TypeScript |
| DB | Supabase (PostgreSQL) |
| PDF復号 | pdf-lib / qpdf（サーバー内で復号＝外部に出さない） |
| PDFテキスト/表抽出 | pdfjs-dist（必要時OCR） |
| 帳票PDF生成 | Puppeteer（HTML→PDF、テンプレート流用） |
| ストレージ | Supabase Storage（`partner/<加盟店>/` 配下に保存） |
| 定期実行 | Supabase Scheduled / Vercel Cron |
> PHP+Laravel+MySQL 等でも §3〜§7 の論理は不変（SQLとTSはほぼ流用可）。

---

## 11. 受け入れ条件・検証データ
1. 実精算書PDF（U3472）を取込み、車両明細のみ正しく抽出（口座行・車体番号を金額と誤認しない）。
2. プラン別に手数料/分配が自動計算される（§3.3の検算一致）。
3. 件名×加盟店ごとに帳票PDFを生成し、加盟店別フォルダに保存。
4. 流札→次週繰越、前回未入金→前回繰越が自動反映。
5. 銀行CSVと金額一致で入金消し込み。
```
検証：第954回(売り 8573 成約47,000)／第1593回(買い タント+スペーシア 925,370)／BUYMO利益155,000→本部19,300・加盟店147,250
```

---

## 12. 参照（AISCAMEL/- リポジトリ）
- ロジックの正：`gas/USS精算.gs` ／ 設定：`gas/Config.gs` ／ 手順：`gas/USS精算_手順.md`
- 開発指示書：`docs/USS精算_BUYMO連携_開発指示書.md`
- 実装仕様：`docs/USS精算_BUYMO実装仕様.md`
- 構成設計：`docs/BUYMO_構成設計_利益5%と出品専用.md`
- 帳票テンプレート：`docs/請求書_確定様式_*.html` ／ 本部内部：`docs/本部内部_利益分配シート_BUYMO.html`
- 加盟店マスタ記入：`docs/加盟店マスタ_記入テンプレート.csv`
