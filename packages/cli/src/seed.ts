/**
 * The seed client.
 *
 * The demo classroom lives in the server's database, so seeding it means
 * asking the server to do it. The client is a thin wrapper around one
 * request: the server owns the database, and this side owns nothing but the
 * URL and the token.
 */

/** The options for {@link seedDemo}. */
export interface SeedDemoOptions {
  /** The server to ask. */
  readonly serverUrl: string;
  /** The bearer token for the server. */
  readonly token?: string;
  /** The fetch implementation. Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
  /** An abort signal for the request. */
  readonly signal?: AbortSignal;
}

/** What the server seeded. */
export interface SeedDemoResult {
  /** The ids of the labs that were seeded. */
  readonly labIds: readonly string[];
  /** The id of the demo session. */
  readonly demoSessionId: string;
  /** The student the demo session belongs to. */
  readonly demoStudentId: string;
  /** The ids of the classroom sessions. */
  readonly classroomSessionIds: readonly string[];
  /** Where the database lives. */
  readonly databasePath: string;
}

/**
 * Asks the server to load the demo classroom.
 *
 * @throws When the server rejects the request.
 */
export async function seedDemo(options: SeedDemoOptions): Promise<SeedDemoResult> {
  const doFetch = options.fetchImpl ?? fetch;

  const response = await doFetch(`${options.serverUrl.replace(/\/+$/, '')}/api/seed/demo`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(options.token === undefined || options.token.length === 0
        ? {}
        : { authorization: `Bearer ${options.token}` }),
    },
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  if (!response.ok) {
    // A 401 here almost always means the token belongs to the student role.
    // The seed route is instructor-only, so the fix is specific.
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Seeding failed: the server rejected the token (HTTP ${response.status}). ` +
          'The seed route is instructor-only — use the instructor token, not the student one.',
      );
    }

    throw new Error(
      `Seeding failed: the server returned HTTP ${response.status} ${response.statusText}.`,
    );
  }

  const body: unknown = await response.json();

  if (typeof body !== 'object' || body === null) {
    throw new Error('The server returned a seed response that could not be read.');
  }

  const record = body as Record<string, unknown>;

  return {
    labIds: toStringArray(record['labIds']),
    demoSessionId: toString(record['demoSessionId']),
    demoStudentId: toString(record['demoStudentId']),
    classroomSessionIds: toStringArray(record['classroomSessionIds']),
    databasePath: toString(record['databasePath']),
  };
}

/** Reads a string field, defaulting to the empty string. */
function toString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Reads an array-of-strings field, defaulting to an empty array. */
function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}
