# Muse 引き継ぎプロンプト ― 自社会計ソフトを理解し、稼働レベルへ

> このファイルをそのまま Muse（担当AIエージェント）に渡してください。Muse はこれを
> 読み、コードベースを理解し、動作確認・デプロイ・運用までを担います。
> 原則：**このアプリは追加ライブラリ・ビルド工程ゼロ**です。npm install や
> バンドラは不要。壊さないこと、勝手に依存を足さないことを最優先に。

---

## 0. あなた（Muse）の役割と到達目標
1. **理解**：下記のアーキテクチャとファイルマップを読み、全体像を把握する。
2. **起動**：ローカルでアプリを開き、全画面が描画されコンソールエラー0であることを確認。
3. **検証**：同梱テスト（node＋ブラウザ）を実行し、全て緑であることを確認。
4. **デプロイ**：公開ブランチ `gh-pages` を最新化（手順は §9）。
5. **運用**：自動化（同期サーバー＋コネクタ or Supabase）をセットアップし、
   「稼働レベル」の受け入れ基準（§10）を満たす。
変更時は必ず「テスト→動作確認→コミット→プッシュ→gh-pages更新」の順で行うこと。

---

## 1. プロジェクト概要
- 発注者：**合同会社アイズ**（中古車オークション代行業）。
- 目的：freee のような**自社開発クラウド会計ソフト**。サーバー不要でブラウザ単体でも動く。
- 特徴：複式簿記・請求/見積・経費・消費税(インボイス)・固定資産・給与・決算/申告・
  **車両別損益（業態特化）**・AI監視・事業別会計・資金繰り可視化・PWA。
- 言語/UI：日本語。会計用語は日本の税務に準拠（税込経理、10%/8%、適格請求書 T+13桁など）。

## 2. リポジトリ / ブランチ / デプロイ
- リポジトリ：GitHub `AISCAMEL/-`。アプリ本体は **`accounting/`** ディレクトリ配下。
- 開発ブランチ：**`claude/in-house-accounting-software-gfm002`**（ここにコミット/プッシュ）。
- 公開ブランチ：**`gh-pages`**（`accounting/` の中身をルートに展開したもの。GitHub Pagesの配信元）。
  - リポジトリは多数のプロジェクトを各ブランチに同居させている。`main`/既定ブランチは別物(車サイト)。**既定ブランチを触らない**こと。
- コンテナ再クローンで作業ツリーが別ブランチ状態になることがある。作業前に必ず
  `git fetch origin <branch> && git rev-parse origin/<branch>` を確認し、必要なら
  `git checkout -B <branch> origin/<branch>` で復帰。`accounting/` が存在することを毎回確認。

## 3. アーキテクチャ原則（厳守）
- **素のJavaScript**。ビルドなし。`file://` で直接開いても動く。
- **ESモジュール不使用**。各ファイルは `window.A`（グローバル名前空間）に機能をぶら下げる。
  例：`A.util`, `A.db`, `A.store`, `A.reports`, `A.ui`, `A.app`, `A.accounts`,
  `A.sync`, `A.supa`, `A.audit`, `A.auth`, `A.setup`, `A.recurring`, `A.zip`, `A.demo`。
- 読み込み順は `index.html` の `<script>` の並び順が全て（依存は上から下へ）。新ファイルは
  依存元より後に `index.html` へ追加する。
- **IndexedDB**（DB名 `aizu_kaikei`、`DB_VERSION=7`）。全データはブラウザ内。
- **ハッシュルーター**：`A.ui.register('path', async (query)=>DOM)` で画面登録、`A.ui.go('path')` で遷移。
  `A.app.period()` が対象期間。描画関数は `queryParams()` を受け取る。
- DOM生成は `A.util.el(tag, attrs, children)`（`onclick`等はattrsのaddEventListener経由。
  inline onclick属性は使わない＝CSP対応）。外部CDN/フォント/eval/new Function は使わない（CSP厳守）。
- 追加の npm 依存を入れない。サーバー側コネクタも **Node標準モジュールのみ（依存ゼロ）**。

