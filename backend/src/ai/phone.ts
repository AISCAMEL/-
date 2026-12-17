// 電話番号の「聞き取り」と「読み上げ」を安定させるための純粋関数群。
//
// 先頭桁欠けの原因（再現済み・test/phone.test.ts）:
//  (1) 読み上げ側：AIが指示どおり「090、1234、5678」と読点で区切って復唱すると、
//      従来の変換は区切りごとに7桁未満と判定して数字のまま TTS に渡していた。
//      TTS は「090」を「きゅうじゅう」、「03」を「さん」と読むため、先頭の0が消える。
//  (2) 聞き取り側：音声認識(STT)が冒頭の「ゼロ」を落とし「90-1234-5678」等になっても、
//      コード側では検知せず、プロンプトの注意書きだけに頼っていた。
// ここでは (1) 区切り込みで番号全体をカタカナ読みに変換し、(2) STT結果から欠けを検知して
// AI に注記を渡す。番号を勝手に補完して確定することはしない（必ず復唱確認させる）。

const DIGIT_KANA: Record<string, string> = {
  '0': 'ゼロ', '1': 'イチ', '2': 'ニー', '3': 'サン', '4': 'ヨン',
  '5': 'ゴー', '6': 'ロク', '7': 'ナナ', '8': 'ハチ', '9': 'キュウ',
};

const KANJI_DIGIT: Record<string, string> = {
  '〇': '0', '零': '0', '一': '1', '二': '2', '三': '3', '四': '4',
  '五': '5', '六': '6', '七': '7', '八': '8', '九': '9',
};

