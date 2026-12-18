import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compareCore,
  checkVersions,
  checkChangelog,
  staleDesktopMentions,
  checkReview,
  runChecks,
} from './release-check.mjs';

test('版は数字の 3 つ組で比べ、rc の識別子は見ない', () => {
  assert.ok(compareCore('0.42.0', '0.43.0') < 0);
  assert.ok(compareCore('0.43.0', '0.9.0') > 0);
  assert.equal(compareCore('0.43.0-rc.1', '0.43.0'), 0);
});

test('版を持つファイルのどれかがずれていれば、そのファイルを返す', () => {
  const errors = checkVersions({ a: '0.43.0', b: '0.42.0', c: undefined }, '0.43.0');
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^b の版が 0\.42\.0/);
  assert.match(errors[1], /^c の版が \(読めない\)/);
});

test('変更履歴は「## 版」の行がちょうどあるときだけ通す', () => {
  assert.deepEqual(checkChangelog('# x\r\n\r\n## 0.43.0\r\n', '0.43.0', 'C'), []);
  assert.equal(checkChangelog('## 0.43.0-rc.1\n## 0.42.0\n', '0.43.0', 'C').length, 1);
});

test('デスクトップの版として書かれた古い数字を拾い、ほかの数字は拾わない', () => {
  const text = [
    'デスクトップ 0.41.0 で入った',
    'Desktop v0.40.2 adds',
    'desktop app 0.43.0',
    'デスクトップ 0.44.0 で予定',
    'http://127.0.0.1:1430',
    'Chrome 拡張 0.13.1',
  ].join('\n');
  assert.deepEqual(staleDesktopMentions(text, '0.43.0'), ['デスクトップ 0.41.0', 'Desktop v0.40.2']);
});

test('ロードマップの「いま」が出す版のままなら落とす', () => {
  const h = (v) => `<h2>いま（デスクトップ ${v}）</h2>`;
  assert.equal(staleDesktopMentions(h('0.43.0'), '0.43.0').length, 1);
  assert.deepEqual(staleDesktopMentions(h('0.44.0'), '0.43.0'), []);
});

test('人の見直しは、書かれた版が出す版と同じときだけ通す', () => {
  assert.deepEqual(checkReview({ version: '0.43.0' }, '0.43.0'), []);
  assert.equal(checkReview({ version: '0.42.0' }, '0.43.0').length, 1);
  assert.equal(checkReview(null, '0.43.0').length, 1);
});

test('いまのリポジトリは、いまの版を出せる状態にある', () => {
  const pkg = new URL('../apps/desktop/package.json', import.meta.url);
  const { version } = JSON.parse(readFileSync(pkg, 'utf8'));
  assert.deepEqual(runChecks(version), []);
});
