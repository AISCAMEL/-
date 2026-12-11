import type { CSSProperties } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { INDUSTRIES, getIndustry } from '@/lib/industries';

// 業種ごとのアクセントカラー（CSS変数で --brand を上書き→全体が業種色に）。
const THEMES: Record<string, { brand: string; dark: string; light: string }> = {
  salon:      { brand: '#db2777', dark: '#9d174d', light: '#fce7f3' }, // ピンク（美容）
  dental:     { brand: '#0891b2', dark: '#0e7490', light: '#e0f7fb' }, // 青緑（医療の清潔感）
  restaurant: { brand: '#ea580c', dark: '#c2410c', light: '#fff7ed' }, // オレンジ（食欲）
  realestate: { brand: '#1d4ed8', dark: '#1e3a8a', light: '#eff6ff' }, // ネイビー（信頼）
};

// 共通の中身（機能・比較・料金）。業界ごとに変えるのは hero と scenarios だけ。
const features = [
  { icon: '📞', title: '対応中でも電話を逃さない', desc: '接客・作業・外出の最中も、AIが24時間お客様の電話に応答します。' },
  { icon: '📅', title: '予約・問い合わせの受付', desc: 'ご希望日時・ご用件を自然な日本語で聞き取り、予約希望として受け付けます。' },
  { icon: '🔁', title: '担当者へスマート転送', desc: '内容に応じて担当者へ。固定/携帯/複数人への転送にも対応。' },
  { icon: '📝', title: '通話の文字起こし・要約', desc: '要件を自動で要約してお届け。折り返し漏れを防ぎます。' },
  { icon: '✉️', title: 'メール・Slack通知', desc: '通話終了後すぐ通知。対応漏れをなくします。' },
  { icon: '📊', title: '履歴を管理画面で一元管理', desc: '着信→連絡先→追客まで一元管理。取りこぼしを売上に変えます。' },
];

const plans = [
  { name: '受付プラン', price: '3,980', target: '電話番の代わり', items: ['AI電話受付（24時間）', 'FAQ自動回答', '通話要約・文字起こし', 'メール通知', '予約受付', '担当者へ転送'] },
  { name: '営業プラン', price: '6,980', target: '受付＋集客・追客まで', featured: true, items: ['受付プランの全機能', '連絡先CRM', '一斉メール', '発信者ルール', 'Slack通知', 'CSV出力'] },
  { name: '統合プラン', price: '12,800', target: '全機能・多拠点・高度分析', items: ['営業プランの全機能', 'カレンダー連携', '複数電話番号', '高度な分析', '担当者振り分け', '優先サポート'] },
];

const compare = [
  { label: '月額の目安', ai: '¥3,980〜', daiko: '¥1〜3万', saiyo: '¥20万〜' },
  { label: '24時間対応', ai: '○', daiko: '△（高額）', saiyo: '×' },
  { label: '予約・折り返し受付', ai: '○', daiko: '△', saiyo: '○' },
  { label: '通話の要約・履歴', ai: '○ 自動', daiko: '△ メモ', saiyo: '△ 手作業' },
  { label: '導入スピード', ai: '最短即日', daiko: '数日〜', saiyo: '採用から' },
];

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ slug: i.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }) {
  const ind = getIndustry(params.slug);
  if (!ind) return { title: 'AIオペレーター24' };
  return {
    title: `${ind.name}向けAI電話受付｜AIオペレーター24`,
    description: ind.heroSub,
    keywords: ind.keywords,
  };
}

