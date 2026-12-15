# Google Flow ショットリスト（IWASAWA SURF BASE）

最終更新：2026-12-15
上から順に優先度が高い順です。生成・ダウンロード後、**保存ファイル名のまま**このセッションに添付してください。
こちらで配置・軽量化・切り抜き位置の調整・`ready` の切り替えまで行います。

## 書き出しのお願い

- 比率：各ショットの「生成比率」で作成してください。Flow で選べない比率（3:2・21:9 など）は **16:9 で生成**して構いません。こちらでトリミングします。
- 解像度：**いちばん大きいサイズ**でダウンロード（アップスケール／2K があればそれ）。目安は長辺 2400px 以上。
- 形式：JPG 推奨（PNG でも可。こちらで変換します）。
- 1ショットにつき **2〜3案** あると、文字の重なりやスマホでの切り抜きを見て選べます（`home-hero_a.jpg`, `home-hero_b.jpg` のように末尾に記号）。
- 写り込みNG：文字・看板の文字・ロゴ・透かし・ブランド名入りのウェア、顔のアップ、発電所や煙突などの大型構造物。

## 共通スタイル（各プロンプトの先頭に付ける）

```
Photorealistic editorial photograph, high detail, natural colors. Iwasawa Beach in Hirono, Fukushima, Japan: a long, wide, east-facing sandy beach on the Pacific Ocean, backed by a dense coastal windbreak forest of Japanese black pine (kuromatsu) behind low dunes. Early morning, the sun low over the sea, soft golden side light and long gentle shadows. Color palette of deep navy and teal water, pale warm sand, clear sky fading from soft peach to light blue. Clean, calm but powerful waves with well-formed lines and white foam. All people are Japanese (East Asian) adults with natural black or dark brown hair, plain dark wetsuits without logos, seen small in the frame, from behind or in profile, no face close-ups. Unmistakably Japan — not Hawaii, California, Australia or Europe. Shot on a full-frame camera, 35mm or 70mm lens, crisp focus, subtle film-like tonality, not oversaturated. No text, no letters, no logos, no signage, no watermark.
```

## 受け入れ基準（こちらで配置前に確認します）

- 人物は日本人（顔のアップなし）／場所は岩沢海岸らしい長い砂浜・クロマツの防砂林・太平洋
- ヤシの木・洋風の建物や街並み・英語の看板・外国人風の人物が写っていたら配置しません
- 文字・ロゴ・ナンバープレート・透かしが読める場合も配置しません

## 共通ネガティブ（入力欄があれば）

```
text, letters, typography, captions, logo, brand name, watermark, signature, signboard, face close-up, portrait, distorted hands, extra limbs, deformed body, cartoon, illustration, 3d render, cgi, plastic look, oversaturated, HDR halo, lens flare overload, smokestack, power plant, factory, crowded beach, trash, palm trees, tropical vegetation, Western-style architecture, Caucasian people, blond hair, European or American street, English signage, lowres, blurry, jpeg artifacts
```

---

## P1（公開前に入れたい）

### 1. トップのヒーロー
- 用途：トップ ファーストビュー全面。中央に白い大見出し・ボタンが重なる。
- 生成比率：**16:9**（2560×1440 以上）
- 保存ファイル名：`home-hero.jpg`
- 構図メモ：スマホでは**中央やや右（横60%付近）**を縦長に切り抜きます。主役（サーファー・朝日）は画面の**中央〜やや右**へ。上下と左側は空・海の面で、文字が載るスペースに。
```
[共通スタイル] Wide establishing shot of Iwasawa Beach at sunrise, seen from the sand at a low angle. Long lines of clean waves rolling in from the deep navy-teal Pacific, the rising sun just above the horizon slightly right of center, golden light glittering on the water. A single surfer carrying a board walks toward the sea, small in the frame, just right of center, seen from behind. Calm, open sky across the upper third and smooth wet sand in the foreground, leaving quiet space for a headline. Hopeful, cinematic, premium.
```

### 2. OGP（SNS共有カード）のベース写真
- 用途：LINE・X・Facebook などで共有されたときのカード。こちらでロゴとサイト名を左側に合成します。
- 生成比率：**16:9**（こちらで 1200×630 に切り抜き）
- 保存ファイル名：`og-base.jpg`
- 構図メモ：**左半分は空と海の落ち着いた面**（文字を載せる）、主役の波は右半分。
```
[共通スタイル] Horizontal composition. On the right half, a clean peeling wave breaking from right to left with backlit spray glowing in the morning sun; a tiny surfer riding it in the distance. The left half is calm: smooth deep-teal water and soft pastel sky with plenty of empty space. Strong, simple, iconic, reads well as a small thumbnail.
```

