import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth.js';
import { errorSchema } from '../openapi/schemas.js';
import { seedDemoData } from '../db/seed-demo-cli.js';
import type { LabRepository } from '../db/repository.js';

/**
 * The seed route.
 *
 * A fresh install has an empty dashboard, and an empty dashboard explains
 * nothing. So the server exposes a route that loads the demo classroom — the
 * sample lab, one detailed demo session and a cohort of attempts.
 *
 * The route is instructor-only. Seeding writes to the database, and writing
 * to the database is what an instructor does.
 *
 * The seed is idempotent, so the route is safe to call against a database
 * that already has data: running it twice leaves the same state.
 */

/** The options for {@link registerSeedRoutes}. */
export interface SeedRoutesOptions {
  /** The repository to seed into. */
  readonly repository: LabRepository;
}

/** The schema for the seed response. */
export const seedResponseSchema = {
  type: 'object',
  properties: {
    labIds: { type: 'array', items: { type: 'string' } },
    demoSessionId: { type: 'string' },
    demoStudentId: { type: 'string' },
    classroomSessionIds: { type: 'array', items: { type: 'string' } },
    databasePath: { type: 'string' },
  },
  required: ['labIds', 'demoSessionId', 'demoStudentId', 'classroomSessionIds', 'databasePath'],
} as const;

/** The seed response. */
export type SeedResponse = {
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
};

/** Registers the seed route on an application. */
export function registerSeedRoutes(app: FastifyInstance, options: SeedRoutesOptions): void {
  app.post(
    '/api/seed/demo',
    {
      schema: {
        response: { 200: seedResponseSchema, 403: errorSchema },
        tags: ['seed'],
        summary: 'Load the demo classroom into the database',
      },
      preHandler: requireRole('instructor'),
    },
    () => {
      const summary = seedDemoData(options.repository);
      return {
        labIds: [...summary.labIds],
        demoSessionId: summary.demoSessionId,
        demoStudentId: summary.demoStudentId,
        classroomSessionIds: [...summary.classroomSessionIds],
        databasePath: summary.databasePath,
      } satisfies SeedResponse;
    },
  );
}
