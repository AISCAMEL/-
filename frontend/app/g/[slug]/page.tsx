import type { CSSProperties } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { INDUSTRIES, getIndustry } from '@/lib/industries';
import Icon from '@/components/Icon';
import { CapabilityTable, CompareDiagram, VideoSection, Banner, UseScenesAndCases } from '@/components/lp-sections';

// 業種ごとのアクセントカラー（CSS変数で --brand を上書き→全体が業種色に）。
const THEMES: Record<string, { brand: string; dark: string; light: string }> = {
  salon:      { brand: '#db2777', dark: '#9d174d', light: '#fce7f3' },
  dental:     { brand: '#0891b2', dark: '#0e7490', light: '#e0f7fb' },
  restaurant: { brand: '#ea580c', dark: '#c2410c', light: '#fff7ed' },
  realestate: { brand: '#1d4ed8', dark: '#1e3a8a', light: '#eff6ff' },
  seitai:     { brand: '#16a34a', dark: '#15803d', light: '#dcfce7' },
};

// 共通の機能（S）とアイコン。
const FEATURES: { icon: Parameters<typeof Icon>[0]['name']; title: string; desc: string }[] = [
  { icon: 'phone', title: '対応中でも電話を逃さない', desc: '接客・作業・外出の最中も、AIが24時間お客様の電話に応答します。' },
  { icon: 'calendar', title: '予約・問い合わせの受付', desc: 'ご希望日時・ご用件を自然な日本語で聞き取り、予約希望として受け付けます。' },
  { icon: 'transfer', title: '担当者へスマート転送', desc: '内容に応じて担当者へ。固定/携帯/複数人への転送にも対応。' },
  { icon: 'doc', title: '通話の文字起こし・要約', desc: '要件を自動で要約してお届け。折り返し漏れを防ぎます。' },
  { icon: 'bell', title: 'メール・Slack通知', desc: '通話終了後すぐ通知。対応漏れをなくします。' },
  { icon: 'chart', title: '履歴を管理画面で一元管理', desc: '着信→連絡先→追客まで一元管理。取りこぼしを売上に変えます。' },
];

// 料金（正本：backend/src/billing/rates.ts ＝ 特商法ページと一致）。
const PLANS = [
  { name: '受付プラン', price: '3,980', target: '電話番の代わり', meter: '着信 ¥30/件 ＋ 通話 ¥30/分', items: ['AI電話受付（24時間）', 'FAQ自動回答', '通話要約・文字起こし', 'メール通知', '予約受付', '担当者へ転送'] },
  { name: '営業プラン', price: '6,980', target: '受付＋集客・追客まで', featured: true, meter: '着信 ¥30/件 ＋ 通話 ¥25/分', items: ['受付プランの全機能', '連絡先CRM', '一斉メール', '発信者ルール', 'Slack通知', 'CSV出力'] },
  { name: '統合プラン', price: '12,800', target: '全機能・多拠点・高度分析', meter: '着信 ¥20/件 ＋ 通話 ¥20/分', items: ['営業プランの全機能', 'カレンダー連携', '複数電話番号', '高度な分析', '担当者振り分け', '優先サポート'] },
];

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ slug: i.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const ind = getIndustry(params.slug);
  if (!ind) return { title: 'AIオペレーター24' };
  const title = `${ind.name}向けAI電話受付｜AIオペレーター24`;
  // 写真があるジャンルはヒーロー写真をOGPに。無い場合は共通既定（layout）に任せる。
  const imgs = ind.photo !== false ? [`/images/hero/hero-${ind.slug}.jpg`] : undefined;
  return {
    title, description: ind.heroSub, keywords: ind.keywords,
    openGraph: { title, description: ind.heroSub, images: imgs, type: 'website' },
    twitter: { card: 'summary_large_image', title, description: ind.heroSub, images: imgs },
  };
}