## 4. ファイルマップ（accounting/）
ルート：`index.html`（script読込順＋CSPメタ）, `manifest.json`+`sw.js`（PWA）, `README.md`,
`assets/`, `server/`, `tests/`。

**assets/js（コア）**
- `util.js`：`el`/`yen`/`parseYen`/`fmtDate`/`fiscalRange`/`inRange`/`uid`/`esc`/`checkInvoiceRegNo`（登録番号の法人番号チェックディジット検証）など。
- `db.js`：IndexedDBラッパ、`STORES`定義、`DB_VERSION`、`DEFAULT_SETTINGS`、`exportAll`/`importAll`、`seedIfEmpty`。**新ストア追加は版を上げ`STORES`に足すだけ（既存データ保持の追加マイグレーション）**。
- `store.js`：`A.store`（settings/accounts/partners/journals/invoices/assets/attachments/payslips/products/vehicles）。会計の計算やCRUD。
- `accounts.js`：既定勘定科目（コード体系 100〜600台）、`CATEGORIES`、`TAX_CATEGORIES`。
- `reports.js`：集計の中核。`statements`(BS/PL)・`trialBalance`・`ledger`・`taxSummary`・`taxReturnCalc`・`depSchedule`/`bookValueAt`・`vehiclePL`・`venueRanking`・`monthlyTrend`(cogs/gross含)・`cashTrend`・`breakdown`(勘定科目内訳)・`learnAccount`/`learnDept`(自動学習)・`watchdog`(AI監視エンジン)・`deptSummary`・`cashflow`・`advisor`。
- `ui.js`：`A.ui`。`register`/`go`/`renderRoute`/`queryParams`、`toast`/`modal`/`confirm`/`pageHead`/`table`/`periodBar`/`barChart`/`lineChart`。
- `app.js`：`A.app` 起動（init）。`NAV`（左メニュー定義）、起動時に セットアップウィザード→Supabaseログイン→定期請求自動発行→描画、PWA SW登録。
- `auth.js`：パスコードロック（SHA-256）。`sync.js`：自前サーバー同期クライアント。`supa.js`：Supabase(Auth+RLS)クライアント＋ログイン画面。
- `audit.js`：監査ログ記録。`payrolltax.js`：給与/源泉。`zip.js`：依存ゼロZIP生成。`demo.js`：デモデータ投入。

**assets/js/pages（画面・各自ルート登録）**
dashboard, assistant(AI会計相談), aiwatch(AI監視センター), search(横断検索), journal(仕訳帳),
expenses(経費・OCR), receipts(領収書まとめ取込), import(明細CSV/Webhook取込), invoices(請求/見積),
recurring(定期請求・自動発行), assets(固定資産/減価償却), vehicles(車両別損益＋仕入上限シミュレータ),
inventory(棚卸), payroll(給与), vouchers(証憑/電帳法), partners(取引先), monthly(月次推移),
departments(事業別損益), budget(予実), ledger(総勘定元帳), partnerledger(取引先元帳),
reports-page(trialbalance/statements), cashflow(compare=年度比較), cashforecast(資金繰り予測),
tax(消費税集計), opening(期首繰越), closing(決算), filing(申告サポート), efile(電子申告データ),
kessan-package(決算パッケージ＝PDF一括/CSV-ZIP), audit(訂正・削除履歴), settings(設定), setup(初期ウィザード), help(使い方)。

