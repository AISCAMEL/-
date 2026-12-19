// DBなしデモモード用のインメモリデータ。
// 管理画面をDB接続なしで動作確認・営業デモできるようにする。
// プロセス内で可変（POST/PATCH が反映される）。再起動でリセット。
import { config } from '../config.js';

const TENANT = config.demoTenantId;

export interface DemoCall {
  id: string;
  tenant_id: string;
  from_number: string;
  to_number: string;
  status: string;
  category: string | null;
  customer_name: string | null;
  company_name: string | null;
  requested_datetime: string | null;
  request_detail: string | null;
  summary: string | null;
  next_action: string | null;
  urgency: string | null;
  sentiment: string | null;
  duration_sec: number | null;
  started_at: string;
  ended_at: string | null;
  tags: string[];
  transcripts: { speaker: string; message: string; sequence: number }[];
  notes: { id: string; note: string; created_at: string }[];
}

export interface DemoFaq {
  id: string; tenant_id: string; question: string; answer: string;
  category: string | null; keywords: string[]; is_active: boolean;
  sort_order: number;
  created_at: string; updated_at: string;
}

function iso(offsetMin: number): string {
  return new Date(Date.now() + offsetMin * 60_000).toISOString();
}

function daysFromNow(n: number): string {
  return new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10); // YYYY-MM-DD
}

export const demoTenant = {
  id: TENANT,
  company_name: '車買取専門店',
  industry: '車買取',
  plan: 'business',
  status: 'trial',
  trial_ends_at: daysFromNow(5),       // 5日後にトライアル終了（アラート対象）
  contract_started_at: null as string | null,
  payment_status: 'none',
  created_at: new Date(Date.now() - 86400_000 * 12).toISOString(),
};

// 運営ダッシュボードを実感できるよう複数テナントを用意（デモ）。
export interface DemoTenantRow {
  id: string; company_name: string; industry: string; plan: string; status: string;
  trial_ends_at: string | null; contract_started_at: string | null; payment_status: string; created_at: string;
}
export const demoTenants: DemoTenantRow[] = [
  { ...demoTenant } as DemoTenantRow,
  { id: 'tn-2', company_name: '山田自動車販売', industry: '中古車販売', plan: 'pro', status: 'active', trial_ends_at: null, contract_started_at: daysFromNow(-180), payment_status: 'paid', created_at: new Date(Date.now() - 86400_000 * 200).toISOString() },
  { id: 'tn-3', company_name: '佐藤クリニック', industry: 'クリニック', plan: 'business', status: 'active', trial_ends_at: null, contract_started_at: daysFromNow(-90), payment_status: 'paid', created_at: new Date(Date.now() - 86400_000 * 100).toISOString() },
  { id: 'tn-4', company_name: '鈴木整体院', industry: '整体・接骨院', plan: 'starter', status: 'active', trial_ends_at: null, contract_started_at: daysFromNow(-45), payment_status: 'overdue', created_at: new Date(Date.now() - 86400_000 * 60).toISOString() },
  { id: 'tn-5', company_name: '田中不動産', industry: '不動産', plan: 'business', status: 'trial', trial_ends_at: daysFromNow(2), contract_started_at: null, payment_status: 'none', created_at: new Date(Date.now() - 86400_000 * 12).toISOString() },
  { id: 'tn-6', company_name: '海鮮居酒屋 大漁丸', industry: '飲食店', plan: 'starter', status: 'inactive', trial_ends_at: null, contract_started_at: daysFromNow(-30), payment_status: 'paid', created_at: new Date(Date.now() - 86400_000 * 40).toISOString() },
];

export const demoSettings = {
  tenant_id: TENANT,
  business_hours: { mon: [['10:00', '19:00']], tue: [['10:00', '19:00']], wed: [['10:00', '19:00']], thu: [['10:00', '19:00']], fri: [['10:00', '19:00']], sat: [['10:00', '17:00']] },
  holiday_settings: { weekly: ['sun'], dates: [] as string[] },
  greeting_message: 'お電話ありがとうございます。車買取専門店でございます。本日はどのようなご用件でしょうか？',
  ai_tone: 'polite',
  default_language: 'ja-JP',
  recording_enabled: false,
  human_transfer_enabled: true,
  transfer_phone_number: '+815011112222',
  // デモモード（DB未接続）では設定はメモリ上のこのオブジェクトに保持され、
  // 再起動・スリープ復帰でリセットされる。Renderの環境変数を初期値にしておけば
  // 再起動しても通知先/Slackが保持され、実運用の確認がしやすい。
  notification_email: process.env.DEMO_NOTIFICATION_EMAIL ?? 'owner@example.com',
  mail_from: process.env.DEMO_MAIL_FROM ?? '',   // 送信元メール（テナントごと。空なら全体の既定）
  slack_webhook_url: process.env.DEMO_SLACK_WEBHOOK_URL ?? '',
  notify_on_call_end: true,
  notify_on_callback: true,
  notify_on_transfer: true,
  fallback_message: '申し訳ありません。担当者より折り返しご連絡いたします。',
  google_calendar_id: '',
  google_refresh_token: '',
  appointment_duration_min: 45,
  ai_instructions: '査定は基本「画像査定」で進める：お客様の携帯番号を確認し、「お車の写真を送っていただく査定フォームのURLを、この番号にショートメール（SMS）でお送りします」と伝える（送信はシステムが行う）。ビデオでの査定をご希望の方にだけ「オンライン査定」を案内し、オンライン予約ページのURLをお伝えする。査定額はお電話で確約しない。',
  reception_types: '画像査定,オンライン査定,出張査定,持込査定',
  sales_call_reply: '恐れ入りますが、営業・勧誘のお電話はお取り次ぎしておりません。ご用件があれば会社名とお名前を伺い、担当者より折り返しご連絡いたします。',
  online_booking_url: 'https://calendar.app.google/4aF7F5nWS77rmf3M7',
  appraisal_form_url: 'https://example.com/satei-form',
  online_meeting_url: '',
};

