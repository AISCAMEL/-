import Link from 'next/link';
import Image from 'next/image';
import ChatWidget from '@/components/ChatWidget';
import Icon from '@/components/Icon';
import type { IconName } from '@/components/Icon';
import { CapabilityTable, CompareDiagram, VideoSection, Banner, UseScenesAndCases } from '@/components/lp-sections';

// P：悩み
const problems: { icon: IconName; text: string }[] = [
  { icon: 'car', text: '商談・試乗対応・整備作業中で電話に出られない' },
  { icon: 'phone', text: '営業時間外の査定・車検・見積り依頼を取りこぼす' },
  { icon: 'doc', text: '折り返しの抜け漏れで、他店に流れてしまう' },
];

// S：機能（SVGアイコンに統一）
const features: { icon: IconName; title: string; desc: string }[] = [
  { icon: 'phone', title: '商談中でも電話を逃さない', desc: '接客・試乗対応・整備作業の最中も、AIが24時間お客様の電話に応答します。' },
  { icon: 'car', title: '査定・車検・試乗の予約受付', desc: '車種・年式・走行距離・希望日時を聞き取り、予約希望として受け付けます。' },
  { icon: 'transfer', title: '担当者・工場へスマート転送', desc: '内容に応じて担当営業・整備・板金へ。固定/携帯/複数人への転送も可能。' },
  { icon: 'doc', title: '通話の文字起こし・要約', desc: '「プリウス2019・4万km・出張査定希望」など、要件を自動で要約して届けます。' },
  { icon: 'bell', title: 'メール・Slack通知', desc: '通話終了後すぐ通知。査定・見積り依頼の折り返し漏れを防ぎます。' },
  { icon: 'chart', title: '来店・成約につなげる管理画面', desc: '着信→連絡先→追客まで一元管理。取りこぼしを売上に変えます。' },
];

const autoGenres: { icon: IconName; name: string; desc: string }[] = [
  { icon: 'car', name: '自動車販売店', desc: '在庫問い合わせ・試乗予約・見積り/ローン・下取り・来店後フォロー' },
  { icon: 'sparkles', name: '買取専門店', desc: '買取査定・出張/持込査定・査定予約・残債相談・成約後追い' },
  { icon: 'refresh', name: '整備工場・車検', desc: '車検予約・点検/整備・オイル交換・代車・入庫案内' },
  { icon: 'shield', name: '板金塗装・鈑金', desc: 'キズ/へこみ見積り・保険対応・代車・納期・事故/レッカー相談' },
];

// 料金（正本：backend/src/billing/rates.ts ＝ 特商法ページと一致）
const plans = [
  { name: '受付プラン', price: '3,980', target: '電話番の代わり（インバウンド）', meter: '着信 ¥30/件 ＋ 通話 ¥30/分', featured: false,
    items: ['AI電話受付（24時間）', 'FAQ自動回答', '通話要約・文字起こし', 'メール通知', '予約受付（査定・来店）', '人間へ転送'] },
  { name: '営業プラン', price: '6,980', target: '受付＋集客・追客まで', meter: '着信 ¥30/件 ＋ 通話 ¥25/分', featured: true,
    items: ['受付プランの全機能', '連絡先CRM', '一斉メール', 'AI営業・自動架電', '発信者ルール', 'Slack通知', 'CSV出力'] },
  { name: '統合プラン', price: '12,800', target: '全機能・多拠点・高度分析', meter: '着信 ¥20/件 ＋ 通話 ¥20/分', featured: false,
    items: ['営業プランの全機能', 'Googleカレンダー連携', '複数電話番号', '高度な分析', '担当者振り分け', '優先サポート'] },
];

const numberOptions = [
  { name: '標準番号（050）', price: '基本料に込み', note: '基本料に1つ含む' },
  { name: '市外局番（03・06等）', price: '+¥1,000/月', note: '地域番号' },
  { name: 'フリーダイヤル（0120/0800）', price: '+¥2,000/月', note: '信頼感アップ' },
  { name: '追加番号', price: '+¥1,000/本', note: '拠点・用途別' },
];
const transferOptions = [
  { name: '固定電話へ転送', price: '¥10/分', note: '店舗・工場の固定電話へ' },
  { name: '携帯電話へ転送', price: '¥20/分', note: '担当者のスマホへ' },
  { name: '複数人へ順次転送', price: '¥25/分', note: 'つながるまで順番に発信' },
];

