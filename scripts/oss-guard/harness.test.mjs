import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDenyWords,
  loadDenyWords,
  findDenyHits,
  findAttribution,
  addedComments,
  addedTextForTool,
  checkCommitMessage,
} from './harness.mjs';

// 本物の一覧はリポに置かないので、試験では架空の語を使う。
const WORDS = parseDenyWords('禁句\nacme[.]example\n\n# 注記の行は語ではない\n');
const dir = mkdtempSync(join(tmpdir(), 'oss-guard-'));
const listFile = join(dir, 'deny-words.txt');
writeFileSync(listFile, '禁句\nacme[.]example\n');
const emptyFile = join(dir, 'empty.txt');
writeFileSync(emptyFile, '\n\n');

test('一覧は 1 行 1 語の正規表現で、空行と # の行は語にしない', () => {
  assert.equal(WORDS.length, 2);
  assert.ok(findDenyHits('acme.example へ', WORDS).length === 1);
  assert.ok(findDenyHits('acmeXexample へ', WORDS).length === 0);
});

test('一覧が無い・空なら読み込みで失敗する（黙って通さない）', () => {
  assert.throws(() => loadDenyWords(join(dir, 'none.txt')), /一覧/);
  assert.throws(() => loadDenyWords(emptyFile), /一覧/);
  assert.equal(loadDenyWords(listFile).length, 2);
});

test('当たった語そのものは返さない（ログに出すと検査が漏れ口になる）', () => {
  const [hit] = findDenyHits('x\n禁句です', WORDS);
  assert.equal(hit.line, 2);
  assert.doesNotMatch(JSON.stringify(hit), /禁句/);
});

test('出どころを書いたコメントを拾う', () => {
  assert.equal(findAttribution('// 山田の指示で足す').length, 1);
  assert.equal(findAttribution('# 先方の要望により（2026-12-01）').length, 1);
  assert.equal(findAttribution('// 改行は CRLF のまま残す').length, 0);
});

test('追加行のうちコメントだけを、続いた行をまとめて 1 つと数える', () => {
  const diff = [
    '+++ b/src/a.ts',
    '@@ -0,0 +1,4 @@',
    '+// 一つ目の 1 行目',
    '+// 一つ目の 2 行目',
    '+const a = 1;',
    '+const b = 2; // 二つ目',
    '+++ b/run.sh',
    '@@ -0,0 +1,2 @@',
    '+#!/bin/sh',
    '+# 三つ目',
    '+++ b/README.md',
    '@@ -0,0 +1 @@',
    '+# 見出しはコメントではない',
  ].join('\n');
  const found = addedComments(diff);
  assert.deepEqual(
    found.map((c) => `${c.file}:${c.line}`),
    ['src/a.ts:1', 'src/a.ts:4', 'run.sh:2'],
  );
});

test('Edit では置き換え前に無かった行だけを見る', () => {
  const text = addedTextForTool({ tool_name: 'Edit', tool_input: { old_string: 'a\nb', new_string: 'a\nb\nc' } });
  assert.equal(text, 'c');
  const multi = addedTextForTool({
    tool_name: 'MultiEdit',
    tool_input: { edits: [{ old_string: 'x', new_string: 'x\ny' }] },
  });
  assert.equal(multi, 'y');
  const write = addedTextForTool({ tool_name: 'Write', tool_input: { content: 'a\nn' } }, () => 'a\nb');
  assert.equal(write, 'n');
});

const TRAILER = '\nCo-Authored-By: Someone <noreply@example.com>\n';

test('commit の文: 題だけ（本文が無い）なら止める', () => {
  assert.deepEqual(checkCommitMessage('fix: 直す' + '\n' + TRAILER, { words: WORDS }).map((e) => e.rule), ['no-body']);
});

test('commit の文: 禁止語・出どころの言い回しが入っていれば止める', () => {
  const rules = (m) => checkCommitMessage(m, { words: WORDS }).map((e) => e.rule);
  assert.deepEqual(rules('fix: 直す\n\n禁句 を外す。古い記述が残ると誤読されるため。'), ['deny-word']);
  assert.deepEqual(rules('fix: 直す\n\n先方の指示で外す。'), ['attribution']);
});

test('commit の文: 理由を書いた本文なら通る', () => {
  assert.deepEqual(checkCommitMessage('fix: 直す\n\n改行が混ざると照合が外れるため、読む前に揃える。' + TRAILER, { words: WORDS }), []);
});

const COMMENTS = [{ file: 'src/a.ts', line: 1 }, { file: 'run.sh', line: 2 }];
const BODY = 'feat: 足す\n\n重複を数えないと結果がずれるため。\n';

test('コメントを足したのに意図の節が無ければ止める', () => {
  assert.deepEqual(checkCommitMessage(BODY, { words: WORDS, comments: COMMENTS }).map((e) => e.rule), ['comment-intent']);
});

test('意図の節の行数がコメントの数と合わなければ止める', () => {
  const msg = BODY + '\nコメントの意図:\n- src/a.ts:1 → 外部の形式が CRLF を返すため\n';
  assert.deepEqual(checkCommitMessage(msg, { words: WORDS, comments: COMMENTS }).map((e) => e.rule), ['comment-intent']);
});

test('意図の節の行数がコメントの数と合えば通る', () => {
  const msg = BODY + '\nコメントの意図:\n- src/a.ts:1 → 外部の形式が CRLF を返すため\n- run.sh:2 → sh では配列が使えないため\n' + TRAILER;
  assert.deepEqual(checkCommitMessage(msg, { words: WORDS, comments: COMMENTS }), []);
});

test('merge の commit は文を問わない', () => {
  assert.deepEqual(checkCommitMessage("Merge branch 'main' into x\n", { words: WORDS }), []);
});

// 書き込み前のフック（PreToolUse）。止めるときは exit 2 で、理由は stderr に出る。
const hook = fileURLToPath(new URL('./check-hook.mjs', import.meta.url));
const runHook = (input, list = listFile) =>
  spawnSync(process.execPath, [hook], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, DENY_WORDS_FILE: list },
  });

test('フック: 禁止語を書き込もうとしたら exit 2', () => {
  const r = runHook({ tool_name: 'Write', tool_input: { file_path: join(dir, 'x.ts'), content: 'const a = "禁句";' } });
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stderr, /禁句/);
});

test('フック: 出どころを書いたコメントは exit 2', () => {
  const r = runHook({ tool_name: 'Edit', tool_input: { file_path: join(dir, 'x.ts'), old_string: 'a', new_string: 'a\n// 先方の依頼で足す' } });
  assert.equal(r.status, 2);
});

test('フック: 何も当たらなければ exit 0', () => {
  const r = runHook({ tool_name: 'Write', tool_input: { file_path: join(dir, 'x.ts'), content: 'const a = 1;' } });
  assert.equal(r.status, 0, r.stderr);
});

test('フック: 一覧が空なら通さない', () => {
  const r = runHook({ tool_name: 'Write', tool_input: { file_path: join(dir, 'x.ts'), content: 'const a = 1;' } }, emptyFile);
  assert.equal(r.status, 2);
});