export const demoPhoneNumbers = [
  { id: 'pn-1', tenant_id: TENANT, phone_number: '+815099998888', type: 'demo', status: 'active', assigned_at: iso(-60 * 24 * 7) },
];

// ---- ダッシュボード/利用状況を自然に見せるための履歴（軽量：詳細な会話ログは持たない） ----
// n日前の指定時刻(ローカル)を ISO で返す。n>=1 のため常に過去（未来時刻にならない）。
function atDaysAgo(days: number, hour: number, min = 0): string {
  const d = new Date(Date.now() - days * 86400_000);
  d.setHours(hour, min, 0, 0);
  return d.toISOString();
}
interface Hist {
  days: number; hour: number; cat: string; status: string;
  name: string | null; detail: string; summary: string; dur: number; tags: string[]; phone: string;
}
// 直近2週間の受付履歴（今週=1〜7日前が多め、先週=8〜13日前）。車買取の実務に沿った内訳。
const histData: Hist[] = [
  { days: 1, hour: 10, cat: 'reservation', status: 'completed', name: '高橋美咲', detail: 'ノート2021・画像査定フォーム送付', summary: '高橋様よりノート2021の査定依頼。画像査定フォームをSMS送付。', dur: 78, tags: ['画像査定'], phone: '+819020000101' },
  { days: 1, hour: 14, cat: 'pricing', status: 'completed', name: '渡辺翔', detail: 'ハリアー2019の相場を確認', summary: '渡辺様よりハリアー2019の買取相場のお問い合わせ。概算を案内し画像査定へ誘導。', dur: 112, tags: ['買取査定'], phone: '+819020000102' },
  { days: 2, hour: 11, cat: 'reservation', status: 'completed', name: '伊藤大輔', detail: 'フィット2017・出張査定を予約', summary: '伊藤様よりフィット2017の出張査定を予約。日程は担当調整。', dur: 95, tags: ['出張査定'], phone: '+819020000103' },
  { days: 2, hour: 16, cat: 'callback', status: 'callback_requested', name: '山本花子', detail: 'セレナ・査定額の折り返し希望', summary: '山本様よりセレナの査定額について折り返し希望。', dur: 54, tags: ['買取査定'], phone: '+819020000104' },
  { days: 3, hour: 9, cat: 'inquiry', status: 'completed', name: '中村誠', detail: '必要書類の問い合わせ', summary: '中村様より査定に必要な書類のお問い合わせ。車検証・本人確認書類を案内。', dur: 41, tags: [], phone: '+819020000105' },
  { days: 3, hour: 13, cat: 'reservation', status: 'completed', name: '小林由紀', detail: 'アクア2020・画像査定', summary: '小林様よりアクア2020の画像査定依頼。フォームSMS送付。', dur: 69, tags: ['画像査定'], phone: '+819020000106' },
  { days: 3, hour: 18, cat: 'transfer', status: 'transferred', name: '加藤健', detail: '担当者へ直接相談希望', summary: '加藤様より具体的な条件相談のため担当者へ転送。', dur: 150, tags: ['買取査定'], phone: '+819020000107' },
  { days: 4, hour: 10, cat: 'reservation', status: 'completed', name: '吉田優子', detail: 'ヴォクシー2018・出張査定', summary: '吉田様よりヴォクシー2018の出張査定を予約。', dur: 88, tags: ['出張査定'], phone: '+819020000108' },
  { days: 4, hour: 15, cat: 'pricing', status: 'completed', name: '佐々木亮', detail: 'ローン残債ありの売却相談', summary: '佐々木様よりローン残債ありのお車の売却相談。残債精算を案内。', dur: 132, tags: ['買取査定'], phone: '+819020000109' },
  { days: 5, hour: 12, cat: 'reservation', status: 'completed', name: '松本さやか', detail: 'タント2019・画像査定', summary: '松本様よりタント2019の画像査定依頼。フォームSMS送付。', dur: 63, tags: ['画像査定'], phone: '+819020000110' },
  { days: 5, hour: 17, cat: 'inquiry', status: 'new', name: null, detail: '査定エリアの確認（無言気味）', summary: '対応エリアの確認。詳細不明のため折り返し要。', dur: 32, tags: [], phone: '+819020000111' },
  { days: 6, hour: 11, cat: 'reservation', status: 'completed', name: '井上和也', detail: 'CX-5 2020・持込査定を予約', summary: '井上様よりCX-5の持込査定を予約。来店日時を案内。', dur: 84, tags: ['持込査定'], phone: '+819020000112' },
  { days: 7, hour: 14, cat: 'pricing', status: 'completed', name: '木村麻衣', detail: '遠方・オンライン査定を案内', summary: '木村様（遠方）へオンライン査定を案内。写真・ビデオでの査定へ。', dur: 101, tags: ['オンライン査定'], phone: '+819020000113' },
  { days: 8, hour: 10, cat: 'reservation', status: 'completed', name: '林大地', detail: 'スイフト2016・画像査定', summary: '林様よりスイフト2016の画像査定依頼。', dur: 58, tags: ['画像査定'], phone: '+819020000114' },
  { days: 9, hour: 16, cat: 'callback', status: 'callback_requested', name: '清水彩', detail: 'デイズ・査定額の折り返し', summary: '清水様よりデイズの査定額について折り返し希望。', dur: 47, tags: ['買取査定'], phone: '+819020000115' },
  { days: 10, hour: 13, cat: 'complaint', status: 'completed', name: '斎藤浩', detail: '折り返しが遅いとのお申し出', summary: '斎藤様より折り返し連絡が遅いとのお申し出。担当へ共有し謝罪・再連絡。', dur: 96, tags: [], phone: '+819020000116' },
  { days: 11, hour: 12, cat: 'reservation', status: 'completed', name: '山口拓也', detail: 'ステップワゴン2018・出張査定', summary: '山口様よりステップワゴンの出張査定を予約。', dur: 90, tags: ['出張査定'], phone: '+819020000117' },
  { days: 13, hour: 15, cat: 'reservation', status: 'completed', name: '森田奈々', detail: 'ムーヴ2017・画像査定', summary: '森田様よりムーヴ2017の画像査定依頼。', dur: 66, tags: ['画像査定'], phone: '+819020000118' },
];
const demoHistoryCalls: DemoCall[] = histData.map((h, i) => ({
  id: `call-h${100 + i}`, tenant_id: TENANT, from_number: h.phone, to_number: '+815099998888',
  status: h.status, category: h.cat, customer_name: h.name, company_name: null,
  requested_datetime: null, request_detail: h.detail, summary: h.summary,
  next_action: h.status === 'callback_requested' ? '担当より折り返し' : null,
  urgency: 'normal', sentiment: h.cat === 'complaint' ? 'negative' : 'neutral',
  duration_sec: h.dur, started_at: atDaysAgo(h.days, h.hour), ended_at: atDaysAgo(h.days, h.hour),
  tags: h.tags, transcripts: [], notes: [],
}));

