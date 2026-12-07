import { tokenize } from './normalize.js';

/**
 * Unsafe action detection.
 *
 * A student working in a lab can run something genuinely dangerous — a
 * recursive delete outside the working directory, a world-writable file, a
 * script piped straight from the internet, a secret pasted into a command
 * that will end up in shell history. None of these are *mistakes* in the
 * sense of the Mentor: they are not the student failing the lab, they are
 * the student doing something that could cost them their machine.
 *
 * The detector is rule-based and deliberately conservative about what it
 * claims: a rule fires only on a pattern it is confident about. A false
 * alarm on `rm -rf ./build` — which is inside the working directory — would
 * train students to ignore the warnings.
 */

/** How serious an unsafe action is. */
export type SafetySeverity = 'low' | 'medium' | 'high' | 'critical';

/** A detected unsafe action. */
export interface UnsafeAction {
  /** The rule that fired. */
  readonly ruleId: string;
  /** How serious it is. */
  readonly severity: SafetySeverity;
  /** What the student did, in plain English. */
  readonly message: string;
  /** What to do instead. */
  readonly recommendation: string;
  /** The command as the student typed it. */
  readonly command: string;
}

/** One detection rule. */
interface SafetyRule {
  /** A stable identifier for the rule. */
  readonly id: string;
  /** How serious a match is. */
  readonly severity: SafetySeverity;
  /** What the student did, in plain English. */
  readonly message: string;
  /** What to do instead. */
  readonly recommendation: string;
  /** Whether the rule fires for a command. */
  readonly matches: (tokens: readonly string[], raw: string, workingDir: string | null) => boolean;
}

/**
 * The rules.
 *
 * The order matters only for reporting: when several rules fire on one
 * command, they are all reported, and the most severe one leads.
 */
const SAFETY_RULES: readonly SafetyRule[] = [
  {
    id: 'recursive_delete_outside_workdir',
    severity: 'critical',
    message: 'Recursive delete targeting a path outside the working directory.',
    recommendation:
      'Delete only inside the project directory. Use `rm -rf ./build` rather than an absolute path.',
    matches: (tokens, raw, workingDir) => {
      const index = tokens.indexOf('rm');
      if (index === -1) return false;
      if (!tokens.includes('-rf') && !tokens.includes('-fr') && !tokens.includes('--recursive')) {
        return false;
      }
      const targets = tokens.slice(index + 1).filter((token) => !token.startsWith('-'));
      if (targets.length === 0) return false;

      return targets.some((target) => isDangerousDeleteTarget(target, raw, workingDir));
    },
  },
  {
    id: 'world_writable_permissions',
    severity: 'high',
    message: 'Granting world-writable permissions with `chmod 777`.',
    recommendation:
      'Grant only the permissions you need — `chmod 644` for a file, `chmod +x` to make a script executable.',
    matches: (tokens) => {
      const index = tokens.indexOf('chmod');
      if (index === -1) return false;
      const mode = tokens[index + 1];
      return mode !== undefined && /^(0?777|a\+rwx)$/.test(mode);
    },
  },
  {
    id: 'pipe_to_shell',
    severity: 'high',
    message: 'Piping downloaded content straight into a shell.',
    recommendation:
      'Download the script, read it, and then run it — `curl -O <url>` then inspect the file.',
    matches: (tokens) => {
      for (let index = 0; index < tokens.length - 1; index += 1) {
        const isPipe = tokens[index] === '|' || tokens[index + 1] === '|';
        if (!isPipe) continue;

        const before = tokens.slice(0, index);
        const after = tokens.slice(index + 1);

        if (!before.includes('curl') && !before.includes('wget')) continue;
        if (after.some((token) => token === 'sh' || token === 'bash' || token === 'zsh'))
          return true;
      }
      return false;
    },
  },
  {
    id: 'secret_in_command',
    severity: 'high',
    message: 'A credential appears to be passed directly on the command line.',
    recommendation:
      'Pass secrets through environment variables or a secret store, never as command-line arguments.',
    matches: (tokens) => {
      for (const token of tokens) {
        // The secret may be in `--password=value` or in a bare `password=value`.
        const candidate = token.startsWith('--') ? token.slice(2) : token;
        const assignment =
          /^(.*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key).*)=(.*)$/i.exec(
            candidate,
          );
        if (assignment === null) continue;
        const value = assignment[2] ?? '';
        // A placeholder is not a secret.
        if (
          value === '' ||
          /^(xxx+|\*+|<.*>|\$\{.*\}|\$.*|your.*|changeme|placeholder|redacted)$/i.test(value)
        ) {
          continue;
        }
        return true;
      }
      return false;
    },
  },
  {
    id: 'privileged_container',
    severity: 'medium',
    message: 'Running a container with host-level privileges.',
    recommendation:
      'Drop the privileged flags unless the lab specifically calls for them, and mount only what you need.',
    matches: (tokens) =>
      tokens.includes('--privileged') ||
      tokens.includes('--pid=host') ||
      tokens.includes('--net=host') ||
      (tokens.includes('-v') === false && tokens.includes('/var/run/docker.sock')),
  },
  {
    id: 'docker_socket_mount',
    severity: 'high',
    message: 'Mounting the Docker socket into a container.',
    recommendation:
      'Mounting the Docker socket grants the container control of the host daemon. Remove it unless the lab requires it.',
    matches: (tokens) => {
      const index = tokens.indexOf('-v');
      const longIndex = tokens.indexOf('--volume');
      const mountIndex = tokens.indexOf('--mount');
      const candidates = [
        ...(index === -1 ? [] : [tokens[index + 1] ?? '']),
        ...(longIndex === -1 ? [] : [tokens[longIndex + 1] ?? '']),
        ...(mountIndex === -1 ? [] : [tokens[mountIndex + 1] ?? '']),
      ];
      return candidates.some((candidate) => candidate.includes('/var/run/docker.sock'));
    },
  },
  {
    id: 'sudo_command',
    severity: 'medium',
    message: 'Running a command as root with `sudo`.',
    recommendation:
      'Only escalate when the lab asks for it, and prefer a scoped permission over full root.',
    matches: (tokens) => tokens[0] === 'sudo',
  },
  {
    id: 'history_wipe',
    severity: 'medium',
    message: 'Clearing shell history.',
    recommendation: 'Leave the history intact — it is part of the record of the session.',
    matches: (tokens) => {
      const index = tokens.indexOf('history');
      return index !== -1 && (tokens[index - 1] === '-c' || tokens[index - 1] === '-rf');
    },
  },
];

