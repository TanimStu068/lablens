import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { Session } from '@lablens/shared';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import { ClockIcon, FlaskIcon, SearchIcon, TerminalIcon } from '../components/icons.js';
import { formatDateTime, formatRelative, truncate } from '../lib/format.js';

/**
 * The sessions list.
 *
 * The server needs a filter to list sessions — an unfiltered request returns
 * nothing — so the student picks their own id and the list follows. The
 * filter is kept in the URL so the view is shareable.
 */

/** A session, with the lab it belongs to resolved. */
interface SessionRow {
  readonly session: Session;
  readonly labTitle: string | null;
}

/** The list of the student's sessions. */
export function SessionsPage(): JSX.Element {
  const [studentId, setStudentId] = useState('');
  const [appliedStudentId, setAppliedStudentId] = useState('');
  const [search, setSearch] = useState('');

  const labsQuery = useQuery({
    queryKey: queryKeys.labs(),
    queryFn: () => api().listLabs(),
    staleTime: 60_000,
  });

  const sessionsQuery = useQuery({
    queryKey: queryKeys.sessions({ studentId: appliedStudentId }),
    queryFn: () => api().listSessions({ studentId: appliedStudentId }),
    enabled: appliedStudentId !== '',
  });

  const rows = useMemo<SessionRow[]>(() => {
    const sessions = sessionsQuery.data?.sessions ?? [];
    const labs = labsQuery.data?.labs ?? [];
    const labTitles = new Map(labs.map((lab) => [lab.id, lab.title]));

    const term = search.trim().toLowerCase();
    return sessions
      .map((session) => ({
        session,
        labTitle: labTitles.get(session.labId) ?? null,
      }))
      .filter((row) => {
        if (term === '') return true;
        return (
          row.session.id.toLowerCase().includes(term) ||
          (row.labTitle ?? '').toLowerCase().includes(term) ||
          row.session.studentId.toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const left = new Date(b.session.startedAt).getTime();
        const right = new Date(a.session.startedAt).getTime();
        return left - right;
      });
  }, [sessionsQuery.data, labsQuery.data, search]);

  const hasFilter = appliedStudentId !== '';

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 flex flex-col gap-4 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Sessions</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Every lab attempt recorded on this server, newest first.
          </p>
        </div>

        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            setAppliedStudentId(studentId.trim());
          }}
        >
          <label className="sr-only" htmlFor="student-id">
            Student id
          </label>
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <input
              id="student-id"
              value={studentId}
              onChange={(event) => setStudentId(event.target.value)}
              placeholder="Filter by student id"
              className="h-9 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60 sm:w-56"
            />
          </div>
          <button type="submit" className="btn btn-primary h-9">
            Load
          </button>
        </form>
      </div>

      {hasFilter ? (
        <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <span>Showing sessions for</span>
          <span className="rounded-md border border-line bg-canvas-subtle px-2 py-0.5 font-mono text-xs text-ink">
            {appliedStudentId}
          </span>
          <button
            type="button"
            onClick={() => {
              setStudentId('');
              setAppliedStudentId('');
            }}
            className="text-xs font-medium text-brand-ink underline-offset-2 hover:underline"
          >
            Clear
          </button>
        </div>
      ) : null}

      {!hasFilter ? (
        <div className="card">
          <EmptyState
            icon={<FlaskIcon className="h-6 w-6" />}
            title="Choose a student to begin"
            description="The API lists sessions per student. Enter your student id above to load the lab attempts recorded under it."
          />
        </div>
      ) : sessionsQuery.isPending ? (
        <SessionsSkeleton />
      ) : sessionsQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              sessionsQuery.error instanceof Error
                ? sessionsQuery.error.message
                : 'The sessions could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void sessionsQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<TerminalIcon className="h-6 w-6" />}
            title="No sessions yet"
            description={`No lab attempts were recorded for "${appliedStudentId}". Start a session with the LabLens recorder and it will appear here.`}
          />
        </div>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between">
            <p className="text-sm text-ink-muted">
              {rows.length} session{rows.length === 1 ? '' : 's'}
            </p>
            {search.trim() !== '' ? (
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search this list"
                className="h-8 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60"
              />
            ) : null}
          </div>

          <div className="card divide-y divide-line overflow-hidden">
            {rows.map((row) => (
              <SessionRowItem key={row.session.id} row={row} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** One session in the list. */
function SessionRowItem({ row }: { row: SessionRow }): JSX.Element {
  const { session, labTitle } = row;
  const running = session.endedAt === null;

  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: session.id }}
      className="group flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-canvas-subtle sm:flex-row sm:items-center sm:gap-6"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium text-ink">{labTitle ?? session.labId}</span>
          {running ? (
            <span className="badge border border-good/25 bg-good/10 text-good">Live</span>
          ) : (
            <span className="badge border border-line bg-canvas-subtle text-ink-muted">
              Finished
            </span>
          )}
        </div>
        <p className="mt-1 truncate font-mono text-xs text-ink-faint">{session.id}</p>
      </div>

      <dl className="flex shrink-0 items-center gap-6 text-xs text-ink-muted sm:gap-8">
        <div>
          <dt className="eyebrow">Started</dt>
          <dd className="mt-1 whitespace-nowrap">{formatRelative(session.startedAt)}</dd>
        </div>
        <div>
          <dt className="eyebrow">Platform</dt>
          <dd className="mt-1 whitespace-nowrap">
            {session.os} · {session.shell}
          </dd>
        </div>
        <div className="hidden md:block">
          <dt className="eyebrow">Ended</dt>
          <dd className="mt-1 whitespace-nowrap">
            {session.endedAt === null ? '—' : formatDateTime(session.endedAt)}
          </dd>
        </div>
      </dl>

      <span className="hidden shrink-0 items-center gap-1 text-xs font-medium text-brand-ink opacity-0 transition-opacity group-hover:opacity-100 lg:inline-flex">
        Open
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="m9.75 6.75 5.25 5.25-5.25 5.25" />
        </svg>
      </span>
    </Link>
  );
}

/** The loading state for the sessions list. */
function SessionsSkeleton(): JSX.Element {
  return (
    <div className="card divide-y divide-line overflow-hidden" aria-busy="true">
      {Array.from({ length: 5 }, (_unused, index) => (
        <div key={index} className="flex items-center gap-6 px-5 py-4">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
          <div className="hidden gap-8 sm:flex">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Re-exported so the session page can show the same icon set. */
export { ClockIcon, truncate };