export const demoCalls: DemoCall[] = [
  {
    id: 'call-1001', tenant_id: TENANT, from_number: '+819011112222', to_number: '+815099998888',
    status: 'completed', category: 'inquiry', customer_name: '山田太郎', company_name: null,
    requested_datetime: '明日の15時ごろ', request_detail: '買取査定の依頼（プリウス 2019年式）', summary: '山田様より買取査定のご依頼。プリウス2019年式・走行4万km。明日15時ごろに出張査定を希望。',
    next_action: '出張査定の日程確定・担当割当', urgency: 'normal', sentiment: 'positive', duration_sec: 96,
    started_at: iso(-35), ended_at: iso(-33), tags: ['買取査定'],
    transcripts: [
      { speaker: 'ai', message: 'お電話ありがとうございます。車買取専門店、AI受付です。買取査定のご依頼を承ります。', sequence: 0 },
      { speaker: 'customer', message: '車を売りたいんですけど、査定お願いできますか', sequence: 1 },
      { speaker: 'ai', message: 'ありがとうございます。買取査定を承ります。車種・年式・走行距離を教えていただけますか？', sequence: 2 },
      { speaker: 'customer', message: 'プリウスの2019年式、4万キロくらいです', sequence: 3 },
      { speaker: 'ai', message: 'プリウス2019年式・約4万kmですね。出張査定と持ち込み、どちらをご希望ですか？', sequence: 4 },
      { speaker: 'customer', message: '出張で、明日の15時くらいに来てもらえると', sequence: 5 },
      { speaker: 'ai', message: '明日15時ごろの出張査定ですね。お名前を伺えますか？', sequence: 6 },
      { speaker: 'customer', message: '山田太郎です', sequence: 7 },
      { speaker: 'ai', message: '山田様ですね。明日15時ごろの出張査定希望として承ります。担当者より日程確定のご連絡をいたします。', sequence: 8 },
    ],
    notes: [],
  },
  {
    id: 'call-1002', tenant_id: TENANT, from_number: '+819033334444', to_number: '+815099998888',
    status: 'callback_requested', category: 'callback', customer_name: '佐藤健一', company_name: null,
    requested_datetime: null, request_detail: '買取査定額について折り返し希望（ヴェルファイア・ローン残債あり）', summary: '佐藤様よりヴェルファイア（2018年式・ローン残債あり）の買取査定額について折り返し希望。現在の番号で連絡可。',
    next_action: '担当より査定額・残債精算の折り返し', urgency: 'normal', sentiment: 'neutral', duration_sec: 68,
    started_at: iso(-120), ended_at: iso(-119), tags: ['買取査定'],
    transcripts: [
      { speaker: 'ai', message: 'お電話ありがとうございます。車買取専門店、AI受付です。買取査定のご依頼を承ります。', sequence: 0 },
      { speaker: 'customer', message: '査定の額について担当の人に折り返してほしいんですが', sequence: 1 },
      { speaker: 'ai', message: '承知しました。買取査定のご相談ですね。車種・年式を教えていただけますか？', sequence: 2 },
      { speaker: 'customer', message: 'ヴェルファイアの2018年式。ローンがまだ残ってるんだけど', sequence: 3 },
      { speaker: 'ai', message: 'ヴェルファイア2018年式ですね。ローン残債のあるお車も買取・残債精算に対応しております。お名前を伺えますか？', sequence: 4 },
      { speaker: 'customer', message: '佐藤健一です', sequence: 5 },
      { speaker: 'ai', message: '佐藤様ですね。現在おかけの番号へ担当より折り返しでよろしいでしょうか？', sequence: 6 },
      { speaker: 'customer', message: 'はい、お願いします', sequence: 7 },
      { speaker: 'ai', message: 'ありがとうございます。担当より査定額と残債のお手続きについて折り返しご連絡いたします。', sequence: 8 },
    ],
    notes: [{ id: 'note-1', note: 'ヴェルファイア2018・ローン残債あり。残債精算の説明を。優先対応。', created_at: iso(-110) }],
  },
  {
    id: 'call-1003', tenant_id: TENANT, from_number: '+819055556666', to_number: '+815099998888',
    status: 'new', category: 'inquiry', customer_name: null, company_name: null,
    requested_datetime: null, request_detail: '遠方のため出張不可→オンライン査定を案内', summary: '遠方（対応エリア外）のお客様。出張査定は難しいため、写真・ビデオでのオンライン査定をご案内。折り返し・日程調整待ち。',
    next_action: 'オンライン査定の案内メール送付・日程調整', urgency: 'low', sentiment: 'neutral', duration_sec: 40,
    started_at: iso(-15), ended_at: iso(-14), tags: ['オンライン査定'],
    transcripts: [
      { speaker: 'ai', message: 'お電話ありがとうございます。車買取専門店、AI受付です。買取査定のご依頼を承ります。お車の車種・年式と、だいたいの地域を教えてください。', sequence: 0 },
      { speaker: 'customer', message: 'アクアの2020年式。青森なんだけど出張で来てもらえる？', sequence: 1 },
      { speaker: 'ai', message: 'ありがとうございます。青森方面は出張査定に伺えない場合がございます。その場合は、お写真やビデオでのオンライン査定で対応いたします。金額にご納得いただけましたら、引き取りの手配も可能です。', sequence: 2 },
      { speaker: 'customer', message: 'じゃあオンラインでお願いしようかな', sequence: 3 },
      { speaker: 'ai', message: '承知しました。オンライン査定として承ります。車検証と、外装・内装・メーターのお写真をお送りいただければ、担当より査定のご連絡をいたします。', sequence: 4 },
    ],
    notes: [],
  },
  ...demoHistoryCalls,
];

