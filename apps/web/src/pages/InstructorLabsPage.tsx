import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import { LayersIcon } from '../components/icons.js';

/**
 * The instructor's lab list.
 *
 * Each lab links to its analytics and to its common-mistakes report. The list
 * is the instructor's entry point into the rest of the area.
 */

/** The instructor lab index. */
export function InstructorLabsPage(): JSX.Element {
  const labsQuery = useQuery({
    queryKey: queryKeys.labs(),
    queryFn: () => api().listLabs(),
    staleTime: 60_000,
  });

  const labs = labsQuery.data?.labs ?? [];

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Labs</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Pick a lab to see its funnel, its timings and the mistakes the class made.
        </p>
      </div>

      {labsQuery.isPending ? (
        <div className="card divide-y divide-line overflow-hidden" aria-busy="true">
          {Array.from({ length: 4 }, (_unused, index) => (
            <div key={index} className="px-5 py-4">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="mt-2 h-3 w-64" />
            </div>
          ))}
        </div>
      ) : labsQuery.isError ? (
        <div className="card">
          <ErrorState
            message={
              labsQuery.error instanceof Error
                ? labsQuery.error.message
                : 'The labs could not be loaded.'
            }
            action={
              <button type="button" onClick={() => void labsQuery.refetch()} className="btn">
                Try again
              </button>
            }
          />
        </div>
      ) : labs.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<LayersIcon className="h-6 w-6" />}
            title="No labs yet"
            description="A lab appears here once it has been registered with the server."
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {labs.map((lab) => (
            <div key={lab.id} className="card p-4">
              <h2 className="text-sm font-semibold text-ink">{lab.title}</h2>
              {lab.description !== undefined && lab.description !== '' ? (
                <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">{lab.description}</p>
              ) : null}
              <p className="mt-2 font-mono text-xs text-ink-faint">{lab.id}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link
                  to="/instructor/labs/$labId/analytics"
                  params={{ labId: lab.id }}
                  className="btn h-8 text-xs"
                >
                  Analytics
                </Link>
                <Link
                  to="/instructor/labs/$labId/mistakes"
                  params={{ labId: lab.id }}
                  className="btn h-8 text-xs"
                >
                  Common mistakes
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
