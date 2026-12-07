import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Annotation, Event } from '@lablens/shared';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { Badge, EmptyState, Skeleton } from './ui.js';
import { LightBulbIcon, SparkIcon, WarningIcon, CheckCircleIcon } from './icons.js';
import { formatTime } from '../lib/format.js';
import { isTabNavigationKey, nextTabIndex } from '../lib/tab-keyboard.js';

/**
 * The coaching panel.
 *
 * It holds two things: the annotations the AI recorded about the session,
 * and the hint ladder — the escalating help the student can ask for, one
 * level at a time.
 */

/** The four levels of the hint ladder, from gentlest to most revealing. */
const LADDER_LEVELS = [
  {
    name: 'nudge',
    title: 'Nudge',
    blurb: 'A question that makes you think.',
  },
  {
    name: 'pointer',
    title: 'Pointer',
    blurb: 'Where to look.',
  },
  {
    name: 'explanation',
    title: 'Explanation',
    blurb: 'Why it fails.',
  },
  {
    name: 'solution',
    title: 'Solution',
    blurb: 'The exact fix.',
  },
] as const;

/** The tabs the panel shows, in the order they appear. */
const COACHING_TABS = ['annotations', 'hints'] as const;

/** The props the panel takes. */
export interface CoachingPanelProps {
  /** The session's annotations. */
  readonly annotations: readonly Annotation[];
  /** The session's events, used to find the command an annotation refers to. */
  readonly events: readonly Event[];
  /** Whether the annotations are still loading. */
  readonly loading: boolean;
  /** Whether the AI is configured on the server. */
  readonly aiEnabled: boolean;
  /** The playhead position, used to show whether an annotation has happened yet. */
  readonly positionMs: number;
  /** The session's start, so the panel can tell what has not happened yet. */
  readonly startedAtMs: number;
}

/** The coaching panel. */
export function CoachingPanel({
  annotations,
  events,
  loading,
  aiEnabled,
  positionMs,
  startedAtMs,
}: CoachingPanelProps): JSX.Element {
  const [tab, setTab] = useState<(typeof COACHING_TABS)[number]>('annotations');

  const commandsBySeq = new Map<number, string>();
  for (const event of events) {
    if (event.type === 'command' && event.payload.kind === 'command') {
      commandsBySeq.set(event.seq, event.payload.command);
    }
  }

  // The event times are looked up by sequence number. Doing that with a
  // linear search per annotation is quadratic, which a long session notices:
  // a thousand annotations over ten thousand events is ten million
  // comparisons on every render.
  const eventTimeBySeq = useMemo(() => {
    const times = new Map<number, number>();
    for (const event of events) {
      const time = new Date(event.timestamp).getTime();
      if (!Number.isNaN(time)) times.set(event.seq, time);
    }
    return times;
  }, [events]);

  const visible = annotations.filter((annotation) => {
    const time = eventTimeBySeq.get(annotation.eventSeq);
    if (time === undefined) return true;
    return time - startedAtMs <= positionMs + 1000;
  });

  return (
    <div className="flex h-full flex-col">
      {/*
        The tab list follows the WAI-ARIA tabs pattern: the tabs are a
        `tablist`, each tab controls a panel, and the arrow keys move between
        them. Without this a keyboard user cannot reach the second tab at
        all, because a bare `role="tab"` is not focusable and does not
        respond to the arrow keys.
      */}
      <div
        role="tablist"
        aria-label="Coaching"
        className="flex shrink-0 gap-1 border-b border-line px-3 pt-3"
        onKeyDown={(event) => {
          // The arrow keys, Home and End move between tabs, and the focus
          // moves with them.
          if (!isTabNavigationKey(event.key)) return;
          event.preventDefault();
          const tabs = COACHING_TABS;
          const index = tabs.findIndex((id) => id === tab);
          const nextIndex = nextTabIndex(event.key, index, tabs.length);
          if (nextIndex === null) return;
          const next = tabs[nextIndex];
          if (next === undefined) return;
          setTab(next);
          const target = document.getElementById(`coaching-tab-${next}`);
          target?.focus();
        }}
      >
        <TabButton
          id="coaching-tab-annotations"
          panelId="coaching-panel-annotations"
          active={tab === 'annotations'}
          onClick={() => setTab('annotations')}
        >
          Annotations
          {annotations.length > 0 ? (
            <span className="ml-1.5 rounded-full bg-canvas-subtle px-1.5 text-2xs tabular-nums text-ink-muted">
              {annotations.length}
            </span>
          ) : null}
        </TabButton>
        <TabButton
          id="coaching-tab-hints"
          panelId="coaching-panel-hints"
          active={tab === 'hints'}
          onClick={() => setTab('hints')}
        >
          Hint ladder
        </TabButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'annotations' ? (
          <div
            id="coaching-panel-annotations"
            role="tabpanel"
            aria-labelledby="coaching-tab-annotations"
            tabIndex={0}
          >
            <AnnotationsList
              annotations={visible}
              commandsBySeq={commandsBySeq}
              loading={loading}
              totalCount={annotations.length}
            />
          </div>
        ) : (
          <div
            id="coaching-panel-hints"
            role="tabpanel"
            aria-labelledby="coaching-tab-hints"
            tabIndex={0}
          >
            <HintLadder aiEnabled={aiEnabled} />
          </div>
        )}
      </div>
    </div>
  );
}

