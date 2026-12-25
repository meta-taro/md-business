// @vitest-environment jsdom
//
// エディター全体のレイアウトは実機で確かめる（markdownEditor.ts 冒頭）。ここでは
// 選択の変化から居場所を知らせる部分だけを、jsdom 上の EditorView で確かめる。
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createMarkdownEditor } from './markdownEditor';

function mount(doc: string) {
  const lines: number[] = [];
  const handle = createMarkdownEditor({
    parent: document.createElement('div'),
    doc,
    onChange: () => {},
    onCursor: (line) => lines.push(line),
  });
  return { handle, lines };
}

describe('createMarkdownEditor — onCursor', () => {
  it('カーソルが別の行へ移ったら、その行（1 始まり）を知らせる', () => {
    const { handle, lines } = mount('a\nbb\nccc');
    handle.view.dispatch({ selection: { anchor: 3 } });
    handle.view.dispatch({ selection: { anchor: 6 } });
    expect(lines).toEqual([2, 3]);
    handle.destroy();
  });

  it('同じ行の中で動いただけなら知らせない', () => {
    const { handle, lines } = mount('a\nbbbb');
    handle.view.dispatch({ selection: { anchor: 2 } });
    handle.view.dispatch({ selection: { anchor: 4 } });
    expect(lines).toEqual([2]);
    handle.destroy();
  });
});

describe('createMarkdownEditor — setCoEdit', () => {
  it('写しを付けると、打った分が写しへ入り、写しの書き換えがエディタに出る', () => {
    const changes: string[] = [];
    const handle = createMarkdownEditor({
      parent: document.createElement('div'),
      doc: 'a\n',
      onChange: (value) => changes.push(value),
    });
    const doc = new Y.Doc();
    const text = doc.getText('body');
    text.insert(0, 'a\n');
    handle.setCoEdit(text);

    handle.view.dispatch({ changes: { from: 2, insert: 'b\n' } });
    expect(text.toString()).toBe('a\nb\n');

    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getText('body').insert(0, '先頭\n');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)));
    expect(handle.getDoc()).toBe('先頭\na\nb\n');
    // 相手の書き換えも本文の変化として知らせる（プレビューと保存が追う）。
    expect(changes.at(-1)).toBe('先頭\na\nb\n');
    handle.destroy();
  });

  it('付けるときエディタと写しが違えば、写しの中身に揃える', () => {
    const handle = createMarkdownEditor({ parent: document.createElement('div'), doc: 'old', onChange: () => {} });
    const text = new Y.Doc().getText('body');
    text.insert(0, 'new');
    handle.setCoEdit(text);
    expect(handle.getDoc()).toBe('new');
    expect(text.toString()).toBe('new');
    handle.destroy();
  });

  it('外した後は、打っても写しに入らない', () => {
    const handle = createMarkdownEditor({ parent: document.createElement('div'), doc: 'x', onChange: () => {} });
    const text = new Y.Doc().getText('body');
    text.insert(0, 'x');
    handle.setCoEdit(text);
    handle.setCoEdit(null);
    handle.view.dispatch({ changes: { from: 1, insert: 'y' } });
    expect(text.toString()).toBe('x');
    handle.destroy();
  });
});