export const demoFaqs: DemoFaq[] = [
  { id: 'faq-1', tenant_id: TENANT, question: '営業時間・対応エリアを教えてください', answer: '受付は平日10時から19時、土曜10時から17時です。出張査定はエリアが限られるため、遠方のお客様には写真・ビデオでのオンライン査定を承っております。', category: '営業案内', keywords: ['営業時間', '何時', 'エリア', '出張'], is_active: true, sort_order: 1, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-2', tenant_id: TENANT, question: '買取査定をお願いしたい', answer: '無料査定を承ります。車種・年式・走行距離・おおよその状態と、お住まいの地域をお伺いします。基本はお写真を送っていただく画像査定でご案内し、ご希望の方には出張・持ち込み・オンライン査定も承ります。', category: '買取査定', keywords: ['売りたい', '買取', '査定'], is_active: true, sort_order: 2, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-3', tenant_id: TENANT, question: '画像査定（写真を送るだけ）はできますか', answer: 'はい、お写真を送っていただく画像査定を基本で承っております。お客様の携帯番号あてに査定フォームのURLをショートメール（SMS）でお送りしますので、車検証・外装・内装・メーターのお写真をお送りください。担当者より概算をご案内します。', category: '査定', keywords: ['画像', '写真', 'SMS', 'フォーム', 'ショートメール'], is_active: true, sort_order: 3, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-4', tenant_id: TENANT, question: '出張査定はできますか / 遠方でも売れますか', answer: '対応エリア内であれば無料の出張査定を承ります。エリア外・遠方の場合は、写真・ビデオでのオンライン査定でご案内し、金額にご納得いただけましたら陸送・引き取りの手配も可能です。', category: '査定', keywords: ['出張', '遠方', 'オンライン', 'エリア外'], is_active: true, sort_order: 4, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-5', tenant_id: TENANT, question: '査定に必要なものは？', answer: '車検証・お認印・ご本人確認書類をご用意ください。画像・オンライン査定の場合は、車検証と外装・内装・メーターのお写真があるとスムーズです。', category: '必要書類', keywords: ['必要', '書類', '車検証', '本人確認'], is_active: true, sort_order: 5, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-6', tenant_id: TENANT, question: 'ローンが残っていても売れますか', answer: '残債のあるお車も買取可能です。残債精算のお手続きも含めて担当者がご案内します。おおよその残額をお伺いできますとスムーズです。', category: '買取査定', keywords: ['ローン', '残債', '残ってる'], is_active: true, sort_order: 6, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-7', tenant_id: TENANT, question: '事故車・不動車・車検切れでも買い取れますか', answer: '事故車・不動車・車検切れのお車も査定対象です。状態と地域をお伺いし、引き取りを含めて担当者より買取可否と目安をご案内します。', category: '買取査定', keywords: ['事故車', '不動車', '車検切れ', '動かない'], is_active: true, sort_order: 7, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-8', tenant_id: TENANT, question: '査定料や出張費、キャンセル料はかかりますか', answer: '査定料・出張費・キャンセル料はすべて無料です。査定後に売却をお決めいただかなくても費用は一切かかりません。', category: '料金', keywords: ['査定料', '費用', '無料', 'キャンセル料'], is_active: true, sort_order: 8, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-9', tenant_id: TENANT, question: '入金・名義変更はいつになりますか', answer: '必要書類が揃えば最短即日でのお支払いも可能です。名義変更（移転登録）は当店で責任をもって手続きいたします。詳細は担当者よりご案内します。', category: '手続き', keywords: ['入金', '名義変更', '支払い', 'いつ'], is_active: true, sort_order: 9, created_at: iso(-1000), updated_at: iso(-1000) },
  { id: 'faq-10', tenant_id: TENANT, question: '査定額はその場でわかりますか / 相見積もりでも大丈夫ですか', answer: 'お車を確認のうえ査定額をご提示します。お電話では概算までとなり、確定額は現車・画像確認後となります（金額の確約はいたしかねます）。相見積もりも歓迎です。他社様の条件を伺えれば精一杯がんばります。', category: '買取査定', keywords: ['査定額', 'いくら', '相見積もり', '他社'], is_active: true, sort_order: 10, created_at: iso(-1000), updated_at: iso(-1000) },
];

