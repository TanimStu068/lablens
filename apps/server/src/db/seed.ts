import { LabRepository } from '../db/repository.js';
import { loadServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import type { Lab } from '@lablens/shared';

/**
 * Loads the sample labs into the database.
 *
 * Seeding is idempotent: labs are upserted by id, so running the script twice
 * leaves the database in the same state.
 */
export function seedLabs(
  repository: LabRepository,
  labs: readonly Lab[] = [nginxContainerLab],
): Lab[] {
  return labs.map((lab) => repository.upsertLab(lab));
}

/**
 * Runs the seed script from the command line.
 *
 * Usage: `pnpm --filter @lablens/server seed`
 */
function main(): void {
  const config = loadServerConfig();
  const repository = new LabRepository(config.databasePath);

  try {
    const seeded = seedLabs(repository);
    for (const lab of seeded) {
      process.stdout.write(
        `seeded lab "${lab.title}" (${lab.id}) with ${lab.steps.length} steps\n`,
      );
    }
    process.stdout.write(`database: ${config.databasePath}\n`);
  } finally {
    repository.close();
  }
}

// Only run when executed directly, not when imported by tests.
if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
) {
  main();
}
