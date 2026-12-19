-- =====================================================================
-- カーメル デモ（trial）テナントの登録SQL — db/tenants/carmel-demo.json から生成（手で編集しない）
-- 再生成: cd backend && npx tsx src/scripts/tenantSeed.ts emit-sql
--
-- 冪等：
--   * 会社名に「カーメル」を含むテナントが「別のID」で既にあれば、何も作らずに中断（重複防止）。
--   * 固定ID 00000000-0000-0000-0000-00000000c001 のテナントは on conflict で更新（設定はこのファイルの内容で上書き）。
--   * FAQ は質問文が同じものを更新、無いものだけ追加（このテナントの他のFAQは消さない）。
-- 作らないもの：電話番号（phone_numbers）、ログインアカウント（app_users）、通知先、カレンダー連携。
-- 前提：schema.sql 適用済み。ai_policy 列はアプリ起動時（ensureSchema）にも追加されるが、ここでも足す。
-- =====================================================================
begin;

alter table tenant_settings add column if not exists ai_policy jsonb not null default '{}'::jsonb;

do $$
begin
  if exists (select 1 from tenants where company_name like '%カーメル%' and id <> '00000000-0000-0000-0000-00000000c001'::uuid) then
    raise exception '「カーメル」を含むテナントが別IDで既に存在します。重複登録を中止しました（既存テナントを確認してください）。';
  end if;
end $$;

insert into tenants (id, company_name, industry, plan, status, memo, payment_status)
values ('00000000-0000-0000-0000-00000000c001', 'カーメル', '中古車販売', 'starter', 'trial', '【デモ】運営代行のデモ／試験運用テナント。電話番号未登録・ログインアカウントなし・通知停止。本番切替は docs/カーメル-デモテナント登録記録.md の手順で行う。', 'none')
on conflict (id) do update set
    company_name = excluded.company_name, industry = excluded.industry, plan = excluded.plan,
    status = excluded.status, memo = excluded.memo;