export interface DemoUser {
  id: string; tenant_id: string; name: string; email: string;
  role: 'owner' | 'admin' | 'staff'; is_active: boolean; created_at: string;
}

export const demoUsers: DemoUser[] = [
  { id: 'user-1', tenant_id: TENANT, name: '店長（オーナー）', email: 'owner@example.com', role: 'owner', is_active: true, created_at: iso(-60 * 24 * 30) },
  { id: 'user-2', tenant_id: TENANT, name: '受付担当 佐藤', email: 'sato@example.com', role: 'staff', is_active: true, created_at: iso(-60 * 24 * 10) },
  { id: 'user-3', tenant_id: TENANT, name: '査定担当 鈴木', email: 'suzuki@example.com', role: 'admin', is_active: true, created_at: iso(-60 * 24 * 20) },
];

export function newId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface DemoCampaign {
  id: string; tenant_id: string; name: string; purpose: string;
  goal_prompt: string | null; opening: string | null; status: string; created_at: string;
}
export interface DemoTarget {
  id: string; campaign_id: string; tenant_id: string; name: string | null; company: string | null;
  phone_number: string; status: string; outcome: string | null; note: string | null;
  amount: number | null; due_date: string | null; created_at: string;
}

export const demoCampaigns: DemoCampaign[] = [
  {
    id: 'camp-1', tenant_id: TENANT, name: '買取査定のご提案', purpose: 'sales',
    goal_prompt: '乗り換え・売却に関心がある方へ無料査定をご提案し、希望者は車種・年式・走行距離を伺い、出張/持込査定の日程を打診して担当者へつなぐ。金額の確約はしない。',
    opening: 'お世話になっております。車買取専門店、AI担当です。お車の無料査定のご案内でお電話しました。少しお時間よろしいでしょうか？',
    status: 'draft', created_at: iso(-60 * 24 * 2),
  },
];
export const demoTargets: DemoTarget[] = [
  { id: 'tgt-1', campaign_id: 'camp-1', tenant_id: TENANT, name: '田中様', company: null, phone_number: '+819012340001', status: 'done', outcome: '査定予約', note: 'プリウス2019・出張査定の日程を打診。担当へ引き継ぎ。', amount: null, due_date: null, created_at: iso(-60 * 24 * 3) },
  { id: 'tgt-2', campaign_id: 'camp-1', tenant_id: TENANT, name: '鈴木様', company: null, phone_number: '+819012340002', status: 'done', outcome: '要折り返し', note: '検討中。1週間後に再連絡希望。', amount: null, due_date: daysFromNow(7), created_at: iso(-60 * 24 * 2) },
  { id: 'tgt-3', campaign_id: 'camp-1', tenant_id: TENANT, name: '高橋様', company: null, phone_number: '+819012340003', status: 'pending', outcome: null, note: null, amount: null, due_date: null, created_at: iso(-60 * 24) },
  { id: 'tgt-4', campaign_id: 'camp-1', tenant_id: TENANT, name: '渡辺様', company: null, phone_number: '+819012340004', status: 'pending', outcome: null, note: null, amount: null, due_date: null, created_at: iso(-60 * 24) },
];

