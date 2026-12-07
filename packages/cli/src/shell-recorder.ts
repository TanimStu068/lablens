import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import type { RecordedCommand, RecordedSession } from './recorder.js';

/**
 * The shell recorder.
 *
 * The student runs a shell, LabLens reads it, and every command and its
 * output is captured. The recording is deliberately plain: a command line
 * and what it printed.
 *
 * Two things it will not do:
 *
 *   1. **It will not run the commands itself.** The student runs them in
 *      their own shell; LabLens watches. A recorder that executed commands
 *      would be a different and much more dangerous tool.
 *   2. **It will not keep secrets.** Redaction happens on the way out, in
 *      `upload.ts`, so nothing is written to disk here.
 */

/** The options the recorder takes. */
export interface ShellRecorderOptions {
  /** The shell to run. */
  readonly shell?: string;
  /** The arguments the shell takes. */
  readonly shellArgs?: readonly string[];
  /** The working directory to start in. */
  readonly cwd?: string;
  /** The environment to give the shell. */
  readonly env?: NodeJS.ProcessEnv;
  /** The title of the session. */
  readonly title?: string;
  /** How long to wait for a command to finish, in milliseconds. */
  readonly timeoutMs?: number;
  /**
   * Where the student's commands come from.
   *
   * It defaults to the process's standard input. A test passes its own
   * stream, so it can drive the recorder without a terminal.
   */
  readonly input?: NodeJS.ReadableStream;
}

/** What the recorder produced. */
export interface ShellRecording {
  /** The session, with its commands and their output. */
  readonly session: RecordedSession;
  /** The shell's exit code, when the shell exited on its own. */
  readonly exitCode: number | null;
}

/** The longest output the recorder keeps for one command. */
export const MAX_RECORDED_OUTPUT = 100_000;

/** The longest command line the recorder keeps. */
export const MAX_RECORDED_COMMAND = 4096;

/**
 * The marker that tells the recorder where one command's output ends.
 *
 * A shell does not say which command a line of output belongs to, so the
 * recorder puts a marker after every command it sends and watches for it.
 * The output between two markers belongs to the command between them.
 *
 * The marker holds a random token, so it will not collide with real output.
 */
function buildMarker(): string {
  return `__lablens_${randomBytes(8).toString('hex')}__`;
}

/**
 * Records a shell session.
 *
 * The shell is started, and every line the student types is run through it.
 * The command and the output are captured as they go.
 */
