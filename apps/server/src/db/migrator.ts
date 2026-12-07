import type Database from 'better-sqlite3';
import { LATEST_SCHEMA_VERSION, migrations } from './migrations.js';

/** Outcome of running the migration runner. */
export interface MigrationResult {
  /** Version the database was at before this run. */
  fromVersion: number;
  /** Version the database is at after this run. */
  toVersion: number;
  /** Versions applied during this run, in order. */
  applied: number[];
}

const VERSION_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

/**
 * Reads the schema version currently recorded in the database.
 * Returns 0 for a database that has never been migrated.
 */
export function getCurrentVersion(db: Database.Database): number {
  db.exec(VERSION_TABLE);
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as
    { version: number | null } | undefined;

  return row?.version ?? 0;
}

/**
 * Applies every migration newer than the database's current version.
 *
 * Each migration runs inside its own transaction, so a failure leaves the
 * database at the last successfully applied version rather than half-migrated.
 */
export function runMigrations(db: Database.Database): MigrationResult {
  const fromVersion = getCurrentVersion(db);
  const applied: number[] = [];

  const pending = migrations
    .filter((migration) => migration.version > fromVersion)
    .sort((left, right) => left.version - right.version);

  for (const migration of pending) {
    const apply = db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
    });
    apply();
    applied.push(migration.version);
  }

  return {
    fromVersion,
    toVersion: getCurrentVersion(db),
    applied,
  };
}

/**
 * Fails when the database was written by a newer build of LabLens.
 *
 * Running old code against a newer schema risks corrupting data, so this is
 * treated as a hard error rather than a warning.
 */
export function assertSchemaVersion(db: Database.Database): void {
  const version = getCurrentVersion(db);
  if (version > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${version} is newer than this build supports (${LATEST_SCHEMA_VERSION}). ` +
        'Upgrade LabLens or point LABLENS_DATABASE_PATH at a different file.',
    );
  }
}