export interface DemoNotification {
  id: string; tenant_id: string; call_id: string | null; type: string;
  destination: string | null; status: string; subject: string | null;
  error_message: string | null; created_at: string; sent_at: string | null;
}

export interface DemoCallerRule {
  id: string; tenant_id: string; phone_number: string;
  action: 'block' | 'greeting'; message: string | null; label: string | null; created_at: string;
}

export const demoCallerRules: DemoCallerRule[] = [
  { id: 'cr-1', tenant_id: TENANT, phone_number: '+819099990000', action: 'block', message: '申し訳ありませんが、このお電話はお受けできません。', label: '迷惑電話', created_at: iso(-60 * 24) },
  { id: 'cr-2', tenant_id: TENANT, phone_number: '+819011112222', action: 'greeting', message: 'いつもありがとうございます。VIPのお客様として担当者へおつなぎします。', label: 'VIP', created_at: iso(-60 * 24) },
];

// 送信ログのサンプル（実際の「通知を再送」を行うと、この配列の先頭に本物の結果が積み上がる）。
const demoNotifyDest = process.env.DEMO_NOTIFICATION_EMAIL ?? 'owner@example.com';
export const demoNotifications: DemoNotification[] = [
  { id: 'ntf-1', tenant_id: TENANT, call_id: 'call-1001', type: 'email', destination: demoNotifyDest, status: 'sent', subject: '【AIオペレーター24】新しい電話受付がありました', error_message: null, created_at: iso(-33), sent_at: iso(-33) },
  { id: 'ntf-2', tenant_id: TENANT, call_id: 'call-1002', type: 'slack', destination: 'Slack', status: 'sent', subject: null, error_message: null, created_at: iso(-119), sent_at: iso(-119) },
  { id: 'ntf-3', tenant_id: TENANT, call_id: 'call-1002', type: 'email', destination: demoNotifyDest, status: 'sent', subject: '【AIオペレーター24】新しい電話受付がありました', error_message: null, created_at: iso(-119), sent_at: iso(-119) },
];


export interface DemoContact {
  id: string; tenant_id: string; name: string | null; company: string | null;
  phone_number: string | null; email: string | null; category: string | null;
  note: string | null; tags: string[]; status: string; created_at: string;
}
export const demoContacts: DemoContact[] = [
  // 見込み（active）
  { id: 'ct-3', tenant_id: TENANT, name: '鈴木一郎', company: null, phone_number: '+819012340003', email: null, category: '追客', note: '車検が3ヶ月後。時期を見て買取案内。', tags: ['追客'], status: 'active', created_at: iso(-60 * 24 * 30) },
  { id: 'ct-4', tenant_id: TENANT, name: '高橋美咲', company: null, phone_number: '+819012340004', email: 'takahashi@example.com', category: '査定見込み', note: 'ノート2021・画像査定フォーム送付済み。返信待ち。', tags: ['画像査定'], status: 'active', created_at: iso(-60 * 24 * 1) },
  { id: 'ct-5', tenant_id: TENANT, name: '木村麻衣', company: null, phone_number: '+819012340005', email: null, category: '査定見込み', note: '遠方（青森）・オンライン査定を案内。写真受領待ち。', tags: ['遠方', 'オンライン査定'], status: 'active', created_at: iso(-60 * 24 * 2) },
  // 商談中（in_progress）
  { id: 'ct-1', tenant_id: TENANT, name: '田中太郎', company: null, phone_number: '+819012340001', email: 'tanaka@example.com', category: '商談中', note: 'プリウス2019・4万km。出張査定を実施、金額提示済み。', tags: ['ホット'], status: 'in_progress', created_at: iso(-60 * 24 * 3) },
  { id: 'ct-6', tenant_id: TENANT, name: '伊藤大輔', company: null, phone_number: '+819012340006', email: 'ito@example.com', category: '商談中', note: 'フィット2017・出張査定済み。他社と相見積もり中。', tags: ['相見積もり'], status: 'in_progress', created_at: iso(-60 * 24 * 4) },
  { id: 'ct-7', tenant_id: TENANT, name: '佐々木亮', company: null, phone_number: '+819012340007', email: null, category: '商談中', note: 'ローン残債あり。残債精算の見積もりを提示、検討中。', tags: ['残債'], status: 'in_progress', created_at: iso(-60 * 24 * 5) },
  // 成約（won）
  { id: 'ct-2', tenant_id: TENANT, name: '佐藤花子', company: null, phone_number: '+819012340002', email: 'sato@example.com', category: '成約', note: 'アクア買取成約（¥780,000）。次回の乗り換え時も相談したいとのこと。', tags: ['VIP'], status: 'won', created_at: iso(-60 * 24 * 10) },
  { id: 'ct-8', tenant_id: TENANT, name: '井上和也', company: null, phone_number: '+819012340008', email: null, category: '成約', note: 'CX-5 2020・持込査定で成約（¥1,450,000）。', tags: [], status: 'won', created_at: iso(-60 * 24 * 8) },
  // 見送り（lost）
  { id: 'ct-9', tenant_id: TENANT, name: '山本健', company: null, phone_number: '+819012340009', email: null, category: '見送り', note: '他社の方が高値で見送り。相場変動時に再案内。', tags: ['相見積もり'], status: 'lost', created_at: iso(-60 * 24 * 14) },
  { id: 'ct-10', tenant_id: TENANT, name: '中村彩', company: null, phone_number: '+819012340010', email: null, category: '見送り', note: '家族と相談の結果、乗り換え自体を保留。', tags: [], status: 'lost', created_at: iso(-60 * 24 * 20) },
];