export default function IndustryLanding({ params }: { params: { slug: string } }) {
  const ind = getIndustry(params.slug);
  if (!ind) notFound();
  const t = THEMES[ind.slug] ?? { brand: '#2563eb', dark: '#1d4ed8', light: '#eaf1ff' };
  const themeVars = { '--brand': t.brand, '--brand-dark': t.dark, '--brand-light': t.light } as CSSProperties;

  return (
    <main className="min-h-screen bg-white" style={themeVars}>
      {/* Header */}
      <header className="border-b">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="text-lg font-bold text-brand">
            AIオペレーター24 <span className="text-xs font-medium text-gray-500">for {ind.name}</span>
          </div>
          <nav className="flex items-center gap-4 text-sm">
            <a href="#features" className="hidden text-gray-600 hover:text-gray-900 sm:inline">機能</a>
            <a href="#compare" className="hidden text-gray-600 hover:text-gray-900 sm:inline">比較</a>
            <a href="#plans" className="hidden text-gray-600 hover:text-gray-900 sm:inline">料金</a>
            <Link href="/contact" className="rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-dark">
              無料で相談する
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero（背景写真＋グラデーション＋白文字） */}
      <section className="relative overflow-hidden">
        <Image
          src={`/images/hero/hero-${ind.slug}.jpg`}
          alt={`${ind.name}の現場イメージ`}
          fill priority sizes="100vw"
          className="object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-black/75 via-black/55 to-black/25" />
        <div className="relative mx-auto max-w-6xl px-6 py-24 text-white sm:py-32">
          <div className="inline-block rounded-full bg-white/15 px-4 py-1 text-sm font-medium backdrop-blur">
            {ind.emoji} {ind.name}に特化したAI電話受付
          </div>
          <h1 className="mt-5 max-w-2xl whitespace-pre-line text-3xl font-bold leading-tight text-white drop-shadow-lg sm:text-5xl">
            {ind.heroTitle}
          </h1>
          <p className="mt-5 max-w-xl text-base text-white/90 drop-shadow sm:text-lg">{ind.heroSub}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/contact" className="rounded-xl bg-brand px-7 py-3.5 font-bold text-white shadow-lg hover:bg-brand-dark">
              無料デモを試す
            </Link>
            <Link href="/contact" className="rounded-xl bg-white/95 px-7 py-3.5 font-bold text-brand shadow-lg hover:bg-white">
              資料請求する
            </Link>
          </div>
        </div>
      </section>

      {/* Lead（左テキスト＋右写真）＋ scenarios */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid items-center gap-8 lg:grid-cols-2">
          <div>
            <div className="mb-3 inline-block rounded-full px-3 py-1 text-xs font-bold text-brand" style={{ background: 'var(--brand-light)' }}>
              {ind.name}の電話対応を、AIにおまかせ
            </div>
            <p className="text-base leading-relaxed text-gray-700 sm:text-lg">{ind.lead}</p>
          </div>
          <div className="overflow-hidden rounded-2xl border shadow-sm" style={{ borderColor: 'var(--brand-light)' }}>
            <Image
              src={`/images/feature/feature-${ind.slug}.jpg`}
              alt={`${ind.name}でのAI電話受付イメージ`}
              width={1600} height={1200}
              className="h-full w-full object-cover"
              sizes="(max-width: 1024px) 100vw, 50vw"
            />
          </div>
        </div>
        <div className="mt-14 grid gap-5 sm:grid-cols-3">
          {ind.scenarios.map((s) => (
            <div key={s.title} className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="text-3xl">{s.icon}</div>
              <h3 className="mt-3 text-lg font-bold text-gray-900">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-600">{s.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Features */}
      <section id="features" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-3xl font-bold">電話対応を、まるごとAIに。</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div key={f.title} className="rounded-2xl border bg-white p-6 shadow-sm">
                <div className="text-2xl">{f.icon}</div>
                <h3 className="mt-3 font-bold text-gray-900">{f.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-gray-600">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Compare */}
      <section id="compare" className="mx-auto max-w-5xl px-6 py-16">
        <h2 className="text-center text-3xl font-bold">他の方法と比べてみてください</h2>
        <div className="mt-8 overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-sm">
            <thead>
              <tr className="border-b">
                <th className="p-3 text-left text-gray-500"></th>
                <th className="p-3 text-center font-bold text-brand">AIオペレーター24</th>
                <th className="p-3 text-center text-gray-600">電話代行</th>
                <th className="p-3 text-center text-gray-600">スタッフ採用</th>
              </tr>
            </thead>
            <tbody>
              {compare.map((r) => (
                <tr key={r.label} className="border-b">
                  <td className="p-3 font-medium text-gray-700">{r.label}</td>
                  <td className="p-3 text-center font-semibold text-gray-900">{r.ai}</td>
                  <td className="p-3 text-center text-gray-500">{r.daiko}</td>
                  <td className="p-3 text-center text-gray-500">{r.saiyo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Plans */}
      <section id="plans" className="bg-gray-50 py-16">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-center text-3xl font-bold">料金プラン</h2>
          <p className="mt-2 text-center text-sm text-gray-500">基本料＋着信1件ごと＋通話1分ごとの明朗会計。無料通話分なし＝使った分だけ。</p>
          <div className="mt-10 grid gap-5 lg:grid-cols-3">
            {plans.map((p) => (
              <div key={p.name} className={`rounded-2xl border bg-white p-7 shadow-sm ${p.featured ? 'border-brand ring-2 ring-brand' : ''}`}>
                {p.featured && <div className="mb-2 inline-block rounded-full bg-brand px-3 py-0.5 text-xs font-bold text-white">おすすめ</div>}
                <h3 className="text-xl font-bold text-gray-900">{p.name}</h3>
                <p className="mt-1 text-xs text-gray-500">{p.target}</p>
                <div className="mt-4"><span className="text-3xl font-bold text-gray-900">¥{p.price}</span><span className="text-sm text-gray-500">/月〜</span></div>
                <ul className="mt-5 space-y-2 text-sm text-gray-700">
                  {p.items.map((it) => <li key={it} className="flex gap-2"><span className="text-brand">✓</span>{it}</li>)}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-6 text-center text-sm text-gray-600">{ind.ctaNote}</p>
        </div>
      </section>

      {/* CTA */}
      <section className="bg-brand py-16 text-center text-white">
        <div className="mx-auto max-w-3xl px-6">
          <h2 className="text-3xl font-bold text-white">{ind.name}の電話対応、AIにおまかせください。</h2>
          <p className="mt-3 text-white/90">まずは無料デモで、実際のAIの受け答えをお試しいただけます。</p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link href="/contact" className="rounded-xl bg-white px-7 py-3.5 font-bold text-brand hover:bg-gray-100">無料で相談する</Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t py-10 text-center text-xs text-gray-500">
        <div>AIオペレーター24 ／ 合同会社アイズ</div>
        <div className="mt-2 flex flex-wrap justify-center gap-4">
          {INDUSTRIES.map((i) => (
            <Link key={i.slug} href={`/g/${i.slug}`} className="hover:text-brand">{i.emoji} {i.name}</Link>
          ))}
        </div>
      </footer>
    </main>
  );
}
