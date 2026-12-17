// 希望日時の決定的な解析と、過去日時・営業時間のチェック（LLMを使わない）。
//
// 「明日の3時」「来週の火曜の午後」「12月20日10時半」などを、日本時間の具体的な日付・時刻に変換する。
// 変換結果は必ずお客様に復唱して確認する前提（ここで確定はしない）。推定を含む場合は assumptions に書く。

const WD_JA = ['日', '月', '火', '水', '木', '金', '土'];
const WD_KEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export type DayPeriod = 'morning' | 'afternoon' | 'evening';

export interface ParsedDateTime {
  /** YYYY-MM-DD（JST）。日付が読み取れなければ null。 */
  date: string | null;
  /** HH:MM（24時間制, JST）。時刻が読み取れなければ null。 */
  time: string | null;
  /** 「午前中」「午後」など、時刻の代わりに時間帯だけ言われた場合。 */
  period: DayPeriod | null;
  /** お客様に復唱する（読み上げる）表記。例「12月18日、金曜日の午後3時」。 */
  label: string;
  /** 引き継ぎメモ用の表記。例「2026-12-18（金）15:00」。 */
  display: string;
  /** 相対表現（明日・来週 等）から変換したか。 */
  relative: boolean;
  /** 解析時に置いた仮定（例「3時→午後3時と解釈」）。復唱で確認する。 */
  assumptions: string[];
  /** 一つに決められない点（例「週末＝土曜か日曜か」）。確認が必要。 */
  ambiguous: string[];
  /** 元の言い方（引き継ぎメモ用）。 */
  source: string;
}

export type DateCheckStatus =
  | 'ok'               // 営業時間内（判定できた）
  | 'past'             // 過去の日時
  | 'closed_day'       // 休業日
  | 'outside_hours'    // 営業時間外の時刻
  | 'unknown_hours'    // 営業時間データが無い（断定しない）
  | 'incomplete';      // 日付が無い等で判定できない

export interface DateCheck {
  status: DateCheckStatus;
  /** その曜日の営業時間（例「10:00〜19:00」）。分からなければ null。 */
  hoursLabel: string | null;
  /** お客様へ伝える／AIへの注記に使う短い説明。 */
  message: string | null;
}

// ---- 日本時間の基本ユーティリティ ----

/** Date → JST の {y, m, d, wd, hh, mm}。 */
export function jstParts(now: Date): { y: number; m: number; d: number; wd: number; hh: number; mm: number } {
  const j = new Date(now.getTime() + 9 * 3600_000);
  return {
    y: j.getUTCFullYear(), m: j.getUTCMonth() + 1, d: j.getUTCDate(), wd: j.getUTCDay(),
    hh: j.getUTCHours(), mm: j.getUTCMinutes(),
  };
}

function pad(n: number): string { return String(n).padStart(2, '0'); }
export function ymd(y: number, m: number, d: number): string { return `${y}-${pad(m)}-${pad(d)}`; }

/** YYYY-MM-DD に日数を足す（JSTの暦日）。 */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 86400_000);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400_000);
}

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// ---- 数字の正規化（全角・簡単な漢数字） ----

const KANJI: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 「十五」「二十三」「三」など 99 までの漢数字をアラビア数字へ。 */
function kanjiNumber(s: string): number | null {
  if (!/^[〇零一二三四五六七八九十]+$/.test(s)) return null;
  if (!s.includes('十')) {
    if (s.length !== 1) return null;
    return KANJI[s] ?? null;
  }
  const [a, b] = s.split('十');
  const tens = a === '' ? 1 : KANJI[a];
  const ones = b === '' ? 0 : KANJI[b];
  if (tens === undefined || ones === undefined) return null;
  return tens * 10 + ones;
}

function normalize(text: string): string {
  let s = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/：/g, ':');
  // 単位の前の漢数字だけを数字にする（「一度」などの普通の言葉は触らない）。
  s = s.replace(/([〇零一二三四五六七八九十]+)(?=(月|日|時|分))/g, (m) => {
    const n = kanjiNumber(m);
    return n === null ? m : String(n);
  });
  s = s.replace(/半(?!日)/g, '半');
  return s;
}

// ---- 解析本体 ----

const WD_RE = '(日|月|火|水|木|金|土)曜';

/**
 * 発話から希望日時を読み取る。日付も時刻も時間帯も無ければ null。
 * now は判定基準の現在時刻（テストで固定できるように引数）。
 */
