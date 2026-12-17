# 電話AI（AIオペレーター24 / カーコール24）引き継ぎ：動作確認 → 稼働まで

最終更新：2026-12-07

この資料だけで「現状の確認」→「残課題の切り分け」→「本番稼働」まで進められるようにまとめています。

---

## ⚠️ MUSE（テスト担当）への最重要指示：実電話テストは最小限に（費用がかかる）

**050-1721-5674 への発信テストは、毎回お金がかかります**（Twilioの通話料 ＋ 音声TTS/STT ＋ Claudeの従量課金）。やみくもに何度もかけないこと。

- **確認は「電話を使わない無料の方法」を最優先**：
  1. `/health`・`/ready` と 診断URL `/api/debug/scheduling?key=<DIAG_KEY>` を**ブラウザで開くだけ**（無料）。
  2. 会話の通し確認は、**サーバーのWSを直接叩くスクリプト（§2-3／電話不要・通話料ゼロ）**で行う。
- **実電話は「最終確認」だけ**。回数は **1〜2回**、各 **30秒程度** に留める。連続で何十回もかけない。
- **原因の切り分けも実電話は1回で十分**。1回かけたら診断URLの `ws_events` を読む（§3）。同じ確認のために何度もかけ直さない。
- Render を Starter（常時起動）にする前後の確認も、まずスクリプトと診断URLで。実電話は最後に1回。

> まとめ：**「ブラウザで診断URL」→「WS直接スクリプト」→（必要な時だけ）実電話1回**。この順を守れば費用はほぼゼロに抑えられる。

---

## 0. 結論（いまの状態）

- **バックエンド・AI会話・日程調整・DBは完全に正常**（直接テストで確認済み：WS接続→Claude応答→予約枠取得まで成功）。
- **残る唯一の問題**：実際の電話（Twilio）が、会話サーバー（WebSocket）まで届いていない。
  - 診断ログ `ws_events` が実通話で空のまま＝ConversationRelay が WS に接続できていない。
  - 症状：「お電話が少し遠いようです」「すぐ切れる」「通話が記録されない」。
- **声（Google Chirp3-HD）は正常**。声の問題ではなく「接続」の問題。
- → 下の「3. 残課題の切り分け」を実施すれば、原因（Twilio設定 or 無料プランのスリープ）が確定する。

---

## 1. システム構成（要点）

| 項目 | 値 |
|---|---|
| 電話番号 | **050-1721-5674**（Twilio 050 番号） |
| バックエンド | Render サービス `aioperator-backend` / URL: `https://aioperator-backend-eks8.onrender.com` |
| デプロイ | GitHubブランチ `claude/clever-franklin-1rc2cs` に push で自動デプロイ |
| 会話の頭脳 | Anthropic Claude（`ANTHROPIC_MODEL=claude-haiku-5-5`、`ANTHROPIC_API_KEY` は Render の環境変数） |
| 音声(TTS) | Google `ja-JP-Chirp3-HD-Kore`（`TWILIO_TTS_PROVIDER` / `TWILIO_TTS_VOICE` で変更可） |
| 認識(STT) | Google（`TWILIO_STT_PROVIDER`。未指定で既定） |
| DB | Supabase プロジェクト `aioperator24`（Pro・常時起動） |
| カレンダー | Google カレンダー連携済み（`carmelbuzzzzz@aisjaltd.com`） |
| デモ/本番テナントID | `00000000-0000-0000-0000-000000000001` |

### Twilio の音声Webフック（最重要・ここが怪しい）
Twilio Console → Phone Numbers → 050-1721-5674 → Voice Configuration：
- **A CALL COMES IN** = `Webhook` / **`https://aioperator-backend-eks8.onrender.com/api/twilio/incoming-call`** / **HTTP POST**
- 「Primary handler fails」欄ではなく、必ず **「A call comes in」** に設定すること。

---

## 2. 動作確認（まず現状を見る）

### 2-1. 健康チェック
ブラウザで開く：
```
https://aioperator-backend-eks8.onrender.com/health
```
期待：`{"ok":true,"db":"connected","llm":"enabled","llm_provider":"anthropic"}`
- `llm_provider` が `anthropic` でなければ、Render の `ANTHROPIC_API_KEY` を確認（値はキーのみ。curl文などを貼らない）。

