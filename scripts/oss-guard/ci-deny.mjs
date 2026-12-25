#!/usr/bin/env node
/**
 * CI で禁止語を見る。手元のフックは GitHub の画面で作られる文（squash merge の題・本文など）を通らないので、
 * main へ入る直前にもう一度見る。
 *
 * 一覧はリポジトリ secret `OSS_DENY_WORDS`（1 行 1 語の正規表現）で受け取る。
 * CI のログは公開されるので、当たった語は出さず、場所と一覧の何行目かだけを出す。
 *
 * 入力（環境変数）: OSS_DENY_WORDS / IS_FORK / RANGE（base..head）/ PR_TITLE / PR_BODY
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDenyWords, findDenyHits } from './harness.mjs';
import { isExcludedPath } from './util.mjs';

/** fork からの PR には secret が渡らないので、そのときだけ飛ばす。ほかで空なら設定漏れとして失敗にする。 */
export function resolveWords(text, { fork }) {
  const words = parseDenyWords(text ?? '');
  if (words.length > 0) return words;
  if (fork) return null;
  throw new Error('secret OSS_DENY_WORDS が空です（1 行 1 語の正規表現で入れてください）');
}

function scanDiff(diff, words) {
  const found = [];
  let file = null;
  let lineNo = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).replace(/^b\//, '').trim();
      file = p === '/dev/null' || isExcludedPath(p) ? null : p;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (!raw.startsWith('+')) continue;
    if (file) {
      for (const h of findDenyHits(raw.slice(1), words)) found.push({ where: `${file}:${lineNo}`, word: h.word });
    }
    lineNo++;
  }
  return found;
}

function scanText(label, text, words, { withLine = true } = {}) {
  return findDenyHits(text ?? '', words).map((h) => ({
    where: withLine ? `${label}:${h.line}` : label,
    word: h.word,
  }));
}

export function scanSources({ words, diff = '', prTitle = '', prBody = '', messages = [] }) {
  return [
    ...scanDiff(diff, words),
    ...scanText('PR の題', prTitle, words, { withLine: false }),
    ...scanText('PR の本文', prBody, words),
    ...messages.flatMap((m) => scanText(`commit ${m.sha.slice(0, 7)}`, m.body, words)),
  ];
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// ブランチを新しく作った push では before が 0 だけになるので、その commit 1 つを見る。
function normalizeRange(range) {
  const [from, to] = range.split('..');
  if (to && /^0+$/.test(from)) return `${to}~1..${to}`;
  return range;
}

function readRange(range) {
  if (!range) return { diff: '', messages: [] };
  const r = normalizeRange(range);
  const diff = git('diff', '-U0', '--no-color', '--diff-filter=ACMR', r);
  const messages = git('log', '--format=%H%x00%B%x1e', r)
    .split('\x1e')
    .map((s) => s.replace(/^\n/, ''))
    .filter(Boolean)
    .map((s) => {
      const [sha, body = ''] = s.split('\x00');
      return { sha, body };
    });
  return { diff, messages };
}

function main(env) {
  let words;
  try {
    words = resolveWords(env.OSS_DENY_WORDS, { fork: env.IS_FORK === 'true' });
  } catch (e) {
    console.error(`[oss-guard] ${e.message}`);
    return 1;
  }
  if (!words) {
    console.log('[oss-guard] fork からの PR には secret が渡らないため、禁止語の検査を飛ばす');
    return 0;
  }

  const { diff, messages } = readRange(env.RANGE ?? '');
  const found = scanSources({ words, diff, prTitle: env.PR_TITLE, prBody: env.PR_BODY, messages });
  if (found.length === 0) {
    console.log('[oss-guard] 禁止語: 当たりなし');
    return 0;
  }
  console.error(`[oss-guard] 禁止語の一覧に当たる箇所が ${found.length} 件あります（人の名前・社内の呼び名など）`);
  for (const f of found) console.error(`  ${f.where}（一覧の ${f.word}）`);
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.env));
}
