import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/context.js';
import { queryKeys, useLiveSession } from '../hooks/useLiveSession.js';
import { useReplayClock } from '../hooks/useReplayClock.js';
import {
  buildTimeline,
  currentEntryIndex,
  entriesUpTo,
  findMilestones,
  type Milestone,
} from '../lib/timeline.js';
import { Terminal } from '../components/Terminal.js';
import { PlaybackControls } from '../components/PlaybackControls.js';
import { SessionTimeline, TimelineLegend } from '../components/SessionTimeline.js';
import { CoachingPanel } from '../components/CoachingPanel.js';
import { StepProgressTracker, type StepProgressRow } from '../components/StepProgressTracker.js';
import { DriftView } from '../components/DriftView.js';
import { ReportPreview } from '../components/ReportPreview.js';
import { HelpRequestButton } from '../components/HelpRequestButton.js';
import { Badge, ErrorState, LiveDot, Skeleton } from '../components/ui.js';
import { ClockIcon, FlaskIcon, LayersIcon, RouteIcon, DocumentIcon } from '../components/icons.js';
import { formatDateTime, formatDuration } from '../lib/format.js';
import { isTabNavigationKey, nextTabIndex } from '../lib/tab-keyboard.js';

/**
 * The session page.
 *
 * It is the dashboard's centre of gravity: the replay, the coaching panel,
 * the step tracker, the drift analysis and the report, all for one session.
 */

/** The tabs on the right-hand side. */
const SIDE_TABS = [
  { id: 'steps', label: 'Steps', icon: LayersIcon },
  { id: 'drift', label: 'Drift', icon: RouteIcon },
  { id: 'report', label: 'Report', icon: DocumentIcon },
] as const;

/** One of the side-panel tabs. */
type SideTab = (typeof SIDE_TABS)[number]['id'];

