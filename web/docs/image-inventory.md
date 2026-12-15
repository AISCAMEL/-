# 画像・アイコン 棚卸し（IWASAWA SURF BASE）

最終更新：2026-12-15
差し替え口の定義は `src/lib/images.ts`、撮影（生成）指示は `docs/google-flow-shotlist.md`。

優先度：**P1** 公開前に入れたい／**P2** 公開後すぐ／**P3** 任意・デモ用

---

## 1. 写真スロット（新設・next/image 配線済み）

画像を `public` 配下の「置き場所」に置き、`src/lib/images.ts` の該当スロットの `ready` を `true` にすると反映されます。
未配置のあいだは、代替画像（あれば）か、これまでどおりのグラデーション表示のままです。

| 優先 | スロット | 表示場所 | 表示サイズ・比率 | 置き場所 | 未配置時 |
|---|---|---|---|---|---|
| P1 | `home-hero` | トップ ファーストビュー全面（文字を重ねる） | 全幅・スマホは縦長に切り抜き（約9:16）、PCは約16:9 | `/images/home/hero.jpg` | `/hero.png`（現行） |
| P1 | `waves-hero` | 波情報 見出しカード | 幅〜768px・高さ208〜240px以上（横長カード） | `/images/waves/hero.jpg` | グラデーション |
| P1 | `spots-hero` | 全国サーフポイント 見出しカード | 同上 | `/images/spots/hero.jpg` | グラデーション |
| P1 | `start-cover` | はじめての方へ 冒頭写真 | スマホ16:9／PC 21:9 | `/images/start/cover.jpg` | 非表示 |
| P1 | `school-hero` | サーフィンスクール（講師一覧）見出しカード | 横長カード | `/images/school/hero.jpg` | グラデーション |
| P1 | `courses-hero` | オンライン講座 見出しカード | 横長カード | `/images/courses/hero.jpg` | グラデーション |
| P1 | `partners-hero` | 周辺ガイド 見出しカード | 横長カード | `/images/partners/hero.jpg` | グラデーション |
| P1 | OGP | SNS共有カード（全ページ共通） | 1200×630 | ベース写真 `/images/og/og-base.jpg` → ロゴ・文字を合成して `/og.jpg` を作り直し | 現行 `/og.jpg` |
| P2 | `home-school` | トップ「プロと、海へ。」帯の背景 | 全幅・高さ約360px（超横長） | `/images/home/school-band.jpg` | グラデーション |
| P2 | `service-learn` | トップ 4サービス「オンラインスクール」カード上部 | 3:2（約220〜360px幅） | `/images/home/service-learn.jpg` | 非表示（文字だけのカード） |
| P2 | `service-rent` | 同「ギアレンタル」 | 3:2 | `/images/home/service-rent.jpg` | 非表示 |
| P2 | `service-access` | 同「移動サポート」 | 3:2 | `/images/home/service-access.jpg` | 非表示 |
| P2 | `service-guide` | 同「ローカルガイド」 | 3:2 | `/images/home/service-guide.jpg` | 非表示 |
| P2 | `about-cover` | 私たちについて 冒頭写真 | スマホ16:9／PC 21:9 | `/images/about/cover.jpg` | `/hero.png`（現行） |

実装メモ
- コンポーネント：`src/components/site-image.tsx`（`SlotFill`＝親いっぱいに敷く／`SlotImage`＝比率固定の枠／`PhotoCard`＝写真つき見出しカード）。
- `sizes` はスロットごとに設定済み（全幅は `100vw`、カードは `(min-width: 800px) 768px, calc(100vw - 32px)`）。
- ファーストビューの画像は `preload`（Next 16 で `priority` の後継）。それ以外は遅延読み込み。
- スマホ／PCで切り抜き位置を変えられます（`posMobile` / `posDesktop`、CSS の object-position）。
- 枠の大きさはCSSで先に確定するため、画像の読み込みでレイアウトがずれません（CLS対策）。
- 写真の上には濃紺→ティールのグラデーションを重ね、白文字の読みやすさを確保。

## 2. 既存の画像（現状維持・差し替えは任意）