export default function IndustryLanding({ params }: { params: { slug: string } }) {
  const ind = getIndustry(params.slug);
  if (!ind) notFound();
  const t = THEMES[ind.slug] ?? { brand: '#2563eb', dark: '#1d4ed8', light: '#eaf1ff' };
  const themeVars = { '--brand': t.brand, '--brand-dark': t.dark, '--brand-light': t.light } as CSSProperties;
  const hasPhoto = ind.photo !== false;
  const hero = `/images/hero/hero-${ind.slug}.jpg`;
  const feature = `/images/feature/feature-${ind.slug}.jpg`;

  return (
    <main className="min-h-screen bg-white" style={themeVars}>
      {/* Header */}
      <header className="border-b">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="text-lg font-bold text-brand">AIオペレーター24 <span className="text-xs font-medium text-gray-500">for {ind.name}</span></div>
          <nav className="flex items-center gap-4 text-sm">
            <a href="#can" className="hidden text-gray-600 hover:text-gray-900 sm:inline">できること</a>
            <a href="#compare" className="hidden text-gray-600 hover:text-gray-900 sm:inline">比較</a>
            <a href="#plans" className="hidden text-gray-600 hover:text-gray-900 sm:inline">料金</a>
            <Link href="/contact" className="rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark">無料で相談する</Link>
          </nav>
        </div>
      </header>

      {/* Hero（S/A：解決イメージ＋共感トーン。写真が無いジャンルは業種色グラデで代替） */}
      <section className="relative overflow-hidden" style={!hasPhoto ? { background: 'linear-gradient(135deg, var(--brand-dark), var(--brand))' } : undefined}>
        {hasPhoto && <Image src={hero} alt={`${ind.name}の現場イメージ`} fill priority sizes="100vw" className="object-cover" />}
        <div className="absolute inset-0" style={{ background: hasPhoto ? undefined : 'transparent' }} />
        <div className={`absolute inset-0 ${hasPhoto ? 'bg-gradient-to-r from-black/75 via-black/55 to-black/25' : ''}`} />
        <div className="relative mx-auto max-w-6xl px-6 py-24 text-white sm:py-32">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-1 text-sm font-medium backdrop-blur">
            <Icon name={ind.accent} size={16} /> {ind.name}に特化したAI電話受付
          </div>
          <h1 className="mt-5 max-w-2xl whitespace-pre-line text-3xl font-bold leading-tight text-white drop-shadow-lg sm:text-5xl">{ind.heroTitle}</h1>
          <p className="mt-5 max-w-xl text-base text-white/90 drop-shadow sm:text-lg">{ind.heroSub}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/contact" className="rounded-xl bg-brand px-7 py-3.5 font-bold text-white shadow-lg hover:bg-brand-dark">無料デモを試す</Link>
            <Link href="/contact" className="rounded-xl bg-white/95 px-7 py-3.5 font-bold text-brand shadow-lg hover:bg-white">資料請求する</Link>
          </div>
        </div>
      </section>

      {/* P：Problem（悩み） */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <p className="text-center text-sm font-bold tracking-wide text-brand">こんなお悩み、ありませんか？</p>
        <h2 className="mt-2 text-center text-2xl font-bold sm:text-3xl">その電話、取りこぼしていませんか。</h2>
        <div className="mt-10 grid gap-5 sm:grid-cols-3">
          {ind.problems.map((p) => (
            <div key={p.text} className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="grid h-11 w-11 place-items-center rounded-xl text-brand" style={{ background: 'var(--brand-light)' }}><Icon name={p.icon} size={22} /></div>
              <p className="mt-3 font-medium text-gray-800">{p.text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* A：Affinity（共感）＋ 中盤写真 */}
      <section className="bg-gray-50 py-16">
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-6 lg:grid-cols-2">
          <div>
            <div className="mb-3 inline-block rounded-full px-3 py-1 text-xs font-bold text-brand" style={{ background: 'var(--brand-light)' }}>現場の事情、わかります</div>
            <p className="text-base leading-relaxed text-gray-700 sm:text-lg">{ind.affinity}</p>
          </div>
          {hasPhoto ? (
            <div className="overflow-hidden rounded-2xl border shadow-sm" style={{ borderColor: 'var(--brand-light)' }}>
              <Image src={feature} alt={`${ind.name}でのAI電話受付イメージ`} width={1600} height={1200} className="h-full w-full object-cover" sizes="(max-width:1024px) 100vw, 50vw" />
            </div>
          ) : (
            <div className="flex aspect-[4/3] items-center justify-center rounded-2xl text-white" style={{ background: 'linear-gradient(135deg, var(--brand), var(--brand-dark))' }}>
              <Icon name={ind.accent} size={80} />
            </div>
          )}
        </div>
      </section>

      {/* S：Solution（解決＝受付シーン＋機能） */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <p className="text-center text-sm font-bold tracking-wide text-brand">AIオペレーター24が、24時間かわりに受けます</p>
        <h2 className="mt-2 text-center text-2xl font-bold sm:text-3xl">{ind.name}の電話対応を、まるごとAIに。</h2>
        <div className="mt-10 grid gap-5 sm:grid-cols-3">
          {ind.scenarios.map((s) => (
            <div key={s.title} className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="grid h-12 w-12 place-items-center rounded-xl text-white" style={{ background: 'var(--brand)' }}><Icon name={s.icon} size={24} /></div>
              <h3 className="mt-3 text-lg font-bold text-gray-900">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-600">{s.desc}</p>
            </div>
          ))}
        </div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="flex gap-3 rounded-xl border bg-white p-5 shadow-sm">
              <span className="shrink-0 text-brand"><Icon name={f.icon} size={22} /></span>
              <div><h3 className="text-sm font-bold text-gray-900">{f.title}</h3><p className="mt-1 text-xs leading-relaxed text-gray-600">{f.desc}</p></div>
            </div>
          ))}
        </div>
      </section>

      {/* できること / できないこと */}
      <section id="can" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-2xl font-bold sm:text-3xl">「できること」「できないこと」を正直に。</h2>
          <p className="mt-2 text-center text-sm text-gray-500">過大な約束はしません。判断が必要なことは担当者へおつなぎします。</p>
          <div className="mt-10"><CapabilityTable can={ind.can} cannot={ind.cannot} /></div>
        </div>
      </section>

      {/* 比較図 */}
      <section id="compare" className="mx-auto max-w-6xl px-6 py-16">
        <h2 className="text-center text-2xl font-bold sm:text-3xl">他の方法と、ぱっと比べてみてください</h2>
        <div className="mt-10"><CompareDiagram /></div>
      </section>

      {/* 紹介動画 */}
      <VideoSection poster={hasPhoto ? hero : undefined} title="紹介動画" note="※ AIオペレーターのイメージ動画（サンプル）です。正式な紹介動画に差し替え可能です。" />

      {/* O：Offer（料金・始めやすさ） */}
      <section id="plans" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-2xl font-bold sm:text-3xl">料金プラン</h2>
          <p className="mt-2 text-center text-sm text-gray-500">初期費用0円／月額は基本料。着信1件ごと・通話1分ごとの従量が加算されます（無料通話分はありません）。<span className="whitespace-nowrap">表示は税込。</span></p>
          <div className="mt-10 grid gap-5 lg:grid-cols-3">
            {PLANS.map((p) => (
              <div key={p.name} className={`rounded-2xl border bg-white p-7 shadow-sm ${p.featured ? 'border-brand ring-2 ring-brand' : ''}`}>
                {p.featured && <div className="mb-2 inline-block rounded-full bg-brand px-3 py-0.5 text-xs font-bold text-white">おすすめ</div>}
                <h3 className="text-xl font-bold text-gray-900">{p.name}</h3>
                <p className="mt-1 text-xs text-gray-500">{p.target}</p>
                <div className="mt-4"><span className="text-3xl font-bold text-gray-900">¥{p.price}</span><span className="text-sm text-gray-500">/月（税込）</span></div>
                <p className="mt-1 text-xs text-gray-500">＋ {p.meter}</p>
                <ul className="mt-5 space-y-2 text-sm text-gray-700">
                  {p.items.map((it) => <li key={it} className="flex gap-2"><span className="text-brand"><Icon name="check" size={16} /></span>{it}</li>)}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-6 text-center text-xs text-gray-400">※ 電話番号の種類（市外局番・フリーダイヤル等）や追加番号は別途オプション料金が加算されます。詳細は特定商取引法に基づく表記をご確認ください。</p>
        </div>
      </section>

      {/* 活用シーン＋事例枠（実データ待ち） */}
      <UseScenesAndCases name={ind.name} scenes={ind.useScenes} />

      {/* N：Narrow（今／対象） */}
      <section className="mx-auto max-w-3xl px-6 py-14 text-center">
        <h2 className="text-xl font-bold sm:text-2xl">こんな{ind.name}におすすめです</h2>
        <p className="mt-4 leading-relaxed text-gray-600">{ind.narrow}</p>
      </section>

      {/* CTAバナー */}
      <Banner image={hasPhoto ? feature : undefined} title={`${ind.name}の電話対応、AIにおまかせください。`} sub="まずは無料デモで、実際の受け答えをお試しいただけます。" />

      {/* A：Action（CTA） */}
      <section className="bg-brand py-16 text-center text-white">
        <div className="mx-auto max-w-3xl px-6">
          <h2 className="text-2xl font-bold text-white sm:text-3xl">まずは無料デモから。</h2>
          <p className="mt-3 text-white/90">無理な勧誘はいたしません。お気軽にご相談ください。</p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link href="/contact" className="rounded-xl bg-white px-7 py-3.5 font-bold text-brand hover:bg-gray-100">無料で相談する</Link>
            <Link href="/contact" className="rounded-xl border border-white/70 px-7 py-3.5 font-bold text-white hover:bg-white/10">資料請求する</Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t py-10 text-center text-xs text-gray-500">
        <div>AIオペレーター24 ／ 合同会社アイズ</div>
        <div className="mt-2 flex flex-wrap justify-center gap-4">
          {INDUSTRIES.map((i) => (
            <Link key={i.slug} href={`/g/${i.slug}`} className="inline-flex items-center gap-1 hover:text-brand">
              <Icon name={i.accent} size={14} />{i.name}
            </Link>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap justify-center gap-4">
          <Link href="/legal/terms" className="hover:text-brand">利用規約</Link>
          <Link href="/legal/privacy" className="hover:text-brand">プライバシーポリシー</Link>
          <Link href="/legal/tokushoho" className="hover:text-brand">特定商取引法に基づく表記</Link>
        </div>
      </footer>
    </main>
  );
}