insert into tenant_settings (tenant_id, greeting_message, ai_tone, default_language, business_hours, holiday_settings, recording_enabled, human_transfer_enabled, transfer_phone_number, notification_email, mail_from, slack_webhook_url, notify_on_call_end, notify_on_callback, notify_on_transfer, fallback_message, google_calendar_id, google_refresh_token, appointment_duration_min, online_booking_url, appraisal_form_url, online_meeting_url, reception_types, sales_call_reply, ai_instructions, ai_policy)
values (
    '00000000-0000-0000-0000-00000000c001',
    'お電話ありがとうございます。カーメルです。こちらはAIがご用件をお伺いしております。本日はどのようなご用件でしょうか。',
    'polite',
    'ja-JP',
    '{}'::jsonb,
    '{}'::jsonb,
    false,
    false,
    null,
    null,
    null,
    null,
    false,
    false,
    false,
    '申し訳ございません。担当者が確認のうえ、折り返しご連絡いたします。',
    null,
    null,
    60,
    null,
    null,
    null,
    'ご来店のご相談,試乗のご相談,カーローンのご相談（折り返し）,お車の買取・下取りのご相談（折り返し）,自社リースのご相談（折り返し）',
    '恐れ入りますが、営業・勧誘のお電話はお取り次ぎしておりません。申し訳ございません。',
    'あなたはカーメル（中古車の販売、カーローンのご相談、お車の買取、自社リースを扱う会社）の電話受付です。この電話ではご用件を伺い、担当者からの折り返しにつなぐことが役割です。
【答えてよいこと】FAQに書いてある内容だけ。取り扱い業務は「中古車の販売、カーローンのご相談、お車の買取、自社リース」です。
【答えないこと（推測しない）】営業時間・定休日・住所・店舗の場所・在庫の有無・車両の状態・車両価格・ローンの金利・月々のお支払い額・審査に通るかどうか・審査の期間・買取額や査定額や下取り額・加盟店の条件。これらを聞かれたら「担当者が確認のうえ、折り返しご案内いたします」と伝え、お名前・ご連絡先・ご用件を伺って折り返し受付にする。
【ご来店・試乗】ご希望の日時とご用件、お名前、ご連絡先を伺い「ご希望として承り、担当者が確認のうえ折り返しご連絡いたします」と伝える。日時を確定したとは言わない。
【カーローンのご相談】ご用件（購入予定のお車の有無など、お客様が話された範囲）と、お名前・ご連絡先だけを伺い、担当者からの折り返しにする。
【信用情報】債務整理・自己破産・滞納・他社の借入状況・年収などは、こちらから質問しない。お客様が話し始めても詳しく聞き返さず、「詳しいご事情は担当者が直接お伺いします」と伝えて折り返し受付にする。要約や記録にもその内容を書かない。
【お車の買取・下取り】金額や相場は言わない。車種・年式・走行距離など、お客様が話された範囲を控え、担当者からの折り返しにする。
【担当者をご希望・クレーム・ご不満・お急ぎ】まずお詫びまたはお礼を伝え、要点とお名前・ご連絡先を伺い、担当者から折り返しご連絡すると伝える（この電話から担当者へ転送はしない）。
【営業・勧誘の電話】丁寧にお断りし、取り次がない。
【AIについて】AIがご用件を伺っていることは冒頭でお伝え済み。尋ねられたら正直に答える。
【他社の情報】他社の店名・地域・サービス内容（例：出張査定の対応地域や曜日）を案内しない。',
    '{"assessment_rules":"off","stt_hints":"カーメル,中古車,カーローン,ローン,審査,試乗,来店,買取,下取り,自社リース,リース,車検,年式,走行距離,軽自動車,折り返し","disclose_ai":true,"notifications":"off","reply_guard":true,"guard_message":"その点は担当者が確認のうえ、折り返しご案内いたします。","booking":"request_only","demo":true,"redact_credit_info":true}'::jsonb
)
on conflict (tenant_id) do update set
    greeting_message = excluded.greeting_message,
    ai_tone = excluded.ai_tone,
    default_language = excluded.default_language,
    business_hours = excluded.business_hours,
    holiday_settings = excluded.holiday_settings,
    recording_enabled = excluded.recording_enabled,
    human_transfer_enabled = excluded.human_transfer_enabled,
    transfer_phone_number = excluded.transfer_phone_number,
    notification_email = excluded.notification_email,
    mail_from = excluded.mail_from,
    slack_webhook_url = excluded.slack_webhook_url,
    notify_on_call_end = excluded.notify_on_call_end,
    notify_on_callback = excluded.notify_on_callback,
    notify_on_transfer = excluded.notify_on_transfer,
    fallback_message = excluded.fallback_message,
    google_calendar_id = excluded.google_calendar_id,
    google_refresh_token = excluded.google_refresh_token,
    appointment_duration_min = excluded.appointment_duration_min,
    online_booking_url = excluded.online_booking_url,
    appraisal_form_url = excluded.appraisal_form_url,
    online_meeting_url = excluded.online_meeting_url,
    reception_types = excluded.reception_types,
    sales_call_reply = excluded.sales_call_reply,
    ai_instructions = excluded.ai_instructions,
    ai_policy = excluded.ai_policy;

