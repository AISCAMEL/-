import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INDUSTRY_TEMPLATES, getTemplate } from '../src/templates/industry.js';
import { isAssessmentTenant } from '../src/calendar/index.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// 全テンプレートに業種別の初期設定（営業時間・受付タイプ・方針・所要時間）が入っていること。
test('全テンプレートに拡張フィールドが揃っている', () => {
  for (const t of INDUSTRY_TEMPLATES) {
    assert.ok(t.business_hours && Object.keys(t.business_hours).length > 0, `${t.key}: business_hours`);
    assert.ok(t.holiday_settings && Array.isArray(t.holiday_settings.weekly), `${t.key}: holiday_settings`);
    assert.ok(typeof t.reception_types === 'string' && t.reception_types.length > 0, `${t.key}: reception_types`);
    assert.ok(typeof t.ai_instructions === 'string' && t.ai_instructions.length > 0, `${t.key}: ai_instructions`);
    assert.ok(typeof t.appointment_duration_min === 'number' && t.appointment_duration_min > 0, `${t.key}: duration`);
  }
});

// business_hours の曜日キーと [開始,終了] の形式が妥当であること。
test('business_hours の曜日キー・時刻形式が妥当', () => {
  const hhmm = /^\d{2}:\d{2}$/;
  for (const t of INDUSTRY_TEMPLATES) {
    for (const [day, ranges] of Object.entries(t.business_hours!)) {
      assert.ok(DAYS.includes(day), `${t.key}: 不正な曜日キー ${day}`);
      for (const r of ranges) {
        assert.equal(r.length, 2, `${t.key}/${day}: レンジは[開始,終了]`);
        assert.ok(hhmm.test(r[0]) && hhmm.test(r[1]), `${t.key}/${day}: 時刻形式`);
        assert.ok(r[0] < r[1], `${t.key}/${day}: 開始<終了`);
      }
    }
  }
});

// ジャンル切り分け：査定テナント判定になるのは買取専門(car_buyout)だけ。
test('査定テナント判定になるテンプレートは car_buyout のみ', () => {
  for (const t of INDUSTRY_TEMPLATES) {
    const rt = (t.reception_types ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const assess = isAssessmentTenant(t.industry, rt);
    if (t.key === 'car_buyout') {
      assert.equal(assess, true, 'car_buyout は査定テナントであるべき');
    } else {
      assert.equal(assess, false, `${t.key} は非査定（汎用）であるべき`);
    }
  }
});

// 買取専門以外の reception_types に「査定」トークンを含めない（含めると車買取専用ルールが誤適用される）。
test('car_buyout 以外の reception_types に「査定」を含めない', () => {
  for (const t of INDUSTRY_TEMPLATES) {
    if (t.key === 'car_buyout') continue;
    assert.ok(!/査定/.test(t.reception_types ?? ''), `${t.key}: reception_types に査定トークンが混入`);
  }
});

// getTemplate は key で引ける。
test('getTemplate: 既知キーで取得できる', () => {
  assert.equal(getTemplate('seitai')?.industry, '整体・接骨院');
  assert.equal(getTemplate('car_buyout')?.industry, '車買取');
  assert.equal(getTemplate('__none__'), undefined);
});
