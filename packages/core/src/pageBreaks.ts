/**
 * 原本のページの区切り（`<div class="page">p.19</div>`）を、決めた形のときだけ要素にする。
 *
 * 本文の生の HTML は既定で落とすので、区切りも一緒に消えて本モードがページを割れなくなる。
 * 通すのは 1 行で書かれた区切りだけで、属性は `class="page"` のみ・中身はタグを含まない番号に限る。
 * 番号は文字として載せ直すので、中に記号があっても HTML としては解釈されない。
 */

/** mdast のうち、ここで触るぶんだけの形。 */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

const PAGE_BREAK = /^<div\s+class\s*=\s*(["'])page\1\s*>([^<>]*)<\/div\s*>$/i;

function pageBreak(label: string): MdNode {
  return {
    type: 'mdbPageBreak',
    data: { hName: 'div', hProperties: { className: ['page'] } },
    children: label === '' ? [] : [{ type: 'text', value: label }],
  };
}

export function remarkPageBreaks() {
  return (tree: unknown): void => {
    const root = tree as MdNode;
    // 区切りは本文の段落の外（最上位の並び）にだけ置かれる。文中の HTML は対象にしない。
    root.children = (root.children ?? []).map((child) => {
      if (child.type !== 'html') return child;
      const match = PAGE_BREAK.exec((child.value ?? '').trim());
      return match === null ? child : pageBreak(match[2]!.trim());
    });
  };
}