export function parseJapaneseDateTime(text: string, now: Date = new Date()): ParsedDateTime | null {
  if (!text) return null;
  const s = normalize(text);
  const today = jstParts(now);
  const todayYmd = ymd(today.y, today.m, today.d);
  const assumptions: string[] = [];
  const ambiguous: string[] = [];
  let date: string | null = null;
  let relative = false;

  // 1) 明示の月日（12月20日 / 12/20）
  const md = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/) ?? s.match(/(?<![\d:])(\d{1,2})\/(\d{1,2})(?![\d/])/);
  if (md) {
    const m = Number(md[1]); const d = Number(md[2]);
    let y = today.y;
    if (validDate(y, m, d)) {
      let cand = ymd(y, m, d);
      const diff = daysBetween(todayYmd, cand);
      // 60日より前の月日は「来年」とみなす（例：12月に「1月5日」）。直近の過去日はそのまま＝過去として指摘する。
      if (diff < -60) { y += 1; cand = ymd(y, m, d); assumptions.push(`${y}年と解釈`); }
      date = cand;
    }
  }

  // 2) 相対日（今日・明日・明後日…）
  if (!date) {
    const rel: [RegExp, number][] = [
      [/(しあさって|明々後日)/, 3],
      [/(あさって|明後日)/, 2],
      [/(明日|あした|あす)/, 1],
      [/(今日|本日|きょう)/, 0],
    ];
    for (const [re, n] of rel) {
      if (re.test(s)) { date = addDays(todayYmd, n); relative = true; break; }
    }
  }

  // 3) 曜日（来週の火曜 / 今週金曜 / 再来週 / 火曜日）
  if (!date) {
    const w = s.match(new RegExp(`(再来週|来週|今週)?\\s*の?\\s*${WD_RE}`));
    if (w) {
      const target = WD_JA.indexOf(w[2]);
      const which = w[1] ?? '';
      // 週は月曜始まりで数える。
      const mondayOffset = (today.wd + 6) % 7; // 今日が月曜からの何日目か
      const thisMonday = addDays(todayYmd, -mondayOffset);
      const targetOffset = (target + 6) % 7; // 月曜=0 … 日曜=6
      if (which === '来週') date = addDays(thisMonday, 7 + targetOffset);
      else if (which === '再来週') date = addDays(thisMonday, 14 + targetOffset);
      else if (which === '今週') date = addDays(thisMonday, targetOffset);
      else {
        // 曜日だけ → 今日以降で最も近いその曜日（今日がその曜日なら今日）。
        const ahead = (target - today.wd + 7) % 7;
        date = addDays(todayYmd, ahead);
        assumptions.push('直近のその曜日と解釈');
      }
      relative = true;
    }
  }

  // 4) 週末・来週だけ等の曖昧な言い方
  if (!date) {
    if (/(今週末|週末|土日)/.test(s)) {
      const ahead = (6 - today.wd + 7) % 7;
      date = addDays(todayYmd, ahead);
      relative = true;
      ambiguous.push('週末（土曜か日曜か）');
    } else if (/来週/.test(s)) {
      relative = true;
      ambiguous.push('来週の何曜日か');
    }
  }

  // 5) 日だけ（20日）
  if (!date) {
    const dOnly = s.match(/(?<![\d月])(\d{1,2})\s*日(?!本|曜|間|中)/);
    if (dOnly) {
      const d = Number(dOnly[1]);
      let y = today.y; let m = today.m;
      if (d < today.d) { m += 1; if (m > 12) { m = 1; y += 1; } assumptions.push(`${m}月と解釈`); }
      if (validDate(y, m, d)) date = ymd(y, m, d);
    }
  }

  // ---- 時刻 ----
  let time: string | null = null;
  let period: DayPeriod | null = null;
  const pm = /(午後|夕方|夜|ごご)/.test(s);
  const am = /(午前|朝|ごぜん)/.test(s);
  const hm = s.match(/(\d{1,2}):(\d{2})/);
  const hJa = s.match(/(\d{1,2})\s*時\s*(?:(\d{1,2})\s*分|(半))?/);
  if (/正午|お昼の?12時/.test(s)) time = '12:00';
  else if (hm || hJa) {
    let h = Number(hm ? hm[1] : hJa![1]);
    const mm = hm ? Number(hm[2]) : hJa![2] ? Number(hJa![2]) : hJa![3] ? 30 : 0;
    if (h <= 24 && mm < 60) {
      if (pm && h < 12) h += 12;
      else if (!am && !pm && h >= 1 && h <= 7) {
        // 「3時」とだけ言われたら、受付の文脈では午後とみなす（復唱で確認する）。
        h += 12;
        assumptions.push(`${h - 12}時→午後${h - 12}時と解釈`);
      }
      if (h === 24) h = 0;
      time = `${pad(h)}:${pad(mm)}`;
    }
  } else if (/午前中|朝/.test(s)) period = 'morning';
  else if (/午後/.test(s)) period = 'afternoon';
  else if (/夕方|夜/.test(s)) period = 'evening';

  if (!date && !time && !period && ambiguous.length === 0) return null;

  // 日付無しで時刻だけ → 今日の時刻とは決めつけない（確認が必要）。
  if (!date && (time || period)) ambiguous.push('日にち');

  return {
    date, time, period,
    label: formatDateTimeLabel(date, time, period),
    display: formatDateTimeDisplay(date, time, period),
    relative, assumptions, ambiguous,
    source: text.trim().slice(0, 60),
  };
}