| 優先 | ファイル | 使われている場所 | 実寸・形式 | 備考 |
|---|---|---|---|---|
| P1→置換 | `public/hero.png` | トップ・私たちについて（上記スロットの代替） | 1264×848（中身はJPEG） | 解像度が低め。`home-hero` が届いたら不要 |
| P1→置換 | `public/og.jpg` | OGP（全ページ） | 1200×630 JPEG | ベース写真が届いたら作り直し |
| P3 | `public/courses/beginner.png` `prep.png` `stepup.png` | 講座一覧（144×96）・講座詳細（16:9 全幅） | 1376×768（中身はJPEG） | デモ講座のカバー。本番の講座は管理画面で登録したカバーURLを表示 |
| P3 | `public/partners/*.png`（6枚） | 周辺ガイドのサンプル店舗（**デモモード時のみ**） | 1376×768（中身はJPEG） | 本番では掲載店の画像を使うため差し替え不要 |
| P3 | `public/instructors/*.png`（3枚） | 講師のサンプル（**デモモード時のみ**） | 1024×1024（中身はJPEG） | 本番は講師本人がアップロード |
| P3 | `public/ads/*.png`（3枚） | 広告枠のサンプル（**デモモード時のみ**） | 1584×672（中身はJPEG） | 本番は広告主の素材 |
| — | `public/shop/*.png`（6枚） | 画面では未使用（デモ商品データのみ） | 1200×1200 PNG | 削除候補 |

ユーザー投稿系（アバター `avatars` バケット、講座カバー、掲載店画像、広告）は Supabase などの外部URLのため `<img>` のまま。いずれも枠の大きさを固定しており、一覧の画像は遅延読み込みです。

## 3. アイコン・ロゴ（今回すべて刷新）

| 種類 | 以前 | いま |
|---|---|---|
| UIアイコン | 絵文字（🌊🗺️🏄🎓🛟🚗💬⭐⚠️🌡️☂️🌅 など）と記号が混在 | 自作の線画SVGセット `src/components/icons.tsx`（60種） |
| 天気 | 絵文字 | `WeatherIcon`（晴れ・くもり・霧・雨・雪・雷など、気象コードから自動選択） |
| 月齢 | 絵文字 🌑〜🌕 | `MoonIcon`（月齢から満ち欠けを描画） |
| 評価 | ★☆ の文字 | `Stars`（塗り／線のSVG星） |
| ロゴ | 文字だけのワードマーク | ロゴマーク（朝日＋巻き波）＋ワードマーク `src/components/brand.tsx` |
| favicon | 旧アイコン | `src/app/icon.svg`（ベクター）＋ `src/app/icon.png`（192） |
| ホーム画面アイコン | 旧アイコン | `src/app/apple-icon.png`（180・全面）、`public/icon-192.png`・`icon-512.png`（角丸）、`public/icon-maskable-512.png`（Android用・全面） |
| ロゴ原本 | — | `public/brand/logo-mark.svg`（角丸）、`public/brand/logo-mark-maskable.svg`（全面・余白つき） |

アイコンの決まりごと
- 24×24 の描画枠、線幅 1.75、線端・角は丸、色は文字色（`currentColor`）を継承。
- 星・再生・しずくのみ塗り（`filled`）に対応。
- 飾りとして文と並べるときは自動で `aria-hidden`。アイコン単独で意味を伝えるときは `label` を渡すと `role="img"` と読み上げ名が付きます。
- 文中の気持ちを表す絵文字（「〜しました🌊」など）は、文章の一部として残しています。

一覧：wave, swell, wind, tide, thermometer, droplet, umbrella, sunrise, sunset, sun, cloud-sun, cloud, fog, cloud-drizzle, cloud-rain, cloud-snow, cloud-lightning, alert, check-circle, check, info, lightbulb, sparkle, pin, map, home, surfboard, cap, book, lifebuoy, car, bed, utensils, chat, users, pen, handshake, question, mail, megaphone, beginner, island, menu, close, star, gift, clock, phone, calendar, lock, unlock, eye, play, coin, ruler, shirt, trend-up, trend-down, arrow-right, namisuke