### 2-2. 総合診断（これが主役）
ブラウザで開く：
```
https://aioperator-backend-eks8.onrender.com/api/debug/scheduling?key=<DIAG_KEY>
```
※ 2026-12-17 以降の版では、旧固定キーは廃止。Render の環境変数 `DIAG_KEY`（16文字以上のランダム値）を設定し、その値を使う（未設定なら404）。
返ってくるJSONの見どころ：
- `agent.ok=true` かつ `agent.tool_called="find_available_slots"` → **Claude＋日程調整ツールが動作**（サーバー側は正常）。
- `media` → 現在のTTS/STT設定。
- `twilio.publicApiBaseUrl` → 公開URL（localhost でも、コード側で自動補正するため通話自体はOK）。
- `recent_calls` → **直近の通話記録**。ここに「今かけた通話」が出るかが最重要。
- `last_call.turns` → 直近通話の文字起こし（STTが拾った内容＝聞き取り精度の確認）。
- `ws_events` → **着信〜WS処理の1ステップごとのログ**（下記）。

### 2-3. 【電話不要・通話料ゼロ】会話を通しで確認するスクリプト
サーバーのWSを直接叩いて、Claudeが応答するか・日程提案まで出るかを**電話をかけずに**確認できる。
開発者が `backend/` で実行：

```bash
cd backend && npm install   # 初回のみ（ws パッケージ用）
cat > wstest.mjs <<'JS'
import WebSocket from 'ws';
const ws = new WebSocket('wss://aioperator-backend-eks8.onrender.com/ws/conversation');
ws.on('open', () => {
  ws.send(JSON.stringify({ type:'setup', callSid:'WSTEST'+Date.now(), from:'+810000000000', to:'+815017215674' }));
  // 会話を進めたい場合は voicePrompt を順に送る
  setTimeout(() => ws.send(JSON.stringify({ type:'prompt', voicePrompt:'出張査定をお願いしたいです', last:true })), 2000);
});
let line='';
ws.on('message', d => { const m=JSON.parse(d.toString()); if(m.type==='text'){ if(m.last){console.log('AI>',line); line='';} else line+=m.token; } });
ws.on('error', e => console.log('ERR', e.message));
setTimeout(() => { try{ws.close()}catch{}; process.exit(0); }, 20000);
JS
node wstest.mjs
```
- `AI> はい、お車の買取のご相談ですね…` のように**AIが日本語で応答**すれば、サーバー側は完全正常。
- これで `recent_calls` にもテスト記録が残る（Twilio課金なし）。
- ※ 社内プロキシ環境では `https-proxy-agent` 経由にする必要がある場合あり。通常のPCでは上記のままでOK。

> **実電話の代わりにまずこれを使う。** 会話ロジック・プロンプト・日程調整の確認はすべて電話なしでできる。

---

## 3. 残課題の切り分け（原因を確定させる）

**手順：**
1. 上の診断URLを一度開く（サーバーを起こす）。
2. **050-1721-5674 に電話**して、何か話して切る。
3. もう一度診断URLを開き、`ws_events` を見る。

**読み方：**
- `incoming-call HIT to=+8150... from=+81...`（あなたの番号）が出る？
  - **出ない** → Twilio が届いていない＝**Twilioの音声Webフック設定ミス**（§1 の設定を直す）。
  - **出る** → Twilio は届いている。続けて…
- `ws OPEN (ConversationRelay connected)` が出る？
  - **出る** → 接続成功。会話は動くはず（`setup done callId=...` まで出ればDB記録もOK）。
  - **出ない**（incoming-call HIT はあるのに ws OPEN が無い）→ **ConversationRelay が WS に接続できていない**。主因候補：
    - Render 無料プランのスリープ（コールドスタート）で、WS接続のタイミングにサーバーが間に合っていない。
    - → **対処は §4（常時起動）**。

