import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { getCurrentVersion, runMigrations, assertSchemaVersion } from './migrator.js';
import { LATEST_SCHEMA_VERSION, migrations } from './migrations.js';

describe('migrations', () => {
  it('exposes migrations with unique ascending versions', () => {
    const versions = migrations.map((migration) => migration.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
  });

  it('reports the latest schema version', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(migrations[migrations.length - 1]?.version);
  });
});

describe('runMigrations', () => {
  it('applies every migration to a fresh database', () => {
    const db = new Database(':memory:');
    const result = runMigrations(db);

    expect(result.fromVersion).toBe(0);
    expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(result.applied).toEqual(migrations.map((migration) => migration.version));
    db.close();
  });

  it('is idempotent — a second run applies nothing', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const second = runMigrations(db);
    expect(second.fromVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(second.applied).toEqual([]);
    expect(second.toVersion).toBe(LATEST_SCHEMA_VERSION);
    db.close();
  });

  it('creates the core tables', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((row) => row.name);

    for (const table of [
      'labs',
      'sessions',
      'events',
      'annotations',
      'reports',
      'ai_usage',
      'schema_migrations',
    ]) {
      expect(tables).toContain(table);
    }
    db.close();
  });

  it('creates the ai_usage indexes', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    ).map((row) => row.name);

    expect(indexes).toContain('idx_ai_usage_task_type');
    expect(indexes).toContain('idx_ai_usage_model_label');
    expect(indexes).toContain('idx_ai_usage_timestamp');
    db.close();
  });

  it('creates the session_id + seq indexes', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    ).map((row) => row.name);

    expect(indexes).toContain('idx_events_session_seq');
    expect(indexes).toContain('idx_annotations_session_event_seq');
    db.close();
  });

  it('records each applied migration in schema_migrations', () => {
    const db = new Database(':memory:');
    runMigrations(db);

    const rows = db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC')
      .all() as { version: number; name: string }[];

    expect(rows).toHaveLength(migrations.length);
    expect(rows[0]?.version).toBe(1);
    expect(rows[0]?.name).toBe('core_tables');
    db.close();
  });

  it('reports version 0 for a database that was never migrated', () => {
    const db = new Database(':memory:');
    expect(getCurrentVersion(db)).toBe(0);
    db.close();
  });
});

describe('assertSchemaVersion', () => {
  it('passes for a database at the current version', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(() => assertSchemaVersion(db)).not.toThrow();
    db.close();
  });

  it('throws when the database is newer than this build supports', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
      LATEST_SCHEMA_VERSION + 1,
      'from_the_future',
      new Date().toISOString(),
    );

    expect(() => assertSchemaVersion(db)).toThrow(/newer than this build/);
    db.close();
  });
});
