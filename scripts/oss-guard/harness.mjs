/**
 * 書き込み前のフック・pre-commit・commit-msg が共通で使う検査。
 *
 * 禁止語の一覧はリポの外（既定 `~/.claude/deny-words.txt`）に置く。
 * 一覧そのものが人の名前を並べたものなので、公開リポに入れた時点で検査が漏れ口になる。
 * 同じ理由で、当たった語は返さず、場所と規則名だけを返す。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_DENY_FILE = join(homedir(), '.claude', 'deny-words.txt');

export function denyFilePath() {
  return process.env.DENY_WORDS_FILE || DEFAULT_DENY_FILE;
}

export function parseDenyWords(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => new RegExp(l));
}

// 一覧が無いときに「スキップして緑」にすると、置き忘れた機械では何も止まらないまま通り続ける。
export function loadDenyWords(path = denyFilePath()) {
  if (!existsSync(path)) {
    throw new Error(`禁止語の一覧がありません: ${path}（1 行 1 語の正規表現で置いてください）`);
  }
  const words = parseDenyWords(readFileSync(path, 'utf8'));
  if (words.length === 0) throw new Error(`禁止語の一覧が空です: ${path}`);
  return words;
}

export function findDenyHits(text, words) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    words.forEach((re, w) => {
      if (re.test(line)) hits.push({ line: i + 1, rule: 'deny-word', word: `#${w + 1}` });
    });
  });
  return hits;
}

// 出どころ（誰が言ったか）と、日付だけの括弧。どちらも「なぜそうしたか」の代わりにならない。
const ATTRIBUTION = /の(指示|依頼|要望|指摘)|[（(]\d{4}-\d{2}(-\d{2})?[)）]/;

export function findAttribution(text) {
  return text
    .split(/\r?\n/)
    .map((l, i) => ({ line: i + 1, text: l }))
    .filter((l) => ATTRIBUTION.test(l.text))
    .map(({ line }) => ({ line, rule: 'attribution' }));
}

const SLASH = /\.(c?m?[jt]sx?|rs|css|scss|svelte|vue|html?|kt|swift|go|java)$/i;
const HASH = /\.(sh|bash|ya?ml|toml|py|ps1|rb)$|(^|\/)(Dockerfile|\.husky\/[\w-]+)$/i;

/** その行にコメントが入っているか。Markdown などの文書は対象にしない（`#` は見出し）。 */
export function isCommentLine(file, line) {
  const t = line.trim();
  if (SLASH.test(file)) {
    if (/^(\/\/|\/\*|\*|<!--)/.test(t)) return true;
    return /\s\/\/\s/.test(line);
  }
  if (HASH.test(file)) return t.startsWith('#') && !t.startsWith('#!');
  return false;
}

/**
 * `git diff -U0` の追加行から、足したコメントを数える。
 * 続いた行は 1 つのコメントとして数える（意図は塊ごとに 1 行書けば足りる）。
 */
export function addedComments(diff, { isExcluded = () => false } = {}) {
  const found = [];
  let file = null;
  let lineNo = 0;
  let prev = null;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).replace(/^b\//, '').trim();
      file = p === '/dev/null' || isExcluded(p) ? null : p;
      prev = null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) {
      lineNo = Number(hunk[1]);
      prev = null;
      continue;
    }
    if (!raw.startsWith('+') || raw.startsWith('+++')) continue;
    const text = raw.slice(1);
    if (file && isCommentLine(file, text)) {
      if (!(prev && prev.file === file && prev.end === lineNo - 1)) {
        prev = { file, line: lineNo, end: lineNo, text };
        found.push(prev);
      } else {
        prev.end = lineNo;
      }
    }
    lineNo++;
  }
  return found.map(({ file: f, line, text }) => ({ file: f, line, text }));
}

function newLines(before, after) {
  const old = new Set(before.split(/\r?\n/));
  return after
    .split(/\r?\n/)
    .filter((l) => !old.has(l))
    .join('\n');
}

/** 書き込み前のフックに届いた入力から、今回新しく入る行だけを取り出す。既存の行で止めないため。 */
export function addedTextForTool({ tool_name: tool, tool_input: input = {} }, readExisting = () => '') {
  if (tool === 'Edit') return newLines(input.old_string ?? '', input.new_string ?? '');
  if (tool === 'MultiEdit') {
    return (input.edits ?? []).map((e) => newLines(e.old_string ?? '', e.new_string ?? '')).join('\n');
  }
  if (tool === 'Write') return newLines(readExisting(input.file_path) ?? '', input.content ?? '');
  return '';
}

const TRAILER = /^[A-Za-z][\w-]*: \S/;
const INTENT_HEAD = /^コメントの意図[:：]\s*$/;

/**
 * commit の文の検査。公開リポの commit の文は履歴を書き換えない限り消えないので、ソースより厳しく見る。
 * 返す規則: no-body / deny-word / attribution / comment-intent
 */
export function checkCommitMessage(message, { words, comments = [] }) {
  const lines = message.split(/\r?\n/).filter((l) => !l.startsWith('#'));
  const subject = lines[0] ?? '';
  if (/^Merge /.test(subject)) return [];

  const errors = [];
  const rest = lines.slice(1);
  const intentAt = rest.findIndex((l) => INTENT_HEAD.test(l.trim()));
  const intentLines = [];
  if (intentAt >= 0) {
    for (const l of rest.slice(intentAt + 1)) {
      if (!l.trim() || TRAILER.test(l)) break;
      if (/^\s*[-*]\s+\S/.test(l)) intentLines.push(l);
    }
  }
  const reason = rest.filter(
    (l, i) => l.trim() && !TRAILER.test(l) && (intentAt < 0 || i < intentAt),
  );
  if (reason.length === 0) errors.push({ rule: 'no-body' });

  const text = lines.join('\n');
  if (findDenyHits(text, words).length > 0) errors.push({ rule: 'deny-word' });
  if (/の(指示|依頼|要望|指摘)/.test(text)) errors.push({ rule: 'attribution' });

  if (comments.length > 0 && intentLines.length !== comments.length) {
    errors.push({ rule: 'comment-intent', expected: comments.length, actual: intentLines.length });
  }
  return errors;
}

export const RULE_HELP = {
  'deny-word': '禁止語の一覧に当たる語があります（人の名前・社内の呼び名など）。',
  attribution: '「〜の指示」「〜の依頼」や日付だけの括弧があります。誰が言ったかではなく、なぜ要るかを書いてください。',
  'no-body': '本文がありません。題の下に空行を挟み、なぜこの変更が要るかを書いてください。',
  'comment-intent':
    'コメントを足した commit は、本文に「コメントの意図:」の節を置き、足したコメント 1 つごとに「- ファイル:行 → なぜ要るか」を 1 行書いてください。',
};
