import { normalizeCommand, type NormalizedCommand } from './normalize.js';

/**
 * Fuzzy command similarity.
 *
 * After normalisation, two commands may still differ in ways that do not
 * matter: an extra `--rm`, a different subcommand spelling, a value that was
 * rewritten. The scorer answers one question — *how much do these two
 * commands look like they are doing the same thing?* — on a scale from 0 to
 * 1.
 *
 * The score is a weighted blend of three signals:
 *
 *  - **program match**: the same program is most of the battle.
 *  - **token overlap**: how many comparable tokens they share, weighted so
 *    that flags count for more than ordinary words.
 *  - **structural similarity**: how similar the sequences look, which catches
 *    reordering.
 *
 * A weighted token overlap is used rather than plain Jaccard because `docker
 * build` and `docker build` must not score the same as `docker build` and
 * `docker run` — the flags carry the meaning.
 */

/** A score and the signals that produced it. */
export interface Similarity {
  /** The overall score, from 0 to 1. */
  readonly score: number;
  /** Whether the two commands refer to the same program. */
  readonly sameProgram: boolean;
  /** The weighted overlap of comparable tokens, from 0 to 1. */
  readonly tokenOverlap: number;
  /** The structural similarity of the token sequences, from 0 to 1. */
  readonly structural: number;
}

/**
 * The score above which two commands are considered to be the same intent.
 *
 * This is deliberately demanding: a false match tells a student they are on
 * track when they are not.
 */
export const MATCH_THRESHOLD = 0.82;

/** The score below which two commands are considered unrelated. */
export const MISMATCH_THRESHOLD = 0.45;

/**
 * Compares two commands and scores their similarity.
 *
 * @param left The first command.
 * @param right The second command.
 */
export function similarity(left: string, right: string): Similarity {
  const a = normalizeCommand(left);
  const b = normalizeCommand(right);
  return similarityOf(a, b);
}

/**
 * Compares two already-normalised commands.
 */
export function similarityOf(a: NormalizedCommand, b: NormalizedCommand): Similarity {
  const sameProgram = a.program === b.program;

  const overlap = tokenOverlap(a.tokens, b.tokens);
  const structural = sequenceSimilarity(a.tokens, b.tokens);

  let score = sameProgram ? 0.4 + 0.4 * overlap + 0.2 * structural : 0.15 * overlap;

  // Two different programs can still do the same thing. `cat > Dockerfile`
  // and `tee Dockerfile` both write a file; the writer is an implementation
  // detail, not a difference in intent. They must write the *same* file,
  // though — writing the wrong file is exactly the mistake to catch.
  if (!sameProgram && writeTheSameFile(a, b)) {
    // The file identity is the whole intent here, so the score is high on
    // that basis alone. The token overlap only breaks ties between two
    // spellings that write the same file in noticeably different ways.
    score = Math.max(score, 0.86 + 0.1 * overlap);
  }

  return {
    score: clamp01(score),
    sameProgram,
    tokenOverlap: overlap,
    structural,
  };
}

/** Whether the command writes its output to a file. */
function writesAFile(command: NormalizedCommand): boolean {
  const writers = new Set(['cat', 'tee', 'printf', 'echo', 'cp', 'mv', 'sed', 'awk']);
  if (!writers.has(command.program)) return false;

  // The command must name a path — either as an argument or as the target of
  // a redirection.
  return command.tokens.some(
    (token) => token.includes('path:') || token.includes('=<path>') || token.includes('/'),
  );
}

/**
 * Whether two commands write the same file.
 *
 * `cat > Dockerfile` and `tee Dockerfile` write the same file, so they are
 * the same step. `cat > Dockerfile` and `cat > app.conf` do not.
 */
export function writeTheSameFile(a: NormalizedCommand, b: NormalizedCommand): boolean {
  if (!writesAFile(a) || !writesAFile(b)) return false;

  const pathsOf = (command: NormalizedCommand): string[] =>
    command.tokens
      .map((token) => {
        const separator = token.indexOf('=');
        const value = separator === -1 ? token : token.slice(separator + 1);
        return value.startsWith('path:') ? value.slice('path:'.length) : '';
      })
      // `/dev/null` is the bit bucket, not a file the student meant to
      // write. Two commands that both discard their output are not two
      // commands writing the same thing.
      .filter((path) => path !== 'dev/null')
      .filter((path) => path !== '');

  const left = pathsOf(a);
  const right = pathsOf(b);

  if (left.length === 0 || right.length === 0) return false;

  return left.some((path) => right.includes(path));
}