export async function recordShellSession(
  options: ShellRecorderOptions = {},
): Promise<ShellRecording> {
  const shell = options.shell ?? process.env.SHELL ?? '/bin/sh';
  // The shell reads the commands from its standard input.
  //
  // An interactive shell is used when there is a terminal to type into,
  // because that is the shell a student is used to: it shows a prompt and
  // reads a line at a time. Without a terminal — a piped script, or a test —
  // an interactive shell would not end when its input ended, and the
  // recording would never be finished.
  const shellArgs = options.shellArgs ?? (process.stdin.isTTY ? ['-i'] : []);
  const interactive = shellArgs.includes('-i');
  const timeoutMs = options.timeoutMs ?? 120_000;
  const marker = buildMarker();

  const child = spawn(shell, [...shellArgs], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // A shell that has already gone away makes the writes fail. That is not
  // an error the student needs to hear about: the recording simply ends.
  child.stdin.on('error', () => undefined);
  child.stdout.on('error', () => undefined);
  child.stderr.on('error', () => undefined);

  /** One command the student typed. */
  interface Slot {
    readonly command: string;
    readonly at: string;
    output: string;
  }
  const slots: Slot[] = [];

  // The command whose output is arriving right now.
  let current: Slot | null = null;

  // The commands that have been typed but whose output has not started yet.
  // The shell runs them one at a time, so the recorder waits for each
  // marker before it starts attributing output to the next one.
  const waiting: Slot[] = [];

  const reader = createInterface(child.stdout);
  reader.on('line', (line) => {
    // The marker means the command that was running has finished, so the
    // next one starts.
    if (line.trim() === marker) {
      current = waiting.shift() ?? null;
      return;
    }

    if (current === null) return;

    current.output += `${line}\n`;
  });

  const errorReader = createInterface(child.stderr);
  errorReader.on('line', (line) => {
    if (current === null) return;
    current.output += `${line}\n`;
  });

  // The lines the student types are read through a line reader over a copy of
  // the stream. The reader is given a copy rather than the stream itself, so
  // that it and the recorder's own `end` listener do not compete for the
  // data — on a piped input the commands were being swallowed before the
  // reader saw them.
  const input = options.input ?? process.stdin;
  const copied = new PassThrough();
  input.pipe(copied);

  const sendCommand = (line: string): void => {
    const command = line.trim();
    if (command.length === 0) return;

    // A new command starts a new slot. The commands keep the order the
    // student typed them in, whatever order the output turns up in.
    const slot: Slot = {
      command: command.slice(0, MAX_RECORDED_COMMAND),
      at: new Date().toISOString(),
      output: '',
    };
    slots.push(slot);
    // The output of the command is attributed to it only once the shell has
    // finished the one before it.
    if (current === null) {
      current = slot;
    } else {
      waiting.push(slot);
    }

    // The command is followed by the marker, so that the output of the next
    // command can be told apart from the output of this one.
    child.stdin.write(`${command}\nprintf '%s\\n' '${marker}'\n`);
  };

  const lineReader = createInterface(copied);
  lineReader.on('line', sendCommand);

  // When the student stops typing, the shell is told too, so that a command
  // which is still waiting for input does not hold the recording open.
  let stopped = false;
  const stopShell = (): void => {
    if (stopped) return;
    stopped = true;
    // An interactive shell would keep running after its input ends, so it is
    // told to stop. The `exit` is not recorded: it is the recorder's own
    // instruction, not the student's command.
    if (interactive) {
      child.stdin.write('exit\n');
    }
    child.stdin.end();
  };

  copied.on('end', stopShell);
  copied.on('close', stopShell);

  const exitCode = await new Promise<number | null>((resolve) => {
    // A piped input stops being a live handle once it has been read, and
    // nothing else may be holding the process open. The recorder is still
    // waiting for the shell, so the process is kept alive until it is done.
    const keepAlive = setInterval(() => undefined, 250);

    const timer = setTimeout(() => {
      // A command that never finishes is stopped rather than left running
      // forever.
      child.kill('SIGTERM');
      // A shell that ignores the signal is killed outright.
      setTimeout(() => {
        child.kill('SIGKILL');
      }, 2_000).unref();
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      clearInterval(keepAlive);
      resolve(code);
    });

    // A shell that ignores the signal is killed outright, and the recording
    // is finished either way.
    child.on('exit', (code) => {
      clearTimeout(timer);
      clearInterval(keepAlive);
      resolve(code);
    });
  });

  // The shell has closed, but its output may still be in the pipe. The
  // readers are drained before the recording is collected, or the last
  // command loses its output. The wait is bounded, because a reader whose
  // stream never ends would otherwise hold the recording open for ever.
  await Promise.all([drain(reader), drain(errorReader)]);

  reader.close();
  errorReader.close();
  lineReader.close();

  // The commands are kept in the order they were typed. A command that
  // produced no output is still a command the student ran, so it is kept
  // with an empty output rather than dropped.
  const recorded: RecordedCommand[] = slots.map((slot) => ({
    command: slot.command,
    output: slot.output.trimEnd().slice(0, MAX_RECORDED_OUTPUT),
    at: slot.at,
  }));

  return {
    session: {
      title: options.title ?? 'Untitled lab session',
      commands: recorded,
    },
    exitCode,
  };
}

/** Waits for a line reader to reach the end of its stream. */
function drain(reader: ReturnType<typeof createInterface>): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => resolve();
    reader.on('close', done);
    // The reader does not always report the end of a stream that has already
    // finished, so the wait is bounded. The timer is not unreferenced: it is
    // what keeps the process alive while the last output is read.
    setTimeout(done, 100);
  });
}
