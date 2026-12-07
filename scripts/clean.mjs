#!/usr/bin/env node
/**
 * Removes build output from every workspace package.
 * Uses node:fs only — no shell-specific commands, so it behaves the same on
 * Windows, macOS and Linux.
 *
 * The incremental build info files are removed too. `tsc --incremental`
 * records what it has already emitted, so leaving them behind while deleting
 * `dist/` makes the next build believe it is up to date and emit nothing.
 */
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['dist', 'build', 'coverage'];
const workspaceRoots = ['packages', 'apps'];

async function collect() {
  const found = [];
  for (const workspaceRoot of workspaceRoots) {
    const base = path.join(rootDir, workspaceRoot);
    const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      for (const target of targets) {
        found.push(path.join(base, entry.name, target));
      }
    }
  }
  found.push(path.join(rootDir, 'coverage'));
  return found;
}

for (const dir of await collect()) {
  await rm(dir, { recursive: true, force: true });
  process.stdout.write(`removed ${path.relative(rootDir, dir)}\n`);
}

// The incremental build state has to go with the output it describes.
for (const workspaceRoot of workspaceRoots) {
  const base = path.join(rootDir, workspaceRoot);
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const packageDir = path.join(base, entry.name);
    const files = await readdir(packageDir, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (!file.isFile()) continue;
      if (!file.name.endsWith('.tsbuildinfo')) continue;
      await rm(path.join(packageDir, file.name), { force: true });
      process.stdout.write(`removed ${path.relative(rootDir, path.join(packageDir, file.name))}\n`);
    }
  }
}
