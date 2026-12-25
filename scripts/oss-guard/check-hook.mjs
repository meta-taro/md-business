#!/usr/bin/env node
/**
 * Claude Code の書き込み前フック（PreToolUse: Edit / Write / MultiEdit）。
 * 標準入力に届くツールの入力を見て、新しく入る行に禁止語か出どころの言い回しがあれば exit 2 で止める。
 * exit 2 の stderr は書き込もうとした側へそのまま返るので、直し方もここに書く。
 *
 * scripts/oss-guard/ は対象から外す。検査の規則そのものを書く場所なので、規則の語が要る。
 */
import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import {
  loadDenyWords,
  findDenyHits,
  findAttribution,
  addedTextForTool,
  isCommentLine,
  RULE_HELP,
} from './harness.mjs';
import { REPO_ROOT, isExcludedPath } from './util.mjs';

function block(message) {
  console.error(`[oss-guard] ${message}`);
  process.exit(2);
}

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}

const filePath = input?.tool_input?.file_path ?? '';
const rel = relative(REPO_ROOT, filePath).replace(/\\/g, '/');
if (filePath && !rel.startsWith('..') && isExcludedPath(rel)) process.exit(0);

let words;
try {
  words = loadDenyWords();
} catch (e) {
  block(e.message);
}

const added = addedTextForTool(input, (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : ''));
if (!added) process.exit(0);

const deny = findDenyHits(added, words);
if (deny.length > 0) {
  block(`${RULE_HELP['deny-word']}（${deny.length} 箇所・一覧の ${deny.map((h) => h.word).join(', ')}）`);
}

const commentText = added
  .split('\n')
  .filter((l) => isCommentLine(filePath.replace(/\\/g, '/'), l))
  .join('\n');
const attribution = findAttribution(commentText);
if (attribution.length > 0) block(RULE_HELP.attribution);
