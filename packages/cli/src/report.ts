import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * The `lablens report` command.
 *
 * The command asks the server for the report and writes it out. The server
 * owns the report: it is the only place that has the session, the events, the
 * annotations and the drift analysis together, and it is the only place that
 * can run the verification pass.
 *
 * The CLI's job is narrow — fetch, write, tell the student where the file
 * went.
 */

/** Options for {@link fetchReport}. */
export interface FetchReportOptions {
  /** The session to report on. */
  readonly sessionId: string;
  /** The server to ask. */
  readonly serverUrl: string;
  /**
   * The bearer token for the server.
   *
   * The server authenticates every session endpoint, so a token is needed
   * to fetch a report. It comes from `--token` or the `LABLENS_TOKEN`
   * environment variable.
   */
  readonly token?: string;
  /**
   * The student identity to send.
   *
   * Sent as the `x-lablens-student-id` header, so the server can check
   * that this student may read this session.
   */
  readonly studentId?: string;
  /** The format to fetch: markdown, pdf, or json. */
  readonly format: 'markdown' | 'pdf' | 'json';
  /** Regenerate the report rather than using the stored one. */
  readonly regenerate?: boolean;
  /** The fetch implementation. Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
  /** An abort signal for the request. */
  readonly signal?: AbortSignal;
}

/** A fetched report. */
export interface FetchedReport {
  /** The format that was fetched. */
  readonly format: 'markdown' | 'pdf' | 'json';
  /** The report's bytes. */
  readonly body: Uint8Array;
  /** The content type the server sent. */
  readonly contentType: string;
}

/**
 * Fetches a report from the server.
 *
 * @throws When the server responds with an error.
 */
export async function fetchReport(options: FetchReportOptions): Promise<FetchedReport> {
  const fetchImpl = options.fetchImpl ?? fetch;

  const url = new URL(
    `/api/sessions/${encodeURIComponent(options.sessionId)}/report/document`,
    options.serverUrl,
  );
  url.searchParams.set('format', options.format);
  if (options.regenerate === true) {
    url.searchParams.set('regenerate', 'true');
  }

  let response: Response;

  try {
    response = await fetchImpl(url.toString(), {
      headers: {
        accept: 'application/json, text/markdown, application/pdf',
        ...(options.studentId === undefined ? {} : { 'x-lablens-student-id': options.studentId }),
        ...(options.token === undefined || options.token.length === 0
          ? {}
          : { authorization: `Bearer ${options.token}` }),
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    throw new Error(
      `Could not reach the LabLens server at ${options.serverUrl}. ` +
        'Start it with `pnpm dev`, or point LabLens somewhere else with `lablens init`. ' +
        `(${error instanceof Error ? error.message : String(error)})`,
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `The server rejected the token while fetching the report for "${options.sessionId}" (HTTP ${response.status}). ` +
          'Run `lablens init` to store the right token, or pass --token.',
      );
    }

    if (response.status === 404) {
      throw new Error(
        `The server has no session called "${options.sessionId}" (HTTP 404). ` +
          'Check the id — `lablens doctor` will show you what the server can reach.',
      );
    }

    throw new Error(
      `The server could not produce a report for session "${options.sessionId}" (HTTP ${response.status}).${body.length > 0 ? ` ${body}` : ''}`,
    );
  }

  const buffer = await response.arrayBuffer();

  return {
    format: options.format,
    body: new Uint8Array(buffer),
    contentType: response.headers.get('content-type') ?? 'application/octet-stream',
  };
}

/** Options for {@link writeReport}. */
export interface WriteReportOptions {
  /** The session the report is about. */
  readonly sessionId: string;
  /** The report's bytes. */
  readonly body: Uint8Array;
  /** The format: markdown or pdf. */
  readonly format: 'markdown' | 'pdf';
  /** Where to write. A directory, or a full file path. */
  readonly output?: string | undefined;
  /** The working directory, for relative paths. */
  readonly cwd?: string;
}

/** What was written. */
export interface WrittenReport {
  /** The path of the file that was written, or `null` when nothing was written. */
  readonly path: string | null;
  /** The number of bytes written. */
  readonly bytes: number;
}

/**
 * Writes a report to disk.
 *
 * The output path is a directory by default: `lablens report` produces a
 * Markdown file and a PDF, and giving them one directory keeps them
 * together. A path that ends in `.md` or `.pdf` is taken as the file itself.
 */
export async function writeReport(options: WriteReportOptions): Promise<WrittenReport> {
  const cwd = options.cwd ?? process.cwd();
  const extension = options.format === 'pdf' ? 'pdf' : 'md';
  const baseName = `lablens-${options.sessionId}`;

  const target = resolveTarget({
    output: options.output,
    baseName,
    extension,
    cwd,
  });

  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, options.body);

  return { path: target, bytes: options.body.byteLength };
}

/** Works out where the report file goes. */
function resolveTarget(input: {
  output: string | undefined;
  baseName: string;
  extension: string;
  cwd: string;
}): string {
  const { output, baseName, extension, cwd } = input;

  if (output === undefined || output.length === 0) {
    return join(cwd, `${baseName}.${extension}`);
  }

  const resolved = resolve(cwd, output);

  // A path that names a file is used as it stands.
  if (resolved.endsWith(`.${extension}`)) {
    return resolved;
  }

  return join(resolved, `${baseName}.${extension}`);
}
