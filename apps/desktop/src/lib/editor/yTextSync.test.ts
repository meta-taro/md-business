// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import * as Y from 'yjs';
import { yTextSync } from './yTextSync';

/** 1 人分のエディタと写し。写しの書き換えは相手へそのまま当てる（机の代わり）。 */
function seat(initial: string) {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, initial);
  const view = new EditorView({
    parent: document.createElement('div'),
    state: EditorState.create({ doc: initial, extensions: [yTextSync(text)] }),
  });
  return { doc, text, view };
}

function link(a: ReturnType<typeof seat>, b: ReturnType<typeof seat>) {
  // 後から来た b が a に追いつく。b のエディタにも相手の書き換えとして出る。
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), 'wire');
  a.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'wire') Y.applyUpdate(b.doc, u, 'wire');
  });
  b.doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'wire') Y.applyUpdate(a.doc, u, 'wire');
  });
}

describe('yTextSync', () => {
  it('エディタで打った分が写しに入る', () => {
    const a = seat('1 行目\n');
    a.view.dispatch({ changes: { from: 0, insert: '# ' } });
    expect(a.text.toString()).toBe('# 1 行目\n');
  });

  it('1 回で何か所も直しても、写しの位置がずれない', () => {
    const a = seat('abcdef');
    a.view.dispatch({
      changes: [
        { from: 0, to: 1, insert: 'XX' },
        { from: 3, to: 4 },
        { from: 6, insert: 'Z' },
      ],
    });
    expect(a.view.state.doc.toString()).toBe('XXbcefZ');
    expect(a.text.toString()).toBe('XXbcefZ');
  });

  it('相手の書き換えが自分のエディタに出る', () => {
    const a = seat('1 行目\n');
    const b = seat('');
    link(a, b);
    expect(b.view.state.doc.toString()).toBe('1 行目\n');

    a.view.dispatch({ changes: { from: a.view.state.doc.length, insert: '2 行目\n' } });
    expect(b.view.state.doc.toString()).toBe('1 行目\n2 行目\n');
    b.view.dispatch({ changes: { from: 0, insert: '先頭\n' } });
    expect(a.view.state.doc.toString()).toBe('先頭\n1 行目\n2 行目\n');
  });

  it('相手の書き換えを写しへ送り返さない', () => {
    const a = seat('x');
    const doc = a.doc;
    let echoed = 0;
    doc.on('update', (_u: Uint8Array, origin: unknown) => {
      if (origin !== 'wire') echoed += 1;
    });
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getText('body').insert(1, 'y');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)), 'wire');
    expect(a.view.state.doc.toString()).toBe('xy');
    expect(echoed).toBe(0);
  });

  it('外した後は写しの書き換えを受けない', () => {
    const a = seat('x');
    a.view.destroy();
    a.text.insert(0, 'y');
    expect(a.view.state.doc.toString()).toBe('x');
  });
});