-- FAQ：同じ質問文は更新、無いものだけ追加。
with v(question, answer, category, keywords, sort_order) as (
  values
    ('どんなことを扱っていますか', 'カーメルでは、中古車の販売、カーローンのご相談、お車の買取、自社リースを取り扱っております。詳しい内容は担当者よりご案内いたします。', '会社案内', array['何の会社','扱って','サービス','業務']::text[], 1),
    ('営業時間・定休日を教えてください', '申し訳ございません、営業時間は担当者が確認のうえご案内いたします。お名前とご連絡先を伺えましたら、担当者から折り返しご連絡いたします。', '会社案内', array['営業時間','何時','定休日','休み']::text[], 2),
    ('お店の場所・住所を教えてください', '店舗の場所は担当者が確認のうえご案内いたします。お名前とご連絡先を伺えましたら、担当者から折り返しご連絡いたします。', '会社案内', array['場所','住所','どこ','行き方','駐車場']::text[], 3),
    ('来店や試乗の予約をしたい', 'ご希望の日時とご用件、お名前、ご連絡先を伺い、ご希望として承ります。担当者が確認のうえ、折り返しご連絡いたします。', 'ご予約', array['予約','来店','試乗','見に行きたい']::text[], 4),
    ('この車の在庫はありますか', '在庫の状況は担当者が確認のうえご案内いたします。気になっているお車と、お名前・ご連絡先を伺えましたら、担当者から折り返しご連絡いたします。', '在庫', array['在庫','まだありますか','売れました','この車']::text[], 5),
    ('車の値段・月々の支払いはいくらですか', 'お車の価格やお支払いの金額は、お電話ではお伝えしておりません。担当者が確認のうえ、折り返しご案内いたします。', '料金', array['値段','価格','いくら','月々','支払い']::text[], 6),
    ('ローンの審査に通りますか', '審査に通るかどうかは、お電話ではお答えできません。ご相談内容とお名前・ご連絡先を伺い、担当者から折り返しご連絡いたします。', 'カーローン', array['審査','通る','ローン組める','ブラック','落ちた']::text[], 7),
    ('ローンの金利や審査の期間を知りたい', '金利や審査の期間は、お電話ではご案内しておりません。担当者が詳しくお伺いのうえ、折り返しご連絡いたします。', 'カーローン', array['金利','利率','審査期間','何日']::text[], 8),
    ('過去に債務整理や滞納があっても相談できますか', 'ご相談は承っております。詳しいご事情はお電話では伺わず、担当者が直接お伺いします。お名前とご連絡先を伺い、担当者から折り返しご連絡いたします。', 'カーローン', array['債務整理','自己破産','滞納','ブラック','信用情報']::text[], 9),
    ('車の買取・下取りの金額を知りたい', '買取や下取りの金額は、お電話ではお伝えしておりません。お車の車種・年式・走行距離と、お名前・ご連絡先を伺い、担当者から折り返しご案内いたします。', '買取・下取り', array['買取','下取り','査定','いくらで売れる','相場']::text[], 10),
    ('自社リースについて知りたい', '自社リースも取り扱っております。条件などの詳しい内容は、担当者から折り返しご案内いたします。', 'リース', array['リース','自社リース']::text[], 11),
    ('担当者と話したい', 'かしこまりました。この電話から担当者へおつなぎすることはできませんので、ご用件とお名前・ご連絡先を伺い、担当者から折り返しご連絡いたします。', '取り次ぎ', array['担当者','人と話したい','責任者','代わって']::text[], 12),
    ('加盟店・フランチャイズについて聞きたい', '加盟店に関するお問い合わせは、担当者から折り返しご連絡いたします。会社名とお名前、ご連絡先を伺えますか。', '加盟店', array['加盟店','フランチャイズ','加盟']::text[], 13),
    ('LINEで問い合わせできますか', 'カーメルではLINE公式アカウントでのご案内も行っております。詳しくは担当者よりご案内いたします。', '会社案内', array['LINE','ライン']::text[], 14)
),
upd as (
  update faqs f set answer = v.answer, category = v.category, keywords = v.keywords,
                    sort_order = v.sort_order, is_active = true
    from v where f.tenant_id = '00000000-0000-0000-0000-00000000c001' and f.question = v.question
  returning f.question
)
insert into faqs (tenant_id, question, answer, category, keywords, is_active, sort_order)
select '00000000-0000-0000-0000-00000000c001', v.question, v.answer, v.category, v.keywords, true, v.sort_order
  from v where not exists (select 1 from faqs f where f.tenant_id = '00000000-0000-0000-0000-00000000c001' and f.question = v.question);

commit;

-- 確認（件数だけ。電話番号・ユーザーが 0 であること）
select t.id, t.company_name, t.status,
       (select count(*) from faqs f where f.tenant_id = t.id and f.is_active) as faqs,
       (select count(*) from phone_numbers p where p.tenant_id = t.id) as phone_numbers,
       (select count(*) from app_users u where u.tenant_id = t.id) as app_users,
       s.ai_policy
  from tenants t left join tenant_settings s on s.tenant_id = t.id
 where t.id = '00000000-0000-0000-0000-00000000c001';