/** 全角数字→半角。 */
export function toHalfWidthDigits(s: string): string {
  return s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

// 数字の直後にこれらが続くものは金額・数量・日時なので電話番号ではない。
const COUNTER = /^(?:円|万|億|千|年|月|日|時|分|秒|歳|才|番|号|台|件|人|点|個|キロ|km|kg|cc|cm|m|℃|度|%|％|丁目|番地|:|：)/;

// 数字の塊と区切り（ハイフン類・空白・中黒・括弧・読点・カンマ）からなる連続トークン。
// 読点「、」とカンマも区切りとして含めるのが今回の修正点。
const SEP = '\\-－−ー‐ 　・()（）、，,';
const TOKEN = new RegExp(`[0-9０-９][0-9０-９${SEP}]*[0-9０-９]|[0-9０-９]`, 'g');

function toKana(digits: string): string {
  return digits.split('').map((d) => DIGIT_KANA[d] ?? d).join('・');
}

// 区切りが無い番号は、日本の一般的な区切り方で3〜4桁ずつに分ける（復唱しやすくするため）。
function defaultGroups(d: string): string[] {
  if (d.length === 11) return [d.slice(0, 3), d.slice(3, 7), d.slice(7)];          // 090-1234-5678
  if (d.length === 10 && /^0(120|800)/.test(d)) return [d.slice(0, 4), d.slice(4, 7), d.slice(7)]; // 0120-123-456
  if (d.length === 10 && /^0[36]/.test(d)) return [d.slice(0, 2), d.slice(2, 6), d.slice(6)];      // 03-1234-5678
  if (d.length === 10) return [d.slice(0, 3), d.slice(3, 6), d.slice(6)];          // 024-123-4567
  return [d];
}

/**
 * 発話テキスト中の電話番号らしい数字列を、区切りを保ったままカタカナ読みに変換する。
 * - 「090-1234-5678」「090、1234、5678」「09012345678」いずれも
 *   「ゼロ・キュウ・ゼロ、イチ・ニー・サン・ヨン、ゴー・ロク・ナナ・ハチ」になる。
 * - 金額（1,500,000円）・時刻（10時、09:30）・日付・短い数（3名）は変換しない。
 * - 0 で始まる2桁以上の数字（「03」「090」単独など）は、TTS が先頭の0を落とすので変換する。
 */
export function speakPhoneNumbers(text: string): string {
  if (!text) return text;
  return text.replace(TOKEN, (m: string, offset: number, full: string) => {
    const after = full.slice(offset + m.length);
    if (COUNTER.test(after)) return m;
    // カンマ区切りの3桁ごと（1,500,000）は金額表記なので触らない。
    if (/^[0-9０-９]{1,3}([,，][0-9０-９]{3})+$/.test(m)) return m;
    const half = toHalfWidthDigits(m);
    const groups = half.split(/[^0-9]+/).filter(Boolean);
    const digits = groups.join('');
    const leadingZero = digits.length >= 2 && digits[0] === '0';
    if (digits.length < 7 && !leadingZero) {
      // 7桁未満で0始まりでもない数字は、時刻・金額・数量なので数字のまま。
      return m;
    }
    // 区切り文字の後ろの読点・空白など、元の末尾記号は保持しない（数字だけを置換）。
    const parts = groups.length > 1 ? groups : defaultGroups(digits);
    return parts.map(toKana).join('、');
  });
}

export type HeardPhoneStatus = 'ok' | 'missing_leading_zero' | 'suspicious';

export interface HeardPhone {
  /** 聞き取った数字（区切りを除いた半角数字）。 */
  digits: string;
  status: HeardPhoneStatus;
  /** 先頭の0が欠けたと推定できる場合の補完候補（ハイフン区切り）。確定値ではない。 */
  candidate: string | null;
}

function hyphenate(d: string): string {
  return defaultGroups(d).join('-');
}

// STT の結果を数字に寄せる（全角・2文字以上続く漢数字・カタカナの「ゼロ」）。
// 「さん」「いち」「に」等のかな読みは「吉田さん」「一度」等の普通の言葉と衝突するので数字化しない
// （Google の日本語STTは電話番号を通常アラビア数字で返す）。
function normalizeSpokenDigits(text: string): string {
  let s = toHalfWidthDigits(text);
  s = s.replace(/[〇零一二三四五六七八九]{2,}/g, (run) => run.split('').map((c) => KANJI_DIGIT[c] ?? c).join(''));
  s = s.replace(/ゼロ/g, '0');
  return s;
}

/**
 * お客様の発話（STT結果）から電話番号らしい数字列を探し、先頭桁の欠けを判定する。
 * 電話番号らしい列（区切り込みで合計9〜11桁）が無ければ null。
 *  - ok: 0始まりで、携帯(070/080/090/050)は11桁、それ以外は10桁。
 *  - missing_leading_zero: 0始まりでない10桁で、先頭が 70/80/90/50/120 等 → 0が落ちた可能性大（候補あり）。
 *    0始まりでない9桁で先頭が 3/6 等（市外局番1桁の固定電話）も同様。
 *  - suspicious: それ以外の不整合（0始まりでない・携帯なのに10桁 など）。候補は出さない。
 */
export function inspectHeardPhone(text: string): HeardPhone | null {
  if (!text) return null;
  const s = normalizeSpokenDigits(text);
  const token = /[0-9][0-9\-－−ー‐ 　・()（）、，,.]*[0-9]/g;
  let best: string | null = null;
  for (const m of s.match(token) ?? []) {
    // 「3、090…」のように前に別の数が付いて桁が多すぎる場合は、左の塊から外して探す。
    const groups = m.split(/[^0-9]+/).filter(Boolean);
    for (let i = 0; i < groups.length; i++) {
      const d = groups.slice(i).join('');
      if (d.length >= 9 && d.length <= 11) {
        if (!best || d.length > best.length) best = d;
        break;
      }
    }
  }
  if (!best) return null;
  const d = best;
  const isMobilePrefix = (x: string) => /^0[5789]0/.test(x);
  if (d.startsWith('0')) {
    if (isMobilePrefix(d)) {
      return d.length === 11
        ? { digits: d, status: 'ok', candidate: null }
        : { digits: d, status: 'suspicious', candidate: null };
    }
    return d.length === 10
      ? { digits: d, status: 'ok', candidate: null }
      : { digits: d, status: 'suspicious', candidate: null };
  }
  // 0始まりでない＝冒頭の「ゼロ」を聞き落とした可能性。
  const withZero = '0' + d;
  if (d.length === 10 && isMobilePrefix(withZero)) {
    return { digits: d, status: 'missing_leading_zero', candidate: hyphenate(withZero) };
  }
  if (d.length === 9 && !isMobilePrefix(withZero)) {
    return { digits: d, status: 'missing_leading_zero', candidate: hyphenate(withZero) };
  }
  return { digits: d, status: 'suspicious', candidate: null };
}

/**
 * AI に渡すための注記。問題が無ければ null。
 * 番号は確定させず、必ず「最初のゼロから言い直し」か「候補の復唱確認」をさせる。
 */
export function phoneHeardNote(text: string): string | null {
  const r = inspectHeardPhone(text);
  if (!r || r.status === 'ok') return null;
  if (r.status === 'missing_leading_zero' && r.candidate) {
    return `（システム注記・お客様には読み上げない：音声認識では電話番号が「${r.digits}」と聞こえました。` +
      `日本の電話番号は0から始まるため、冒頭の「ゼロ」が聞き取れていない可能性が高いです。` +
      `候補は ${r.candidate} です。この番号で確定せず、候補を3〜4桁ずつ区切ってカタカナで復唱し` +
      `（例「ゼロ・キュウ・ゼロ、…でお間違いないですか」）、お客様の「はい」を得てから進めてください。` +
      `違うと言われたら、最初のゼロからゆっくり言い直していただいてください。）`;
  }
  return `（システム注記・お客様には読み上げない：音声認識では電話番号が「${r.digits}」（${r.digits.length}桁）と聞こえましたが、` +
    `桁数や先頭が日本の電話番号として不自然です（携帯は090/080/070で始まる11桁、固定は0から始まる10桁）。` +
    `確定せず「恐れ入ります、お電話番号を最初のゼロからもう一度ゆっくりお願いできますか」と聞き直してください。）`;
}

/**
 * ストリーミング発話用のフィルタ。数字の途中でトークンが切れても番号全体を
 * まとめて変換できるよう、末尾の「数字・区切りの連続」だけを保留して流す。
 */
export function createSpeechStreamFilter(onDelta: (t: string) => void): { push(t: string): void; flush(): void } {
  let buf = '';
  const tail = new RegExp(`[0-9０-９][0-9０-９${SEP}]*$`);
  return {
    push(t: string) {
      if (!t) return;
      buf += t;
      const m = buf.match(tail);
      const cut = m ? buf.length - m[0].length : buf.length;
      // 保留部分の直前1文字も COUNTER 判定に必要なので、数字の後に来る文字は次の push で一緒に流れる。
      if (cut > 0) {
        const out = speakPhoneNumbers(buf.slice(0, cut));
        buf = buf.slice(cut);
        if (out) onDelta(out);
      }
    },
    flush() {
      if (buf) { const out = speakPhoneNumbers(buf); buf = ''; if (out) onDelta(out); }
    },
  };
}
