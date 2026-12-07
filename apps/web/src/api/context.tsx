import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { LabLensApi } from '../api/client.js';
import { apiBaseUrl } from '../config.js';

/**
 * The API context.
 *
 * The client is created from the token, so a token change replaces the
 * client rather than mutating it.
 *
 * The client is *also* kept in a module-level variable, because the query
 * functions run outside React's render: a `queryFn` cannot call a hook, so
 * it cannot read a context. The module-level holder is what the query
 * functions use, and the context is what the components use.
 */

/** The client the query functions use. */
let currentClient: LabLensApi | null = null;

/** Builds a client for a token. */
export function buildClient(token: string): LabLensApi {
  return new LabLensApi({ baseUrl: apiBaseUrl(), token });
}

/**
 * The API client.
 *
 * This is safe to call from anywhere, including from a query function.
 */
export function api(): LabLensApi {
  if (currentClient === null) {
    // A client without a token still works for the public endpoints, and it
    // keeps a missing provider from crashing the page.
    currentClient = buildClient('');
  }
  return currentClient;
}

interface ApiContextValue {
  /** The client. */
  readonly client: LabLensApi;
  /** The token the client was built with. */
  readonly token: string;
}

const ApiContext = createContext<ApiContextValue | null>(null);

/** Provides the API client to the tree. */
export function ApiProvider({
  token,
  children,
}: {
  token: string;
  children: ReactNode;
}): JSX.Element {
  const value = useMemo<ApiContextValue>(() => {
    const client = buildClient(token);
    // The query functions read the client from here.
    currentClient = client;
    return { client, token };
  }, [token]);

  return <ApiContext.Provider value={value}>{children}</ApiContext.Provider>;
}

/** The token the client was built with. */
export function useToken(): string {
  const value = useContext(ApiContext);
  return value?.token ?? '';
}