/** 引き継ぎメモ用の表記。例「2026-12-18（金）15:00」「2026-12-18（金）午後」。 */
export function formatDateTimeDisplay(date: string | null, time: string | null, period: DayPeriod | null = null): string {
  const d = date ? `${date}（${WD_JA[weekdayOf(date)]}）` : '日付未定';
  const t = time ?? (period ? PERIOD_LABEL[period] : '時刻未定');
  return `${d} ${t}`;
}

const PERIOD_LABEL: Record<DayPeriod, string> = { morning: '午前中', afternoon: '午後', evening: '夕方' };

/** 復唱用の日本語表記（読み上げ前提で括弧を使わない）。例「12月18日、金曜日の午後3時」。 */
export function formatDateTimeLabel(date: string | null, time: string | null, period: DayPeriod | null = null): string {
  const parts: string[] = [];
  if (date) {
    const [, m, d] = date.split('-').map(Number);
    parts.push(`${m}月${d}日、${WD_JA[weekdayOf(date)]}曜日`);
  }
  if (time) {
    const [h, mm] = time.split(':').map(Number);
    const ampm = h < 12 ? '午前' : '午後';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const t = `${ampm}${h12}時${mm === 30 ? '半' : mm ? `${mm}分` : ''}`;
    parts.push(parts.length ? `の${t}` : t);
  } else if (period) {
    parts.push(parts.length ? `の${PERIOD_LABEL[period]}` : PERIOD_LABEL[period]);
  }
  return parts.join('') || '（日時未定）';
}

// ---- 営業時間チェック ----

type Hours = Record<string, [string, string][]>;

function asHours(bh: unknown): Hours | null {
  if (!bh || typeof bh !== 'object') return null;
  const out: Hours = {};
  let any = false;
  for (const k of WD_KEY) {
    const v = (bh as Record<string, unknown>)[k];
    if (Array.isArray(v)) {
      const ranges = v.filter((r): r is [string, string] =>
        Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string');
      out[k] = ranges;
      if (ranges.length) any = true;
    }
  }
  return any ? out : null;
}

/** 営業時間データがあるか（空なら「営業時間は分からない」として断定しない）。 */
export function hasBusinessHours(bh: unknown): boolean {
  return asHours(bh) !== null;
}

// 読み上げ用（「10:00〜19:00」は数字が誤読されやすいので「10時から19時」にする）。
function hmSpeech(hm: string): string {
  const [h, m] = hm.split(':').map(Number);
  return `${h}時${m ? `${m}分` : ''}`;
}
function rangesLabel(r: [string, string][]): string {
  return r.map(([a, b]) => `${hmSpeech(a)}から${hmSpeech(b)}`).join('と、');
}

/**
 * 解析した日時を、現在時刻・営業時間と照らし合わせる。
 * 営業時間データが無いときは 'unknown_hours'（可否を断定しない）。祝日・臨時休業は見ていない。
 */
export function checkDateTime(dt: ParsedDateTime, businessHours: unknown, now: Date = new Date()): DateCheck {
  const today = jstParts(now);
  const todayYmd = ymd(today.y, today.m, today.d);
  if (!dt.date) return { status: 'incomplete', hoursLabel: null, message: null };
  const diff = daysBetween(todayYmd, dt.date);
  const nowHm = `${pad(today.hh)}:${pad(today.mm)}`;
  if (diff < 0 || (diff === 0 && dt.time && dt.time <= nowHm)) {
    return { status: 'past', hoursLabel: null, message: `${dt.label}はすでに過ぎています` };
  }
  const hours = asHours(businessHours);
  if (!hours) return { status: 'unknown_hours', hoursLabel: null, message: '営業時間のデータが無いため、可否は担当者確認' };
  const ranges = hours[WD_KEY[weekdayOf(dt.date)]] ?? [];
  if (ranges.length === 0) {
    return { status: 'closed_day', hoursLabel: null, message: `${WD_JA[weekdayOf(dt.date)]}曜日は休業日です` };
  }
  const label = rangesLabel(ranges);
  if (dt.time && !ranges.some(([o, c]) => dt.time! >= o && dt.time! < c)) {
    return { status: 'outside_hours', hoursLabel: label, message: `その時間は営業時間外です（${label}）` };
  }
  return { status: 'ok', hoursLabel: label, message: null };
}

/** いまが営業時間内か。データが無ければ null（判断しない）。 */
export function isOpenNow(businessHours: unknown, now: Date = new Date()): boolean | null {
  const hours = asHours(businessHours);
  if (!hours) return null;
  const p = jstParts(now);
  const ranges = hours[WD_KEY[p.wd]] ?? [];
  const hm = `${pad(p.hh)}:${pad(p.mm)}`;
  return ranges.some(([o, c]) => hm >= o && hm < c);
}