export interface DemoAppointment {
  id: string; tenant_id: string; contact_id: string | null; call_id: string | null;
  type: string; title: string | null; customer_name: string | null; phone_number: string | null;
  start_at: string; end_at: string; status: string; source: string;
  google_event_id: string | null; note: string | null; meet_url: string | null; created_at: string;
}
// 当日の指定時刻(JST想定)を ISO で返すデモ用ヘルパー。
function todayAt(hour: number, min = 0): string {
  const d = new Date(); d.setHours(hour, min, 0, 0); return d.toISOString();
}
// n日後（nが負なら過去）の指定時刻を ISO で返すデモ用ヘルパー。カレンダー週ビューを自然に埋めるため。
function dayAt(offsetDays: number, hour: number, min = 0): string {
  const d = new Date(); d.setDate(d.getDate() + offsetDays); d.setHours(hour, min, 0, 0); return d.toISOString();
}
export const demoAppointments: DemoAppointment[] = [
  // 本日
  { id: 'ap-1', tenant_id: TENANT, contact_id: 'ct-1', call_id: null, type: '出張査定', title: '田中様 出張査定', customer_name: '田中太郎', phone_number: '+819012340001', start_at: todayAt(11, 0), end_at: todayAt(11, 45), status: 'confirmed', source: 'ai_outbound', google_event_id: null, note: '車種：プリウス／年式2019／走行4万km', meet_url: null, created_at: iso(-60 * 24) },
  { id: 'ap-2', tenant_id: TENANT, contact_id: null, call_id: 'call-1002', type: 'オンライン査定', title: '佐藤様 オンライン査定（遠方）', customer_name: '佐藤健一', phone_number: '+819033334444', start_at: todayAt(14, 30), end_at: todayAt(15, 0), status: 'tentative', source: 'ai_inbound', google_event_id: null, note: 'ヴェルファイア2018／ローン残債あり／対応エリア外のため写真・ビデオで査定', meet_url: 'https://meet.google.com/demo-abc-defg', created_at: iso(-100) },
  // 翌日
  { id: 'ap-3', tenant_id: TENANT, contact_id: null, call_id: null, type: '出張査定', title: '鈴木様 出張査定', customer_name: '鈴木一郎', phone_number: '+819044445555', start_at: dayAt(1, 10, 0), end_at: dayAt(1, 10, 45), status: 'confirmed', source: 'ai_inbound', google_event_id: 'g-demo-3', note: 'アルファード2020／車検残1年／買い替え予定', meet_url: null, created_at: iso(-200) },
  { id: 'ap-4', tenant_id: TENANT, contact_id: null, call_id: null, type: '来店商談', title: '高橋様 来店商談', customer_name: '高橋美咲', phone_number: '+819055556666', start_at: dayAt(1, 16, 0), end_at: dayAt(1, 17, 0), status: 'tentative', source: 'ai_inbound', google_event_id: null, note: 'ノート2017／査定後に商談希望', meet_url: null, created_at: iso(-180) },
  // 2日後
  { id: 'ap-5', tenant_id: TENANT, contact_id: null, call_id: null, type: '持込査定', title: '渡辺様 持込査定', customer_name: '渡辺大輔', phone_number: '+819066667777', start_at: dayAt(2, 13, 0), end_at: dayAt(2, 13, 45), status: 'confirmed', source: 'manual', google_event_id: 'g-demo-5', note: 'ハリアー2021／走行2万km／店舗持込', meet_url: null, created_at: iso(-150) },
  // 3日後
  { id: 'ap-6', tenant_id: TENANT, contact_id: null, call_id: null, type: '出張査定', title: '伊藤様 出張査定', customer_name: '伊藤さくら', phone_number: '+819077778888', start_at: dayAt(3, 9, 30), end_at: dayAt(3, 10, 15), status: 'confirmed', source: 'ai_outbound', google_event_id: 'g-demo-6', note: 'フィット2016／複数社相見積もり中', meet_url: null, created_at: iso(-120) },
  { id: 'ap-7', tenant_id: TENANT, contact_id: null, call_id: null, type: '電話商談', title: '山本様 電話商談', customer_name: '山本陽子', phone_number: '+819088889999', start_at: dayAt(3, 15, 30), end_at: dayAt(3, 16, 0), status: 'tentative', source: 'ai_inbound', google_event_id: null, note: 'セレナ2018／金額次第で成約', meet_url: null, created_at: iso(-90) },
  // 4日後
  { id: 'ap-8', tenant_id: TENANT, contact_id: null, call_id: null, type: '出張査定', title: '中村様 出張査定', customer_name: '中村健', phone_number: '+819099990000', start_at: dayAt(4, 11, 0), end_at: dayAt(4, 11, 45), status: 'tentative', source: 'ai_inbound', google_event_id: null, note: 'ヤリス2022／納車待ちのため時期相談', meet_url: null, created_at: iso(-60) },
  // 前日（完了済み）
  { id: 'ap-9', tenant_id: TENANT, contact_id: null, call_id: null, type: '出張査定', title: '小林様 出張査定', customer_name: '小林直樹', phone_number: '+819012349999', start_at: dayAt(-1, 10, 0), end_at: dayAt(-1, 10, 45), status: 'done', source: 'ai_outbound', google_event_id: 'g-demo-9', note: 'タント2019／成約（¥680,000）', meet_url: null, created_at: iso(-60 * 24 * 2) },
  { id: 'ap-10', tenant_id: TENANT, contact_id: null, call_id: null, type: '来店商談', title: '加藤様 来店商談', customer_name: '加藤優', phone_number: '+819023459999', start_at: dayAt(-1, 15, 0), end_at: dayAt(-1, 16, 0), status: 'done', source: 'manual', google_event_id: null, note: 'CX-5 2017／他社へ流れキャンセル', meet_url: null, created_at: iso(-60 * 24 * 2) },
];

