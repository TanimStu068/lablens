import type { z } from 'zod';
import {
  aiStatusSchema,
  annotationListResponseSchema,
  classOverviewResponseSchema,
  commonMistakesResponseSchema,
  driftAnalysisResponseSchema,
  eventListResponseSchema,
  generateReportResponseSchema,
  helpRequestListResponseSchema,
  helpRequestResponseSchema,
  labAnalyticsResponseSchema,
  labListResponseSchema,
  labResponseSchema,
  legacyReportSchema,
  mentorHintResponseSchema,
  reportDocumentResponseSchema,
  sessionListResponseSchema,
  sessionResponseSchema,
  studentDetailResponseSchema,
  apiErrorSchema,
  type AiStatus,
  type AnalyticsFilter,
  type AnnotationListResponse,
  type ClassOverviewResponse,
  type CommonMistakesResponse,
  type DriftAnalysisResponse,
  type EventListResponse,
  type GenerateReportResponse,
  type HelpRequestListResponse,
  type HelpRequestResponse,
  type LabAnalyticsResponse,
  type LabListResponse,
  type LabResponse,
  type LegacyReport,
  type MentorHintResponse,
  type ReportDocumentResponse,
  type SessionListResponse,
  type SessionResponse,
  type StudentDetailResponse,
} from './schemas.js';

/**
 * The typed API client.
 *
 * Every method validates its response against the wire schema before it
 * returns, so a component never receives a half-shaped object. The token is
 * held in one place and attached to every request.
 */

/** The error thrown when a request fails. */
export class ApiRequestError extends Error {
  /** The HTTP status code. */
  readonly status: number;
  /** The machine-readable body the server returned, when it sent one. */
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
  }
}

/** Configuration for the client. */
export interface ApiClientOptions {
  /** The base URL of the API server, without a trailing slash. */
  baseUrl: string;
  /** The bearer token sent with every request. */
  token: string;
  /** Injectable fetch, so tests can supply their own. */
  fetchImpl?: typeof fetch;
}

/** Query options for listing sessions. */
export interface SessionListParams {
  /** Only sessions belonging to this student. */
  studentId?: string;
  /** Only sessions for this lab. */
  labId?: string;
}

/** The formats the report endpoint can render. */
export type ReportFormat = 'markdown' | 'html' | 'pdf' | 'json';

export class LabLensApi {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(options: ApiClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#token = options.token;
    this.#fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  /** The base URL every request is sent to. */
  get baseUrl(): string {
    return this.#baseUrl;
  }

  /**
   * Sends a request and validates the response.
   *
   * @param schema The schema the response body must satisfy.
   * @param path The path, relative to the base URL.
   */
  async request<S extends z.ZodTypeAny>(
    schema: S,
    path: string,
    init: RequestInit = {},
  ): Promise<z.output<S>> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.#token}`);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      throw await this.#toError(response);
    }

