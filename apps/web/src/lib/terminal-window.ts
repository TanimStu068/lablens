import type { TimelineEntry } from './timeline.js';

/**
 * Windowing for the terminal transcript.
 *
 * A session can hold tens of thousands of entries. Rendering them all puts
 * tens of thousands of DOM nodes in the document, which makes the browser
 * work hard for no benefit: the student is looking at one moment of the
 * session.
 *
 * So the transcript is rendered as a window — a slice of the entries — and
 * the window moves as the reader scrolls. The entries outside the window are
 * still in the model; they are simply not in the DOM.
 *
 * The logic lives here, apart from the component, so it can be reasoned
 * about and tested without a browser.
 */

/**
 * How many entries are kept in the DOM at once.
 *
 * Big enough that scrolling back reads naturally, small enough that the
 * document stays small.
 */
export const TERMINAL_WINDOW_SIZE = 400;

/** The window of entries that is rendered. */
export interface TerminalWindow {
  /** The entries that are in the DOM. */
  readonly items: readonly TimelineEntry[];
  /** How many entries are before the window. */
  readonly hiddenBefore: number;
  /** Whether there are entries after the window. */
  readonly hiddenAfter: number;
}

/**
 * Works out which entries to render.
 *
 * With no explicit start, the window sits at the end of the transcript: the
 * student is watching the present. A start that would run past the end is
 * clamped, so a stale window position cannot produce an empty view.
 *
 * @param entries Every entry in the transcript.
 * @param start The index the window begins at, or `null` for the tail.
 * @param size How many entries the window holds.
 */
export function computeTerminalWindow(
  entries: readonly TimelineEntry[],
  start: number | null,
  size: number = TERMINAL_WINDOW_SIZE,
): TerminalWindow {
  const total = entries.length;
  const bounded = Math.max(1, size);

  if (total <= bounded) {
    return { items: entries, hiddenBefore: 0, hiddenAfter: 0 };
  }

  const from = Math.max(0, Math.min(start ?? total - bounded, total - bounded));

  return {
    items: entries.slice(from, from + bounded),
    hiddenBefore: from,
    hiddenAfter: total - Math.min(from + bounded, total),
  };
}

/**
 * The window start that follows a scroll.
 *
 * When the reader scrolls up, the window moves earlier so that the entries
 * they are looking at stay in the DOM. The window is centred on the first
 * visible entry, which keeps a little context on either side.
 */
export function windowStartForScroll(
  entries: readonly TimelineEntry[],
  firstVisibleId: string,
  size: number = TERMINAL_WINDOW_SIZE,
): number | null {
  const index = entries.findIndex((entry) => entry.id === firstVisibleId);
  // An entry that is not in the transcript is a caller mistake, not a
  // position: the window is left where it is.
  if (index === -1) return null;
  if (index === 0) return 0;
  return Math.max(0, index - Math.floor(size / 2));
}
