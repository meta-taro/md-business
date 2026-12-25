#!/usr/bin/env node
/**
 * Block a commit whose MESSAGE contains an internal reference. Runs in the
 * commit-msg hook, which passes the message file path as the first argument.
 *
 * Commit messages are published in the history and in GitHub's UI, so the same
 * hygiene applies to them as to source: no author-attributed dated notes, no
 * internal role/handle terms, no private rule-section pointers.
 *
 * Exit codes: 0 = clean. 1 = internal reference found. 2 = no message file.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadDenyWords, addedComments, checkCommitMessage, RULE_HELP } from './harness.mjs';
import { scanText } from './patterns.mjs';
import { loadAllow, formatFindings, isExcludedPath } from './util.mjs';

const msgPath = process.argv[2];
if (!msgPath) {
  console.error('[oss-guard] コミットメッセージのファイルパスが渡されていません。');
  process.exit(2);
}

// Drop git's comment lines and the diff after a `# ------- >8 -------` scissor,
// which are not part of the recorded message.
const raw = readFileSync(msgPath, 'utf8');
const body = raw
  .split(/\r?\n/)
  .filter((l) => !l.startsWith('#'))
  .join('\n');

const findings = scanText(body, { allow: loadAllow() });
if (findings.length > 0) {
  const byFile = new Map([['(commit message)', findings]]);
  console.error('\n✖ [oss-guard] コミットメッセージに内部参照が含まれています:');
  console.error(formatFindings(byFile));
  console.error('\n  メッセージから内部運用の記述を除き、自己完結した表現へ直してください。\n');
  process.exit(1);
}

let words;
try {
  words = loadDenyWords();
} catch (e) {
  console.error(`\n✖ [oss-guard] ${e.message}\n`);
  process.exit(1);
}

// commit-msg の時点では、これから記録される変更がまだ index にある。
let staged = '';
try {
  staged = execFileSync('git', ['diff', '--cached', '-U0', '--no-color', '--diff-filter=ACM'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
} catch {
  staged = '';
}
const comments = addedComments(staged, { isExcluded: isExcludedPath });
const errors = checkCommitMessage(raw, { words, comments });
if (errors.length > 0) {
  console.error('\n✖ [oss-guard] コミットメッセージを直してください:');
  for (const e of errors) console.error(`  - [${e.rule}] ${RULE_HELP[e.rule]}`);
  const intent = errors.find((e) => e.rule === 'comment-intent');
  if (intent) {
    console.error(`    足したコメント ${intent.expected} 個 / 意図の行 ${intent.actual} 行:`);
    for (const c of comments) console.error(`      ${c.file}:${c.line}`);
  }
  console.error('');
  process.exit(1);
}
