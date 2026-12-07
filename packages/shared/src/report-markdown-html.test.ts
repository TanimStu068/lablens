import { describe, expect, it } from 'vitest';
import { renderInline, renderMarkdownInline } from './report-markdown-html.js';

/**
 * The Markdown renderer for the PDF.
 *
 * The lab's instructions are written in Markdown, and the PDF shows them as
 * they were written. These tests cover the subset that appears in real
 * instructions, and the safety property that matters most: nothing in the
 * source can become markup in the output.
 */

describe('renderMarkdownInline — a paragraph', () => {
  it('wraps text in a paragraph', () => {
    expect(renderMarkdownInline('Hello there.')).toBe('<p>Hello there.</p>');
  });

  it('joins the lines of a paragraph', () => {
    expect(renderMarkdownInline('One\ntwo')).toBe('<p>One two</p>');
  });

  it('escapes HTML in the text', () => {
    const html = renderMarkdownInline('A <script>alert(1)</script> tag');

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('renderMarkdownInline — code', () => {
  it('renders a code fence as a pre block', () => {
    const html = renderMarkdownInline('```bash\nnpm test\n```');

    expect(html).toContain('<pre><code>');
    expect(html).toContain('npm test');
    expect(html).not.toContain('```');
  });

  it('renders an inline code span', () => {
    expect(renderInline('Run `npm test` now')).toContain('<code>npm test</code>');
  });

  it('escapes HTML inside a code span', () => {
    const html = renderInline('Run `<script>` now');

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('does not treat emphasis markers inside code as emphasis', () => {
    const html = renderInline('Run `a * b` now');

    expect(html).not.toContain('<em>');
    expect(html).toContain('a * b');
  });
});

describe('renderMarkdownInline — lists', () => {
  it('renders a bullet list', () => {
    const html = renderMarkdownInline('- one\n- two');

    expect(html).toContain('<ul>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<li>two</li>');
  });

  it('renders an ordered list', () => {
    const html = renderMarkdownInline('1. first\n2. second');

    expect(html).toContain('<ol>');
    expect(html).toContain('<li>first</li>');
  });

  it('does not mix a list into the paragraph after it', () => {
    const html = renderMarkdownInline('Intro:\n\n- one\n\nAfter.');

    expect(html).toContain('<p>Intro:</p>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<p>After.</p>');
  });
});

describe('renderMarkdownInline — emphasis', () => {
  it('renders bold', () => {
    expect(renderInline('This is **important**')).toContain('<strong>important</strong>');
  });

  it('renders italic', () => {
    expect(renderInline('This is *important*')).toContain('<em>important</em>');
  });
});

describe('renderMarkdownInline — headings', () => {
  it('renders a heading below the report headings', () => {
    const html = renderMarkdownInline('### A subheading');

    expect(html).toContain('<h5>A subheading</h5>');
  });
});