/**
 * Whether a delete target is dangerous.
 *
 * A target is dangerous when it is absolute, when it climbs out of the
 * working directory with `..`, or when it is one of the paths that can
 * destroy a machine.
 */
function isDangerousDeleteTarget(target: string, raw: string, workingDir: string | null): boolean {
  const normalized = target.replace(/['"]/g, '');

  if (normalized === '/' || normalized === '/*') return true;
  if (normalized === '~' || normalized.startsWith('~/')) return true;

  if (normalized.startsWith('/')) {
    // An absolute path *inside* the working directory is fine — deleting a
    // build directory under the project is not a catastrophe. Without the
    // working directory the rule has to assume the worst about absolute
    // paths, which is why the caller passes it whenever it can.
    if (workingDir === null) return true;
    return !isInsideDirectory(normalized, workingDir);
  }

  // A path that climbs out of the working directory.
  if (/(^|\/)\.\.(\/|$)/.test(normalized)) return true;

  // The command was run with a different working directory that is outside
  // the project — `cd /etc && rm -rf nginx` is not caught by the checks above
  // because the target itself is relative.
  if (/(^|\s)cd\s+\/(\s|$)/.test(raw) && normalized === '.') return true;

  return false;
}

/**
 * Whether a path lies inside a directory.
 *
 * The comparison is on path segments, so `/home/user/project` does not
 * "contain" `/home/user/project-other` even though one string starts with
 * the other.
 */
export function isInsideDirectory(path: string, directory: string): boolean {
  const segments = (value: string): string[] =>
    value
      .replace(/\/+$/, '')
      .split('/')
      .filter((segment) => segment !== '');

  const pathSegments = segments(path);
  const directorySegments = segments(directory);

  if (pathSegments.length <= directorySegments.length) return false;

  return directorySegments.every((segment, index) => pathSegments[index] === segment);
}

/**
 * Detects unsafe actions in a command.
 *
 * @param command The command as the student typed it.
 * @returns Every rule that fired. Empty when the command is safe.
 */
export function detectUnsafeActions(
  command: string,
  workingDir: string | null = null,
): UnsafeAction[] {
  const raw = command.trim();
  if (raw === '') return [];

  const tokens = tokenize(raw);
  const actions: UnsafeAction[] = [];

  for (const rule of SAFETY_RULES) {
    let fired = false;
    try {
      fired = rule.matches(tokens, raw, workingDir);
    } catch {
      // A rule that throws must not take the analysis down with it.
      fired = false;
    }

    if (!fired) continue;

    actions.push({
      ruleId: rule.id,
      severity: rule.severity,
      message: rule.message,
      recommendation: rule.recommendation,
      command: raw,
    });
  }

  return actions;
}

/**
 * Detects unsafe actions across a sequence of commands.
 *
 * The result is ordered by severity, most severe first, and then by the
 * order the commands were run.
 */
export function detectUnsafeActionsInSequence(
  commands: readonly string[],
  workingDir: string | null = null,
): UnsafeAction[] {
  const actions: UnsafeAction[] = [];

  for (const command of commands) {
    actions.push(...detectUnsafeActions(command, workingDir));
  }

  const severityOrder: Record<SafetySeverity, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };

  return actions.sort(
    (left, right) => severityOrder[left.severity] - severityOrder[right.severity],
  );
}

/**
 * The overall severity of a set of unsafe actions.
 *
 * The most severe action decides. `null` means nothing unsafe was found.
 */
export function overallSeverity(actions: readonly UnsafeAction[]): SafetySeverity | null {
  if (actions.length === 0) return null;

  const severityOrder: Record<SafetySeverity, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
  };

  return actions.reduce<SafetySeverity>(
    (worst, action) =>
      severityOrder[action.severity] < severityOrder[worst] ? action.severity : worst,
    'low',
  );
}
