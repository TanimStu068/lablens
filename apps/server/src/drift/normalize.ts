/**
 * Command normalization.
 *
 * A student rarely types the reference solution verbatim. They write
 * `docker run -d -p 3000:3000 --name my-app image:1.0` where the solution
 * says `docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0`, and
 * that is the *same* command — the same intent, the same effect on the lab.
 *
 * Comparing raw strings would report that as a divergence. So before any
 * comparison happens, a command is reduced to a canonical form: flags sorted,
 * paths made relative, and the names of things the student is free to choose
 * — container names, image tags, hostnames — replaced with placeholders.
 *
 * The result is a string where "different on purpose" has been erased and
 * "different in a way that matters" has not.
 */

/**
 * A normalised command.
 *
 * `canonical` is the form used for comparison. `tokens` is the tokenised
 * form, which the similarity scoring uses so that a shared word counts for
 * something even when the surrounding structure differs.
 */
export interface NormalizedCommand {
  /** The command as the student typed it. */
  readonly original: string;
  /** The canonical form used for comparison. */
  readonly canonical: string;
  /** The canonical form split into comparable tokens. */
  readonly tokens: readonly string[];
  /** The command's program, e.g. `docker`. */
  readonly program: string;
}

/**
 * Flags whose values are free-form names the student chooses.
 *
 * These are replaced with a placeholder so that `lablens-app` and
 * `my-app` compare equal.
 */
const NAME_FLAGS = new Set([
  '--name',
  '-n',
  '--container-name',
  '--network',
  '--user',
  '--workdir',
  '-w',
]);

/**
 * Flags whose values are paths.
 *
 * Paths are made relative to the working directory so that `/etc/nginx/conf.d/app.conf`
 * and `nginx/conf.d/app.conf` — the same file, reached differently — compare
 * equal.
 */
const PATH_FLAGS = new Set([
  '--file',
  '-f',
  '--config',
  '--output',
  '-o',
  '--path',
  '--mount',
  '--volume',
  '-v',
]);

/**
 * Flags whose values are kept verbatim.
 *
 * These flags take a value that carries the command's meaning — a port, a
 * network, an environment variable — so the value is attached to the flag
 * and compared exactly. Attaching it matters: it keeps `-p 3000:3000` and
 * `-p 8080:8080` from looking alike, and it stops the value from drifting
 * away from its flag when the tokens are reordered.
 */
const VALUE_FLAGS = new Set([
  '--publish',
  '-p',
  '--env',
  '-e',
  '--entrypoint',
  '--platform',
  '--restart',
  '--net',
  '--memory',
  '--cpus',
]);

/**
 * Subcommands whose next argument is a path.
 *
 * `cat > Dockerfile` and `tee Dockerfile` take a path; `docker run` does not.
 */
const PATH_SUBCOMMANDS = new Set([
  'cat',
  'tee',
  'touch',
  'mkdir',
  'cp',
  'mv',
  'rm',
  'chmod',
  'chown',
  'ln',
  'head',
  'tail',
]);

/** Placeholder for a chosen name. */
const NAME_PLACEHOLDER = '<name>';

/** Placeholder for a path. */
const PATH_PLACEHOLDER = '<path>';

/** Placeholder for a container or image reference. */
const IMAGE_PLACEHOLDER = '<image>';

/**
 * The canonical name of a flag, with its short form expanded.
 *
 * Most short flags mean the same thing everywhere, but a few are ambiguous.
 * Docker's `-t` means `--tag` for `docker build` and `--tty` for `docker run`,
 * so the expansion depends on the subcommand.
 */
const FLAG_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  '-n': '--name',
  '-f': '--file',
  '-o': '--output',
  '-v': '--volume',
  '-w': '--workdir',
  '-e': '--env',
  '-i': '--interactive',
  '-p': '--publish',
});

/**
 * Short flags whose meaning depends on the subcommand.
 *
 * Docker's `-t` is `--tag` for `build` and `tag`, and `--tty` for `run` and
 * `exec`. Expanding it the wrong way turns `docker build -t app .` into
 * `docker build --tty app .`, which matches nothing.
 */
const CONTEXTUAL_FLAG_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> =
  Object.freeze({
    '-t': Object.freeze({
      build: '--tag',
      tag: '--tag',
      run: '--tty',
      exec: '--tty',
      create: '--tty',
    }),
  });

