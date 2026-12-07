import { z } from 'zod';

/**
 * The original hello-world scaffold.
 *
 * It is kept because the package's first test asserts against it, and it
 * documents the shape the package started from. The real functionality now
 * lives in the sibling modules.
 */

/**
 * The three capability tiers LabLens uses with the Puku AI API.
 *
 * The wire identifiers come from configuration (`PUKU_AI_MODEL_*`), so this
 * module only models the role each tier plays, never a hard-coded endpoint or
 * key.
 */
export const modelRoleSchema = z.enum(['classification', 'hints', 'deep-analysis']);
export type ModelRole = z.infer<typeof modelRoleSchema>;

/** A single prompt handed to the AI client. */
export const promptSchema = z.object({
  role: modelRoleSchema,
  system: z.string().min(1),
  user: z.string().min(1),
});
export type Prompt = z.infer<typeof promptSchema>;

/** Hello-world payload proving the AI package is wired up end to end. */
export const helloSchema = z.object({
  package: z.literal('@lablens/ai'),
  message: z.string().min(1),
  version: z.string().min(1),
});
export type Hello = z.infer<typeof helloSchema>;

/** Builds the AI package hello-world payload. */
export function createHello(version: string): Hello {
  return helloSchema.parse({
    package: '@lablens/ai',
    message: 'Hello from @lablens/ai',
    version,
  });
}
