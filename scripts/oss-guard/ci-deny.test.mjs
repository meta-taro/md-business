import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSources, resolveWords } from './ci-deny.mjs';
import { parseDenyWords } from './harness.mjs';

// 本物の一覧は secret にしか無いので、試験では架空の語を使う。
const WORDS = parseDenyWords('禁句\nacme[.]example\n');

test('一覧が空なら失敗、fork からの PR だけは飛ばす', () => {
  assert.throws(() => resolveWords('', { fork: false }), /OSS_DENY_WORDS/);
  assert.throws(() => resolveWords('\n# 注記だけ\n', { fork: false }), /OSS_DENY_WORDS/);
  assert.equal(resolveWords('', { fork: true }), null);
  assert.equal(resolveWords('禁句\n', { fork: false }).length, 1);
});

test('差分は追加行だけを見て、ファイル名と行番号を返す', () => {
  const diff = [
    '+++ b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    '-const old = "禁句";',
    '+const a = 1;',
    '+const b = "禁句";',
    '+++ b/scripts/oss-guard/patterns.mjs',
    '@@ -0,0 +1 @@',
    '+禁句',
  ].join('\n');
  const found = scanSources({ words: WORDS, diff });
  assert.deepEqual(found.map((f) => f.where), ['src/a.ts:2']);
});

test('PR の題・本文と commit の文も見る', () => {
  const found = scanSources({
    words: WORDS,
    prTitle: 'acme.example を直す',
    prBody: '一行目\n禁句 が残っていた',
    messages: [
      { sha: 'aaaaaaaaaaaa', body: 'fix: 直す\n\n問題なし' },
      { sha: 'bbbbbbbbbbbb', body: 'fix: 直す\n\n禁句 を消す' },
    ],
  });
  assert.deepEqual(found.map((f) => f.where), ['PR の題', 'PR の本文:2', 'commit bbbbbbb:3']);
});

test('返す結果に当たった語そのものを含めない（ログは公開される）', () => {
  const found = scanSources({ words: WORDS, prTitle: '禁句', diff: '+++ b/x.ts\n@@ -0,0 +1 @@\n+禁句' });
  assert.equal(found.length, 2);
  assert.doesNotMatch(JSON.stringify(found), /禁句/);
});

// CLI: 実際の git リポで、範囲の差分と commit の文を読む。
const cli = fileURLToPath(new URL('./ci-deny.mjs', import.meta.url));
const repo = mkdtempSync(join(tmpdir(), 'ci-deny-'));
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q');
git('config', 'user.email', 't@example.com');
git('config', 'user.name', 't');
writeFileSync(join(repo, 'a.txt'), 'x\n');
git('add', '.');
git('commit', '-qm', 'base');
const base = git('rev-parse', 'HEAD');
writeFileSync(join(repo, 'a.txt'), 'x\n禁句\n');
git('commit', '-qam', 'fix: y\n\n理由');
const head = git('rev-parse', 'HEAD');

const run = (env) =>
  spawnSync(process.execPath, [cli], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, OSS_DENY_WORDS: '', IS_FORK: '', PR_TITLE: '', PR_BODY: '', RANGE: `${base}..${head}`, ...env },
  });

test('CLI: 当たれば exit 1、出力は場所だけ', () => {
  const r = run({ OSS_DENY_WORDS: '禁句' });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /a\.txt:2/);
  assert.doesNotMatch(r.stdout + r.stderr, /禁句/);
});

test('CLI: 当たらなければ exit 0', () => {
  const r = run({ OSS_DENY_WORDS: 'acme[.]example' });
  assert.equal(r.status, 0, r.stderr);
});

test('CLI: secret が空なら exit 1、fork の PR なら exit 0', () => {
  assert.equal(run({}).status, 1);
  assert.equal(run({ IS_FORK: 'true' }).status, 0);
});