### 3. 波情報（見出しカード）
- 用途：「岩沢海岸の波」ページの見出しカード背景。下側に白文字が重なる。
- 生成比率：**16:9**（2400×1350 以上）
- 保存ファイル名：`waves-hero.jpg`
- 構図メモ：横長カードに切り抜くため、**主役は縦方向の中央〜やや下**。上下が多少切れても成立する構図。
```
[共通スタイル] Medium-telephoto view across the surf zone at Iwasawa Beach: several sets of well-shaped waves lining up, offshore wind lifting fine spray off the crests, rich texture on the water surface. No people or only a few tiny surfers waiting in the lineup. Emphasis on swell lines, wave size and the sea's mood — the feeling of checking today's surf.
```

### 4. 全国サーフポイント（見出しカード）
- 用途：全国サーフポイントガイドの見出しカード背景。
- 生成比率：**16:9**
- 保存ファイル名：`spots-hero.jpg`
- 構図メモ：地図・ガイドの入口らしく、**高い位置からの俯瞰**。中央に寄せすぎず全体に情報量。
```
[共通スタイル] Elevated aerial view, about 60 meters high, looking down along a long Pacific coastline in the early morning: a curved sandy beach, parallel lines of white waves, deep navy water turning to bright teal over the sandbars, a coastal road and green pine trees behind the dunes. Sense of exploration and many surf points along the coast. No identifiable buildings in focus.
```

### 5. はじめての方へ（冒頭写真）
- 用途：「はじめての方へ」ページ冒頭の写真（文字は重ねない）。
- 生成比率：**16:9**（PCでは 21:9 に上下を切ります）
- 保存ファイル名：`start-cover.jpg`
- 構図メモ：主役は**画面の縦中央の帯**に収める（上下 15% ずつ切れても良いように）。
```
[共通スタイル] Warm, encouraging moment in knee-deep whitewater: a beginner lying on a big soft-top surfboard catches a small gentle wave while an instructor standing beside them gives a light push. Both seen from the side and slightly behind, faces not visible. Small, safe, friendly waves; soft morning backlight; joyful and reassuring. Wetsuits in plain dark colors without logos.
```

### 6. サーフィンスクール（見出しカード）
- 用途：講師一覧ページ「プロと、海へ。」の見出しカード背景。
- 生成比率：**16:9**
- 保存ファイル名：`school-hero.jpg`
- 構図メモ：人物は**中央〜やや左**（スマホは横40%付近で切り抜き）。
```
[共通スタイル] On the beach at the water's edge, an experienced surf instructor demonstrates the pop-up motion on a surfboard laid on the sand while two or three students in wetsuits watch and copy, seen from behind and the side, faces not visible. Morning light, waves breaking softly in the background. Professional, trustworthy, friendly atmosphere.
```

### 7. オンライン講座（見出しカード）
- 用途：オンライン講座ページの見出しカード背景。
- 生成比率：**16:9**
- 保存ファイル名：`courses-hero.jpg`
- 構図メモ：画面（タブレット）の中身は**ぼかすか、波の映像**に。文字やUIが読める画面はNG。
```
[共通スタイル] Indoor scene in a simple Japanese room — light wooden floor or tatami edge, shoji-style or plain white walls — with a large window looking out over the black-pine windbreak to the morning Pacific at Iwasawa. A young Japanese person, seen from behind or over the shoulder (no face), watches a blurred surf video on a laptop on a low wooden table; a folded plain wetsuit, a bar of surf wax and a cup of green tea or coffee beside it. Calm, studious "learning before you go" mood, soft daylight, navy-teal accents. No readable screen text or UI.
```