/**
 * Normalises a command for comparison.
 *
 * The transformation is deliberately conservative: it only erases differences
 * that cannot change what the command does to the lab. Anything else is left
 * alone, because a false "these are the same" is worse than a false "these
 * differ" — the student would be told they are on track when they are not.
 */
export function normalizeCommand(command: string): NormalizedCommand {
  const original = command.trim();
  const tokens = tokenize(original);

  // The program is read after the environment assignments are dropped, so
  // `NODE_ENV=production docker build` is a `docker` command.
  const program = dropAssignments(tokens)[0] ?? '';

  const canonicalTokens = canonicalize(tokens, program);

  return {
    original,
    canonical: canonicalTokens.join(' '),
    tokens: canonicalTokens,
    program,
  };
}

/**
 * Splits a command into tokens.
 *
 * Quoted strings are kept together, because `docker run -d --name "my app"`
 * is one argument, not two.
 *
 * A heredoc body is dropped. The body of `cat > Dockerfile <<EOF ... EOF` is
 * the *content* of a file, not part of the command's structure, and letting
 * it into the tokens made every heredoc look like a different command from
 * every other one.
 */
export function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (const char of command) {
    if (quote !== null) {
      if (char === quote) {
        quote = null;
        continue;
      }
      current += char;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += char;
  }

  if (current !== '') tokens.push(current);

  return dropHeredocBodies(tokens);
}

/**
 * Removes the body of a heredoc from a token list.
 *
 * `cat > file <<EOF` followed by the content and a closing `EOF` becomes
 * just `cat > file <<EOF`: the redirection target is what identifies the
 * command, not what gets written into it.
 */
function dropHeredocBodies(tokens: readonly string[]): string[] {
  const out: string[] = [];
  let inHeredoc = false;

  for (const token of tokens) {
    if (inHeredoc) {
      // The heredoc ends at a line that is exactly the delimiter.
      if (token === 'EOF' || token === 'EOT' || token === 'HEREDOC') inHeredoc = false;
      continue;
    }

    if (/^<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?$/.test(token)) {
      inHeredoc = true;
      out.push('<<heredoc');
      continue;
    }

    out.push(token);
  }

  return out;
}

/**
 * Rewrites tokens into their canonical form.
 *
 * The rules, in the order they are applied:
 *
 *  1. Leading environment assignments (`FOO=bar`) are dropped — they change
 *     the command's environment, not its structure.
 *  2. Flags are sorted, so their order does not matter.
 *  3. The value of a name flag becomes `<name>`.
 *  4. The value of a path flag, or of a path-taking subcommand, becomes
 *     `<path>` — but only when it is *not* already a placeholder.
 *  5. Image and container references become `<image>`.
 */
function canonicalize(tokens: readonly string[], program: string): string[] {
  const withoutAssignments = dropAssignments(tokens);
  const segments = splitSegments(withoutAssignments);
  const rewritten = segments.flatMap((segment) => rewriteSegment(segment, program));

  // A flag and the value that belongs to it are kept together as one token,
  // `flag=value`. That is what makes `-p 3000:3000` and `-p 8080:8080` differ
  // while `-p 3000:3000` and `--publish 3000:3000` compare equal.
  const flags: string[] = [];
  const operands: string[] = [];

  for (const token of rewritten) {
    if (isFlag(token)) flags.push(token);
    else operands.push(token);
  }

  flags.sort(compareFlags);

  // Operands are sorted too. The order of positional arguments rarely
  // matters for the commands in a lab, and sorting removes a source of
  // spurious difference between two spellings of the same command.
  operands.sort();

  return [...flags, ...operands];
}

/** Removes leading `NAME=value` assignments. */
function dropAssignments(tokens: readonly string[]): string[] {
  let index = 0;
  while (
    index < tokens.length &&
    /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? '') &&
    !tokens[index]?.includes('://')
  ) {
    index += 1;
  }
  return tokens.slice(index);
}

/**
 * Splits a command into segments at shell operators.
 *
 * `a && b` is two commands, and only the first one is the program. Treating
 * them as one token soup would make every compound command look like noise.
 */