/** A tab button. */
function TabButton({
  id,
  panelId,
  active,
  onClick,
  children,
}: {
  id: string;
  panelId: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      id={id}
      onClick={onClick}
      aria-selected={active}
      aria-controls={panelId}
      role="tab"
      // Only the selected tab is in the tab order; the arrow keys move
      // between them, which is what the pattern asks for.
      tabIndex={active ? 0 : -1}
      className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
        active ? 'border-brand text-ink' : 'border-transparent text-ink-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

/** The list of annotations. */
function AnnotationsList({
  annotations,
  commandsBySeq,
  loading,
  totalCount,
}: {
  annotations: readonly Annotation[];
  commandsBySeq: ReadonlyMap<number, string>;
  loading: boolean;
  totalCount: number;
}): JSX.Element {
  if (loading) {
    return (
      <div className="space-y-3 p-4">
        {Array.from({ length: 3 }, (_unused, index) => (
          <div key={index} className="space-y-2 rounded-xl border border-line p-3">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ))}
      </div>
    );
  }

  if (annotations.length === 0) {
    // The annotations may exist but not have happened yet at this point in
    // the replay, which is a different thing from there being none at all.
    if (totalCount > 0) {
      return (
        <div className="px-4 py-10 text-center">
          <p className="text-sm text-ink-muted">
            Nothing has been annotated yet at this point in the replay.
          </p>
          <p className="mt-1 text-xs text-ink-faint">
            {totalCount} annotation{totalCount === 1 ? '' : 's'} appear later in the session.
          </p>
        </div>
      );
    }

    return (
      <EmptyState
        icon={<SparkIcon className="h-6 w-6" />}
        title="No annotations yet"
        description="The mentor records a note when it spots a mistake, a milestone, or something worth pointing out. Nothing has been recorded for this session."
      />
    );
  }

  const sorted = [...annotations].sort((a, b) => a.eventSeq - b.eventSeq);

  return (
    <ul className="divide-y divide-line">
      {sorted.map((annotation) => (
        <li key={annotation.id} className="px-4 py-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 shrink-0">{annotationIcon(annotation.kind)}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={annotationTone(annotation.kind)}>{annotation.kind}</Badge>
                {annotation.severity !== 'info' ? (
                  <Badge tone={severityTone(annotation.severity)}>{annotation.severity}</Badge>
                ) : null}
                <span className="text-2xs text-ink-faint">at #{annotation.eventSeq}</span>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-ink">
                {annotation.message}
              </p>
              {commandsBySeq.has(annotation.eventSeq) ? (
                <p className="mt-1.5 truncate font-mono text-xs text-ink-faint">
                  ❯ {commandsBySeq.get(annotation.eventSeq)}
                </p>
              ) : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The hint ladder.
 *
 * The student reveals the ladder one rung at a time. Asking for more help
 * always releases the next rung; the server decides the rest.
 */
function HintLadder({ aiEnabled }: { aiEnabled: boolean }): JSX.Element {
  const queryClient = useQueryClient();
  const [revealed, setRevealed] = useState(0);
  const [question, setQuestion] = useState('');
  const [sessionId, setSessionId] = useState('');

  const mentor = useMutation({
    mutationFn: async (options: { explicitRequest: boolean }) => {
      if (sessionId.trim() === '') {
        throw new Error('Enter the session id to ask the mentor for help.');
      }
      return api().askMentor(sessionId.trim(), {
        ...(question.trim() === '' ? {} : { question: question.trim() }),
        explicitRequest: options.explicitRequest,
      });
    },
    onSuccess: (result) => {
      setRevealed((current) => Math.max(current, result.hintLevel ?? 0) + 1);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.annotations(sessionId.trim()),
      });
    },
  });

  const level = mentor.data?.hint.level ?? null;
  const levelNumber = mentor.data?.hintLevel ?? null;

  return (
    <div className="space-y-4 p-4">
      <div className="rounded-xl border border-line bg-canvas-subtle p-3">
        <p className="text-xs leading-relaxed text-ink-muted">
          The mentor releases help one level at a time. Ask a question, and it will answer at the
          level you have earned.
        </p>
      </div>

      <div className="space-y-2">
        <label htmlFor="mentor-session" className="eyebrow">
          Session id
        </label>
        <input
          id="mentor-session"
          value={sessionId}
          onChange={(event) => setSessionId(event.target.value)}
          placeholder="session id"
          className="h-9 w-full rounded-lg border border-line bg-surface px-3 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-brand/60"
        />
      </div>

      <div className="space-y-2">
        <label htmlFor="mentor-question" className="eyebrow">
          What are you stuck on?
        </label>
        <textarea
          id="mentor-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          rows={3}
          placeholder="Optional — leave blank to let the mentor find the last failure."
          className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60"
        />
      </div>

      {!aiEnabled ? (
        <p className="rounded-lg border border-warn/25 bg-warn/10 px-3 py-2 text-xs text-warn">
          The AI integration is not configured on the server, so the mentor cannot answer.
        </p>
      ) : null}

      {mentor.isError ? (
        <p className="rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">
          {mentor.error instanceof Error ? mentor.error.message : 'The mentor failed to answer.'}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => mentor.mutate({ explicitRequest: false })}
          disabled={mentor.isPending || !aiEnabled}
          className="btn btn-primary"
        >
          {mentor.isPending ? 'Thinking…' : 'Ask the mentor'}
        </button>
        <button
          type="button"
          onClick={() => mentor.mutate({ explicitRequest: true })}
          disabled={mentor.isPending || !aiEnabled}
          className="btn"
          title="Reveal the next level of the ladder"
        >
          Reveal more
        </button>
      </div>

      <ol className="space-y-2">
        {LADDER_LEVELS.map((entry, index) => {
          const isRevealed = index < revealed;
          const isCurrent = levelNumber === index;
          return (
            <li
              key={entry.name}
              className={`rounded-xl border p-3 transition-colors ${
                isCurrent
                  ? 'border-brand/40 bg-brand/5'
                  : isRevealed
                    ? 'border-line bg-surface'
                    : 'border-dashed border-line bg-transparent'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-sm font-medium ${isRevealed ? 'text-ink' : 'text-ink-faint'}`}
                >
                  {index + 1}. {entry.title}
                </span>
                {isCurrent ? (
                  <Badge tone="brand">current</Badge>
                ) : !isRevealed ? (
                  <Badge>locked</Badge>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-ink-muted">{entry.blurb}</p>

              {isCurrent && mentor.data !== undefined ? (
                <div className="mt-2.5 space-y-2 rounded-lg border border-brand/20 bg-surface p-2.5">
                  {/*
                    The answer is announced. Without a live region the
                    mentor's reply appears silently, and a student using a
                    screen reader is told nothing at all — the most useful
                    thing on the page is the one thing they never hear.
                  */}
                  <p
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    className="whitespace-pre-wrap text-sm leading-relaxed text-ink"
                  >
                    {mentor.data.hint.message}
                  </p>
                  {mentor.data.hint.suggestedCommand !== '' ? (
                    <pre className="overflow-x-auto rounded-md bg-surface-sunken px-2.5 py-2 font-mono text-xs text-ink">
                      {mentor.data.hint.suggestedCommand}
                    </pre>
                  ) : null}
                  {mentor.data.rootCause !== null ? (
                    <p className="border-t border-line pt-2 text-xs text-ink-muted">
                      <span className="font-medium text-ink">Root cause: </span>
                      {mentor.data.rootCause}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>

      {level !== null && mentor.data !== undefined ? (
        <p className="text-2xs text-ink-faint">
          Escalated because: {mentor.data.escalationReason ?? 'unknown'}. Answered at{' '}
          {formatTime(new Date().toISOString())}.
        </p>
      ) : null}
    </div>
  );
}

/** The icon that matches an annotation's kind. */
function annotationIcon(kind: Annotation['kind']): JSX.Element {
  switch (kind) {
    case 'mistake':
      return <WarningIcon className="h-4 w-4 text-bad" />;
    case 'hint':
      return <LightBulbIcon className="h-4 w-4 text-warn" />;
    case 'milestone':
      return <CheckCircleIcon className="h-4 w-4 text-good" />;
    case 'drift':
      return <WarningIcon className="h-4 w-4 text-info" />;
  }
}

/** The badge tone that matches an annotation's kind. */
function annotationTone(kind: Annotation['kind']): 'bad' | 'warn' | 'good' | 'info' {
  switch (kind) {
    case 'mistake':
      return 'bad';
    case 'hint':
      return 'warn';
    case 'milestone':
      return 'good';
    case 'drift':
      return 'info';
  }
}

/** The badge tone that matches a severity. */
function severityTone(severity: Annotation['severity']): 'warn' | 'bad' {
  return severity === 'medium' || severity === 'low' ? 'warn' : 'bad';
}