export function SessionPage({ sessionId }: { sessionId: string }): JSX.Element {
  const connectionStatus = useLiveSession(sessionId);
  const [sideTab, setSideTab] = useState<SideTab>('steps');
  const [visibleKinds, setVisibleKinds] = useState<ReadonlySet<Milestone['kind']>>(
    () => new Set<Milestone['kind']>(['command', 'error', 'hint', 'milestone']),
  );

  const sessionQuery = useQuery({
    queryKey: queryKeys.session(sessionId),
    queryFn: () => api().getSession(sessionId),
  });

  const eventsQuery = useQuery({
    queryKey: queryKeys.events(sessionId),
    queryFn: () => api().listEvents(sessionId),
    refetchInterval: 15_000,
  });

  const annotationsQuery = useQuery({
    queryKey: queryKeys.annotations(sessionId),
    queryFn: () => api().listAnnotations(sessionId),
    refetchInterval: 15_000,
  });

  const labQuery = useQuery({
    queryKey: queryKeys.lab(sessionQuery.data?.labId ?? ''),
    queryFn: () => api().getLab(sessionQuery.data!.labId),
    enabled: sessionQuery.data !== undefined,
  });

  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus(),
    queryFn: () => api().getAiStatus(),
    staleTime: 60_000,
  });

  // The drift analysis is what tells the step tracker which commands belong
  // to which step, so it is fetched whether or not the drift tab is open.
  const driftQuery = useQuery({
    queryKey: queryKeys.drift(sessionId),
    queryFn: () => api().analyzeDrift(sessionId),
    retry: 0,
  });

  const events = useMemo(() => eventsQuery.data?.events ?? [], [eventsQuery.data]);
  const annotations = useMemo(
    () => annotationsQuery.data?.annotations ?? [],
    [annotationsQuery.data],
  );

  const timeline = useMemo(() => buildTimeline(events, annotations), [events, annotations]);
  const milestones = useMemo(() => findMilestones(timeline), [timeline]);

  const clock = useReplayClock(timeline);

  const shownEntries = useMemo(
    () => entriesUpTo(timeline, clock.positionMs),
    [timeline, clock.positionMs],
  );
  const futureEntries = useMemo(
    () => timeline.entries.filter((entry) => !shownEntries.includes(entry)),
    [timeline, shownEntries],
  );

  const currentIndex = useMemo(
    () => currentEntryIndex(timeline, clock.positionMs),
    [timeline, clock.positionMs],
  );

  const stepRows = useMemo<StepProgressRow[]>(() => {
    const lab = labQuery.data;
    if (lab === undefined) return [];

    const driftSteps = new Map(
      (driftQuery.data?.analysis.steps ?? []).map((step) => [step.stepId, step]),
    );

    // The commands are attributed to a step by the drift analysis, which
    // knows which reference command each of the student's commands matched.
    // Without it, every step would show every command.
    const commandsByStep = new Map<string, string[]>();
    if (driftQuery.data !== undefined) {
      for (const step of driftQuery.data.analysis.steps) {
        commandsByStep.set(step.stepId, [...step.matchedCommands]);
      }
    }

    return lab.steps.map((step) => {
      const driftStep = driftSteps.get(step.id);

      return {
        step,
        outcome: driftStep === undefined ? 'unknown' : outcomeFromDrift(driftStep.status),
        durationMs: null,
        commands: commandsByStep.get(step.id) ?? [],
        driftStatus: driftStep === undefined ? null : driftStep.status,
        explanation: driftStep === undefined ? null : driftStep.explanation,
      };
    });
  }, [labQuery.data, driftQuery.data]);

  if (sessionQuery.isError) {
    const status = (sessionQuery.error as { status?: number }).status;
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
        <div className="card">
          <ErrorState
            title={status === 404 ? 'Session not found' : 'The session could not be loaded'}
            message={
              sessionQuery.error instanceof Error
                ? sessionQuery.error.message
                : 'An unknown error occurred.'
            }
            action={
              <Link to="/" className="btn btn-primary">
                Back to sessions
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const session = sessionQuery.data;

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6 sm:py-6">
      {/* The header. */}
      <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <nav className="mb-1.5 text-xs text-ink-muted" aria-label="Breadcrumb">
            <Link to="/" className="hover:text-ink">
              Sessions
            </Link>
            <span className="mx-1.5 text-ink-faint">/</span>
            <span className="font-mono text-ink-faint">{sessionId.slice(0, 12)}</span>
          </nav>

          {session === undefined ? (
            <Skeleton className="h-7 w-72" />
          ) : (
            <h1 className="truncate text-xl font-semibold tracking-tight text-ink sm:text-2xl">
              {labQuery.data?.title ?? session.labId}
            </h1>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-muted">
            {session !== undefined ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <FlaskIcon className="h-3.5 w-3.5" />
                  {session.studentId}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ClockIcon className="h-3.5 w-3.5" />
                  {formatDateTime(session.startedAt)}
                </span>
                <span>
                  {session.os} · {session.shell}
                </span>
              </>
            ) : null}
            {session?.endedAt === null ? (
              <Badge tone="good" className="gap-1.5">
                <LiveDot />
                Live
              </Badge>
            ) : null}
            {session?.endedAt !== null && session?.endedAt !== undefined ? (
              <span>
                {formatDuration(
                  new Date(session.endedAt).getTime() - new Date(session.startedAt).getTime(),
                )}
              </span>
            ) : null}
            <Badge tone={connectionStatus === 'open' ? 'good' : 'neutral'} className="capitalize">
              {connectionStatus === 'open' ? 'connected' : connectionStatus}
            </Badge>
          </div>
        </div>

        {/* The optional "ask for help" button. */}
        <div className="flex shrink-0 items-start gap-2">
          {session !== undefined ? <HelpRequestButton sessionId={sessionId} /> : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        {/* The replay. */}
        <section className="card flex min-w-0 flex-col overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-line px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <PlaybackControls clock={clock} disabled={timeline.durationMs === 0} />

            <div className="flex items-center gap-3">
              <TimelineLegend
                visibleKinds={visibleKinds}
                onToggle={(kind) => {
                  setVisibleKinds((current) => {
                    const next = new Set(current);
                    if (next.has(kind)) next.delete(kind);
                    else next.add(kind);
                    return next;
                  });
                }}
              />
            </div>
          </div>

          <div className="border-b border-line bg-surface px-4 py-3">
            <SessionTimeline
              timeline={timeline}
              milestones={milestones}
              positionMs={clock.positionMs}
              onSeek={clock.seek}
              visibleKinds={visibleKinds}
            />
          </div>

          <div className="min-h-[380px] flex-1">
            <Terminal entries={shownEntries} futureEntries={futureEntries} follow />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-2xs text-ink-faint">
            <span>
              {shownEntries.length} of {timeline.entries.length} entries shown
              {currentIndex >= 0 ? ` · at #${timeline.entries[currentIndex]?.seq ?? 0}` : ''}
            </span>
            <span>{events.length} events recorded</span>
          </div>
        </section>

        {/* The side panel. */}
        <aside className="card flex min-h-[420px] flex-col overflow-hidden xl:max-h-[calc(100vh-8rem)]">
          {/*
            The side tabs follow the WAI-ARIA tabs pattern, so a keyboard
            user can reach every tab and knows which one is showing.
          */}
          <div
            role="tablist"
            aria-label="Session detail"
            className="flex shrink-0 gap-1 border-b border-line px-3 pt-3"
            onKeyDown={(event) => {
              // The arrow keys, Home and End move between tabs, and the focus
              // moves with them.
              if (!isTabNavigationKey(event.key)) return;
              event.preventDefault();
              const index = SIDE_TABS.findIndex((tab) => tab.id === sideTab);
              const nextIndex = nextTabIndex(event.key, index, SIDE_TABS.length);
              if (nextIndex === null) return;
              const next = SIDE_TABS[nextIndex];
              if (next === undefined) return;
              setSideTab(next.id);
              document.getElementById(`side-tab-${next.id}`)?.focus();
            }}
          >
            {SIDE_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = sideTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`side-tab-${tab.id}`}
                  type="button"
                  onClick={() => setSideTab(tab.id)}
                  role="tab"
                  aria-selected={active}
                  aria-controls={`side-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'border-brand text-ink'
                      : 'border-transparent text-ink-muted hover:text-ink'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {sideTab === 'steps' ? (
              <div
                id="side-panel-steps"
                role="tabpanel"
                aria-labelledby="side-tab-steps"
                tabIndex={0}
                className="p-4"
              >
                <StepProgressTracker
                  lab={labQuery.data}
                  rows={stepRows}
                  loading={labQuery.isPending}
                />
              </div>
            ) : sideTab === 'drift' ? (
              <div
                id="side-panel-drift"
                role="tabpanel"
                aria-labelledby="side-tab-drift"
                tabIndex={0}
              >
                <DriftView
                  sessionId={sessionId}
                  analysis={driftQuery.data}
                  loading={driftQuery.isPending}
                  onRefresh={() => void driftQuery.refetch()}
                />
              </div>
            ) : (
              <div
                id="side-panel-report"
                role="tabpanel"
                aria-labelledby="side-tab-report"
                tabIndex={0}
              >
                <ReportPreview sessionId={sessionId} />
              </div>
            )}
          </div>

          {/* The coaching panel sits below the side tabs on narrow screens and
              takes the full width of the column on wide ones. */}
          <div className="hidden border-t border-line xl:block">
            <CoachingPanel
              annotations={annotations}
              events={events}
              loading={annotationsQuery.isPending}
              aiEnabled={aiStatusQuery.data?.enabled ?? false}
              positionMs={clock.positionMs}
              startedAtMs={timeline.startedAtMs}
            />
          </div>
        </aside>
      </div>

      <div className="mt-5 xl:hidden">
        <div className="card overflow-hidden">
          <CoachingPanel
            annotations={annotations}
            events={events}
            loading={annotationsQuery.isPending}
            aiEnabled={aiStatusQuery.data?.enabled ?? false}
            positionMs={clock.positionMs}
            startedAtMs={timeline.startedAtMs}
          />
        </div>
      </div>
    </div>
  );
}

/** Maps a drift status onto a report-style outcome. */
function outcomeFromDrift(status: string): StepProgressRow['outcome'] {
  switch (status) {
    case 'completed':
      return 'completed';
    case 'diverged':
      return 'partial';
    case 'out_of_order':
      return 'partial';
    case 'skipped':
      return 'not_attempted';
    default:
      return 'unknown';
  }
}
