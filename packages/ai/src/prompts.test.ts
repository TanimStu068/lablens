import { describe, expect, it } from 'vitest';
import { TASK_TYPES } from './config.js';
import { PromptLibrary, defaultPromptLibrary, parsePromptFileName } from './prompts.js';

describe('parsePromptFileName', () => {
  it('splits a file name into its task and version', () => {
    expect(parsePromptFileName('classify_event.v1.txt')).toEqual({
      task: 'classify_event',
      version: 1,
    });
  });

  it('handles multi-digit versions', () => {
    expect(parsePromptFileName('root_cause.v12.txt')).toEqual({
      task: 'root_cause',
      version: 12,
    });
  });

  it('rejects a file name without a version', () => {
    expect(() => parsePromptFileName('classify_event.txt')).toThrow();
  });

  it('rejects a file name without the .txt extension', () => {
    expect(() => parsePromptFileName('classify_event.v1.md')).toThrow();
  });
});

describe('PromptLibrary', () => {
  it('loads a prompt for every task type', () => {
    for (const task of TASK_TYPES) {
      const prompt = defaultPromptLibrary.load({ task });
      expect(prompt.task).toBe(task);
      expect(prompt.system.length).toBeGreaterThan(0);
    }
  });

  it('resolves an unpinned request to the latest version', () => {
    const prompt = defaultPromptLibrary.load({ task: 'classify_event' });
    expect(prompt.version).toBe(defaultPromptLibrary.latestVersion('classify_event'));
  });

  it('resolves a pinned request to that exact version', () => {
    const prompt = defaultPromptLibrary.load({ task: 'classify_event', version: 1 });
    expect(prompt.version).toBe(1);
  });

  it('throws when a pinned version does not exist', () => {
    expect(() => defaultPromptLibrary.load({ task: 'classify_event', version: 99 })).toThrow();
  });

  it('throws for a task with no prompt', () => {
    expect(() => defaultPromptLibrary.load({ task: 'not_a_task' as never })).toThrow();
  });

  it('lists the available versions for a task', () => {
    expect(defaultPromptLibrary.versions('classify_event')).toContain(1);
  });

  it('reports no versions for an unknown task', () => {
    expect(defaultPromptLibrary.versions('not_a_task' as never)).toEqual([]);
  });

  it('reads prompts from a directory that does not exist without throwing', () => {
    const library = new PromptLibrary('/nonexistent/prompt/directory');
    expect(library.versions('classify_event')).toEqual([]);
  });

  it('asks each prompt for JSON output', () => {
    for (const task of TASK_TYPES) {
      const system = defaultPromptLibrary.system({ task });
      expect(system).toMatch(/JSON/);
    }
  });
});
