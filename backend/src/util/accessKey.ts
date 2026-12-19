import { timingSafeEqual } from 'node:crypto';

/**
 * 合言葉（URLの ?key=）の照合。期待値が空・短すぎるときは常に不一致（＝閉じる）。
 * 公開リポジトリにある固定値は使わない（環境変数でだけ設定する）。
 */
export function accessKeyMatches(given: unknown, expected: string | null | undefined, minLength = 8): boolean {
  const exp = String(expected ?? '').trim();
  if (exp.length < minLength) return false;
  const g = Buffer.from(String(given ?? ''));
  const e = Buffer.from(exp);
  return g.length === e.length && timingSafeEqual(g, e);
}
