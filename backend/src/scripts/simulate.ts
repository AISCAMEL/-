// 会話シミュレーション（課金APIを使わない確認手段）。
//   npm run sim                 … 全シナリオを再生して結果を表示
//   npm run sim -- 3            … シナリオ「3」だけ
//   npm run sim -- --json       … 結果をJSONで出す
// すべてのシナリオに合格すると終了コード 0、1つでも不合格なら 1。

// 念のため、実在のサービスに接続しうる環境変数を、モジュールを読み込む前に外す。
// （シミュレーションは台本LLMとメモリ上の予約だけを使い、LLM・TTS・Twilio・DB には接続しない。）
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'DATABASE_URL', 'TWILIO_AUTH_TOKEN', 'TWILIO_ACCOUNT_SID', 'RESEND_API_KEY']) {
  delete process.env[k];
}

const { SCENARIOS } = await import('../sim/scenarios.js');
const { runScenario, formatResult } = await import('../sim/runner.js');

const args = process.argv.slice(2);
const json = args.includes('--json');
const only = args.filter((a) => !a.startsWith('--'));
const targets = only.length ? SCENARIOS.filter((s) => only.includes(s.id)) : SCENARIOS;
if (targets.length === 0) {
  console.error(`シナリオが見つかりません: ${only.join(', ')}（あるもの: ${SCENARIOS.map((s) => s.id).join(', ')}）`);
  process.exit(2);
}

const results = [];
for (const sc of targets) results.push(await runScenario(sc));

if (json) {
  console.log(JSON.stringify(results.map((r) => ({
    id: r.scenario.id, title: r.scenario.title, passed: r.passed, llmCalls: r.llmCalls,
    turns: r.turns, bookings: r.bookings, memo: r.memo, checks: r.checks,
  })), null, 2));
} else {
  for (const r of results) console.log(formatResult(r) + '\n');
  const ok = results.filter((r) => r.passed).length;
  const checks = results.reduce((n, r) => n + r.checks.length, 0);
  const okChecks = results.reduce((n, r) => n + r.checks.filter((c) => c.ok).length, 0);
  console.log(`シナリオ ${ok}/${results.length} 合格（検査 ${okChecks}/${checks}）`);
}
process.exit(results.every((r) => r.passed) ? 0 : 1);

export {};