**server/（依存ゼロ・Node）**
- `server.js`：自前の最小同期サーバー。`/api/health`・`/api/pull`・`/api/push`(楽観ロック)・`/api/inbox`(+`/pull`)・`/api/ai`(LLMプロキシ)・`/api/ocr`(Vision抽出)。セキュリティヘッダ付き。
- `scheduler.js`：**ワンコマンド自動運用**。`.env`を読み、同期サーバー起動＋全コネクタをスケジュール実行。`--once`で各コネクタ一度実行。
- `setup.js`：`.env`生成と設定点検（`--systemd`でユニット出力）。`gmail-token.js`：Gmailの`refresh_token`取得補助（ローカルOAuth受け）。
- `.env.example`/`package.json`（start/once/setup/gmail-token/test）、`README.md`、`SUPABASE.md`、`supabase.sql`（台帳/メンバー/RLS/RPC）。
- `connectors/`：`_lib.js`(共通: HTTP/金額/カーソル/`pullSnapshot`/postInbox)、`pdfextract.js`(依存ゼロPDF復号 RC4/AESV2/AESV3)、`gmail.js`(USS精算メール→PDF金額読取→下書き)、`stock-alert.js`(長期在庫メール)、`monthly-report.js`(月次サマリメール)、`ai-watch.js`(AI監視アラートメール)、`stripe.js`/`square.js`/`paypal.js`(決済売上取込)、`test.js`(ユニットテスト)。

