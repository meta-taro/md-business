import { describe, expect, it } from 'vitest';
import { rebaseEdit } from './rebaseEdit';

describe('rebaseEdit', () => {
  it('外で何も変わっていなければ、手元をそのまま返す', () => {
    expect(rebaseEdit('a\nb\n', 'a\nb\nc\n', 'a\nb\n')).toBe('a\nb\nc\n');
  });

  it('手元で何も変えていなければ、外の中身になる', () => {
    expect(rebaseEdit('a\nb\n', 'a\nb\n', 'x\na\nb\n')).toBe('x\na\nb\n');
  });

  it('外の書き換えが手元の書き換えより前なら、そのままの位置に足す', () => {
    expect(rebaseEdit('1\n2\n3\n', '1\n2\n3\n手元\n', '外\n1\n2\n3\n')).toBe('外\n1\n2\n3\n手元\n');
  });

  it('外の書き換えが手元の書き換えより後なら、手元で増減した分だけずらして足す', () => {
    expect(rebaseEdit('1\n2\n3\n', '手元で長くした\n2\n3\n', '1\n2\n3\n外\n')).toBe('手元で長くした\n2\n3\n外\n');
    expect(rebaseEdit('1\n2\n3\n', '2\n3\n', '1\n2\n3を直す\n')).toBe('2\n3を直す\n');
  });

  it('同じ場所に両方が差し込んだら、外の分を先に置く', () => {
    expect(rebaseEdit('ab', 'aYb', 'aXb')).toBe('aXYb');
  });

  it('重なる範囲を両方が直したら、決められないので null', () => {
    expect(rebaseEdit('1\n2\n3\n', '1\n手元\n3\n', '1\n外\n3\n')).toBeNull();
  });

  it('両方が同じ中身に直していれば、手元のまま', () => {
    expect(rebaseEdit('1\n2\n', '1\n3\n', '1\n3\n')).toBe('1\n3\n');
  });
});
