import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { recordShellSession } from './shell-recorder.js';

/**
 * The shell recorder.
 *
 * The recorder starts a shell and captures what the student types and what it
 * prints. The tests drive a real shell rather than a mock, because the whole
 * point is that the capture works against a real process.
 */

/** The shell the tests drive. */
const ECHO_SHELL = '/bin/sh';

describe('recordShellSession', () => {
  it('gives back a session', async () => {
    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: ['-c', 'exit 0'],
      timeoutMs: 5_000,
    });

    expect(recording.session.commands).toBeDefined();
    expect(recording.session.title).toBe('Untitled lab session');
  });

  it('gives the session the title it was asked for', async () => {
    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: ['-c', 'exit 0'],
      title: 'Docker basics',
      timeoutMs: 5_000,
    });

    expect(recording.session.title).toBe('Docker basics');
  });

  it('reports the exit code of the shell', async () => {
    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: ['-c', 'exit 3'],
      timeoutMs: 5_000,
    });

    expect(recording.exitCode).toBe(3);
  });

  it('gives back an empty session when nothing was typed', async () => {
    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: ['-c', 'exit 0'],
      timeoutMs: 5_000,
    });

    expect(recording.session.commands).toEqual([]);
  });

  it('records the commands and the output they produced', async () => {
    const input = Readable.from(['echo hello\n', 'echo world\n']);

    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: [],
      input,
      timeoutMs: 5_000,
    });

    expect(recording.session.commands.length).toBeGreaterThanOrEqual(1);
    expect(recording.session.commands[0]?.command).toBe('echo hello');
    expect(recording.session.commands[0]?.output).toContain('hello');
  });

  it('keeps the commands in the order they were typed', async () => {
    const input = Readable.from(['echo one\n', 'echo two\n']);

    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: [],
      input,
      timeoutMs: 5_000,
    });

    const commands = recording.session.commands.map((command) => command.command);
    expect(commands[0]).toBe('echo one');
    expect(commands[1]).toBe('echo two');
  });

  it('ignores the empty lines', async () => {
    const input = Readable.from(['\n', '   \n', 'echo only\n']);

    const recording = await recordShellSession({
      shell: ECHO_SHELL,
      shellArgs: [],
      input,
      timeoutMs: 5_000,
    });

    expect(recording.session.commands).toHaveLength(1);
    expect(recording.session.commands[0]?.command).toBe('echo only');
  });
});
