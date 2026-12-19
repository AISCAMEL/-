// テナントごとの応対方針（tenant_settings.ai_policy, jsonb）。
// 空 {} のときは従来どおりの挙動（既存テナント＝BUYMO 等に影響しない）。
// 値はすべて「明示したときだけ効く」opt-in。
import type { AiPolicy, TenantContext } from '../types.js';

/** DB/JSONから来た値を安全な AiPolicy に正規化する（未知のキー・型違いは捨てる）。 */
export function parseAiPolicy(raw: unknown): AiPolicy {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return {}; }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const out: AiPolicy = {};
  if (o.assessment_rules === 'auto' || o.assessment_rules === 'off') out.assessment_rules = o.assessment_rules;
  if (typeof o.stt_hints === 'string') out.stt_hints = o.stt_hints.slice(0, 1000);
  if (typeof o.disclose_ai === 'boolean') out.disclose_ai = o.disclose_ai;
  if (o.notifications === 'default' || o.notifications === 'off') out.notifications = o.notifications;
  if (typeof o.reply_guard === 'boolean') out.reply_guard = o.reply_guard;
  if (typeof o.guard_message === 'string' && o.guard_message.trim()) out.guard_message = o.guard_message.trim().slice(0, 300);
  if (o.booking === 'calendar' || o.booking === 'request_only') out.booking = o.booking;
  if (typeof o.redact_credit_info === 'boolean') out.redact_credit_info = o.redact_credit_info;
  if (o.demo === true) out.demo = true;
  return out;
}

/** 設定APIで受け取った ai_policy の検証。問題があればエラーメッセージ。 */
export function validateAiPolicy(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'ai_policy はオブジェクトで指定してください。';
  const o = raw as Record<string, unknown>;
  const allowed = ['assessment_rules', 'stt_hints', 'disclose_ai', 'notifications', 'reply_guard', 'guard_message', 'booking', 'redact_credit_info', 'demo'];
  const unknown = Object.keys(o).filter((k) => !allowed.includes(k));
  if (unknown.length) return `ai_policy に未対応の項目があります: ${unknown.join(', ')}`;
  if (o.assessment_rules !== undefined && o.assessment_rules !== 'auto' && o.assessment_rules !== 'off') {
    return 'ai_policy.assessment_rules は auto / off のどちらかです。';
  }
  if (o.notifications !== undefined && o.notifications !== 'default' && o.notifications !== 'off') {
    return 'ai_policy.notifications は default / off のどちらかです。';
  }
  if (o.booking !== undefined && o.booking !== 'calendar' && o.booking !== 'request_only') {
    return 'ai_policy.booking は calendar / request_only のどちらかです。';
  }
  for (const k of ['disclose_ai', 'reply_guard', 'redact_credit_info', 'demo']) {
    if (o[k] !== undefined && typeof o[k] !== 'boolean') return `ai_policy.${k} は true / false で指定してください。`;
  }
  for (const k of ['stt_hints', 'guard_message']) {
    if (o[k] !== undefined && typeof o[k] !== 'string') return `ai_policy.${k} は文字列で指定してください。`;
  }
  return null;
}

/**
 * 買取・査定（BUYMO型）の専用ルールを付けるか。
 * ai_policy.assessment_rules='off' なら業種・受付種別に関係なく付けない。
 * 未指定（auto）は従来の判定（業種に 買取|査定、または受付種別に 査定）。
 */
export function assessmentRulesFor(
  industry: string | null | undefined, receptionTypes: string[] | null | undefined, policy?: AiPolicy | null,
): boolean {
  if (policy?.assessment_rules === 'off') return false;
  if (/買取|査定/.test(String(industry ?? ''))) return true;
  if ((receptionTypes ?? []).some((t) => /査定/.test(String(t)))) return true;
  return false;
}

export function isAssessmentCtx(ctx: Pick<TenantContext, 'industry' | 'receptionTypes' | 'aiPolicy'>): boolean {
  return assessmentRulesFor(ctx.industry, ctx.receptionTypes, ctx.aiPolicy);
}

/** 通知（Slack/メール）をこのテナントでは一切送らないか。全体共通の宛先へのフォールバックも止める。 */
export function notificationsOff(policy?: AiPolicy | null): boolean {
  return policy?.notifications === 'off';
}

/** 音声認識ヒント。テナントに指定があればそれを、無ければ全体設定（従来どおり）。 */
export function sttHintsFor(policy: AiPolicy | null | undefined, globalHints: string): string {
  const own = (policy?.stt_hints ?? '').trim();
  return own || globalHints;
}

// ---------------------------------------------------------------------------
// 返答ガード（reply_guard=true のテナントだけ）。
// LLM が誤って口にした「断定してはいけない内容」を、読み上げ前に折り返し案内へ差し替える。
// プロンプトでの指示に加えた二重の安全策。対象は文単位。
// ---------------------------------------------------------------------------

export const DEFAULT_GUARD_MESSAGE =
  'その点は担当者が確認のうえ、折り返しご案内いたします。';

export interface GuardRule { id: string; label: string; re: RegExp }