/**
 * Whether the two commands set the same flag to different values.
 *
 * `docker run -p 3000:3000` and `docker run -p 8080:8080` share every
 * token except the port, which makes them look very similar. They are not:
 * the port is the whole point of the command. When the same flag carries
 * different values, the commands are capped well below the match threshold,
 * no matter how many tokens they share.
 */
export function conflictingFlagValues(a: NormalizedCommand, b: NormalizedCommand): boolean {
  const valuesFor = (command: NormalizedCommand): Map<string, string> => {
    const values = new Map<string, string>();
    for (const token of command.tokens) {
      const separator = token.indexOf('=');
      if (separator === -1) continue;
      values.set(token.slice(0, separator), token.slice(separator + 1));
    }
    return values;
  };

  const left = valuesFor(a);
  const right = valuesFor(b);

  // When two commands write the same file, they are already known to agree
  // on the thing that matters. `cat > Dockerfile` redirects into the file
  // while `tee Dockerfile` writes to it directly, so their redirect targets
  // legitimately differ — treating that as a conflict would make two ways
  // of writing one file look like two different commands.
  const sameFile = writeTheSameFile(a, b);

  for (const [flag, value] of left) {
    const other = right.get(flag);
    if (other === undefined) continue;
    if (other === value) continue;

    // A placeholder matches any value — that is what a placeholder means.
    if (isPlaceholder(value) || isPlaceholder(other)) continue;

    // The redirect target of a file-write command is settled by the file
    // itself, which the two commands have already agreed on.
    if (sameFile && flag === '<redirect>') continue;

    return true;
  }

  return false;
}

/**
 * The weighted overlap of two token sequences.
 *
 * Each token contributes its weight to the sum of the tokens it matches. A
 * token matches when it is equal to, or a placeholder-variant of, the other
 * side's token. Flags weigh more than ordinary tokens because they carry
 * more of the command's meaning.
 */
function tokenOverlap(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;

  const rightCounts = new Map<string, number>();
  for (const token of right) {
    rightCounts.set(token, (rightCounts.get(token) ?? 0) + 1);
  }

  let matched = 0;
  let total = 0;

  for (const token of left) {
    const weight = tokenWeight(token);
    total += weight;

    const key = placeholderKey(token);
    const count = rightCounts.get(key);
    if (count !== undefined && count > 0) {
      matched += weight;
      rightCounts.set(key, count - 1);
    }
  }

  // The other side's tokens that were not matched reduce the score, so a
  // much longer command does not match a short one by containing it.
  for (const [token, count] of rightCounts) {
    if (count > 0) total += tokenWeight(token) * count;
  }

  return total === 0 ? 0 : matched / total;
}

/**
 * The weight of a token.
 *
 * Flags and placeholders carry the meaning of a command; plain words do not
 * much. A subcommand — the second word of a two-word program such as
 * `docker build` — is worth a little more than an ordinary word.
 */
function tokenWeight(token: string): number {
  if (isPlaceholder(token)) return 2;
  if (token.startsWith('-')) return 2;
  return 1;
}

/** Whether a token is one of the normalisation placeholders. */
function isPlaceholder(token: string): boolean {
  return token === '<name>' || token === '<path>' || token === '<image>';
}

/**
 * The key a token is matched on.
 *
 * Placeholders all match each other: a `<path>` in one command matches a
 * `<path>` in the other, whatever the original paths were.
 */
function placeholderKey(token: string): string {
  return isPlaceholder(token) ? '<placeholder>' : token;
}

/**
 * The structural similarity of two token sequences.
 *
 * This is the fraction of positions at which the two sequences agree, after
 * the shorter one is aligned to the longer. Reordering a pair of flags lowers
 * it slightly but does not break it.
 */
function sequenceSimilarity(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  if (left.length === right.length) {
    let agreements = 0;
    for (let index = 0; index < left.length; index += 1) {
      if (placeholderKey(left[index] ?? '') === placeholderKey(right[index] ?? '')) agreements += 1;
    }
    return agreements / left.length;
  }

  // Different lengths: compare the shorter against the longer, allowing for
  // the extra tokens to be anywhere.
  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;

  const longerCounts = new Map<string, number>();
  for (const token of longer) {
    longerCounts.set(placeholderKey(token), (longerCounts.get(placeholderKey(token)) ?? 0) + 1);
  }

  let matches = 0;
  for (const token of shorter) {
    const key = placeholderKey(token);
    const count = longerCounts.get(key) ?? 0;
    if (count > 0) {
      matches += 1;
      longerCounts.set(key, count - 1);
    }
  }

  return matches / longer.length;
}

/** Clamps a number into the 0–1 range. */
function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
