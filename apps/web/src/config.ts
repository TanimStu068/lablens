/**
 * The dashboard's configuration.
 *
 * The API location and the bearer token both come from the environment, so
 * the same build can point at a local server or a deployed one. The token is
 * kept in `localStorage` when the student enters it, so it survives a reload.
 */

/** Where the API server lives. */
export function apiBaseUrl(): string {
  const configured = import.meta.env['VITE_API_BASE_URL'];
  if (typeof configured === 'string' && configured !== '') {
    return configured.replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:4317';
}

/** Where the chosen token is stored. */
const TOKEN_KEY = 'lablens.token';

/** The stored token, when there is one. */
export function storedToken(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Stores the token. */
export function saveToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // A browser with storage disabled still works for this session.
  }
}

/** Forgets the stored token. */
export function clearToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing to do.
  }
}
