import { useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineEntry } from '../lib/timeline.js';
import { formatTime, truncate } from '../lib/format.js';
import {
  TERMINAL_WINDOW_SIZE,
  computeTerminalWindow,
  windowStartForScroll,
} from '../lib/terminal-window.js';

/**
 * The terminal player.
 *
 * The player shows the session as the student saw it: a scrolling transcript
 * of commands and their output. It follows the playhead, so scrubbing the
 * timeline scrubs the terminal.
 *
 * A long session holds tens of thousands of entries, and rendering them all
 * would put tens of thousands of DOM nodes in the document. So only a window
 * of the transcript is rendered at a time: the most recent entries, plus
 * whatever the reader has scrolled up to see. The rest of the transcript is
 * still there — it is simply not in the DOM until it is wanted.
 */

/** The props the terminal takes. */
export interface TerminalProps {
  /** The entries that have happened so far. */
  readonly entries: readonly TimelineEntry[];
  /** The entries after the playhead, dimmed. */
  readonly futureEntries: readonly TimelineEntry[];
  /** Whether the transcript is scrolled to the bottom. */
  readonly follow: boolean;
}

export { TERMINAL_WINDOW_SIZE };

/** The terminal. */
export function Terminal({ entries, futureEntries, follow }: TerminalProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinnedToEnd, setPinnedToEnd] = useState(true);

  // The window of entries that is actually rendered. It starts at the end of
  // the transcript — the student is watching the present — and moves earlier
  // when the reader scrolls back.
  const [windowStart, setWindowStart] = useState<number | null>(null);

  const visible = useMemo(
    () => computeTerminalWindow(entries, windowStart, TERMINAL_WINDOW_SIZE),
    [entries, windowStart],
  );

  useEffect(() => {
    if (!follow) return;
    const element = scrollRef.current;
    if (element === null) return;
    element.scrollTop = element.scrollHeight;
    // Following the tail means the window is the tail again.
    setWindowStart(null);
  }, [entries.length, follow]);

  // Scrolling up moves the window earlier; scrolling back down lets it
  // return to the tail.
  const handleScroll = (): void => {
    const element = scrollRef.current;
    if (element === null) return;

    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    const atBottom = distanceFromBottom < 24;
    setPinnedToEnd(atBottom);

    if (!atBottom && windowStart !== null) {
      const firstRendered = visible.items[0];
      if (firstRendered === undefined) return;
      // The first visible entry is found by its own id, so the window can be
      // moved even when the entries have shifted underneath it.
      const next = windowStartForScroll(entries, firstRendered.id, TERMINAL_WINDOW_SIZE);
      if (next !== null) setWindowStart(next);
    }
  };

  if (entries.length === 0) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center bg-surface-sunken px-6 text-center">
        <p className="text-sm text-ink-faint">
          Nothing has happened yet. Press play to start the replay.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-[320px] flex-col bg-surface-sunken">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3 font-mono text-[13px] leading-relaxed sm:px-4"
        role="log"
        aria-label="Terminal transcript"
        aria-live="off"
        tabIndex={0}
      >
        {visible.hiddenBefore > 0 ? (
          <button
            type="button"
            onClick={() => {
              setWindowStart(0);
              scrollRef.current?.scrollTo({ top: 0 });
            }}
            className="mb-2 w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-left text-xs text-ink-muted hover:bg-canvas-subtle"
          >
            {visible.hiddenBefore} earlier entr{visible.hiddenBefore === 1 ? 'y' : 'ies'} not shown
            — jump to the start
          </button>
        ) : null}

        {visible.items.map((entry) => (
          <TerminalLine key={entry.id} entry={entry} />
        ))}

        {futureEntries.length > 0 ? (
          <div className="mt-2 border-t border-dashed border-line pt-2 opacity-35">
            {futureEntries.slice(0, 40).map((entry) => (
              <TerminalLine key={entry.id} entry={entry} muted />
            ))}
            {futureEntries.length > 40 ? (
              <p className="px-1 pt-1 text-ink-faint">
                …and {futureEntries.length - 40} more entries
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {pinnedToEnd && visible.hiddenBefore > 0 ? (
        <div className="shrink-0 border-t border-line px-3 py-1.5 text-2xs text-ink-faint sm:px-4">
          Showing the last {visible.items.length} of {entries.length} entries. Scroll up to read
          further back.
        </div>
      ) : null}
    </div>
  );
}

/** One line of the transcript. */
function TerminalLine({
  entry,
  muted = false,
}: {
  entry: TimelineEntry;
  muted?: boolean;
}): JSX.Element {
  if (entry.kind === 'command' && entry.command !== null) {
    return (
      <div
        className={`group flex gap-2.5 rounded px-1 py-0.5 ${muted ? '' : 'hover:bg-canvas-subtle'}`}
      >
        <span className="select-none pt-[3px] text-ink-faint tabular-nums">
          {formatTime(entry.timestamp)}
        </span>
        <span className="select-none text-brand">❯</span>
        <span className="min-w-0 flex-1 break-all whitespace-pre-wrap text-ink">
          {entry.command}
        </span>
        {entry.cwd !== null ? (
          <span className="hidden shrink-0 pt-[3px] text-ink-faint sm:inline">
            {truncate(entry.cwd, 40)}
          </span>
        ) : null}
      </div>
    );
  }

  if (entry.kind === 'fileChange' && entry.path !== null) {
    return (
      <div className={`flex gap-2.5 px-1 py-0.5 ${muted ? '' : 'opacity-80'}`}>
        <span className="select-none pt-[3px] text-ink-faint tabular-nums">
          {formatTime(entry.timestamp)}
        </span>
        <span className="min-w-0 flex-1 break-all text-info">
          {entry.change ?? 'changed'} {entry.path}
        </span>
      </div>
    );
  }

  if (entry.kind === 'note') {
    return (
      <div className={`flex gap-2.5 px-1 py-0.5 ${muted ? '' : 'opacity-80'}`}>
        <span className="select-none pt-[3px] text-ink-faint tabular-nums">
          {formatTime(entry.timestamp)}
        </span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap text-ink-muted">
          {entry.text ?? ''}
        </span>
      </div>
    );
  }

  if (entry.kind === 'exit' && entry.command === null) {
    return (
      <div className="flex gap-2.5 px-1 py-0.5">
        <span className="select-none pt-[3px] text-ink-faint tabular-nums">
          {formatTime(entry.timestamp)}
        </span>
        <span
          className={
            entry.exitCode !== null && entry.exitCode !== 0 ? 'text-bad' : 'text-ink-muted'
          }
        >
          exit {entry.exitCode ?? 0}
          {entry.signal !== null ? ` (${entry.signal})` : ''}
        </span>
      </div>
    );
  }

  // Output. It is trimmed so a runaway log does not flood the panel.
  const text = entry.text ?? '';
  const lines = text.split('\n');
  const shown = lines.slice(0, 40);
  const hidden = lines.length - shown.length;

  return (
    <div className="flex gap-2.5 px-1 py-0.5">
      <span className="select-none pt-[3px] text-ink-faint tabular-nums">
        {formatTime(entry.timestamp)}
      </span>
      <span
        className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${
          entry.isError ? 'text-bad' : 'text-ink-muted'
        }`}
      >
        {shown.map((line, index) => (
          <span key={index} className="block">
            {line}
          </span>
        ))}
        {hidden > 0 ? <span className="block text-ink-faint">… {hidden} more lines</span> : null}
      </span>
    </div>
  );
}
