#!/usr/bin/env node
/**
 * Makes a built bin entry executable.
 *
 * `npm` runs the `bin` file through the shell, and the shell needs the
 * executable bit set. A `tsc` build does not set it, and a file that lost it
 * in a git checkout produces the unhelpful "permission denied" at install
 * time rather than at build time.
 *
 * Usage: `node scripts/ensure-bin-executable.mjs dist/bin/lablens.js`
 */

import { chmod, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const target = process.argv[2];

if (target === undefined) {
  process.stderr.write('Usage: node ensure-bin-executable.mjs <file>\n');
  process.exit(1);
}

const path = resolve(target);

try {
  const info = await stat(path);

  if (!info.isFile()) {
    process.stderr.write(`${target} is not a file.\n`);
    process.exit(1);
  }

  // 0o755: readable and executable by everyone, writable by the owner.
  await chmod(path, 0o755);
} catch (error) {
  process.stderr.write(
    `Could not make ${target} executable: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
