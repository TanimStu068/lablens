import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { Badge, EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import { ChartPanel, MetricTile } from '../components/Analytics.js';
import { HelpIcon } from '../components/icons.js';
import { formatRelative } from '../lib/format.js';

/**
 * The instructor's help-request queue.
 *
 * A student raises a hand from their session page; the instructor sees the
 * queue here and acknowledges each one. Acknowledging does not close the
 * session — it only records that somebody has seen it.
 */

/** The help request queue. */
export function InstructorHelpPage(): JSX.Element {
  const queryClient = useQueryClient();

  const requestsQuery = useQuery({
    queryKey: queryKeys.helpRequests(),
    queryFn: () => api().listHelpRequests(),
    refetchInterval: 20_000,
  });

  const acknowledge = useMutation({
    mutationFn: (id: string) => api().acknowledgeHelpRequest(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.helpRequests() });
    },
  });

  const requests = requestsQuery.data?.requests ?? [];
  const open = useMemo(
    () => requests.filter((request) => request.acknowledgedAt === null),
    [requests],
  );
  const acknowledged = useMemo(
    () => requests.filter((request) => request.acknowledgedAt !== null),
    [requests],
  );

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Help requests</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Students who raised a hand from a session, newest first.
        </p>
      </div>

      {requestsQuery.isPending ? (
        <div className="card p-5" aria-busy="true">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-4 h-16 w-full" />
        </div>
      ) : requestsQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              requestsQuery.error instanceof Error
                ? requestsQuery.error.message
                : 'The help requests could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void requestsQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
            <MetricTile
              label="Open"
              value={open.length}
              tone={open.length > 0 ? 'warn' : 'neutral'}
            />
            <MetricTile label="Acknowledged" value={acknowledged.length} tone="good" />
            <MetricTile label="Total" value={requests.length} />
          </div>

          <ChartPanel
            title="Open requests"
            description="Waiting for an instructor."
            className="mb-4"
          >
            {open.length === 0 ? (
              <EmptyState
                icon={<HelpIcon className="h-6 w-6" />}
                title="Nobody has raised a hand"
                description="When a student asks for help from a session, it appears here."
              />
            ) : (
              <ul className="divide-y divide-line">
                {open.map((request) => (
                  <li
                    key={request.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to="/instructor/students/$studentId"
                          params={{ studentId: request.studentId }}
                          className="font-mono text-xs text-ink underline-offset-2 hover:text-brand-ink hover:underline"
                        >
                          {request.studentId}
                        </Link>
                        <Badge tone="warn">Open</Badge>
                        <span className="text-xs text-ink-faint">
                          {formatRelative(request.createdAt)}
                        </span>
                      </div>
                      {request.note !== '' ? (
                        <p className="mt-1 text-sm leading-relaxed text-ink-muted">
                          {request.note}
                        </p>
                      ) : (
                        <p className="mt-1 text-sm text-ink-faint">No note was left.</p>
                      )}
                      <Link
                        to="/sessions/$sessionId"
                        params={{ sessionId: request.sessionId }}
                        className="mt-1 inline-block text-xs font-medium text-brand-ink underline-offset-2 hover:underline"
                      >
                        Open the session
                      </Link>
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary h-9 shrink-0"
                      onClick={() => acknowledge.mutate(request.id)}
                      disabled={acknowledge.isPending}
                    >
                      Acknowledge
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </ChartPanel>

          {acknowledged.length > 0 ? (
            <ChartPanel title="Acknowledged" description="Seen by an instructor.">
              <ul className="divide-y divide-line">
                {acknowledged.map((request) => (
                  <li
                    key={request.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs text-ink">{request.studentId}</p>
                      {request.note !== '' ? (
                        <p className="truncate text-xs text-ink-muted">{request.note}</p>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-xs text-ink-faint">
                      {request.acknowledgedAt === null
                        ? '—'
                        : formatRelative(request.acknowledgedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </ChartPanel>
          ) : null}
        </>
      )}
    </div>
  );
}
