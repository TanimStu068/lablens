import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  annotationSchema,
  eventSchema,
  helpRequestSchema,
  labSchema,
  reportDocumentRecordSchema,
  reportDocumentSchema,
  reportSchema,
  sessionSchema,
  type Annotation,
  type Event,
  type HelpRequest,
  type Lab,
  type Report,
  type ReportDocumentRecord,
  type Session,
} from '@lablens/shared';
import { assertSchemaVersion, getCurrentVersion, runMigrations } from './migrator.js';
import { SqliteUsageStore } from './usage-store.js';

/**
 * Repository layer over SQLite.
 *
 * `better-sqlite3` is synchronous by design. Every call here is a short
 * statement against a local file, so latency stays in the sub-millisecond
 * range; the module is deliberately isolated so its synchronous nature never
 * leaks into request handling logic.
 *
 * Rows store nested structures (steps, payloads, scores) as JSON columns.
 * They are parsed back through the shared zod schemas, so a corrupt row fails
 * loudly at the boundary rather than silently producing bad data.
 */

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

/**
 * The largest number of events a single page may contain.
 *
 * The API serves events in windows so that a session with tens of thousands
 * of events does not have to be read into memory at once. The ceiling keeps
 * a single request from becoming a denial of service against the server's
 * own memory.
 */
export const MAX_EVENT_PAGE_SIZE = 1000;

const labRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  steps_json: z.string(),
  reference_json: z.string(),
  created_at: z.string(),
});

const sessionRowSchema = z.object({
  id: z.string(),
  student_id: z.string(),
  lab_id: z.string(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  os: z.string(),
  shell: z.string(),
});

const eventRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  seq: z.number(),
  timestamp: z.string(),
  type: z.string(),
  payload_json: z.string(),
});

const annotationRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  event_seq: z.number(),
  kind: z.string(),
  severity: z.string(),
  message: z.string(),
  hint_level: z.number(),
});

const reportRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  status: z.string(),
  summary: z.string(),
  score_json: z.string(),
  root_cause: z.string().nullable(),
  suggested_fix_json: z.string(),
  completed_steps_json: z.string(),
  failed_steps_json: z.string(),
  generated_at: z.string(),
});

const reportDocumentRowSchema = z.object({
  session_id: z.string(),
  document_json: z.string(),
  markdown: z.string(),
  pdf: z.custom<Buffer>((value) => value === null || Buffer.isBuffer(value)).nullable(),
  verification_passed: z.number(),
  generated_at: z.string(),
});

const helpRequestRowSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  student_id: z.string(),
  lab_id: z.string(),
  note: z.string(),
  created_at: z.string(),
  acknowledged_at: z.string().nullable(),
});

/**
 * Parses a JSON column without leaking `any` into the repository.
 *
 * The returned value is handed straight to a zod schema, which is what
 * actually validates it — this helper only narrows the type for the compiler.
 */
