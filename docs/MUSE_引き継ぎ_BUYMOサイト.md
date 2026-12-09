# Muse 引き継ぎ資料一覧（BUYMO サイト・業務システム編）

BUYMO 車買取サイト＋業務システム（会員／加盟店／本部）の設計資料一式。
会社：合同会社アイズ（いわき市）／古物商 第25121A010859号／info@aisjaltd.com

> **重要**：BUYMOサイトの**実コード（`buymo.html`・`chatbot.js`・`hq*.html`・`portal-login.html` 等）は別リポジトリに分離済み**です。
> 本リポジトリ `AISCAMEL/-` に残るのは**設計ドキュメントと図**のみ。実装・改修は分離先リポジトリで行います。
> 業務ロジック（USS精算→料金→帳票→入金）は別紙 `docs/MUSE_引き継ぎ資料一覧.md` を参照。

---

## ① まず読む（全体像）
| ファイル | 内容 |
|---|---|
| **`docs/BUYMO_全体マップ.md`** | ページ一覧（公開/本部/加盟店）・認証・運用の起点。**最初にこれ** |

## ② 業務システム設計
| ファイル | 内容 |
|---|---|
| `docs/BUYMO_業務システム設計.md` | 会員／加盟店／本部の段階導入設計。スタック＝静的サイト＋GAS＋スプレッドシート＋Slack/LINE。GAS WebApp(doPost)の type 分岐（buymo/stepmail/register/case） |
| `docs/BUYMO_認証設計.md` | ログイン（portal-login→GAS）、role別ガード、セッショントークン(8h)、書き込みAPIのtoken検証 |
| `docs/BUYMO_チャットボットAI接続.md` | チャットボット（ルールベース＋AI自然応答）。ユーザー/加盟店モード切替、OpenRouter接続、12秒でルールベースへフォールバック |

## ③ 制作ガイド・図
| ファイル | 内容 |
|---|---|
| `docs/BUYMO画像差し替えガイド.md` | 画像スロット（hero等）の差し替え手順・推奨サイズ・形式 |
| `docs/buymo_wireframe.(svg/png)` | トップLPのワイヤーフレーム |
| `docs/buymo_layout_wireframe.(svg/png)` | レイアウト・ワイヤーフレーム |
| `docs/buymo_seo_mindmap.(svg/png)` | SEO設計マインドマップ |
| `docs/buymo_area_seo_structure.(svg/png)` | エリア×ジャンルのSEO構造 |

---

## 技術スタック（現状）と移行の注意
- 現状：**静的HTML＋GAS＋Googleスプレッドシート＋Slack/LINE**（`assets/js/*.js` にフロントロジック）。
- 認証：GASのJSONP/doGetベース、localStorageにセッション。本格運用時はサーバーサイド認証への移行を検討。
- チャットボット：`chatbot.js`（ルールベース）＋ GAS経由のAI。`OPENROUTER_API_KEY`/`OPENROUTER_MODEL` で有効化。
- **実コードは分離先リポジトリ**にあるため、Museに改修させる場合はそのリポジトリを渡すこと。本書の設計資料は仕様の根拠として併用する。

## USS精算（業務ロジック）との関係
- BUYMOの**料金プラン・利益分配・帳票・入金消し込み**の確定ロジックは
  `docs/MUSE_統合仕様書.md` ／ `docs/BUYMO_構成設計_利益5%と出品専用.md` ／ `gas/USS精算.gs` 側にある。
- 本書（サイト・業務システム編）と合わせて渡すと、Museが「集客サイト＋業務システム＋精算ロジック」を一体で把握できる。
