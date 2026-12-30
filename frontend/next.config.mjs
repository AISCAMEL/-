/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // 画像の自動縮小（/_next/image）は、無料サーバーで同時に要求が来ると 502 を返し、
  // LPの写真が灰色になっていた。写真は最適化済みのJPEG（各140〜420KB）なので、
  // 自動縮小を通さず、そのまま配る。
  images: { unoptimized: true },
  // 写真はブラウザに1日覚えさせ、開くたびに取り直さないようにする。
  async headers() {
    return [{ source: '/images/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] }];
  },
};

export default nextConfig;