> 参考：開発者が WS を直接叩く検証（サーバー側は正常であることの確認）
> ```bash
> cd backend && node -e '...'   # wss://.../ws/conversation に setup/prompt を送ると Claude が応答する
> ```
> （この検証は 2026-12-07 に実施し、AIが日本語で正しく応答することを確認済み）

---

## 4. 稼働までの手順

### STEP 1. Tw音声Webフックを確定（§1 の設定）
- A call comes in = `https://aioperator-backend-eks8.onrender.com/api/twilio/incoming-call`（POST）。
- 設定後、§3 の手順で `incoming-call HIT` が出ることを確認。

### STEP 2. バックエンドを常時起動にする（電話回線には必須）
- Render 無料プランは一定時間で**スリープ**し、着信時のコールドスタートで通話が失敗しうる。
- **Render → aioperator-backend → Settings → Instance Type → Starter（約$7/月）** に変更。
- これでスリープが無くなり、着信が常に即応答できる。
- （暫定の無料策：外部の死活監視サービスで `/health` を5〜10分毎にpingして起こし続ける。ただし本番はStarter推奨。）

### STEP 3. テスト通話で通しで確認
- 050-1721-5674 に電話 →「出張査定をお願いしたい」。
- 期待挙動：用件ヒアリング（1問ずつ・復唱）→ **空き日時を2〜3件提案 → 仮予約**（Googleカレンダーにtentativeで登録）→ 日時・名前を復唱して締め。
- 診断URLの `recent_calls` に記録され、`last_call.turns` に会話が入ることを確認。

### STEP 4. 会話方針の調整（任意）
- 管理画面の「AI設定 → 追加指示」= DB `tenant_settings.ai_instructions`（最優先で従う）。
- 現在は「電話で受付→出張/オンラインは日程調整して仮予約、持込は来店日、電話概算は折り返し」方針で設定済み。

---

## 5. 声を「現実に近い声」に差し替える（最後の仕上げ）

接続が安定してから実施。環境変数のみで切替可能（コード変更不要）。

1. Render → aioperator-backend → Environment に設定：
   - `TWILIO_TTS_PROVIDER` = `ElevenLabs`
   - `TWILIO_TTS_VOICE` = `<ElevenLabsのvoiceID>-flash_v2_5`（低遅延モデル。日本語対応）
     - 日本語候補例（要確認・好みで選ぶ）：女性 `yPWBURQS57P0VcJh4deb` / 男性 `lHuO7jiPwSHOxWn1h1Fy`
   - ※ ElevenLabs は Twilio の標準TTSプロバイダ（別アカウント不要・従量課金 ≈ +$0.07〜0.08/分）。
2. Save → 再デプロイ → テスト通話。
3. **着信してすぐ切れる場合**は voice 値が不正。`TWILIO_TTS_VOICE` を削除すれば既定声に戻る（安全）。
   - コード側に安全ガードあり：provider と voice の不一致（Google系の声名が残っている等）は自動で無視し、切断を防ぐ。

---

## 6. トラブル時のチェックリスト

| 症状 | 見る場所 | 対処 |
|---|---|---|
| 「声が遠い」「すぐ切れる」「記録されない」 | `ws_events` | §3で切り分け。incoming-call HIT無し→Twilio設定、ws OPEN無し→常時起動(§4 STEP2) |
| AIが定型文しか返さない | `/health` の `llm_provider` | `anthropic` 以外なら `ANTHROPIC_API_KEY` を確認（キーのみ貼る） |
| 日程候補が出ない | `debug` の `slots` / `calendar` | 営業時間未設定でも既定10-19時で出る。Google連携は `calendar.google_connected` |
| 折り返しに倒れる | DB `ai_instructions` | 方針文を「その場で日程調整して仮予約」に更新 |

---

## 7. セキュリティ注意
- APIキー・Auth Token・DB接続文字列は**チャットや画面に貼らない**。各サービスの入力欄にのみ入力。
- 診断エンドポイント `/api/debug/scheduling` は一時的なもの。**本番確定後は削除**すること（`backend/src/server.ts` の該当ルート）。
- `ANTHROPIC_API_KEY` は過去に一度露出したため**ローテーション済み**（新しいキーを使用中）。
