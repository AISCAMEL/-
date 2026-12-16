-- =====================================================================
-- AIオペレーター24 — 整体・接骨院テナントの初期設定シード
--
-- 目的: 整体・接骨院・整骨院むけに「ログインして着信を受けられる」最小構成を
--       1テナント分つくる（tenant / owner / tenant_settings / 着信番号 / FAQ）。
--
-- ジャンル切り分けとの関係（重要）:
--   industry = '整体・接骨院' は isAssessmentTenant() が false を返すため、
--   AIは「車買取/査定の専用ルール」ではなく、業種非依存の汎用的な予約／受付
--   ガイダンス（genericScheduleTail）で応対する。予約の可否は下の business_hours
--   （店舗の営業時間）で判定される。reception_types に「査定」を入れないこと。
--
-- 以下の値はすべてプレースホルダー。本番前に必ず差し替える:
--   * company_name / オーナーメール / 転送先番号
--   * phone_number（Twilioがこのテナントへ転送する実在のE.164 DID）
--   * 営業時間・あいさつ文・予約ページURL
-- 秘密情報はハードコードしない（google_refresh_token / slack webhook は空）。
--
-- 冪等（再実行安全）: 固定UUID + on conflict do nothing。schema.sql のあとに実行。
-- =====================================================================

-- 整体テナントの固定ID（BUYMO = ...0001 とは別。...0002 を使う）。
insert into tenants (id, company_name, industry, plan, status, billing_email, payment_status)
values (
  '00000000-0000-0000-0000-000000000002',
  '整体院サンプル',            -- TODO: 実際の院名に差し替え
  '整体・接骨院',               -- isAssessmentTenant=false（汎用プロンプトになる）
  'starter',                   -- 受付プラン（starter）。必要に応じて business/pro へ
  'trial',
  'info@aisjaltd.com',         -- 課金・請求先メール
  'none'
)
on conflict (id) do nothing;

-- オーナー（管理画面にログインするアカウント）。メールはログインIDと一致させる。
insert into app_users (tenant_id, name, email, role, is_active)
values (
  '00000000-0000-0000-0000-000000000002',
  '院長（オーナー）',
  'owner-seitai@example.com',  -- TODO: オーナーの実ログインメールに差し替え
  'owner',
  true
)
on conflict (tenant_id, email) do nothing;

-- テナント設定（1行。アプリ保存時にupsertされる）。
insert into tenant_settings (
  tenant_id,
  business_hours,
  holiday_settings,
  greeting_message,
  ai_tone,
  default_language,
  recording_enabled,
  human_transfer_enabled,
  transfer_phone_number,
  notification_email,
  slack_webhook_url,
  notify_on_call_end,
  notify_on_callback,
  notify_on_transfer,
  fallback_message,
  google_calendar_id,
  google_refresh_token,
  appointment_duration_min,
  ai_instructions,
  reception_types,
  sales_call_reply,
  online_booking_url,
  appraisal_form_url
)
values (
  '00000000-0000-0000-0000-000000000002',
  -- 平日9:00-20:00 / 土9:00-17:00（予約枠はこの営業時間内で計算される）
  '{"mon":[["09:00","20:00"]],"tue":[["09:00","20:00"]],"wed":[["09:00","20:00"]],"thu":[["09:00","20:00"]],"fri":[["09:00","20:00"]],"sat":[["09:00","17:00"]]}'::jsonb,
  -- 日曜定休（祝日は個別に dates へ追加）
  '{"weekly":["sun"],"dates":[]}'::jsonb,
  'お電話ありがとうございます。整体院サンプルでございます。ご予約やお問い合わせを承ります。',
  'friendly',
  'ja-JP',
  false,
  true,
  '+815011112222',            -- TODO: 実際の転送先（スタッフ携帯等）
  'info@aisjaltd.com',         -- 着信通知メール
  '',                         -- Slack webhook（空=OFF）
  true,
  true,
  true,
  '申し訳ありません。担当者より折り返しご連絡いたします。',
  '',                         -- google_calendar_id（空=内部予約のみ）
  '',                         -- google_refresh_token（絶対にハードコードしない。OAuthで設定）
  45,                          -- 1予約あたりの所要（分）。施術時間に合わせて調整
  -- 整体向けの方針（医療判断をしない／保険は一次案内のみ／料金は確約しない／予約はカレンダー登録）
  '診断・医療的な判断はしない。症状の相談は「来院時に施術者（柔道整復師）がご案内します」と伝える。健康保険の適用可否は断定せず「負傷の原因によっては適用される場合があり、詳しくは来院時にご説明します」と一次案内にとどめる。料金はコース・症状で異なるため電話で確約せず、初回はカウンセリング込み5,500円からと目安だけ伝える。予約は必ず book_appointment でカレンダーに登録する。',
  -- 受付タイプ（「査定」を含めない＝汎用プロンプトのまま）
  '施術予約,初回カウンセリング,再来院',
  '恐れ入りますが、営業・勧誘のお電話はお取り次ぎしておりません。ご用件があれば会社名とお名前を伺い、担当者より折り返しご連絡いたします。',
  '',                         -- online_booking_url（整体のネット予約ページがあればURLを設定。空=案内しない）
  ''                          -- appraisal_form_url（買取専用。整体では未使用＝空）
)
on conflict (tenant_id) do nothing;

