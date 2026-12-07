import type Database from 'better-sqlite3';

/**
 * Versioned SQLite migrations.
 *
 * Each migration has an integer version and is applied exactly once, in
 * ascending order. The applied version is recorded in the `schema_migrations`
 * table, so opening an existing database resumes where it left off and
 * opening a fresh one applies every migration from scratch.
 *
 * Migrations are append-only: never edit a shipped migration, add a new one.
 */

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

/**
 * Migration 1 — the core LabLens tables.
 *
 * Indexes cover the two hot access paths:
 *  - events by (session_id, seq) for ordered replay of a session
 *  - annotations by (session_id, event_seq) for per-event lookup
 */
const migration1: Migration = {
  version: 1,
  name: 'core_tables',
  up: (db) => {
    db.exec(`
      CREATE TABLE labs (
        id                TEXT PRIMARY KEY,
        title             TEXT NOT NULL,
        description       TEXT NOT NULL,
        steps_json        TEXT NOT NULL,
        reference_json    TEXT NOT NULL,
        created_at        TEXT NOT NULL
      );

      CREATE TABLE sessions (
        id          TEXT PRIMARY KEY,
        student_id  TEXT NOT NULL,
        lab_id      TEXT NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
        started_at  TEXT NOT NULL,
        ended_at    TEXT,
        os          TEXT NOT NULL,
        shell       TEXT NOT NULL
      );

      CREATE TABLE events (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq         INTEGER NOT NULL,
        timestamp   TEXT NOT NULL,
        type        TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        -- A session's sequence numbers are unique, so replay order is
        -- unambiguous and a double-recorded event is rejected.
        UNIQUE (session_id, seq)
      );

      CREATE TABLE annotations (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        event_seq   INTEGER NOT NULL,
        kind        TEXT NOT NULL,
        severity    TEXT NOT NULL,
        message     TEXT NOT NULL,
        hint_level  INTEGER NOT NULL
      );

      CREATE TABLE reports (
        id                TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
        status            TEXT NOT NULL,
        summary           TEXT NOT NULL,
        score_json        TEXT NOT NULL,
        root_cause        TEXT,
        suggested_fix_json TEXT NOT NULL,
        completed_steps_json TEXT NOT NULL,
        failed_steps_json    TEXT NOT NULL,
        generated_at      TEXT NOT NULL
      );

      -- Ordered replay of a session's events.
      CREATE INDEX idx_events_session_seq ON events(session_id, seq);
      -- Annotations attached to a specific event within a session.
      CREATE INDEX idx_annotations_session_event_seq ON annotations(session_id, event_seq);
      -- Sessions grouped by lab and by student.
      CREATE INDEX idx_sessions_lab_id ON sessions(lab_id);
      CREATE INDEX idx_sessions_student_id ON sessions(student_id);
    `);
  },
};

/**
 * Migration 2 — AI usage accounting.
 *
 * One row per model call, recording the tokens it consumed, how long it
 * took, and what it cost. The table is append-only: usage is a historical
 * record, and rewriting it would lose the audit trail.
 *
 * `estimated_cost_usd` is nullable because a model may have no published
 * price — an unknown cost is recorded as unknown, never as zero.
 */
const migration2: Migration = {
  version: 2,
  name: 'ai_usage',
  up: (db) => {
    db.exec(`
      CREATE TABLE ai_usage (
        id                TEXT PRIMARY KEY,
        timestamp         TEXT NOT NULL,
        task_type         TEXT NOT NULL,
        model_label       TEXT NOT NULL,
        model_code        TEXT NOT NULL,
        input_tokens      INTEGER NOT NULL,
        output_tokens     INTEGER NOT NULL,
        total_tokens      INTEGER NOT NULL,
        latency_ms        REAL NOT NULL,
        estimated_cost_usd REAL,
        attempts          INTEGER NOT NULL,
        used_fallback     INTEGER NOT NULL,
        had_repair        INTEGER NOT NULL,
        success           INTEGER NOT NULL,
        error_message     TEXT
      );

      -- Usage per task type, for the dashboard's cost breakdown.
      CREATE INDEX idx_ai_usage_task_type ON ai_usage(task_type);
      -- Usage per model, for the dashboard's model breakdown.
      CREATE INDEX idx_ai_usage_model_label ON ai_usage(model_label);
      -- Chronological replay of the usage log.
      CREATE INDEX idx_ai_usage_timestamp ON ai_usage(timestamp);
    `);
  },
};

