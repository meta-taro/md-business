/**
 * 辞典側が置いた語の表（`{ "語": "見出し語" }`）を読む。
 *
 * 表はフォルダに置かれたファイルなので、形が崩れていても読む画面を止めない。
 * 読めない部分は捨て、残った分だけで印を付ける。
 */
export function parseLemmaTable(raw: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  // 語の名前に __proto__ などが来ても、表の外へ影響しないよう素の入れ物へ写す。
  const table: Record<string, string> = Object.create(null);
  for (const [word, lemma] of Object.entries(parsed)) {
    if (typeof lemma === 'string' && lemma !== '') table[word] = lemma;
  }
  return table;
}