-- 着信番号（1つ）。resolveTenantByPhone が phone_number + status='active' で解決。
-- Twilioがこのテナントへ転送する実在のDIDにすること。
insert into phone_numbers (tenant_id, phone_number, type, status)
values (
  '00000000-0000-0000-0000-000000000002',
  '+815099997777',            -- TODO: 実際のE.164着信番号に差し替え
  'twilio',
  'active'
)
on conflict (phone_number) do nothing;

-- スターターFAQ（整体テンプレート src/templates/industry.ts の seitai と同一内容）。
-- faqs に自然キーが無いため「このテナントにFAQが未登録のときだけ入れる」で冪等化。
insert into faqs (tenant_id, question, answer, category, keywords, is_active, sort_order)
select v.tenant_id, v.question, v.answer, v.category, v.keywords, v.is_active, v.sort_order
from (values
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '営業時間を教えてください',
    '受付時間は平日9時から20時、土曜は9時から17時です。日曜・祝日はお休みです。',
    '営業案内',
    array['営業時間','何時','定休日','日曜'],
    true, 1
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '予約は必要ですか',
    'ご予約をおすすめしております。ご希望の日時とお名前をお伺いします。当日のご予約も承ります。',
    '予約',
    array['予約','当日','空き'],
    true, 2
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '料金はいくらですか',
    '初回はカウンセリング込みで5,500円からです。症状やコースにより異なりますので、詳細は担当者よりご案内します。',
    '料金',
    array['料金','いくら','費用','初回'],
    true, 3
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '保険は使えますか',
    '負傷の原因によっては健康保険が適用される場合があります。詳しくは来院時に柔道整復師がご説明します。',
    '保険',
    array['保険','健康保険','適用'],
    true, 4
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '駐車場はありますか',
    '専用駐車場がございます。満車の場合は近隣のコインパーキングをご利用ください。',
    '営業案内',
    array['駐車場','車','パーキング'],
    true, 5
  ),
  (
    '00000000-0000-0000-0000-000000000002'::uuid,
    '着替えは必要ですか',
    '動きやすい服装でお越しいただくか、お着替えのご用意もございます。',
    '施術案内',
    array['着替え','服装','持ち物'],
    true, 6
  )
) as v(tenant_id, question, answer, category, keywords, is_active, sort_order)
where not exists (
  select 1 from faqs where tenant_id = '00000000-0000-0000-0000-000000000002'
);