const CAN = ['24時間の電話応答（商談・整備・時間外も）', '査定・車検・試乗の予約希望の聞き取り・受付', '在庫・見積り・ローン等の一次問い合わせ受付', '営業時間・アクセス等のFAQ回答', '要件の要約・メール/Slack通知', '担当（営業・整備・板金）への転送（設定時）'];
const CANNOT = ['査定額・買取額の確約や金額の最終判断', '車両状態・修理内容の最終的な診断', '在庫・価格・納期の確定保証', '事故・ロードサービス等の緊急対応（案内・転送のみ）', 'クレームの最終対応（一次受け・担当者へ連携）'];
const USE_SCENES = ['商談・試乗対応中にかかってきた新規電話の一次受けに', '営業時間外・定休日の査定/車検予約の受け皿に', '繁忙期・セール時の問い合わせ集中の負担軽減に'];

export default function LandingPage() {
  const hero = '/images/hero/hero-top.jpg';
  return (
    <main className="min-h-screen bg-white">
      {/* Header */}
      <header className="border-b">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="text-lg font-bold text-brand">AIオペレーター24 <span className="text-xs font-medium text-gray-500">for 自動車業界</span></div>
          <nav className="flex items-center gap-4 text-sm">
            <a href="#genres" className="hidden text-gray-600 hover:text-gray-900 sm:inline">対応ジャンル</a>
            <a href="#can" className="hidden text-gray-600 hover:text-gray-900 sm:inline">できること</a>
            <a href="#compare" className="hidden text-gray-600 hover:text-gray-900 sm:inline">比較</a>
            <a href="#plans" className="hidden text-gray-600 hover:text-gray-900 sm:inline">料金</a>
            <Link href="/login" className="rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark">管理画面ログイン</Link>
          </nav>
        </div>
      </header>

      {/* Hero（背景写真＋グラデ＋白文字） */}
      <section className="relative overflow-hidden">
        <Image src={hero} alt="接客中もAIがお客様の電話に応答するイメージ" fill priority sizes="100vw" className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/65 via-black/50 to-black/70" />
        <div className="relative mx-auto max-w-6xl px-6 py-24 text-center text-white sm:py-32">
          <span className="inline-block rounded-full bg-white/15 px-4 py-1 text-sm font-medium backdrop-blur">自動車業界に特化したAI電話受付</span>
          <h1 className="mt-4 text-4xl font-bold leading-tight text-white drop-shadow-lg sm:text-5xl">商談中の1本の電話が、<br />査定・車検・成約のチャンスに。</h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-white/90 drop-shadow">接客中・試乗対応中・整備作業中でも、AIが24時間お客様の電話に応答。買取査定・車検予約・在庫問い合わせ・見積り依頼を自然な日本語で聞き取り、要約して即通知します。</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href="/contact" className="rounded-lg bg-brand px-8 py-3 font-semibold text-white shadow-lg hover:bg-brand-dark">無料デモを試す</Link>
            <Link href="/contact" className="rounded-lg bg-white/95 px-8 py-3 font-semibold text-brand shadow-lg hover:bg-white">資料請求する</Link>
          </div>
        </div>
      </section>

      {/* P：Problem */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <p className="text-center text-sm font-bold tracking-wide text-brand">こんなお悩み、ありませんか？</p>
        <h2 className="mt-2 text-center text-2xl font-bold sm:text-3xl">その電話、取りこぼしていませんか。</h2>
        <div className="mt-10 grid gap-5 sm:grid-cols-3">
          {problems.map((p) => (
            <div key={p.text} className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="grid h-11 w-11 place-items-center rounded-xl bg-brand-light text-brand"><Icon name={p.icon} size={22} /></div>
              <p className="mt-3 font-medium text-gray-800">{p.text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* A：Affinity（左テキスト＋右に中盤写真） */}
      <section className="bg-gray-50 py-16">
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-6 lg:grid-cols-2">
          <div>
            <div className="mb-3 inline-block rounded-full bg-brand-light px-3 py-1 text-xs font-bold text-brand">現場の事情、わかります</div>
            <p className="text-base leading-relaxed text-gray-700 sm:text-lg">自動車の現場では、一本の電話が査定・車検・成約に直結します。けれど接客・試乗・整備の最中は、どうしても手が離せない——。かといって出なければ、せっかくの問い合わせは他店へ。人を増やすのも簡単ではない。その板挟みを、現場の方ほどよくご存知のはずです。</p>
          </div>
          <div className="overflow-hidden rounded-2xl border border-brand-light shadow-sm">
            <Image src="/images/feature/feature-top.jpg" alt="整備工場併設の店舗で商談・受付するイメージ" width={1600} height={1200} className="h-full w-full object-cover" sizes="(max-width:1024px) 100vw, 50vw" />
          </div>
        </div>
      </section>

      {/* 対応ジャンル */}
      <section id="genres" className="mx-auto max-w-6xl px-6 py-16">
        <h2 className="text-center text-2xl font-bold sm:text-3xl">自動車業界の、あらゆる現場に。</h2>
        <p className="mt-3 text-center text-gray-600">ジャンルごとに専用の受け答え・FAQ・オペレーションを用意。導入初日から自社仕様で動きます。</p>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {autoGenres.map((g) => (
            <div key={g.name} className="rounded-2xl border bg-white p-6 text-center shadow-sm">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-brand-light text-brand"><Icon name={g.icon} size={24} /></div>
              <h3 className="mt-3 text-lg font-bold">{g.name}</h3>
              <p className="mt-2 text-sm text-gray-600">{g.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* S：Solution（機能） */}
      <section id="features" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <p className="text-center text-sm font-bold tracking-wide text-brand">AIオペレーター24が、24時間かわりに受けます</p>
          <h2 className="mt-2 text-center text-2xl font-bold sm:text-3xl">自動車業界の電話対応を、まるごとAIに。</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div key={f.title} className="rounded-2xl border bg-white p-6 shadow-sm">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-brand-light text-brand"><Icon name={f.icon} size={22} /></div>
                <h3 className="mt-3 font-bold text-gray-900">{f.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-gray-600">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* できること / できないこと */}
      <section id="can" className="mx-auto max-w-6xl px-6 py-16">
        <h2 className="text-center text-2xl font-bold sm:text-3xl">「できること」「できないこと」を正直に。</h2>
        <p className="mt-2 text-center text-sm text-gray-500">過大な約束はしません。判断が必要なことは担当者へおつなぎします。</p>
        <div className="mt-10"><CapabilityTable can={CAN} cannot={CANNOT} /></div>
      </section>

      {/* 比較図 */}
      <section id="compare" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-2xl font-bold sm:text-3xl">他の方法と、ぱっと比べてみてください</h2>
          <div className="mt-10"><CompareDiagram /></div>
        </div>
      </section>

      {/* 紹介動画 */}
      <VideoSection poster={hero} title="紹介動画" note="※ AIオペレーターのイメージ動画（サンプル）です。正式な紹介動画に差し替え可能です。" />

      {/* O：Offer（料金） */}
      <section id="plans" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-2xl font-bold sm:text-3xl">料金プラン</h2>
          <p className="mt-2 text-center text-sm text-gray-500">初期費用0円／月額は基本料。着信1件ごと・通話1分ごとの従量が加算されます（無料通話分はありません）。<span className="whitespace-nowrap">表示は税込。</span></p>
          <div className="mt-10 grid gap-5 lg:grid-cols-3">
            {plans.map((p) => (
              <div key={p.name} className={`rounded-2xl border bg-white p-7 shadow-sm ${p.featured ? 'border-brand ring-2 ring-brand' : ''}`}>
                {p.featured && <div className="mb-2 inline-block rounded-full bg-brand px-3 py-0.5 text-xs font-bold text-white">おすすめ</div>}
                <h3 className="text-xl font-bold">{p.name}</h3>
                <p className="mt-1 text-xs text-gray-500">{p.target}</p>
                <div className="mt-4"><span className="text-3xl font-bold">¥{p.price}</span><span className="text-sm text-gray-500">/月（税込）</span></div>
                <p className="mt-1 text-xs text-gray-500">＋ {p.meter}</p>
                <ul className="mt-5 space-y-2 text-sm text-gray-700">
                  {p.items.map((it) => <li key={it} className="flex gap-2"><span className="text-brand"><Icon name="check" size={16} /></span>{it}</li>)}
                </ul>
              </div>
            ))}
          </div>

          {/* 電話番号オプション */}
          <div className="mt-14">
            <h3 className="mb-2 text-center text-lg font-bold">電話番号オプション</h3>
            <p className="mb-4 text-center text-sm text-gray-500">番号の種類は選べます。市外局番・フリーダイヤルもご用意（別途加算）。</p>
            <div className="mx-auto grid max-w-3xl gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {numberOptions.map((o) => (
                <div key={o.name} className="rounded-xl border bg-white p-4 text-center">
                  <div className="text-sm font-semibold">{o.name}</div><div className="mt-1 text-brand">{o.price}</div><div className="mt-1 text-xs text-gray-400">{o.note}</div>
                </div>
              ))}
            </div>
          </div>
          {/* 転送オプション */}
          <div className="mt-12">
            <h3 className="mb-2 text-center text-lg font-bold">転送オプション</h3>
            <p className="mb-4 text-center text-sm text-gray-500">転送先に応じて料金が変わります（転送した通話のみ加算）。</p>
            <div className="mx-auto grid max-w-2xl gap-3 sm:grid-cols-3">
              {transferOptions.map((o) => (
                <div key={o.name} className="rounded-xl border bg-white p-4 text-center">
                  <div className="text-sm font-semibold">{o.name}</div><div className="mt-1 text-brand">{o.price}</div><div className="mt-1 text-xs text-gray-400">{o.note}</div>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-8 text-center text-xs text-gray-400">※ 金額は税込です。詳細・最新の条件は<Link href="/legal/tokushoho" className="underline hover:text-brand">特定商取引法に基づく表記</Link>をご確認ください。</p>
        </div>
      </section>

      {/* 活用シーン＋事例枠（実データ待ち） */}
      <UseScenesAndCases name="自動車業界" scenes={USE_SCENES} />

      {/* N：Narrow */}
      <section className="mx-auto max-w-3xl px-6 py-14 text-center">
        <h2 className="text-xl font-bold sm:text-2xl">こんな自動車業界の店舗におすすめです</h2>
        <p className="mt-4 leading-relaxed text-gray-600">電話に出られず査定・車検・見積りを逃している、自動車販売・買取・整備・板金のお店向けです。まずは無料デモで、実際のAIの受け答えをご確認ください。無理な勧誘はいたしません。</p>
      </section>

      {/* CTAバナー */}
      <Banner image={hero} title="取り逃していた電話を、そのまま売上に。" sub="自動車業界専用テンプレで、導入初日から使えます。" cta="無料デモを試す" />

      {/* A：Action */}
      <section className="bg-brand py-16 text-center text-white">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="text-2xl font-bold text-white sm:text-3xl">まずは御社専用のAI電話番号でテスト。</h2>
          <p className="mt-4 text-white/90">取り逃していた査定・車検・見積りの電話を、そのまま売上に。</p>
          <Link href="/contact" className="mt-8 inline-block rounded-lg bg-white px-8 py-3 font-semibold text-brand hover:bg-gray-100">無料デモを試す</Link>
        </div>
      </section>

      <footer className="border-t">
        <div className="mx-auto max-w-6xl px-6 py-8 text-center text-sm text-gray-400">
          <nav className="mb-3 flex flex-wrap justify-center gap-4">
            <Link href="/contact" className="hover:text-gray-700">お問い合わせ</Link>
            <Link href="/legal/terms" className="hover:text-gray-700">利用規約</Link>
            <Link href="/legal/privacy" className="hover:text-gray-700">プライバシーポリシー</Link>
            <Link href="/legal/tokushoho" className="hover:text-gray-700">特定商取引法に基づく表記</Link>
          </nav>
          © 2026 AIオペレーター24
        </div>
      </footer>

      <ChatWidget />
    </main>
  );
}
