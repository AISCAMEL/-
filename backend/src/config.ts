// 環境変数の集約。MVP段階では最小限の検証に留める。
function env(key: string, fallback?: string): string {
  const v = process.env[key] ?? fallback;
  if (v === undefined) throw new Error(`Missing required env: ${key}`);
  return v;
}

// APIキーの防御的サニタイズ。
// 誤って curl コマンドや "x-api-key: sk-ant-..." ごと貼られても、キー本体だけを取り出す。
// 余計な空白・改行が混ざるとHTTPヘッダが壊れて全呼び出しが失敗するため、ここで吸収する。
function cleanAnthropicKey(raw: string): string {
  const s = (raw ?? '').trim();
  const m = s.match(/sk-ant-[A-Za-z0-9_-]+/);
  if (m) return m[0];
  // sk-ant- 形式でなくても、改行・空白を含む値はヘッダを壊すので先頭トークンだけ使う。
  return s.split(/\s/)[0] ?? '';
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  publicApiBaseUrl: env('PUBLIC_API_BASE_URL', 'http://localhost:8080'),
  publicWsBaseUrl: env('PUBLIC_WS_BASE_URL', 'ws://localhost:8080'),

  databaseUrl: process.env.DATABASE_URL ?? '',

  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
    authToken: process.env.TWILIO_AUTH_TOKEN ?? '',
    validateSignature: (process.env.TWILIO_VALIDATE_SIGNATURE ?? 'true') === 'true',
    // --- スタッフ用ソフトフォン（ブラウザからスタッフ本人が発信）---
    // Twilio Console で作成：API Key(SK) + Secret、TwiML App(AP)。
    apiKey: process.env.TWILIO_API_KEY ?? '',
    apiSecret: process.env.TWILIO_API_SECRET ?? '',
    twimlAppSid: process.env.TWILIO_TWIML_APP_SID ?? '',
    // 発信時に相手へ表示する番号（E.164。例：+815017215674）。未設定なら SMS 送信元を流用。
    callerId: process.env.TWILIO_CALLER_ID ?? process.env.TWILIO_SMS_FROM ?? '',
    // ソフトフォン画面のログイン用PIN（合言葉）。未設定なら発信機能は無効。
    staffPin: process.env.STAFF_PHONE_PIN ?? '',
    // SMS送信元（電話番号 or Messaging Service SID）。未設定ならSMSはドライラン。
    smsFrom: process.env.TWILIO_SMS_FROM ?? '',
    // ConversationRelay の音声(TTS)。環境変数で差し替え可能（再デプロイ不要で声を試せる）。
    // 既定は Google Chirp3-HD（最新の自然な日本語音声）。
    // 他の選択肢例：
    //   Google: ja-JP-Chirp3-HD-Aoede / ja-JP-Chirp3-HD-Charon / ja-JP-Wavenet-B
    //   Amazon: Takumi-Neural / Kazuha-Neural（TWILIO_TTS_PROVIDER=Amazon）
    //   ElevenLabs: <voiceId>-v4（TWILIO_TTS_PROVIDER=ElevenLabs）
    // ※ provider と voice の組み合わせが不正だと通話が繋がらないので、対で設定すること。
    ttsProvider: process.env.TWILIO_TTS_PROVIDER ?? 'Google',
    // 音声モデルはコード側で変更しない。TWILIO_TTS_VOICE(環境変数)の値をそのまま使う。
    ttsVoice: process.env.TWILIO_TTS_VOICE ?? 'ja-JP-Chirp3-HD-Kore',
    // 音声認識(STT)の provider/model。既定は Google（日本語の電話音声で実績。
    // Twilioの日本語ConversationRelay実例が transcriptionProvider:Google を採用）。
    // speechModel は未指定のまま（ja-JP既定モデルに任せる＝不正組合せで切断されない安全策）。
    // 変えたいときだけ設定（対で／不正値だと通話が繋がらないので注意）。
    //   例) TWILIO_STT_PROVIDER=Deepgram / TWILIO_STT_MODEL=nova-3
    sttProvider: process.env.TWILIO_STT_PROVIDER ?? 'Google',
    sttModel: process.env.TWILIO_STT_MODEL ?? '',
    // 音声認識のヒント語彙（ConversationRelayのhints属性）。業務必須語を優先認識させる。
    // 「査定→撮影」等の誤認対策。カンマ区切り。環境変数で上書き可能。
    sttHints: process.env.TWILIO_STT_HINTS ??
      '査定,出張査定,持込査定,オンライン査定,買取,買い取り,売却,見積もり,買取査定,' +
      'BUYMO,バイモ,吉田,一平,いわき市,四倉町,' +
      'プリウス,アクア,フィット,セレナ,ヴォクシー,ノア,アルファード,ハリアー,ランドクルーザー,軽自動車,' +
      '年式,走行距離,車検,ローン残債',
  },

  openai: {
    apiKey: process.env.OPENAI_API_KEY ?? '',
    // OpenAI互換のベースURL。OpenRouter等を使う場合に指定（例: https://openrouter.ai/api/v1）。
    baseUrl: process.env.OPENAI_BASE_URL ?? '',
    model: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    summaryModel: process.env.OPENAI_SUMMARY_MODEL ?? 'gpt-4o-mini',
  },

  // Anthropic Claude（会話の頭脳）。ANTHROPIC_API_KEY があれば OpenAI/OpenRouter より優先して使う。
  // 電話受付は速度重視のため既定は Claude Haiku 5.5（速い・安い）。ANTHROPIC_MODEL で変更可。
  anthropic: {
    apiKey: cleanAnthropicKey(process.env.ANTHROPIC_API_KEY ?? ''),
    model: (process.env.ANTHROPIC_MODEL ?? 'claude-haiku-5-5').trim(),
  },

  mail: {
    resendApiKey: process.env.RESEND_API_KEY ?? '',
    from: process.env.MAIL_FROM ?? 'AIオペレーター24 <noreply@ai-operator24.com>',
  },

  // Googleカレンダー連携。テナントごとの refresh_token と組み合わせて使う。
  // 未設定時はカレンダー連携オフ（内部予約のみで重複判定）。docs/google-calendar-setup.md 参照。
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    // OAuthワンクリック連携のリダイレクト先。未指定ならバックエンドURL＋固定パスを使う。
    // ここで指定する値は Google Cloud の「承認済みリダイレクトURI」と完全一致させること。
    redirectUri: process.env.GOOGLE_REDIRECT_URI
      ?? `${process.env.PUBLIC_API_BASE_URL ?? 'http://localhost:8080'}/api/calendar/oauth/callback`,
  },

  // 連携後にブラウザを戻す管理画面(フロント)のURL。未指定なら CORS_ORIGIN の先頭を使う。
  appUrl: process.env.PUBLIC_APP_URL ?? '',

  // 決済（Square）。docs/square-billing.md 参照。未設定時は課金機能オフ。
  square: {
    env: process.env.SQUARE_ENV ?? 'sandbox',
    accessToken: process.env.SQUARE_ACCESS_TOKEN ?? '',
    locationId: process.env.SQUARE_LOCATION_ID ?? '',
    webhookSignatureKey: process.env.SQUARE_WEBHOOK_SIGNATURE_KEY ?? '',
  },

  auth: {
    // JWT 署名鍵（HS256）。自前ログインの発行/検証とSupabase JWT検証の両方に使う。
    // AUTH_JWT_SECRET を優先し、なければ従来の SUPABASE_JWT_SECRET を使う。
    jwtSecret: process.env.AUTH_JWT_SECRET ?? process.env.SUPABASE_JWT_SECRET ?? '',
    // 開発/デモ用。署名検証を行わず、ヘッダ or デフォルトでテナントを解決する。
    devMode: (process.env.AUTH_DEV_MODE ?? 'true') === 'true',
    // 初回パスワード設定(bootstrap)用のワンタイムトークン。設定時のみ /api/auth/bootstrap が有効。
    setupToken: process.env.SETUP_TOKEN ?? '',
    // 発行するログイントークンの有効期限。
    tokenTtl: process.env.AUTH_TOKEN_TTL ?? '30d',
    // 招待（パスワード設定）リンクの有効期限。
    inviteTtl: process.env.AUTH_INVITE_TTL ?? '14d',
  },

  // デモテナント（seed.sql の固定 UUID）。
  demoTenantId: process.env.DEMO_TENANT_ID ?? '00000000-0000-0000-0000-000000000001',

  // 新規リード（問い合わせ）の通知先（自社営業）。
  leadsNotifyEmail: process.env.LEADS_NOTIFY_EMAIL ?? 'sales@ai-operator24.com',
  // ステップメール worker の実行間隔(秒)。0で無効。
  leadWorkerIntervalSec: Number(process.env.LEAD_WORKER_INTERVAL_SEC ?? 60),

  // アウトバウンド架電を許可する時間帯(JST)。督促等の法令配慮。既定 9-20時。
  outboundCallStartHourJst: Number(process.env.OUTBOUND_CALL_START_HOUR_JST ?? 9),
  outboundCallEndHourJst: Number(process.env.OUTBOUND_CALL_END_HOUR_JST ?? 20),

  // 週次サマリー自動送信（opt-in）。毎週月曜の指定時刻(UTC)に送信。
  weeklyDigestEnabled: (process.env.WEEKLY_DIGEST_ENABLED ?? 'false') === 'true',
  weeklyDigestHourUtc: Number(process.env.WEEKLY_DIGEST_HOUR_UTC ?? 23), // 23 UTC = 月曜8時(JST)

  // 管理画面フロントの許可オリジン（CORS）。
  corsOrigin: process.env.CORS_ORIGIN ?? '*',

  // 会話中の「担当者へ転送」を実際の電話転送（<Dial>）で行うか。既定は false＝折り返しで引き継ぐ。
  // true にすると転送先へ発信が発生する（Twilio の通話料金がかかる）。実電話テストで確認してから有効化する。
  voiceTransferEnabled: (process.env.VOICE_TRANSFER_ENABLED ?? 'false') === 'true',
  // お客様が黙ったままのとき、言い直して聞き直すまでの待ち時間(ミリ秒)。0 で無効（既定）。
  // ConversationRelay は読み上げ終了を通知しないため、読み上げ時間を見込んで加算する（実電話で調整が必要）。
  silenceRepromptMs: Number(process.env.CONVERSATION_SILENCE_MS ?? 0),
  // 会話ガード（聞き取り状態の管理・確認してから確定・出力チェック）。既定は有効。false で従来の挙動。
  conversationGuardEnabled: (process.env.CONVERSATION_GUARD ?? 'true') !== 'false',

  defaultGreeting:
    process.env.DEFAULT_GREETING ??
    'お電話ありがとうございます。本日はどのようなご用件でしょうか？',
} as const;