    const text = await response.text();
    if (text === '') {
      throw new ApiRequestError(response.status, 'The server returned an empty response', null);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiRequestError(
        response.status,
        'The server returned a response that is not JSON',
        text,
      );
    }

    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiRequestError(
        response.status,
        'The server returned an unexpected response shape',
        parsed.error.flatten(),
      );
    }
    return parsed.data as z.output<S>;
  }

  /** Turns a failed response into an {@link ApiRequestError}. */
  async #toError(response: Response): Promise<ApiRequestError> {
    let body: unknown = null;
    let message = `Request failed with status ${response.status}`;

    try {
      const text = await response.text();
      if (text !== '') {
        body = JSON.parse(text) as unknown;
        const parsed = apiErrorSchema.safeParse(body);
        if (parsed.success) message = parsed.data.error;
      }
    } catch {
      // A body that is not JSON is not worth reporting; the status is enough.
    }

    return new ApiRequestError(response.status, message, body);
  }

  /** `GET /api/health` — public, so it carries no token requirement. */
  async health(): Promise<{ status: string }> {
    const response = await this.#fetch(`${this.#baseUrl}/api/health`);
    if (!response.ok) {
      throw await this.#toError(response);
    }
    return (await response.json()) as { status: string };
  }

  /** `GET /api/labs` */
  listLabs(): Promise<LabListResponse> {
    return this.request(labListResponseSchema, '/api/labs');
  }

  /** `GET /api/labs/:id` */
  getLab(id: string): Promise<LabResponse> {
    return this.request(labResponseSchema, `/api/labs/${encodeURIComponent(id)}`);
  }

  /** `GET /api/sessions` */
  listSessions(params: SessionListParams = {}): Promise<SessionListResponse> {
    const query = new URLSearchParams();
    if (params.studentId !== undefined) query.set('studentId', params.studentId);
    if (params.labId !== undefined) query.set('labId', params.labId);
    const suffix = query.toString() === '' ? '' : `?${query.toString()}`;
    return this.request(sessionListResponseSchema, `/api/sessions${suffix}`);
  }

  /** `GET /api/sessions/:id` */
  getSession(id: string): Promise<SessionResponse> {
    return this.request(sessionResponseSchema, `/api/sessions/${encodeURIComponent(id)}`);
  }

  /** `GET /api/sessions/:id/events` */
  listEvents(sessionId: string): Promise<EventListResponse> {
    return this.request(
      eventListResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/events`,
    );
  }

  /** `GET /api/sessions/:id/annotations` */
  listAnnotations(sessionId: string): Promise<AnnotationListResponse> {
    return this.request(
      annotationListResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/annotations`,
    );
  }

  /** `GET /api/sessions/:id/report` — the legacy AI summary. */
  getLegacyReport(sessionId: string): Promise<LegacyReport> {
    return this.request(
      legacyReportSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/report`,
    );
  }

  /** `POST /api/sessions/:id/report/generate` */
  generateReport(
    sessionId: string,
    options: { includePdf?: boolean; aiAllowed?: boolean } = {},
  ): Promise<GenerateReportResponse> {
    return this.request(
      generateReportResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/report/generate`,
      {
        method: 'POST',
        body: JSON.stringify(options),
      },
    );
  }

  /** `GET /api/sessions/:id/report/document?format=json` */
  getReportDocument(
    sessionId: string,
    options: { regenerate?: boolean } = {},
  ): Promise<ReportDocumentResponse> {
    const query = new URLSearchParams({ format: 'json' });
    if (options.regenerate === true) query.set('regenerate', 'true');
    return this.request(
      reportDocumentResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/report/document?${query.toString()}`,
    );
  }

  /**
   * The URL that downloads a report in the given format.
   *
   * The download goes through a plain link, because the browser should save
   * the file rather than render it inside the page.
   */
  reportDownloadUrl(sessionId: string, format: ReportFormat): string {
    return `${this.#baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/report/document?format=${format}`;
  }

  /** `POST /api/sessions/:id/drift` */
  analyzeDrift(sessionId: string): Promise<DriftAnalysisResponse> {
    return this.request(
      driftAnalysisResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/drift`,
      { method: 'POST', body: '{}' },
    );
  }

  /** `POST /api/sessions/:id/mentor` */
  askMentor(
    sessionId: string,
    options: { question?: string; explicitRequest?: boolean } = {},
  ): Promise<MentorHintResponse> {
    return this.request(
      mentorHintResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/mentor`,
      {
        method: 'POST',
        body: JSON.stringify({
          question: options.question ?? '',
          explicitRequest: options.explicitRequest ?? false,
        }),
      },
    );
  }

  /** `GET /api/ai/status` — public. */
  getAiStatus(): Promise<AiStatus> {
    return this.request(aiStatusSchema, '/api/ai/status');
  }

  // -- Instructor analytics ---------------------------------------------------

  /** `GET /api/instructor/overview` */
  getClassOverview(filters: AnalyticsFilter = {}): Promise<ClassOverviewResponse> {
    return this.request(
      classOverviewResponseSchema,
      `/api/instructor/overview?${this.#filterQuery(filters).toString()}`,
    );
  }

  /** `GET /api/instructor/labs/:id/analytics` */
  getLabAnalytics(labId: string, filters: AnalyticsFilter = {}): Promise<LabAnalyticsResponse> {
    return this.request(
      labAnalyticsResponseSchema,
      `/api/instructor/labs/${encodeURIComponent(labId)}/analytics?${this.#filterQuery(filters).toString()}`,
    );
  }

  /** `GET /api/instructor/students/:studentId` */
  getStudentDetail(
    studentId: string,
    filters: AnalyticsFilter = {},
  ): Promise<StudentDetailResponse> {
    return this.request(
      studentDetailResponseSchema,
      `/api/instructor/students/${encodeURIComponent(studentId)}?${this.#filterQuery(filters).toString()}`,
    );
  }

  /** `GET /api/instructor/labs/:id/mistakes` */
  getCommonMistakes(labId: string, filters: AnalyticsFilter = {}): Promise<CommonMistakesResponse> {
    return this.request(
      commonMistakesResponseSchema,
      `/api/instructor/labs/${encodeURIComponent(labId)}/mistakes?${this.#filterQuery(filters).toString()}`,
    );
  }

  // -- Help requests ----------------------------------------------------------

  /** `POST /api/sessions/:id/help-request` */
  requestHelp(sessionId: string, note = ''): Promise<HelpRequestResponse> {
    return this.request(
      helpRequestResponseSchema,
      `/api/sessions/${encodeURIComponent(sessionId)}/help-request`,
      { method: 'POST', body: JSON.stringify({ note }) },
    );
  }

  /** `GET /api/instructor/help-requests` */
  listHelpRequests(): Promise<HelpRequestListResponse> {
    return this.request(helpRequestListResponseSchema, '/api/instructor/help-requests');
  }

  /** `POST /api/instructor/help-requests/:id/acknowledge` */
  acknowledgeHelpRequest(id: string): Promise<HelpRequestResponse> {
    return this.request(
      helpRequestResponseSchema,
      `/api/instructor/help-requests/${encodeURIComponent(id)}/acknowledge`,
      { method: 'POST' },
    );
  }

  /**
   * Builds the query string for the analytics filters.
   *
   * Empty filters are left out entirely, so the URL stays readable and the
   * server sees the same request whether the filter was unset or blank.
   */
  #filterQuery(filters: AnalyticsFilter): URLSearchParams {
    const query = new URLSearchParams();
    if (filters.labId !== undefined && filters.labId !== '') {
      query.set('labId', filters.labId);
    }
    if (filters.studentId !== undefined && filters.studentId !== '') {
      query.set('studentId', filters.studentId);
    }
    if (filters.from !== undefined && filters.from !== '') {
      query.set('from', filters.from);
    }
    if (filters.to !== undefined && filters.to !== '') {
      query.set('to', filters.to);
    }
    return query;
  }
}
