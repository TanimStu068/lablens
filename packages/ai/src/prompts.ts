import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { taskTypeSchema, type TaskType } from './config.js';

/**
 * The prompt library.
 *
 * Prompts live as versioned files under `prompts/`, named
 * `<task>.<version>.txt` — for example `classify_event.v1.txt`. Keeping them
 * as files rather than string constants means a prompt can be reviewed,
 * diffed, and changed without touching code, and a change to a prompt shows
 * up in version control as a change to a file.
 *
 * Prompts are immutable once released. Editing `v1` changes what `v1` means
 * and breaks reproducibility, so a changed prompt gets a new version and the
 * loader keeps serving the old one.
 */

/** The directory the shipped prompts live in. */
export const PROMPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

/** A prompt file name. */
export const promptFileNameSchema = z
  .string()
  .regex(/^[a-z_]+\.v\d+\.txt$/, 'Prompt files must be named <task>.v<version>.txt');
export type PromptFileName = z.infer<typeof promptFileNameSchema>;

/** A loaded prompt. */
export const promptSchema = z.object({
  /** The task the prompt serves. */
  task: taskTypeSchema,
  /** The version number, e.g. 1 for `v1`. */
  version: z.number().int().positive(),
  /** The system prompt text. */
  system: z.string().min(1),
});
export type Prompt = z.infer<typeof promptSchema>;

/** A prompt reference: a task, optionally pinned to a version. */
export const promptRefSchema = z.object({
  task: taskTypeSchema,
  /** When omitted, the latest version is used. */
  version: z.number().int().positive().optional(),
});
export type PromptRef = z.infer<typeof promptRefSchema>;

/** Parses a prompt file name into its task and version. */
export function parsePromptFileName(fileName: string): { task: TaskType; version: number } {
  promptFileNameSchema.parse(fileName);

  const withoutExtension = fileName.slice(0, -'.txt'.length);
  const separator = withoutExtension.lastIndexOf('.v');
  if (separator === -1) {
    throw new Error(`Prompt file "${fileName}" has no version suffix`);
  }

  const task = withoutExtension.slice(0, separator);
  const version = Number(withoutExtension.slice(separator + 2));

  return { task: taskTypeSchema.parse(task), version };
}

/**
 * A prompt library backed by a directory of versioned files.
 *
 * The directory is read once when the library is constructed, so lookups are
 * in-memory and a missing file fails fast at startup rather than mid-session.
 */
export class PromptLibrary {
  readonly #byTask = new Map<TaskType, Map<number, Prompt>>();
  readonly #directory: string;

  constructor(directory: string = PROMPTS_DIR) {
    this.#directory = directory;
    this.#load();
  }

  /** The directory this library reads from. */
  get directory(): string {
    return this.#directory;
  }

  /**
   * Loads a prompt.
   *
   * @param ref The task, optionally pinned to a version. An unpinned request
   *   resolves to the highest available version.
   * @throws When the task has no prompt, or the pinned version does not exist.
   */
  load(ref: PromptRef): Prompt {
    const versions = this.#byTask.get(ref.task);
    if (versions === undefined || versions.size === 0) {
      throw new Error(`No prompt is registered for task "${ref.task}"`);
    }

    if (ref.version !== undefined) {
      const pinned = versions.get(ref.version);
      if (pinned === undefined) {
        throw new Error(
          `Prompt "${ref.task}" has no version ${ref.version}; available versions: ${this.versions(ref.task).join(', ')}`,
        );
      }
      return pinned;
    }

    const latest = Math.max(...versions.keys());
    const prompt = versions.get(latest);
    if (prompt === undefined) {
      throw new Error(`No prompt is registered for task "${ref.task}"`);
    }
    return prompt;
  }

  /** The system prompt text for a reference. */
  system(ref: PromptRef): string {
    return this.load(ref).system;
  }

  /** The available versions for a task, ascending. */
  versions(task: TaskType): number[] {
    const versions = this.#byTask.get(task);
    return versions === undefined ? [] : [...versions.keys()].sort((left, right) => left - right);
  }

  /** The latest version for a task, or `null` when there is none. */
  latestVersion(task: TaskType): number | null {
    const versions = this.versions(task);
    return versions.length === 0 ? null : (versions[versions.length - 1] ?? null);
  }

  /** Reads and parses every prompt file in the directory. */
  #load(): void {
    let entries: string[];
    try {
      entries = readdirSync(this.#directory);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.endsWith('.txt')) continue;

      const { task, version } = parsePromptFileName(entry);
      const system = readFileSync(path.join(this.#directory, entry), 'utf8').trim();

      const prompt = promptSchema.parse({ task, version, system });

      let versions = this.#byTask.get(task);
      if (versions === undefined) {
        versions = new Map<number, Prompt>();
        this.#byTask.set(task, versions);
      }
      versions.set(version, prompt);
    }
  }
}

/**
 * The shared library instance.
 *
 * Reading the prompt directory on import keeps the cost off the request path.
 */
export const defaultPromptLibrary = new PromptLibrary();
