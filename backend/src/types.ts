// ドメイン共通型。DB ENUM と一致させる。

export type CallCategory =
  | 'reservation' | 'inquiry' | 'pricing' | 'callback'
  | 'transfer' | 'complaint' | 'other';

export type ConversationState =
  | 'initial' | 'intent_detected' | 'inquiry_answering'
  | 'reservation_collect_datetime' | 'reservation_collect_name' | 'reservation_confirm'
  | 'callback_collect_name' | 'callback_collect_detail' | 'callback_confirm'
  | 'transfer_precheck' | 'transfer_ready' | 'complaint_escalation'
  | 'closing' | 'ended';

export interface ExtractedFields {
  customer_name: string | null;
  company_name: string | null;
  requested_datetime: string | null;
  request_detail: string | null;
  callback_requested: boolean;
  callback_number_confirmed: boolean;
}

// LLM がターンごとに返す出力契約（docs/ai-conversation.md §2）
export interface AiTurnResult {
  reply: string;
  intent: CallCategory;
  state: ConversationState;
  extracted: ExtractedFields;
  should_transfer: boolean;
  should_end_call: boolean;
  next_action: string | null;
  confidence: number;
}

// 通話終了後の要約契約（docs/ai-conversation.md §6）
export interface CallSummary {
  summary: string;
  category: CallCategory;
  customer_name: string | null;
  company_name: string | null;
  requested_datetime: string | null;
  request_detail: string | null;
  next_action: string | null;
  urgency: 'low' | 'normal' | 'high';
  sentiment: 'positive' | 'neutral' | 'negative';
  callback_requested: boolean;
  should_follow_up: boolean;
}

// テナント設定（DB tenant_settings の主要項目）
export interface TenantContext {
  tenantId: string;
  companyName: string;
  industry: string | null;
  greetingMessage: string;
  aiTone: string;
  businessHours: unknown;
  holidaySettings: unknown;
  humanTransferEnabled: boolean;
  transferPhoneNumber: string | null;
  notificationEmail: string | null;
  mailFrom: string | null;         // 送信元メール（テナントごと。未設定なら全体の既定）
  slackWebhookUrl: string | null;
  notifyOnCallEnd: boolean;
  notifyOnCallback: boolean;
  notifyOnTransfer: boolean;
  fallbackMessage: string | null;
  aiInstructions: string | null;   // 運営が自由に書く追加指示（AIの教育）
  receptionTypes: string[];        // 予約/受付の対応タイプ（例：画像査定/オンライン査定）
  salesCallReply: string | null;   // 営業・勧誘電話への返し方（既定あり）
  onlineBookingUrl: string | null; // オンライン査定の予約ページ（Google予約リンク等）
  appraisalFormUrl?: string | null; // ウェブ査定（ホームページの査定フォーム）のURL。24時間受付
  aiPolicy?: AiPolicy;              // テナントごとの応対方針（tenant_settings.ai_policy）。空なら従来どおり
  faqs: Faq[];
}

/**
 * テナントごとの応対方針（tenant_settings.ai_policy, jsonb）。すべて任意・明示したときだけ効く。
 * 空 {} の既存テナント（BUYMO 等）の挙動は変わらない。
 */
export interface AiPolicy {
  assessment_rules?: 'auto' | 'off'; // off: 買取・査定（BUYMO型）の専用ルールを付けない
  stt_hints?: string;                // 音声認識ヒント（カンマ区切り）。未指定なら全体設定
  disclose_ai?: boolean;             // true: 冒頭でAI応対を伝える運用（プロンプトもそれに合わせる）
  notifications?: 'default' | 'off'; // off: Slack/メール通知を一切送らない（全体共通宛先へのフォールバックもしない）
  reply_guard?: boolean;             // true: 金額・金利・審査可否・在庫断定・査定額・他社情報を読み上げ前に差し替える
  guard_message?: string;            // 差し替え時の文（既定：担当者からの折り返し案内）
  booking?: 'calendar' | 'request_only'; // request_only: 日時を確定せず希望として受け、担当者が折り返す
  redact_credit_info?: boolean;      // true: 信用情報に関わるお客様の発言を文字起こし・要約に残さない
  demo?: boolean;                    // デモ／試験運用中の目印（表示・運用判断用）
}

export interface Faq {
  question: string;
  answer: string;
  category: string | null;
}

export interface TranscriptLine {
  speaker: 'customer' | 'ai' | 'agent' | 'system';
  message: string;
}
