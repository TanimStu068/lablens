import { useQuery } from '@tanstack/react-query';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui.js';
import { FlaskIcon } from '../components/icons.js';

/**
 * The labs page.
 *
 * The lab catalogue is small and rarely changes, so it is a simple list.
 */
export function LabsPage(): JSX.Element {
  const labsQuery = useQuery({
    queryKey: queryKeys.labs(),
    queryFn: () => api().listLabs(),
    staleTime: 60_000,
  });

  if (labsQuery.isPending) {
    return (
      <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
        <Skeleton className="mb-6 h-8 w-40" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_unused, index) => (
            <div key={index} className="card space-y-3 p-5">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (labsQuery.isError) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16">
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
      </div>
    );
  }

  const labs = labsQuery.data?.labs ?? [];

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Labs</h1>
        <p className="mt-1 text-sm text-ink-muted">The exercises available on this server.</p>
      </div>

      {labs.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<FlaskIcon className="h-6 w-6" />}
            title="No labs yet"
            description="An instructor publishes labs with the API. Once one exists it appears here."
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {labs.map((lab) => (
            <article key={lab.id} className="card flex flex-col p-5">
              <h2 className="text-sm font-semibold text-ink">{lab.title}</h2>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-muted">
                {lab.description}
              </p>
              <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
                <span className="text-2xs text-ink-faint">
                  {lab.steps.length} step{lab.steps.length === 1 ? '' : 's'}
                </span>
                <span className="truncate font-mono text-2xs text-ink-faint">{lab.id}</span>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