### 8. 周辺ガイド（見出しカード）
- 用途：周辺ガイド（泊まる・借りる・食べる）の見出しカード背景。
- 生成比率：**16:9**
- 保存ファイル名：`partners-hero.jpg`
- 構図メモ：看板・店名は**写さない**（文字が出たら不採用）。
- ※このショットは浜ではないため、**共通スタイルは付けず**、下の文をそのまま使ってください。
```
Photorealistic editorial photograph, early morning in a quiet rural Japanese coastal town in Hirono, Fukushima. A small Japanese-style wooden cafe / local shop with a noren-free plain entrance and a modest terrace, a compact Japanese kei car or minivan with a surfboard on its roof rack parked nearby, a Japanese person in a plain dark wetsuit carrying a board, seen from behind. A narrow asphalt road leads toward the Pacific, glimpsed through a windbreak of Japanese black pine; utility poles and tiled roofs typical of Tohoku. Warm low sunlight, deep navy and teal tones in the shadows and sky. Inviting, local, relaxed. No readable signs, no text, no logos, no license plates, no watermark.
```

---

## P2（公開後すぐ）

### 9. トップ「プロと、海へ。」帯の背景
- 用途：トップ中段の濃紺の帯（白文字が中央に重なる）。
- 生成比率：**16:9**（こちらで 21:9 程度の超横長に切り抜き）
- 保存ファイル名：`home-school-band.jpg`
```
[共通スタイル] Low-angle shot from the water: a surfer in a plain dark wetsuit paddling out through a line of whitewater toward the horizon, sun rays behind, droplets in the air. Subject small and centered, lots of water and sky around. Dramatic but calm, slightly darker exposure so white text over it stays readable.
```

### 10〜13. トップ「4サービス」カード（4枚セット）
- 用途：トップの4つのサービスカード上部の写真（各カード幅 約220〜360px）。
- 生成比率：**3:2**（なければ 16:9 で可）
- 4枚で色味・光をそろえてください（同じ朝・同じ浜の連作に見えるように）。

`service-learn.jpg`（学べる）
```
[共通スタイル] Close, friendly scene on the sand: a beginner practicing the pop-up on a soft-top board drawn on the beach, seen from the side, face not visible, gentle waves behind.
```
`service-rent.jpg`（借りられる）
```
[共通スタイル] A neat row of clean soft-top and fun-shape surfboards standing in a wooden rack on the beach, with plain dark wetsuits hanging beside them, morning sun from the side, no brand logos.
```
`service-access.jpg`（移動できる）
```
[共通スタイル] A compact car with two surfboards on its roof rack driving along a quiet coastal road, the Pacific visible beside it in the morning light, seen from a distance, license plate not visible.
```
`service-guide.jpg`（案内される）
```
[共通スタイル] A local surf guide standing at the water's edge pointing out to the lineup while a visitor holding a board listens, both seen from behind, waves and sunrise light ahead.
```

### 14. 私たちについて（冒頭写真）
- 用途：「私たちについて」冒頭の写真（文字は重ねない）。
- 生成比率：**16:9**
- 保存ファイル名：`about-cover.jpg`
```
[共通スタイル] Quiet dawn at Iwasawa Beach before anyone arrives: the first light on the horizon, soft blue hour colors turning gold, small clean waves washing onto smooth sand, a few footprints leading to the sea. Reflective, hopeful, a sense of the sea welcoming people back.
```

---

## P3（任意・余裕があれば）

### 15〜17. オンライン講座のカバー（現行の差し替え）
- 用途：講座一覧・講座詳細のカバー（16:9）。現在のデモ画像より高精細にしたい場合のみ。
- 生成比率：**16:9**
- 保存ファイル名：`course-beginner.jpg` / `course-prep.jpg` / `course-stepup.jpg`
```
course-beginner: [共通スタイル] A beginner standing in calm shallow water holding a soft-top surfboard, gentle small waves, bright reassuring morning light, seen from behind.
course-prep:     [共通スタイル] Top-down flat lay on light wood: a plain wetsuit, leash, surf wax, towel and a notebook neatly arranged, soft daylight, no text on any item.
course-stepup:   [共通スタイル] A surfer making a smooth bottom turn on the face of a chest-high wave, spray backlit by the morning sun, seen from the side at a distance.
```

> 周辺ガイドの店舗写真・講師の写真・広告バナーは、デモ表示専用です。本番では掲載店・講師・広告主の実写真を使うため、生成は不要です。

---

## 届いたあとの流れ（こちらで対応）

1. ファイルを `public/images/…` に配置（JPEG・長辺2560px以内に調整）
2. 切り抜き位置（スマホ／PC）を実機サイズの画面で確認して調整
3. `src/lib/images.ts` の `ready` を `true` に
4. OGP は `og-base.jpg` にロゴとサイト名を合成して `public/og.jpg` を作り直し
5. ビルド確認 → `iwasawa-surf-demo` にコミット → 本番デプロイ