**tests/**：`run.js`（会計ロジックの回帰テスト、node）。

## 5. データモデル（DB_VERSION=7 / STORES）
settings(key), accounts(code), partners(id), journals(id; date索引), invoices(id; date索引),
assets(id), attachments(id; date/journalId索引), auditlog(id; ts索引), payslips(id; month索引),
products(id), vehicles(id)。
- 仕訳 journal：`{id,no,date,description,source,dept,vehicleId,lines:[{side:'debit'|'credit',account,tax,amount,memo}]}`。借方合計=貸方合計。
- `source`：manual/import/expense/invoice/depreciation/closing/payroll/inventory など。
- 事業別は `journal.dept`、車両別は `journal.vehicleId` で紐づけ。

## 6. 起動方法（ローカル確認）
- 最も簡単：`accounting/index.html` をブラウザで直接開く（`file://`でも動作）。
- HTTP配信（PWA/Service Worker確認時）：`cd accounting && python3 -m http.server 8080` → `http://localhost:8080/`。
- 初回は**初期セットアップ・ウィザード**が出る（データ空時）。確認作業では「スキップ」でよい。
- デモ投入：コンソールで `await A.demo.load()`（または設定→デモ投入）。合同会社アイズのサンプルが入る。

## 7. テスト（変更前後で必ず実行）
- 会計ロジック回帰：`node accounting/tests/run.js`（全件✅を確認）。
- コネクタ単体：`node accounting/server/connectors/test.js`（guessAmount/PDF復号など）。
- ブラウザ・スモーク（Playwright、ヘッドレス）：全ルートを巡回し**consoleエラー0**を確認する。
  - ブラウザのバイナリパスは環境で変わる。`find /opt/pw-browsers -name 'chrome-headless-shell' -o -name headless_shell` 等で解決し、`chromium.launch({executablePath})` で起動。無ければ `npm i playwright-core` をスクラッチ領域に入れて使う。
  - 手順：ページを開く→（モーダルがあれば「スキップ」）→`await A.demo.load()`→各 `location.hash='#/<route>'` を巡回→`main.content` にテキストが描画され、`pageerror`/`console error` が無いことを検証。
  - 代表ルート：dashboard, aiwatch, vehicles, invoices, receipts, kessan-package(=package), monthly, compare, cashforecast, settings, help。
- サーバー/コネクタのE2Eはモックで行う（例：モックのGmail送信/Supabase RESTを立て、`--once`やDRY_RUNで送信内容を検証）。実際の外部送信はしない。

## 8. バックエンド2系統（どちらでも可・併用可）
### A) 自前同期サーバー（server.js）
`cd accounting && node server/setup.js` → `server/.env` を編集（WORKSPACE/TOKEN をアプリの
「設定→クラウド同期」と一致）→ `node server/scheduler.js`（or `--once`）。cron不要。
### B) Supabase（Auth＋RLS・推奨：ログイン保護）
`server/SUPABASE.md` の手順。`server/supabase.sql` を Supabase SQL Editor で実行 → アプリ
「設定→クラウド（Supabase）」に Project URL と anon key を入力 → サインイン→台帳作成。
RLSで許可メンバーのみアクセス可。招待/削除はオーナーのみ。
- コネクタ（AI監視/在庫/月次）は `SUPA_URL`/`SUPA_SERVICE_KEY`/`SUPA_LEDGER` を設定すると
  Supabaseから直接読む（`_lib.pullSnapshot`）。**service_role キーはサーバー専用・絶対非公開**。

## 9. gh-pages デプロイ手順（変更を公開に反映）
開発ブランチへコミット＆プッシュ後、以下で `accounting/` の中身を `gh-pages` ルートへ展開：
```
cd /path/to/repo-root
git checkout --orphan _ghtmp && git rm -rf -q . 2>/dev/null
git archive <開発ブランチ>:accounting | tar -x
touch .nojekyll
git add -A && git commit -q -m "Update GitHub Pages deploy"
git branch -M _ghtmp gh-pages
git push -f -u origin gh-pages
git checkout -f <開発ブランチ>
```
※ GitHub Pages の有効化（Settings→Pages→Source=Deploy from a branch→`gh-pages`/root）は
**リポジトリ所有者の1クリックが必要**（APIは権限/環境により不可のことがある）。公開URLは
`https://aiscamel.github.io/-/`。

## 10. 「稼働レベル」受け入れ基準（これを満たしたら完了）
- [ ] ローカルで全ルートが描画、**コンソールエラー0**。
- [ ] `tests/run.js` と `connectors/test.js` が全件パス。
- [ ] 初期セットアップで会社名・期首・登録番号・（任意でロゴ/パスコード）が設定できる。
- [ ] バックエンド（AまたはB）で push/pull が成功し、別端末/再読込でデータが復元する。
- [ ] 請求書PDF・決算パッケージ（PDF一括/CSV-ZIP）が出力できる。
- [ ] 自動化：`scheduler --once` で在庫/AI監視/月次の送信がDRY_RUNで正しく生成される。
- [ ] `gh-pages` が最新、公開URLでアプリが開ける（Pages有効化後）。
- [ ] セキュリティ：CSP違反0、Supabase利用時はRLSで非メンバーが読めないことを確認。

### 稼働に必要な「人の操作」（Museでは代行不可・所有者に依頼）
1. GitHub Pages の有効化（上記）。
2. Supabase プロジェクト作成＋`supabase.sql`実行＋URL/anonキー取得。
3. Gmail等のOAuthクライアント作成（`gmail-token.js`でrefresh_token取得）、各種APIキー発行。
4. サーバー/スケジューラを常駐させるホスト（小さなVPS等）か、Supabase直読構成の選択。

## 11. 既知の注意点（ハマりどころ）
- コンテナ再クローンで作業ツリーが別状態になる→§2の復帰手順を先に。
- Playwright のブラウザパスは環境依存。ハードコードしない（毎回解決）。
- CSP が有効（`script-src 'self'`）。外部スクリプト/eval/inline onclick は動かない＝使わない。
- `server/.env` と `connectors/.*_cursor`、`data/` は Git 管理外（`.gitignore`）。秘密情報を絶対にコミットしない。
- 会計の正確性が最優先。税額や申告額は「概算」であり最終判断は税理士、という位置づけを壊さない。
- 破壊的変更（DB版/科目体系/同期スキーマ）は後方互換を保つ（追加マイグレーション・既存データ保持）。

## 12. 最初の60分の進め方（推奨）
1. §2で開発ブランチへ復帰、`accounting/` 確認。`git log --oneline -15` で最近の流れを把握。
2. `index.html` を開き、`A.demo.load()`→全ルート巡回でエラー0を目視。
3. `node tests/run.js` と `node server/connectors/test.js` を実行。
4. `reports.js`（集計の心臓部）と `store.js`・`db.js` を精読。次に `app.js`/`ui.js`。
5. バックエンドを1つ選び（まずはB=Supabase推奨）、`SUPABASE.md`通りに結線、push/pull確認。
6. §10のチェックリストを上から潰す。詰まったら所有者に「人の操作」を依頼。
7. 変更ごとに テスト→スモーク→コミット→プッシュ→gh-pages更新。

以上。不明点は憶測で埋めず、まずコードと各README（`server/README.md`, `server/SUPABASE.md`,
`server/connectors/README.md`）を根拠に進めること。
