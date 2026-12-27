/**
 * 読む画面の本文で、辞典の表にある語に薄い印を付ける。
 *
 * どの語にどの見出し語を当てるかは core の lemmaMarks が決める。ここでするのは、
 * 本文の文字を印の要素で包むこと・押されたら見出し語を返すこと・外すときに元へ戻すことだけ。
 * 本文の Markdown は変えない（画面の DOM だけを触る）。
 */
import { lemmaMarks } from '@md-business/core';

export const LEMMA_CLASS = 'mdb-lemma';

/** コードや数式の中の英字は本文の語ではないので、印を付けない。 */
const SKIP = 'code, pre, kbd, samp, script, style, math, svg, textarea, [contenteditable]';

export interface LemmaPick {
  lemma: string;
  /** 本文での綴り。 */
  word: string;
}

export interface LemmaMarkLayer {
  /** 付けた印を全部外し、本文の文字を元の並びへ戻す。 */
  detach(): void;
}

export function attachLemmaMarks(
  root: Element,
  table: Readonly<Record<string, string>>,
  onPick: (pick: LemmaPick) => void,
): LemmaMarkLayer {
  const doc = root.ownerDocument;
  const texts: Text[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement?.closest(SKIP)) texts.push(n as Text);
  }

  const added: HTMLElement[] = [];
  for (const text of texts) {
    const marks = lemmaMarks(text.data, table);
    if (marks.length === 0) continue;
    const frag = doc.createDocumentFragment();
    let at = 0;
    for (const m of marks) {
      if (m.start > at) frag.append(text.data.slice(at, m.start));
      const span = doc.createElement('span');
      span.className = LEMMA_CLASS;
      span.dataset.lemma = m.lemma;
      // 押す前に、どの見出し語へまとまる語かを指を置くだけで見られるように。
      span.title = m.lemma;
      span.setAttribute('role', 'button');
      span.tabIndex = 0;
      span.textContent = m.word;
      frag.append(span);
      added.push(span);
      at = m.end;
    }
    if (at < text.data.length) frag.append(text.data.slice(at));
    text.replaceWith(frag);
  }

  const pickFrom = (target: EventTarget | null): LemmaPick | null => {
    const el = target instanceof doc.defaultView!.Element ? target.closest(`.${LEMMA_CLASS}`) : null;
    if (!(el instanceof doc.defaultView!.HTMLElement) || !root.contains(el)) return null;
    return { lemma: el.dataset.lemma ?? '', word: el.textContent ?? '' };
  };
  const onClick = (e: Event): void => {
    const pick = pickFrom(e.target);
    if (pick) onPick(pick);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const pick = pickFrom(e.target);
    if (!pick) return;
    e.preventDefault();
    onPick(pick);
  };
  if (added.length > 0) {
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKey as EventListener);
  }

  return {
    detach() {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKey as EventListener);
      const parents = new Set<Node>();
      for (const span of added) {
        const parent = span.parentNode;
        if (!parent) continue;
        span.replaceWith(doc.createTextNode(span.textContent ?? ''));
        parents.add(parent);
      }
      // 包む前は 1 つの文字だったので、分かれた文字をつなぎ直す。
      for (const parent of parents) parent.normalize();
    },
  };
}