/**
 * Records whether a session may be sent to an AI provider.
 *
 * The recorder decides this on the machine that holds the consent — either
 * the student consented, or they passed `--no-ai` — and the answer travels
 * with the upload. The server honours it: a session recorded with
 * `--no-ai` is never sent to a model.
 *
 * The column defaults to 1, because a session created before this column
 * existed was uploaded by a recorder that had no such flag, and the
 * conservative reading of that is unclear either way. Sessions that have
 * not been analysed yet are harmless either way.
 */
const migration3: Migration = {
  version: 3,
  name: 'session_ai_allowed',
  up: (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN ai_allowed INTEGER NOT NULL DEFAULT 1;
    `);
  },
};

/**
 * Migration 4 — the rendered report documents.
 *
 * The `reports` table holds the AI's *summary* of a session. This table
 * holds the *report* itself: the structured document, the Markdown, and the
 * PDF. They are different things with different lifetimes — a report is
 * regenerated whenever the session changes, while the summary is written
 * once — so they get their own table rather than fighting over columns.
 *
 * The document and the Markdown are stored as text. The PDF is stored as a
 * blob, because regenerating it means invoking a browser, and a student
 * asking for their report twice should not pay for that twice.
 */
const migration4: Migration = {
  version: 4,
  name: 'report_documents',
  up: (db) => {
    db.exec(`
      CREATE TABLE report_documents (
        session_id     TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        document_json  TEXT NOT NULL,
        markdown       TEXT NOT NULL,
        pdf            BLOB,
        verification_passed INTEGER NOT NULL,
        generated_at   TEXT NOT NULL
      );
    `);
  },
};

/**
 * Migration 5 — help requests.
 *
 * A student can raise their hand from the dashboard: "I am stuck, can
 * somebody look?". The request is a row here, and the instructor's class
 * overview reads it.
 *
 * The note is free text the student typed, so it is stored as written. It
 * is never sent to a model without being redacted first, and it is not part
 * of the session's recorded events — a request for help is not part of the
 * attempt.
 */
const migration5: Migration = {
  version: 5,
  name: 'help_requests',
  up: (db) => {
    db.exec(`
      CREATE TABLE help_requests (
        id               TEXT PRIMARY KEY,
        session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        student_id       TEXT NOT NULL,
        lab_id           TEXT NOT NULL,
        note             TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL,
        acknowledged_at  TEXT
      );

      -- The requests of a session, oldest first.
      CREATE INDEX idx_help_requests_session ON help_requests(session_id, created_at);
      -- The open requests across the class.
      CREATE INDEX idx_help_requests_open ON help_requests(acknowledged_at, created_at);
    `);
  },
};

/**
 * Session ownership.
 *
 * A session belongs to the student identity that recorded it. Before this
 * column existed, a session had no recorded owner, so any authenticated
 * student could read any session's transcript — the role alone was checked.
 *
 * The column is nullable on purpose: sessions created before this migration
 * have no owner, and a session with no owner stays readable until the first
 * student identity claims it.
 */
const migration6: Migration = {
  version: 6,
  name: 'session_ownership',
  up: (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN owner_student_id TEXT;

      -- The owner of a session, for the authorization check.
      CREATE INDEX idx_sessions_owner ON sessions(owner_student_id);
    `);
  },
};

/** All migrations, in ascending version order. */
export const migrations: readonly Migration[] = [
  migration1,
  migration2,
  migration3,
  migration4,
  migration5,
  migration6,
];

/** The schema version this build expects. */
export const LATEST_SCHEMA_VERSION = migrations.reduce(
  (highest, migration) => Math.max(highest, migration.version),
  0,
);
