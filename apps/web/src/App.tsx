import { useEffect, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { ApiProvider } from './api/context.js';
import { createQueryClient } from './api/queryClient.js';
import { router } from './router.js';
import { useTheme } from './hooks/useTheme.js';
import { apiBaseUrl, clearToken, saveToken, storedToken } from './config.js';
import { LockIcon } from './components/icons.js';

/**
 * The application root.
 *
 * The dashboard needs a bearer token before it can talk to the API. The
 * token is entered once and kept in `localStorage`, so a reload does not
 * interrupt the student mid-session.
 */
export function App(): JSX.Element {
  const [queryClient] = useState(() => createQueryClient());
  const [token, setToken] = useState(() => storedToken());

  // The theme is applied before the first paint so the page never flashes
  // the wrong colours.
  const { theme } = useTheme();
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  if (token === '') {
    return (
      <TokenGate
        onSubmit={(value) => {
          saveToken(value);
          setToken(value);
        }}
      />
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <ApiProvider token={token}>
        <RouterProvider router={router} />
      </ApiProvider>
    </QueryClientProvider>
  );
}

/**
 * The gate that asks for the API token.
 *
 * The token is checked against the server before it is stored, so a typo is
 * reported here rather than as a wall of failed requests later.
 */
function TokenGate({ onSubmit }: { onSubmit: (token: string) => void }): JSX.Element {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = value.trim();
    if (trimmed === '') {
      setError('Enter the API token.');
      return;
    }

    setChecking(true);
    setError(null);

    try {
      const response = await fetch(`${apiBaseUrl()}/api/sessions?studentId=__probe__`, {
        headers: { Authorization: `Bearer ${trimmed}` },
      });

      if (response.status === 401 || response.status === 403) {
        setError('That token was rejected by the server.');
        return;
      }

      if (!response.ok) {
        setError(`The server responded with ${response.status}.`);
        return;
      }

      onSubmit(trimmed);
    } catch {
      setError('The server could not be reached. Check that it is running.');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
      <div className="card w-full max-w-sm p-6">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white">
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 3.75h6M10 3.75v6.5l-5 8.25a1.5 1.5 0 0 0 1.3 2.25h11.4a1.5 1.5 0 0 0 1.3-2.25l-5-8.25V3.75" />
              <path d="M7.75 14.25h8.5" />
            </svg>
          </span>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-ink">LabLens</h1>
            <p className="text-xs text-ink-muted">Student dashboard</p>
          </div>
        </div>

        <form
          onSubmit={(event) => {
            void submit(event);
          }}
          className="mt-6 space-y-4"
        >
          <div className="space-y-1.5">
            <label htmlFor="api-token" className="eyebrow">
              API token
            </label>
            <div className="relative">
              <LockIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
              <input
                id="api-token"
                type="password"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="Student or instructor token"
                autoFocus
                className="h-10 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60"
              />
            </div>
          </div>

          {error !== null ? (
            <p className="rounded-lg border border-bad/25 bg-bad/10 px-3 py-2 text-xs text-bad">
              {error}
            </p>
          ) : null}

          <button type="submit" disabled={checking} className="btn btn-primary w-full">
            {checking ? 'Checking…' : 'Continue'}
          </button>

          {storedToken() !== '' ? (
            <button
              type="button"
              onClick={() => {
                clearToken();
                window.location.reload();
              }}
              className="btn btn-ghost w-full text-xs"
            >
              Forget the saved token
            </button>
          ) : null}
        </form>
      </div>
    </div>
  );
}
