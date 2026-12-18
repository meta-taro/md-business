// デスクトップの版を出す前に、README と配布ページ（LP）が出す版に追いついているかを確かめる。
//
//   node scripts/release-check.mjs            # apps/desktop/package.json の版で確かめる
//   node scripts/release-check.mjs v0.43.0    # タグの版で確かめる（release.yml から呼ぶ）
//
// 機械で確かめられるもの（版数の一致・変更履歴の節・古い版数の書き残し・リンク切れ）はここで落とす。
// 機能の説明と画面の写真が合っているかは機械では判定できないので、人が見直した版を
// apps/desktop/release-review.json に書き、それが出す版と一致しなければ落とす。
// 手順の全体は CONTRIBUTING.md の「デスクトップの版を出す」。

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** README と LP。ここに書いた版数・リンク・画像が出す版と合っているかを見る。 */
export const PUBLIC_PAGES = [
  'README.md',
  'README.ja.md',
  'docs/index.html',
  'docs/ja/index.html',
  'docs/download/index.html',
  'docs/roadmap/index.html',
];

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseVersion(v) {
  const m = SEMVER.exec(String(v).replace(/^v/, ''));
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null };
}

/** 数字の 3 つ組だけで比べる（rc の識別子は見ない）。 */
export function compareCore(a, b) {
  const x = parseVersion(a).core;
  const y = parseVersion(b).core;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function readDesktopVersions(root = ROOT) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const lock = /name = "md-business-desktop"\r?\nversion = "([^"]+)"/.exec(
    read('apps/desktop/src-tauri/Cargo.lock'),
  );
  return {
    'apps/desktop/package.json': JSON.parse(read('apps/desktop/package.json')).version,
    'apps/desktop/src-tauri/tauri.conf.json': JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')).version,
    'apps/desktop/src-tauri/Cargo.toml': /^version = "([^"]+)"/m.exec(read('apps/desktop/src-tauri/Cargo.toml'))?.[1],
    'apps/desktop/src-tauri/Cargo.lock': lock?.[1],
  };
}

export function checkVersions(versions, expected) {
  return Object.entries(versions)
    .filter(([, v]) => v !== expected)
    .map(([file, v]) => `${file} の版が ${v ?? '(読めない)'}。出す版は ${expected}`);
}

export function checkChangelog(text, version, file) {
  const has = text.split(/\r?\n/).some((line) => line.trim() === `## ${version}`);
  return has ? [] : [`${file} に「## ${version}」の節が無い`];
}

/**
 * 「デスクトップ 0.41.0」「desktop v0.41.0」のように、デスクトップの版として書かれた数字が
 * 出す版より古ければ返す。ロードマップの「いま（デスクトップ X）」は、出した時点で
 * 次の版へ進んでいなければならないので、出す版以下でも返す。
 */
export function staleDesktopMentions(text, version) {
  const found = [];
  const mention = /(デスクトップ|[Dd]esktop)(?:アプリ| app)?[ 　（(]*v?(\d+\.\d+\.\d+)(?![\d.])/g;
  for (const m of text.matchAll(mention)) {
    if (compareCore(m[2], version) < 0) found.push(m[0]);
  }
  const now = /<h2[^>]*>いま（デスクトップ (\d+\.\d+\.\d+)）<\/h2>/.exec(text);
  if (now && compareCore(now[1], version) <= 0) {
    found.push(`${now[0]}（出す版を「済み」へ移し、次の版の主題を書く）`);
  }
  return found;
}

/** README / LP から同じリポジトリ内のファイルへ張ったリンク・画像のうち、実体が無いもの。 */
export function brokenLocalRefs(text, file, root = ROOT) {
  const refs = [
    ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]),
  ];
  const base = dirname(join(root, file));
  return refs
    // ページ内の JS で組み立てる URL（'...' + 変数 や ${...}）はリンクではないので見ない。
    .filter((r) => !/^([a-z]+:|#|\/\/|mailto:|data:)/i.test(r) && !/\$\{|['+]/.test(r))
    .map((r) => r.split(/[?#]/)[0])
    .filter((r) => r !== '')
    .filter((r) => {
      const target = r.startsWith('/') ? join(root, 'docs', r) : join(base, r);
      return !existsSync(target) && !existsSync(join(target, 'index.html'));
    });
}

/** 機能の説明と画面の写真を人が見直した版。出す版と一致しなければ落とす。 */
export function checkReview(review, version) {
  if (review?.version === version) return [];
  return [
    `apps/desktop/release-review.json の version が ${review?.version ?? '(無い)'}。` +
      `README と LP の機能の説明・画面の写真を ${version} に合わせて見直し、version を ${version} にする`,
  ];
}

export function runChecks(version, root = ROOT) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const errors = [...checkVersions(readDesktopVersions(root), version)];
  const pre = parseVersion(version)?.pre;

  for (const file of PUBLIC_PAGES) {
    if (!existsSync(join(root, file))) continue;
    const text = read(file);
    for (const s of staleDesktopMentions(text, version)) {
      // 試しの版（rc）ではロードマップの「いま」はまだ進めない。
      if (pre && s.includes('いま（')) continue;
      errors.push(`${file}: 古い版の記述「${s}」`);
    }
    for (const r of brokenLocalRefs(text, file, root)) errors.push(`${file}: リンク先が無い「${r}」`);
  }

  // 試しの版は変更履歴に載せず、人の見直しも求めない（自動更新では配らない）。
  if (!pre) {
    errors.push(...checkChangelog(read('apps/desktop/CHANGELOG.md'), version, 'apps/desktop/CHANGELOG.md'));
    errors.push(...checkChangelog(read('apps/desktop/CHANGELOG.en.md'), version, 'apps/desktop/CHANGELOG.en.md'));
    errors.push(...checkReview(JSON.parse(read('apps/desktop/release-review.json')), version));
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  const version = arg
    ? arg.replace(/^v/, '')
    : JSON.parse(readFileSync(join(ROOT, 'apps/desktop/package.json'), 'utf8')).version;
  if (!parseVersion(version)) {
    console.error(`版の形が読めない: ${arg}`);
    process.exit(1);
  }
  const errors = runChecks(version);
  if (errors.length > 0) {
    console.error(`デスクトップ ${version} を出す前に直すもの（${errors.length} 件）:`);
    for (const e of errors) console.error(`- ${e}`);
    process.exit(1);
  }
  console.log(`デスクトップ ${version}: README と LP は出す版に追いついている`);
}