export interface DemoExpense { id: string; label: string; category: string; monthly_jpy: number; created_at: string; }
export const demoExpenses: DemoExpense[] = [
  { id: 'ex-1', label: '人件費（運営1名）', category: 'personnel', monthly_jpy: 300000, created_at: iso(-1000) },
  { id: 'ex-2', label: 'サーバー・インフラ（Render/Supabase等）', category: 'infra', monthly_jpy: 15000, created_at: iso(-1000) },
  { id: 'ex-3', label: 'ツール・SaaS（各種）', category: 'tools', monthly_jpy: 20000, created_at: iso(-1000) },
  { id: 'ex-4', label: '広告・マーケティング', category: 'marketing', monthly_jpy: 50000, created_at: iso(-1000) },
];

export interface DemoApiKey {
  id: string; tenant_id: string; name: string; key_prefix: string; key_hash: string;
  scopes: string[]; last_used_at: string | null; created_at: string; revoked_at: string | null;
}
export const demoApiKeys: DemoApiKey[] = [];

export interface DemoContactActivity {
  id: string; tenant_id: string; contact_id: string; type: string;
  detail: string | null; created_at: string;
}
export const demoContactActivities: DemoContactActivity[] = [
  { id: 'ca-1', tenant_id: TENANT, contact_id: 'ct-1', type: 'status_changed', detail: '見込み → 商談中', created_at: iso(-60 * 24 * 1) },
  { id: 'ca-2', tenant_id: TENANT, contact_id: 'ct-2', type: 'email_sent', detail: '【ご案内】買取成約のお礼と次回のご案内', created_at: iso(-60 * 24 * 5) },
  { id: 'ca-3', tenant_id: TENANT, contact_id: 'ct-2', type: 'status_changed', detail: '商談中 → 成約', created_at: iso(-60 * 24 * 4) },
  { id: 'ca-4', tenant_id: TENANT, contact_id: 'ct-4', type: 'sms_sent', detail: '画像査定フォームのURLをSMS送信', created_at: iso(-60 * 24 * 1) },
  { id: 'ca-5', tenant_id: TENANT, contact_id: 'ct-6', type: 'note_added', detail: '他社見積もり¥620,000。上回れるか確認中。', created_at: iso(-60 * 24 * 2) },
  { id: 'ca-6', tenant_id: TENANT, contact_id: 'ct-8', type: 'status_changed', detail: '商談中 → 成約（CX-5 ¥1,450,000）', created_at: iso(-60 * 24 * 8) },
];
