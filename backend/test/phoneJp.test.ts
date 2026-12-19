import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeJpDigits, isJpMobile, toE164Jp, fixedAreaCodeLength, splitJpPhone, formatJpPhone, speakJpPhone,
} from '../src/ai/phoneJp.js';
import { speakPhoneNumbers } from '../src/ai/llm.js';
import { callerNumberForPrompt } from '../src/ai/prompts.js';

// ---- 携帯は 3-4-4 ----
test('splitJpPhone: 携帯（090/080/070）は3-4-4', () => {
  assert.deepEqual(splitJpPhone('080-1674-9492'), [3, 4, 4]);
  assert.deepEqual(splitJpPhone('09012345678'), [3, 4, 4]);
  assert.deepEqual(splitJpPhone('07011112222'), [3, 4, 4]);
  assert.equal(formatJpPhone('08016749492'), '080-1674-9492');
});

test('normalizeJpDigits: 全角・+81・区切り記号を正規化', () => {
  assert.equal(normalizeJpDigits('０８０－１６７４－９４９２'), '08016749492');
  assert.equal(normalizeJpDigits('+81 80 1674 9492'), '08016749492');
  assert.equal(normalizeJpDigits('(0246) 12-3456'), '0246123456');
  assert.equal(toE164Jp('080-1674-9492'), '+818016749492');
  assert.equal(isJpMobile('+818016749492'), true);
  assert.equal(isJpMobile('050-1721-5674'), false); // IP電話はSMS不可扱い
  assert.equal(isJpMobile('0246-12-3456'), false);
});

// ---- 固定電話は市外局番の桁数で区切る ----
test('fixedAreaCodeLength: 東京03・大阪06は2桁', () => {
  assert.equal(fixedAreaCodeLength('0312345678'), 2);
  assert.equal(fixedAreaCodeLength('0612345678'), 2);
  assert.equal(formatJpPhone('0312345678'), '03-1234-5678');
});

test('fixedAreaCodeLength: 福島市・郡山は024（3桁）、会津若松0242・いわき0246は4桁', () => {
  assert.equal(fixedAreaCodeLength('0245123456'), 3); // 福島市 024-5xx
  assert.equal(fixedAreaCodeLength('0249123456'), 3); // 郡山 024-9xx
  assert.equal(fixedAreaCodeLength('0242234567'), 4); // 会津若松
  assert.equal(fixedAreaCodeLength('0246123456'), 4); // いわき
  assert.equal(formatJpPhone('0245123456'), '024-512-3456');
  assert.equal(formatJpPhone('0242234567'), '0242-23-4567');
  assert.equal(formatJpPhone('0246123456'), '0246-12-3456');
});

test('fixedAreaCodeLength: 所沢04-29・柏04-71は2桁、札幌011は3桁、北海道の5桁局番', () => {
  assert.equal(fixedAreaCodeLength('0429123456'), 2);
  assert.equal(fixedAreaCodeLength('0471123456'), 2);
  assert.equal(fixedAreaCodeLength('0112345678'), 3);
  assert.equal(formatJpPhone('0112345678'), '011-234-5678');
  assert.equal(fixedAreaCodeLength('0126712345'), 5);
  assert.deepEqual(splitJpPhone('0126712345'), [5, 1, 4]);
});

test('splitJpPhone: フリーダイヤル・ナビダイヤル', () => {
  assert.deepEqual(splitJpPhone('0120123456'), [4, 3, 3]);
  assert.equal(formatJpPhone('0570123456'), '0570-123-456');
  assert.deepEqual(splitJpPhone('08001234567'), [4, 3, 4]);
});

test('fixedAreaCodeLength/splitJpPhone: 固定電話でない番号は null', () => {
  assert.equal(fixedAreaCodeLength('08016749492'), null);
  assert.equal(splitJpPhone('12345'), null);
  assert.equal(formatJpPhone('12345'), '12345');
});

// ---- 読み上げ（区切りごとに読点で間を取る） ----
test('speakJpPhone: 携帯は3-4-4の区切りで読点を入れて読む', () => {
  assert.equal(speakJpPhone('080-1674-9492'), 'ゼロハチゼロ、イチロクナナヨン、キュウヨンキュウニー');
});

test('speakJpPhone: 固定は市外局番の区切りで読む', () => {
  assert.equal(speakJpPhone('0246123456'), 'ゼロニーヨンロク、イチニー、サンヨンゴーロク');
  assert.equal(speakJpPhone('0312345678'), 'ゼロサン、イチニーサンヨン、ゴーロクナナハチ');
});

test('speakPhoneNumbers: 文中の電話番号だけをグループ読みに置き換える', () => {
  assert.equal(
    speakPhoneNumbers('080-1674-9492でよろしいですか'),
    'ゼロハチゼロ、イチロクナナヨン、キュウヨンキュウニーでよろしいですか',
  );
  // 読点区切りで書かれていても同じ区切りで読む
  assert.equal(
    speakPhoneNumbers('080、1674、9492でよろしいですか'),
    'ゼロハチゼロ、イチロクナナヨン、キュウヨンキュウニーでよろしいですか',
  );
  assert.ok(speakPhoneNumbers('番号は0246-12-3456です').includes('ゼロニーヨンロク、イチニー、サンヨンゴーロク'));
});

test('speakPhoneNumbers: 時刻・金額・日付は電話番号として扱わない', () => {
  for (const s of ['10時、14時はいかがですか', '1,500,000円です', '12月20日 14:00', '2019年式のプリウス']) {
    assert.equal(speakPhoneNumbers(s), s);
  }
});

test('callerNumberForPrompt: E.164の発信者番号を国内のハイフン表記に、非通知はnull', () => {
  assert.equal(callerNumberForPrompt('+818016749492'), '080-1674-9492');
  assert.equal(callerNumberForPrompt('+81246123456'), '0246-12-3456');
  assert.equal(callerNumberForPrompt('anonymous'), null);
  assert.equal(callerNumberForPrompt(null), null);
});
