import { describe, it, expect } from 'vitest';
import { renderMarkdownToHtml } from '../src/markdownToHtml.js';

const render = (src: string): string => renderMarkdownToHtml(src, { hasFrontmatter: false });

describe('renderMarkdownToHtml — 原本のページの区切り', () => {
  it('`<div class="page">p.19</div>` は区切りとして残す', () => {
    expect(render('<div class="page">p.19</div>\n\n本文\n')).toBe(
      '<div class="page">p.19</div>\n<p>本文</p>',
    );
  });

  it('番号が空でも区切りとして残す', () => {
    expect(render('<div class="page"></div>\n\n本文\n')).toBe('<div class="page"></div>\n<p>本文</p>');
  });

  it('引用符は単引用符でもよい', () => {
    expect(render("<div class='page'>3</div>\n")).toBe('<div class="page">3</div>');
  });

  it('番号の中の記号は文字として出す', () => {
    expect(render('<div class="page">1 & 2</div>\n')).toBe('<div class="page">1 &#x26; 2</div>');
  });

  it('ほかの属性やタグを含むものは、これまでどおり落とす', () => {
    expect(render('<div class="page" onclick="x()">1</div>\n\n本文\n')).toBe('<p>本文</p>');
    expect(render('<div class="page"><img src=x onerror=alert(1)></div>\n\n本文\n')).toBe('<p>本文</p>');
    expect(render('<div class="note">1</div>\n\n本文\n')).toBe('<p>本文</p>');
  });

  it('文中に書いたものは区切りにしない', () => {
    expect(render('前 <div class="page">1</div> 後\n')).toBe('<p>前 1 後</p>');
  });
});