function parseJsonColumn(text: string): unknown {
  return JSON.parse(text) as unknown;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export interface RepositoryOptions {
  /** Run pending migrations on open. Defaults to true. */
  migrate?: boolean;
}

export class LabRepository {
  readonly #db: Database.Database;
  readonly #databasePath: string;

  constructor(databasePath: string, options: RepositoryOptions = {}) {
    if (databasePath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
    }

    this.#databasePath = databasePath;
    this.#db = new Database(databasePath);
    this.#db.pragma('journal_mode = WAL');
    this.#db.pragma('foreign_keys = ON');

    if (options.migrate !== false) {
      runMigrations(this.#db);
    } else {
      assertSchemaVersion(this.#db);
    }
  }

  /** The underlying database handle, for advanced queries. */
  get db(): Database.Database {
    return this.#db;
  }

  /** The path the database lives at. */
  get databasePath(): string {
    return this.#databasePath;
  }

  /**
   * A usage store that writes AI call records into this database.
   *
   * Returning a fresh instance each time is deliberate: the store holds no
   * state of its own, and this keeps the repository's ownership of the
   * database handle unambiguous.
   */
  usageStore(): SqliteUsageStore {
    return new SqliteUsageStore(this.#db);
  }

  /** Current schema version recorded in the database. */
  schemaVersion(): number {
    return getCurrentVersion(this.#db);
  }

  // -- Labs -----------------------------------------------------------------

  /**
   * Inserts a lab, replacing any existing lab with the same id.
   *
   * Used by the seed script and by lab authoring, where re-running with the
   * same content should be idempotent rather than an error.
   */
  upsertLab(lab: Lab): Lab {
    const parsed = labSchema.parse(lab);

    this.#db
      .prepare(
        `INSERT INTO labs (id, title, description, steps_json, reference_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           description = excluded.description,
           steps_json = excluded.steps_json,
           reference_json = excluded.reference_json`,
      )
      .run(
        parsed.id,
        parsed.title,
        parsed.description,
        JSON.stringify(parsed.steps),
        JSON.stringify(parsed.referenceSolution),
        new Date().toISOString(),
      );

    return parsed;
  }

  /** Loads a lab by id, or `null` when unknown. */
  getLab(id: string): Lab | null {
    const row = this.#db.prepare('SELECT * FROM labs WHERE id = ?').get(id);
    if (row === undefined) return null;

    const parsed = labRowSchema.parse(row);
    return labSchema.parse({
      id: parsed.id,
      title: parsed.title,
      description: parsed.description,
      steps: parseJsonColumn(parsed.steps_json),
      referenceSolution: parseJsonColumn(parsed.reference_json),
    });
  }

  /** Lists all labs, ordered by id. */
  listLabs(): Lab[] {
    const rows = this.#db.prepare('SELECT * FROM labs ORDER BY id ASC').all();
    return rows.map((row) => {
      const parsed = labRowSchema.parse(row);
      return labSchema.parse({
        id: parsed.id,
        title: parsed.title,
        description: parsed.description,
        steps: parseJsonColumn(parsed.steps_json),
        referenceSolution: parseJsonColumn(parsed.reference_json),
      });
    });
  }

  /** Removes a lab and everything cascading from it. */
  deleteLab(id: string): boolean {
    const result = this.#db.prepare('DELETE FROM labs WHERE id = ?').run(id);
    return result.changes > 0;
  }

  // -- Sessions -------------------------------------------------------------

  /** Inserts a session, replacing any existing session with the same id. */
  upsertSession(session: Session): Session {
    const parsed = sessionSchema.parse(session);

    this.#db
      .prepare(
        `INSERT INTO sessions (id, student_id, lab_id, started_at, ended_at, os, shell)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           student_id = excluded.student_id,
           lab_id = excluded.lab_id,
           started_at = excluded.started_at,
           ended_at = excluded.ended_at,
           os = excluded.os,
           shell = excluded.shell`,
      )
      .run(
        parsed.id,
        parsed.studentId,
        parsed.labId,
        parsed.startedAt,
        parsed.endedAt,
        parsed.os,
        parsed.shell,
      );

    return parsed;
  }

  /**
   * Records whether a session may be sent to an AI provider.
   *
   * The recorder decides this — the student consented, or they passed
   * `--no-ai` — and the answer travels with the upload. The server honours
   * it and never sends a session to a model when it is false.
   */
  setSessionAiAllowed(sessionId: string, allowed: boolean): void {
    this.#db
      .prepare('UPDATE sessions SET ai_allowed = ? WHERE id = ?')
      .run(allowed ? 1 : 0, sessionId);
  }

  /**
   * Whether a session may be sent to an AI provider.
   *
   * A session that is not in the table at all is treated as allowed: it
   * was recorded before the flag existed, and blocking it would silently
   * disable analysis for sessions that were never offered a choice.
   */
  isSessionAiAllowed(sessionId: string): boolean {
    const row = this.#db.prepare('SELECT ai_allowed FROM sessions WHERE id = ?').get(sessionId) as
      { ai_allowed?: number } | undefined;

    if (row === undefined || row.ai_allowed === undefined) return true;
    return row.ai_allowed !== 0;
  }

  /** Loads a session by id, or `null` when unknown. */
  getSession(id: string): Session | null {
    const row = this.#db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    if (row === undefined) return null;
    return this.#toSession(row);
  }

  /**
   * The student identity that owns a session, or `null` when unclaimed.
   *
   * The owner is written once, by the first student identity that records
   * events against the session. It is the basis of the object-level
   * authorization check: without it, any student could read any session.
   */
  getSessionOwner(sessionId: string): string | null {
    const row = this.#db
      .prepare('SELECT owner_student_id FROM sessions WHERE id = ?')
      .get(sessionId) as { owner_student_id?: string | null } | undefined;

    if (row === undefined) return null;
    return row.owner_student_id ?? null;
  }

  /**
   * Claims a session for a student identity.
   *
   * The claim is only written when the session has no owner yet, so a second
   * identity cannot take a session over.
   *
   * @returns Whether the identity owns the session afterwards.
   */
  setSessionOwner(sessionId: string, studentId: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE sessions SET owner_student_id = ?
         WHERE id = ? AND (owner_student_id IS NULL OR owner_student_id = ?)`,
      )
      .run(studentId, sessionId, studentId);

    if (result.changes > 0) return true;
    return this.getSessionOwner(sessionId) === studentId;
  }

  /** Marks a session as finished. */
  endSession(id: string, endedAt: string): boolean {
    const result = this.#db
      .prepare('UPDATE sessions SET ended_at = ? WHERE id = ?')
      .run(endedAt, id);
    return result.changes > 0;
  }

  /** Lists sessions for a student, newest first. */
  listSessionsByStudent(studentId: string): Session[] {
    const rows = this.#db
      .prepare('SELECT * FROM sessions WHERE student_id = ? ORDER BY started_at DESC')
      .all(studentId);
    return rows.map((row) => this.#toSession(row));
  }

  /** Lists sessions for a lab, newest first. */
  listSessionsByLab(labId: string): Session[] {
    const rows = this.#db
      .prepare('SELECT * FROM sessions WHERE lab_id = ? ORDER BY started_at DESC')
      .all(labId);
    return rows.map((row) => this.#toSession(row));
  }

  /**
   * Lists every session, newest first.
   *
   * This is the instructor's view. The student-facing routes deliberately
   * require a filter, because a student's own sessions are private; an
   * instructor's are not.
   */
  listAllSessions(): Session[] {
    const rows = this.#db.prepare('SELECT * FROM sessions ORDER BY started_at DESC').all();
    return rows.map((row) => this.#toSession(row));
  }

  // -- Help requests ---------------------------------------------------------

  /**
   * Records a student's request for help.
   *
   * The request is stored as written. It is not part of the session's event
   * log — asking for help is not part of the attempt.
   */
  appendHelpRequest(request: HelpRequest): HelpRequest {
    const parsed = helpRequestSchema.parse(request);

    this.#db
      .prepare(
        `INSERT INTO help_requests
           (id, session_id, student_id, lab_id, note, created_at, acknowledged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.id,
        parsed.sessionId,
        parsed.studentId,
        parsed.labId,
        parsed.note,
        parsed.createdAt,
        parsed.acknowledgedAt,
      );

    return parsed;
  }

  /** The requests for a session, oldest first. */
  listHelpRequests(sessionId: string): HelpRequest[] {
    const rows = this.#db
      .prepare('SELECT * FROM help_requests WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId);
    return rows.map((row) => this.#toHelpRequest(row));
  }

  /** Every help request across the class, newest first. */
  listAllHelpRequests(): HelpRequest[] {
    const rows = this.#db.prepare('SELECT * FROM help_requests ORDER BY created_at DESC').all();
    return rows.map((row) => this.#toHelpRequest(row));
  }

  /**
   * Marks a help request as acknowledged.
   *
   * @returns `false` when no such request exists.
   */
  acknowledgeHelpRequest(id: string, acknowledgedAt: string): boolean {
    const result = this.#db
      .prepare('UPDATE help_requests SET acknowledged_at = ? WHERE id = ?')
      .run(acknowledgedAt, id);
    return result.changes > 0;
  }

  /** Reads a help request row. */
  #toHelpRequest(row: unknown): HelpRequest {
    const parsed = helpRequestRowSchema.parse(row);
    return {
      id: parsed.id,
      sessionId: parsed.session_id,
      studentId: parsed.student_id,
      labId: parsed.lab_id,
      note: parsed.note,
      createdAt: parsed.created_at,
      acknowledgedAt: parsed.acknowledged_at,
    };
  }

  // -- Events ---------------------------------------------------------------

  /**
   * Appends an event to a session.
   *
   * The (session_id, seq) pair is unique, so recording the same sequence
   * twice is a programming error and throws rather than silently duplicating.
   */
  appendEvent(event: Event): Event {
    const parsed = eventSchema.parse(event);

    this.#db
      .prepare(
        `INSERT INTO events (id, session_id, seq, timestamp, type, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.id,
        parsed.sessionId,
        parsed.seq,
        parsed.timestamp,
        parsed.type,
        JSON.stringify(parsed.payload),
      );

    return parsed;
  }

  /**
   * Appends a batch of events, skipping any whose sequence number was already
   * recorded for this session.
   *
   * This makes the recorder's sync path safe to retry: replaying the same
   * batch after a network failure inserts nothing new. The whole batch runs in
   * a single transaction, so a failure part-way leaves no partial state.
   *
   * @returns The events that were actually inserted, in sequence order.
   */
  appendEventsBatch(sessionId: string, events: readonly Event[]): Event[] {
    const parsed = events.map((event) => eventSchema.parse(event));

    for (const event of parsed) {
      if (event.sessionId !== sessionId) {
        throw new Error(
          `Event "${event.id}" belongs to session "${event.sessionId}", not "${sessionId}".`,
        );
      }
    }

    const insert = this.#db.prepare(
      `INSERT INTO events (id, session_id, seq, timestamp, type, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, seq) DO NOTHING`,
    );

    const inserted: Event[] = [];
    const run = this.#db.transaction(() => {
      for (const event of parsed) {
        const result = insert.run(
          event.id,
          event.sessionId,
          event.seq,
          event.timestamp,
          event.type,
          JSON.stringify(event.payload),
        );
        if (result.changes > 0) inserted.push(event);
      }
    });
    run();

    return inserted;
  }

  /**
   * Appends an annotation.
   *
   * Unlike events, annotations are keyed by id rather than by position, so
   * re-delivering the same annotation is idempotent.
   */
  appendAnnotation(annotation: Annotation): Annotation {
    return this.upsertAnnotation(annotation);
  }

  /**
   * Finds an annotation with the same content.
   *
   * Some annotations are derived rather than delivered — the drift analysis
   * produces one every time it runs, with a fresh id each time. Without this
   * lookup, re-running the analysis would pile up identical annotations. The
   * match is on the session, the event, the kind, the severity and the
   * message, which together identify a finding.
   */
  findAnnotationByContent(annotation: Annotation): Annotation | null {
    const row = this.#db
      .prepare(
        'SELECT * FROM annotations WHERE session_id = ? AND event_seq = ? AND kind = ? AND severity = ? AND message = ? LIMIT 1',
      )
      .get(
        annotation.sessionId,
        annotation.eventSeq,
        annotation.kind,
        annotation.severity,
        annotation.message,
      );
    if (row === undefined) return null;
    return this.#toAnnotation(row);
  }

  /** Loads a single event by id, or `null` when unknown. */
  getEvent(id: string): Event | null {
    const row = this.#db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    if (row === undefined) return null;
    return this.#toEvent(row);
  }

  /** Loads a session's events in sequence order. */
  listEvents(sessionId: string): Event[] {
    const rows = this.#db
      .prepare('SELECT * FROM events WHERE session_id = ? ORDER BY seq ASC')
      .all(sessionId);
    return rows.map((row) => this.#toEvent(row));
  }

  /**
   * Loads a page of a session's events.
   *
   * A long session can hold tens of thousands of events. Reading them all
   * into one response is slow and uses a great deal of memory, so the API
   * offers a windowed read. The `idx_events_session_seq` index makes the
   * range scan cheap.
   *
   * @param limit How many events to return, at most `MAX_EVENT_PAGE_SIZE`.
   * @param afterSeq Return events with a sequence number greater than this.
   */
  listEventsPage(
    sessionId: string,
    limit: number,
    afterSeq = 0,
  ): { events: Event[]; nextAfterSeq: number | null; total: number } {
    const bounded = Math.max(1, Math.min(limit, MAX_EVENT_PAGE_SIZE));

    const rows = this.#db
      .prepare('SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(sessionId, afterSeq, bounded);

    const countRow = this.#db
      .prepare('SELECT COUNT(*) AS count FROM events WHERE session_id = ?')
      .get(sessionId) as { count: number } | undefined;

    const events = rows.map((row) => this.#toEvent(row));
    const last = events.at(-1);

    return {
      events,
      nextAfterSeq: last !== undefined && events.length === bounded ? last.seq : null,
      total: countRow?.count ?? 0,
    };
  }

  /** The next sequence number for a session, starting at 1. */
  nextEventSeq(sessionId: string): number {
    const row = this.#db
      .prepare('SELECT MAX(seq) AS seq FROM events WHERE session_id = ?')
      .get(sessionId) as { seq: number | null } | undefined;
    return (row?.seq ?? 0) + 1;
  }

  /** Removes a session's events. */
  deleteEvents(sessionId: string): number {
    const result = this.#db.prepare('DELETE FROM events WHERE session_id = ?').run(sessionId);
    return result.changes;
  }

  // -- Annotations ----------------------------------------------------------

  /** Inserts an annotation, replacing any existing one with the same id. */
  upsertAnnotation(annotation: Annotation): Annotation {
    const parsed = annotationSchema.parse(annotation);

    this.#db
      .prepare(
        `INSERT INTO annotations (id, session_id, event_seq, kind, severity, message, hint_level)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           session_id = excluded.session_id,
           event_seq = excluded.event_seq,
           kind = excluded.kind,
           severity = excluded.severity,
           message = excluded.message,
           hint_level = excluded.hint_level`,
      )
      .run(
        parsed.id,
        parsed.sessionId,
        parsed.eventSeq,
        parsed.kind,
        parsed.severity,
        parsed.message,
        parsed.hintLevel,
      );

    return parsed;
  }

  /** Loads a single annotation by id, or `null` when unknown. */
  getAnnotation(id: string): Annotation | null {
    const row = this.#db.prepare('SELECT * FROM annotations WHERE id = ?').get(id);
    if (row === undefined) return null;
    return this.#toAnnotation(row);
  }

  /** Loads a session's annotations ordered by the event they refer to. */
  listAnnotations(sessionId: string): Annotation[] {
    const rows = this.#db
      .prepare('SELECT * FROM annotations WHERE session_id = ? ORDER BY event_seq ASC')
      .all(sessionId);
    return rows.map((row) => this.#toAnnotation(row));
  }

  /** Loads the annotations attached to one specific event. */
  listAnnotationsForEvent(sessionId: string, eventSeq: number): Annotation[] {
    const rows = this.#db
      .prepare('SELECT * FROM annotations WHERE session_id = ? AND event_seq = ? ORDER BY id ASC')
      .all(sessionId, eventSeq);
    return rows.map((row) => this.#toAnnotation(row));
  }

  // -- Reports --------------------------------------------------------------

  /** Inserts a report, replacing any existing report for the same session. */
  upsertReport(report: Report): Report {
    const parsed = reportSchema.parse(report);

    this.#db
      .prepare(
        `INSERT INTO reports (
           id, session_id, status, summary, score_json, root_cause,
           suggested_fix_json, completed_steps_json, failed_steps_json, generated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           id = excluded.id,
           status = excluded.status,
           summary = excluded.summary,
           score_json = excluded.score_json,
           root_cause = excluded.root_cause,
           suggested_fix_json = excluded.suggested_fix_json,
           completed_steps_json = excluded.completed_steps_json,
           failed_steps_json = excluded.failed_steps_json,
           generated_at = excluded.generated_at`,
      )
      .run(
        parsed.id,
        parsed.sessionId,
        parsed.status,
        parsed.summary,
        JSON.stringify(parsed.score),
        parsed.rootCause,
        JSON.stringify(parsed.suggestedFix),
        JSON.stringify(parsed.completedSteps),
        JSON.stringify(parsed.failedSteps),
        parsed.generatedAt,
      );

    return parsed;
  }

  /** Loads a session's report, or `null` when none exists yet. */
  getReport(sessionId: string): Report | null {
    const row = this.#db.prepare('SELECT * FROM reports WHERE session_id = ?').get(sessionId);
    if (row === undefined) return null;
    return this.#toReport(row);
  }

  /** Lists all reports, newest first. */
  listReports(): Report[] {
    const rows = this.#db.prepare('SELECT * FROM reports ORDER BY generated_at DESC').all();
    return rows.map((row) => this.#toReport(row));
  }

  // -- Report documents -----------------------------------------------------

  /**
   * Stores a generated report document.
   *
   * The document is written whole, replacing any earlier version. A session
   * has one report at a time; regenerating it overwrites the old one rather
   * than accumulating history, because the report is a view of the session
   * and the session is the source of truth.
   *
   * The PDF is the exception: a report regenerated as Markdown does not
   * carry a PDF, and replacing a rendered one with nothing would mean
   * rendering it again the next time it is asked for. The existing PDF is
   * kept unless a new one is supplied.
   */
  upsertReportDocument(document: ReportDocumentRecord): ReportDocumentRecord {
    const parsed = reportDocumentRecordSchema.parse({
      sessionId: document.sessionId,
      document: document.document,
      markdown: document.markdown,
      pdf: document.pdf ?? null,
      verificationPassed: document.verificationPassed,
      generatedAt: document.generatedAt,
    });

    this.#db
      .prepare(
        `INSERT INTO report_documents
           (session_id, document_json, markdown, pdf, verification_passed, generated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           document_json = excluded.document_json,
           markdown = excluded.markdown,
           pdf = COALESCE(excluded.pdf, report_documents.pdf),
           verification_passed = excluded.verification_passed,
           generated_at = excluded.generated_at`,
      )
      .run(
        parsed.sessionId,
        JSON.stringify(parsed.document),
        parsed.markdown,
        document.pdf ?? null,
        parsed.verificationPassed ? 1 : 0,
        parsed.generatedAt,
      );

    // The stored PDF is the one that was kept — the new one, or the one
    // that was already there when the new report had none.
    const stored = this.getReportDocument(parsed.sessionId);

    return {
      sessionId: parsed.sessionId,
      document: parsed.document,
      markdown: parsed.markdown,
      pdf: stored?.pdf ?? null,
      verificationPassed: parsed.verificationPassed,
      generatedAt: parsed.generatedAt,
    };
  }

  /** Loads a session's report document, or `null` when there is none. */
  getReportDocument(sessionId: string): ReportDocumentRecord | null {
    const row = this.#db
      .prepare('SELECT * FROM report_documents WHERE session_id = ?')
      .get(sessionId);
    if (row === undefined) return null;

    const parsed = reportDocumentRowSchema.parse(row);

    return {
      sessionId: parsed.session_id,
      document: reportDocumentSchema.parse(parseJsonColumn(parsed.document_json)),
      markdown: parsed.markdown,
      pdf: parsed.pdf,
      verificationPassed: parsed.verification_passed === 1,
      generatedAt: parsed.generated_at,
    };
  }

  /** Lists the sessions that have a report document. */
  listReportDocumentSessionIds(): string[] {
    const rows = this.#db
      .prepare('SELECT session_id FROM report_documents ORDER BY generated_at DESC')
      .all();

    return rows.map((row) => {
      const parsed = z.object({ session_id: z.string() }).parse(row);
      return parsed.session_id;
    });
  }

  // -- Lifecycle ------------------------------------------------------------

  /** Closes the underlying database handle. */
  close(): void {
    this.#db.close();
  }

  // -- Row mappers ----------------------------------------------------------

  #toSession(row: unknown): Session {
    const parsed = sessionRowSchema.parse(row);
    return sessionSchema.parse({
      id: parsed.id,
      studentId: parsed.student_id,
      labId: parsed.lab_id,
      startedAt: parsed.started_at,
      endedAt: parsed.ended_at,
      os: parsed.os,
      shell: parsed.shell,
    });
  }

  #toEvent(row: unknown): Event {
    const parsed = eventRowSchema.parse(row);
    return eventSchema.parse({
      id: parsed.id,
      sessionId: parsed.session_id,
      seq: parsed.seq,
      timestamp: parsed.timestamp,
      type: parsed.type,
      payload: parseJsonColumn(parsed.payload_json),
    });
  }

  #toAnnotation(row: unknown): Annotation {
    const parsed = annotationRowSchema.parse(row);
    return annotationSchema.parse({
      id: parsed.id,
      sessionId: parsed.session_id,
      eventSeq: parsed.event_seq,
      kind: parsed.kind,
      severity: parsed.severity,
      message: parsed.message,
      hintLevel: parsed.hint_level,
    });
  }

  #toReport(row: unknown): Report {
    const parsed = reportRowSchema.parse(row);
    return reportSchema.parse({
      id: parsed.id,
      sessionId: parsed.session_id,
      status: parsed.status,
      summary: parsed.summary,
      score: parseJsonColumn(parsed.score_json),
      rootCause: parsed.root_cause,
      suggestedFix: parseJsonColumn(parsed.suggested_fix_json),
      completedSteps: parseJsonColumn(parsed.completed_steps_json),
      failedSteps: parseJsonColumn(parsed.failed_steps_json),
      generatedAt: parsed.generated_at,
    });
  }
}
