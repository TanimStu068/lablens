import { escapeHtml } from './report-html-model.js';

/**
 * Rendering Markdown as HTML.
 *
 * The lab's step instructions are written in Markdown — they contain code
 * fences, lists and emphasis. Rendering them as plain text shows the
 * student the fence markers, which is not what the lab author wrote.
 *
 * This is not a full Markdown implementation. It handles the subset that
 * appears in lab instructions: paragraphs, fenced code, bullet and ordered
 * lists, inline code, bold and italic. Anything it does not recognise is
 * passed through as escaped text, which is safe — a renderer that
 * mis-renders is a cosmetic problem, and one that drops an instruction
 * silently is a correctness one.
 */

/** Renders a Markdown fragment as HTML. */
export function renderMarkdownInline(markdown: string): string {
  const lines = markdown.split('\n');
  const output: string[] = [];

  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    // A fenced code block.
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '');
        index += 1;
      }
      // Skip the closing fence.
      index += 1;
      output.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    // A heading.
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = (heading[1] ?? '#').length + 2;
      output.push(`<h${level}>${renderInline(heading[2] ?? '')}</h${level}>`);
      index += 1;
      continue;
    }

    // An ordered list.
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index] ?? '')) {
        const item = lines[index] ?? '';
        items.push(`<li>${renderInline(item.replace(/^\d+\.\s+/, ''))}</li>`);
        index += 1;
      }
      output.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // A bullet list.
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index] ?? '')) {
        const item = lines[index] ?? '';
        items.push(`<li>${renderInline(item.replace(/^[-*]\s+/, ''))}</li>`);
        index += 1;
      }
      output.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // A blank line.
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }

    // A paragraph: everything up to the next blank line or block.
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (
        current.trim().length === 0 ||
        /^```/.test(current) ||
        /^#{1,6}\s/.test(current) ||
        /^[-*]\s+/.test(current) ||
        /^\d+\.\s+/.test(current)
      ) {
        break;
      }
      paragraph.push(current);
      index += 1;
    }
    output.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
  }

  return output.join('\n');
}

/**
 * Renders the inline part of a line.
 *
 * Code spans come first, because their contents are literal: a `*` inside
 * a code span is an asterisk, not emphasis.
 */
export function renderInline(text: string): string {
  // Split on code spans, render the rest as Markdown, and put the code
  // spans back untouched.
  const parts = text.split(/(`[^`]+`)/g);

  return parts
    .map((part) => {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      return renderEmphasis(part);
    })
    .join('');
}

/** Renders bold and italic. */
function renderEmphasis(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|\s)_([^_\s][^_]*)_/g, '$1<em>$2</em>');
}
