import { QueryClient } from '@tanstack/react-query';
import { LabLensApi } from '../api/client.js';
import { apiBaseUrl, storedToken } from '../config.js';

/**
 * The query client and the API client.
 *
 * The API client is created once per token. The query client is configured
 * so that a session's live data refreshes while the tab is visible but does
 * not burn requests in the background.
 */

/** The API client for the current token. */
export function createApiClient(token: string): LabLensApi {
  return new LabLensApi({ baseUrl: apiBaseUrl(), token });
}

/** The shared query client. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // A live session is polled as well as streamed, so the data must not
        // go stale while the student is looking at it.
        staleTime: 5_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) => {
          // A 401 or 403 will not fix itself; retrying only locks the server.
          const status = (error as { status?: number }).status;
          if (status === 401 || status === 403 || status === 404) return false;
          return failureCount < 2;
        },
      },
    },
  });
}

/** The token the dashboard starts with. */
export function currentToken(): string {
  return storedToken();
}
