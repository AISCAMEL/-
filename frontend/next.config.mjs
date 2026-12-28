/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // 画像の自動縮小（/_next/image）は、無料サーバーで同時に要求が来ると 502 を返し、
  // LPの写真が灰色になっていた。写真は最適化済みのJPEG（各140〜420KB）なので、
  // 自動縮小を通さず、そのまま配る。
  images: { unoptimized: true },
};

export default nextConfig;