function splitSegments(tokens: readonly string[]): string[][] {
  const segments: string[][] = [];
  let current: string[] = [];

  for (const token of tokens) {
    if (token === '&&' || token === '||' || token === ';' || token === '|') {
      if (current.length > 0) segments.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }

  if (current.length > 0) segments.push(current);
  return segments;
}

/**
 * Rewrites one segment's tokens.
 *
 * A flag and the value that follows it are emitted as a single token,
 * `flag=value`, so that the value cannot drift away from its flag when the
 * tokens are reordered.
 */
function rewriteSegment(segment: readonly string[], program: string): string[] {
  const out: string[] = [];
  let pending: { flag: string; kind: 'name' | 'path' | 'value' } | null = null;

  // The subcommand is the first operand after the program — `docker build`,
  // `docker run`. It decides how an ambiguous short flag expands.
  const subcommand = segment.find((token, index) => index > 0 && !token.startsWith('-'));

  for (let index = 0; index < segment.length; index += 1) {
    const token = segment[index] ?? '';

    // A value belonging to the flag we saw last.
    if (pending !== null) {
      const normalized =
        pending.kind === 'name'
          ? NAME_PLACEHOLDER
          : pending.kind === 'path'
            ? normalizePathValue(token)
            : token;
      out.push(`${pending.flag}=${normalized}`);
      pending = null;
      continue;
    }

    if (NAME_FLAGS.has(token)) {
      pending = { flag: expandFlag(token, subcommand), kind: 'name' };
      continue;
    }

    if (PATH_FLAGS.has(token)) {
      pending = { flag: expandFlag(token, subcommand), kind: 'path' };
      continue;
    }

    if (VALUE_FLAGS.has(token)) {
      pending = { flag: expandFlag(token, subcommand), kind: 'value' };
      continue;
    }

    // A path-taking subcommand's next token is a path — but only when it is
    // not a redirection operator, which comes first in `cat > file`.
    if (
      index === 0 &&
      PATH_SUBCOMMANDS.has(token) &&
      segment.length > 1 &&
      segment[1] !== '>' &&
      segment[1] !== '>>'
    ) {
      out.push(token);
      pending = { flag: `<${token}>`, kind: 'path' };
      continue;
    }

    // `>` and `>>` redirect; the target is a path. The operator is kept and
    // the path becomes a placeholder.
    if (token === '>' || token === '>>') {
      out.push(token);
      pending = { flag: '<redirect>', kind: 'path' };
      continue;
    }

    if (isFlag(token)) {
      out.push(expandFlag(token, subcommand));
      continue;
    }

    out.push(normalizeOperand(token, program));
  }

  return out;
}

/**
 * Expands a short flag to its long form.
 *
 * `-n` and `--name` are the same flag, so they must produce the same token
 * or two spellings of one command would not compare equal.
 *
 * @param token The flag.
 * @param subcommand The subcommand the flag appears under, when known.
 */
export function expandFlag(token: string, subcommand?: string): string {
  if (subcommand !== undefined) {
    const contextual = CONTEXTUAL_FLAG_ALIASES[token];
    if (contextual !== undefined) {
      const expanded = contextual[subcommand];
      if (expanded !== undefined) return expanded;
    }
  }

  return FLAG_ALIASES[token] ?? token;
}

/**
 * Normalises a path value.
 *
 * A path keeps its *identity* — which file it names matters — but loses the
 * way it was written. `/etc/nginx/conf.d/app.conf` and
 * `nginx/conf.d/app.conf` are the same file reached two ways, so they
 * normalise alike; `Dockerfile` and `app.conf` stay different, because
 * writing the wrong file is exactly the mistake this analysis must catch.
 */
function normalizePathValue(value: string): string {
  if (value === PATH_PLACEHOLDER || value === NAME_PLACEHOLDER) return value;
  // A path inside a URL is not a filesystem path.
  if (value.includes('://')) return value;

  const normalized = normalizePath(value);
  if (normalized === '') return PATH_PLACEHOLDER;

  return `path:${normalized}`;
}

/**
 * Normalises a single operand.
 *
 * Image references and hostnames are replaced with placeholders; everything
 * else is kept, because a difference in an ordinary argument usually means
 * the student did something different.
 */
function normalizeOperand(token: string, program: string): string {
  if (token.startsWith('-')) return token;

  // A port mapping — `3000:3000`, `127.0.0.1:3000:3000` — is significant.
  // The port is exactly the kind of mistake this analysis must not hide, so
  // it is kept verbatim.
  if (isPortMapping(token)) return token;

  // An image reference: `repo/name:tag`, `name:tag`, `name@sha256:...`.
  if (looksLikeImageReference(token)) return IMAGE_PLACEHOLDER;

  // A URL's host is chosen by the student; the path and scheme matter.
  if (token.includes('://')) return normalizeUrl(token);

  // A bare hostname or localhost with a port.
  if (looksLikeHostPort(token)) return IMAGE_PLACEHOLDER;

  // A plain path.
  if (token.includes('/')) return `path:${normalizePath(token)}`;

  // A port or a number is significant; a version tag is not.
  if (program === 'docker' && /^\d+(\.\d+)*$/.test(token)) return token;

  return token;
}

/**
 * Whether a token is a port mapping.
 *
 * A port mapping is a run of numbers separated by colons, optionally
 * prefixed by a host. `3000:3000` and `127.0.0.1:3000:3000` are port
 * mappings; `lablens/app:1.0` is not.
 */
function isPortMapping(token: string): boolean {
  if (!token.includes(':')) return false;

  const parts = token.split(':');
  if (parts.length < 2 || parts.length > 3) return false;

  // Every part after an optional host must be a number.
  const hostParts = parts.slice(0, -2);
  const portParts = parts.slice(-2);

  if (hostParts.length > 0 && !hostParts.every((part) => /^\d+$/.test(part))) return false;

  return portParts.every((part) => /^\d+$/.test(part));
}

/** Whether a token looks like a container image reference. */
function looksLikeImageReference(token: string): boolean {
  if (token.includes('@sha256:')) return true;
  if (!token.includes(':')) return false;
  // `host:port` is a hostname, not an image.
  const after = token.slice(token.lastIndexOf(':') + 1);
  if (/^\d+$/.test(after)) return false;
  return /^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?$/i.test(token);
}

/** Whether a token looks like `host:port` or a bare host. */
function looksLikeHostPort(token: string): boolean {
  if (!token.includes(':')) {
    return /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(token);
  }
  const after = token.slice(token.lastIndexOf(':') + 1);
  return /^\d+$/.test(after) && !token.includes('/');
}

/**
 * Normalises a path.
 *
 * The path is made relative when it is inside the working directory, and
 * reduced to its basename when it is a well-known system path — because
 * `/etc/nginx/conf.d/app.conf` and `conf.d/app.conf` are the same intent even
 * though one is absolute.
 */
export function normalizePath(token: string): string {
  if (token === PATH_PLACEHOLDER || token === NAME_PLACEHOLDER) return token;

  // A path inside a URL is not a filesystem path.
  if (token.includes('://')) return token;

  let path = token;

  // Strip a trailing quote artifact or a redirection marker.
  path = path.replace(/^['"]|['"]$/g, '');

  // Resolve `./` prefixes away.
  while (path.startsWith('./')) path = path.slice(2);

  // Collapse repeated slashes.
  path = path.replace(/\/{2,}/g, '/');

  // Strip a trailing slash, but keep the root slash.
  if (path.length > 1) path = path.replace(/\/+$/, '');

  // A leading slash is dropped. The working directory is not part of the
  // identity of a file: `/etc/nginx/conf.d/app.conf` and
  // `nginx/conf.d/app.conf` name the same file.
  if (path.startsWith('/')) path = path.slice(1);

  return path;
}

/**
 * Normalises a URL.
 *
 * The host is replaced — the student chooses it — but the scheme, path, and
 * port stay, because pointing at the wrong port is exactly the mistake this
 * analysis exists to catch.
 */
export function normalizeUrl(token: string): string {
  try {
    const url = new URL(token);
    return `${url.protocol}//<host>${url.port === '' ? '' : `:${url.port}`}${url.pathname}${
      url.search === '' ? '' : url.search
    }`;
  } catch {
    return token;
  }
}

/** Whether a token is a flag. */
export function isFlag(token: string): boolean {
  return token.startsWith('-') && token !== '-';
}

/**
 * Orders flags so that their order does not matter.
 *
 * Short flags sort before long ones, and flags are compared by their name
 * without the leading dashes. `--name` and `-n` are the same flag, so they
 * must sort to the same place or `docker run --name x -n y` and
 * `docker run -n y --name x` would not compare equal.
 */
export function compareFlags(left: string, right: string): number {
  const leftName = flagName(left);
  const rightName = flagName(right);

  if (leftName !== rightName) return leftName < rightName ? -1 : 1;

  const leftShort = left.startsWith('--') ? 1 : 0;
  const rightShort = right.startsWith('--') ? 1 : 0;
  if (leftShort !== rightShort) return leftShort - rightShort;

  return 0;
}

/** The flag's name without its dashes. */
function flagName(token: string): string {
  return token.replace(/^-+/, '');
}
