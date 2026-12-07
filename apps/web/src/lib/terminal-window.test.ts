import { describe, expect, it } from 'vitest';
import {
  TERMINAL_WINDOW_SIZE,
  computeTerminalWindow,
  windowStartForScroll,
} from './terminal-window.js';
import type { TimelineEntry } from './timeline.js';

/**
 * Tests for the terminal's windowing.
 *
 * The question these answer is: how many DOM nodes does a session with ten
 * thousand events put in the document? The answer must not be ten thousand.
 */

function makeEntries(count: number): TimelineEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: index + 1,
    id: `evt-${index + 1}`,
    timestamp: '2024-05-01T10:00:00.000Z',
    kind: 'command' as const,
    command: `echo ${index + 1}`,
    cwd: null,
    text: null,
    isError: false,
    exitCode: null,
    signal: null,
    path: null,
    change: null,
    failed: false,
    annotations: [],
  }));
}

describe('computeTerminalWindow', () => {
  it('renders everything when the transcript is short', () => {
    const entries = makeEntries(10);
    const window = computeTerminalWindow(entries, null);

    expect(window.items).toHaveLength(10);
    expect(window.hiddenBefore).toBe(0);
    expect(window.hiddenAfter).toBe(0);
  });

  it('renders only a window when the transcript is long', () => {
    const entries = makeEntries(10_000);
    const window = computeTerminalWindow(entries, null);

    expect(window.items).toHaveLength(TERMINAL_WINDOW_SIZE);
    expect(window.items.length).toBeLessThan(10_000);
  });

  it('shows the tail of the transcript by default', () => {
    const entries = makeEntries(1000);
    const window = computeTerminalWindow(entries, null, 100);

    expect(window.items[0]?.seq).toBe(901);
    expect(window.items[window.items.length - 1]?.seq).toBe(1000);
    expect(window.hiddenBefore).toBe(900);
    expect(window.hiddenAfter).toBe(0);
  });

  it('shows the requested part of the transcript', () => {
    const entries = makeEntries(1000);
    const window = computeTerminalWindow(entries, 0, 100);

    expect(window.items[0]?.seq).toBe(1);
    expect(window.hiddenBefore).toBe(0);
    expect(window.hiddenAfter).toBe(900);
  });

  it('clamps a start that runs past the end', () => {
    const entries = makeEntries(1000);
    const window = computeTerminalWindow(entries, 5000, 100);

    expect(window.items).toHaveLength(100);
    expect(window.items[window.items.length - 1]?.seq).toBe(1000);
  });

  it('clamps a negative start', () => {
    const entries = makeEntries(1000);
    const window = computeTerminalWindow(entries, -50, 100);

    expect(window.items[0]?.seq).toBe(1);
  });

  it('never returns more entries than the transcript holds', () => {
    const entries = makeEntries(1000);
    const window = computeTerminalWindow(entries, 0, 100);

    expect(window.items).toHaveLength(100);
    expect(window.hiddenBefore + window.items.length + window.hiddenAfter).toBe(1000);
  });

  it('keeps the count of rendered entries constant as the transcript grows', () => {
    const small = computeTerminalWindow(makeEntries(500), null);
    const large = computeTerminalWindow(makeEntries(50_000), null);

    expect(small.items.length).toBe(large.items.length);
  });
});

describe('windowStartForScroll', () => {
  it('moves the window earlier so the entry stays in the document', () => {
    const entries = makeEntries(1000);

    // The reader scrolled up to entry 900, which is inside the default
    // window (901-1000). The window moves earlier so that it stays.
    const start = windowStartForScroll(entries, 'evt-900', 100);

    expect(start).not.toBeNull();
    expect(start!).toBeLessThan(900);
  });

  it('returns zero at the very start of the transcript', () => {
    const entries = makeEntries(1000);
    expect(windowStartForScroll(entries, 'evt-1', 100)).toBe(0);
  });

  it('returns null for an entry that is not in the transcript', () => {
    const entries = makeEntries(1000);
    expect(windowStartForScroll(entries, 'evt-does-not-exist', 100)).toBeNull();
  });
});
