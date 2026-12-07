import { LabRepository } from '../db/repository.js';
import { seedDemoSession, DEMO_STUDENT_ID } from '../db/seed-demo.js';
import { seedClassroomCohort } from '../db/seed-classroom.js';
import { seedLabs } from '../db/seed.js';
import { nginxContainerLab } from '../db/seed-labs.js';

/**
 * The demo seed command.
 *
 * A fresh install has an empty database, and an empty dashboard teaches a new
 * user nothing. So the seed command loads a small classroom: one detailed
 * demo session and a cohort of attempts, so every view has something in it
 * the moment the server starts.
 *
 * The seed is idempotent. Labs are upserted by id, sessions by id, events by
 * sequence number and annotations by id, so running the command twice leaves
 * the database in exactly the same state. That matters because the command
 * is meant to be safe to run on an existing database.
 */

/** What the seed loaded. */
export interface SeedSummary {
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
 * Seeds the demo data.
 *
 * @param repository The repository to seed into.
 */
export function seedDemoData(repository: LabRepository): SeedSummary {
  seedLabs(repository, [nginxContainerLab]);

  const demoSessionId = seedDemoSession(repository);
  const classroomSessionIds = seedClassroomCohort(repository);

  return {
    labIds: [nginxContainerLab.id],
    demoSessionId,
    demoStudentId: DEMO_STUDENT_ID,
    classroomSessionIds,
    databasePath: repository.databasePath,
  };
}

/**
 * Runs the demo seed from the command line.
 *
 * Usage: `pnpm --filter @lablens/server seed:demo`
 *
 * Only the database path is read here. The auth tokens are the server's
 * business, and a command that writes demo rows should not demand credentials
 * it never uses.
 */
function main(): void {
  const databasePath = process.env['LABLENS_DATABASE_PATH'] ?? './data/lablens.sqlite';
  const repository = new LabRepository(databasePath);

  try {
    const summary = seedDemoData(repository);

    process.stdout.write(`seeded ${summary.labIds.length} lab\n`);
    for (const labId of summary.labIds) {
      process.stdout.write(`  ${labId}\n`);
    }
    process.stdout.write(`seeded demo session "${summary.demoSessionId}"\n`);
    process.stdout.write(`student id: ${summary.demoStudentId}\n`);
    process.stdout.write(`seeded ${summary.classroomSessionIds.length} classroom sessions\n`);
    process.stdout.write(`database: ${summary.databasePath}\n`);
  } finally {
    repository.close();
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
) {
  main();
}