/** 1文に含まれていたら差し替える表現。誤検知より「言わない」を優先する。 */
export const GUARD_RULES: GuardRule[] = [
  // 金額（〇円・〇万円・〇千円）。電話番号・日時は対象外。
  { id: 'amount', label: '金額', re: /[0-9０-９一二三四五六七八九十百千]+\s*(万|千)?\s*円/ },
  // 金利・利率・パーセント
  { id: 'rate', label: '金利・利率', re: /(金利|利率|年利|実質年率|ローン金利)[^。！？]{0,12}([0-9０-９.．]+\s*(%|％|パーセント)|低い|安い|お得)|[0-9０-９.．]+\s*(%|％|パーセント)/ },
  // 審査に通る・通らない・可否の断定
  { id: 'loan_approval', label: '審査可否', re: /(審査|ローン)[^。！？]{0,10}(通ります|通る|通れ|通りやすい|大丈夫|問題(あり|ござい)ません|承認され|落ち(ます|る)|難しい|厳しい|可能です|組めます)/ },
  { id: 'loan_term', label: '審査期間', re: /審査[^。！？]{0,6}(期間|日数|結果)[^。！？]{0,10}([0-9０-９一二三四五六七八九十]+\s*(日|週間|時間|営業日)|即日)/ },
  // 在庫の断定
  { id: 'stock', label: '在庫の断定', re: /在庫(が|は)?[^。！？]{0,6}(あります|ございます|有ります|ありません|ございません|切れ|残って)/ },
  // 査定額・買取額・下取り額の提示
  { id: 'appraisal', label: '査定額', re: /(査定額|買取額|買取価格|下取り額|下取り価格|相場)[^。！？]{0,10}(は|が|で|くらい|ほど|程度|前後)/ },
  // 他社（BUYMO）固有の情報の混入
  // （お客様の名字・地名と区別できない語＝「吉田」「いわき」単独は対象にしない）
  { id: 'foreign_brand', label: '他社固有情報', re: /BUYMO|バイモ|いわき市(のみ|限定|内)|四倉町|土日[^。！？]{0,4}出張査定/ },
];

export function guardViolations(sentence: string): GuardRule[] {
  return GUARD_RULES.filter((r) => r.re.test(sentence));
}

/** 文に分割（句点・感嘆・疑問・改行で区切り、区切り文字は残す）。 */
function splitSentences(text: string): string[] {
  return text.match(/[^。！？!?\n]*[。！？!?\n]+|[^。！？!?\n]+$/g) ?? [];
}

/** 返答全体を検査し、違反した文を差し替える。違反が無ければそのまま返す。 */
export function guardReply(text: string, policy?: AiPolicy | null): { text: string; hits: string[] } {
  if (!policy?.reply_guard || !text) return { text, hits: [] };
  const msg = policy.guard_message || DEFAULT_GUARD_MESSAGE;
  const hits: string[] = [];
  let replaced = false;
  const out: string[] = [];
  for (const s of splitSentences(text)) {
    const v = guardViolations(s);
    if (v.length) {
      hits.push(...v.map((r) => r.id));
      if (!replaced) { out.push(msg); replaced = true; } // 差し替え文は1回だけ
    } else {
      out.push(s);
    }
  }
  return { text: out.join(''), hits: [...new Set(hits)] };
}

/**
 * ストリーミング用のガード。文が完結するまで溜めてから検査して流す。
 * reply_guard が無効なら素通し（遅延なし）。
 */
export function createGuardedDelta(
  onDelta: (t: string) => void, policy?: AiPolicy | null,
): { push: (t: string) => void; flush: () => void; hits: () => string[] } {
  if (!policy?.reply_guard) return { push: onDelta, flush: () => {}, hits: () => [] };
  const msg = policy.guard_message || DEFAULT_GUARD_MESSAGE;
  let buf = '';
  let replaced = false;
  const found = new Set<string>();
  const emit = (sentence: string) => {
    const v = guardViolations(sentence);
    if (v.length) {
      v.forEach((r) => found.add(r.id));
      if (!replaced) { onDelta(msg); replaced = true; }
      return;
    }
    onDelta(sentence);
  };
  return {
    push(t: string) {
      buf += t;
      let m: RegExpMatchArray | null;
      while ((m = buf.match(/^[^。！？!?\n]*[。！？!?\n]+/))) {
        emit(m[0]);
        buf = buf.slice(m[0].length);
      }
    },
    flush() {
      if (buf) { emit(buf); buf = ''; }
    },
    hits: () => [...found],
  };
}

// ---------------------------------------------------------------------------
// 信用情報の記録省略（redact_credit_info=true のテナントだけ）。
// お客様の発言に信用情報（債務整理・自己破産・滞納・借入・年収 等）が含まれたら、
// 文字起こし・要約に残す文を置き換える（AIはその場の応答には使うが、保存しない）。
// ---------------------------------------------------------------------------
export const CREDIT_INFO_RE =
  /債務整理|自己破産|破産|任意整理|個人再生|滞納|延滞|ブラック|借金|借入|借り入れ|お借り入れ|キャッシング|消費者金融|年収|信用情報|事故情報|審査に落ち/;
export const CREDIT_REDACTED = '（信用情報に関わる発言のため、記録を省略しました）';

export function redactCreditInfo(text: string, policy?: AiPolicy | null): string {
  if (!policy?.redact_credit_info || !text) return text;
  return CREDIT_INFO_RE.test(text) ? CREDIT_REDACTED : text;
}
