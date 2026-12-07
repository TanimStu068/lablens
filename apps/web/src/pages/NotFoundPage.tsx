import { Link } from '@tanstack/react-router';

/** The page shown for a route that does not exist. */
export function NotFoundPage(): JSX.Element {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 px-4 py-24 text-center">
      <p className="font-mono text-sm text-ink-faint">404</p>
      <h1 className="text-2xl font-semibold tracking-tight text-ink">That page does not exist</h1>
      <p className="text-sm text-ink-muted">
        The link may be out of date, or the session may have been removed.
      </p>
      <Link to="/" className="btn btn-primary">
        Back to sessions
      </Link>
    </div>
  );
}
