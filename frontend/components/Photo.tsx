'use client';

import { useEffect, useRef, useState } from 'react';
import { PHOTO_BLUR } from '@/lib/photo-blur';

/**
 * LPの写真。無料サーバーで届くのが遅い・失敗する場合でも、真っ黒や灰色に見えないようにする。
 *  - 下に、ページ本体へ埋め込んだぼかし画像を敷く（通信なしで必ず出る）
 *  - 軽い WebP を幅に合わせて出し分け、読み込みに失敗したら2回まで取り直し、最後は元の JPEG を使う
 * name は public/images の「hero-salon」「feature-salon」など。
 */
export function Photo({ name, alt, priority = false, sizes = '100vw', className = '' }: {
  name: string; alt: string; priority?: boolean; sizes?: string; className?: string;
}) {
  const kind = name.startsWith('hero') ? 'hero' : 'feature';
  const [small, large] = kind === 'hero' ? [800, 1600] : [640, 1200];
  // 元の写真が1376pxしかない2枚は、実際の幅をブラウザへ正しく伝える。
  const largeW = name === 'hero-top' || name === 'hero-seitai' ? 1376 : large;
  const base = `/images/${kind}/${name}`;
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false); // 壊れた画像の印を見せない
  const ref = useRef<HTMLImageElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  function retry() {
    setFailed(true);
    if (attempt >= 3) return; // ぼかし画像のまま残す
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAttempt((n) => n + 1), 1500 * (attempt + 1));
  }
  // 画面の準備が整う前に失敗していた場合は onError が届かないので、ここで拾う。
  useEffect(() => {
    const img = ref.current;
    if (img && img.complete && img.naturalWidth === 0) retry();
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const q = attempt ? `?r=${attempt}` : '';
  const jpegOnly = attempt >= 3;
  return (
    <div className={`absolute inset-0 bg-cover bg-center ${className}`} style={{ backgroundImage: `url(${PHOTO_BLUR[name]})` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={attempt}
        ref={ref}
        src={jpegOnly ? `${base}.jpg` : `${base}-${large}.webp${q}`}
        srcSet={jpegOnly ? undefined : `${base}-${small}.webp${q} ${small}w, ${base}-${large}.webp${q} ${largeW}w`}
        sizes={sizes}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        {...(priority ? { fetchpriority: 'high' } : {})}
        onError={retry}
        onLoad={() => setFailed(false)}
        className={`h-full w-full object-cover ${failed ? 'opacity-0' : ''}`}
      />
    </div>
  );
}
