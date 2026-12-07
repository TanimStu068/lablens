#!/usr/bin/env node
/**
 * Single-command development start.
 *
 * Runs the Fastify API server and the Vite dev server side by side, prefixes
 * their output, and shuts both down cleanly on Ctrl+C. Works the same on
 * Windows (PowerShell), macOS and Linux: no shell-specific syntax is used and
 * child processes are spawned through Node's cross-platform API.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const COLORS = {
  reset: '\u001b[0m',
  dim: '\u001b[2m',
  server: '\u001b[36m',
  web: '\u001b[35m',
  manager: '\u001b[33m',
};

const targets = [
  {
    name: 'server',
    color: COLORS.server,
    cwd: path.join(rootDir, 'apps/server'),
    args: ['run', 'dev'],
  },
  { name: 'web', color: COLORS.web, cwd: path.join(rootDir, 'apps/web'), args: ['run', 'dev'] },
];

const children = [];
let shuttingDown = false;

function prefixLines(text, color, name) {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    process.stdout.write(`${color}[${name}]${COLORS.reset} ${line}\n`);
  }
}

function start(target) {
  const child = spawn('pnpm', target.args, {
    cwd: target.cwd,
    env: { ...process.env, FORCE_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });

  child.stdout.on('data', (chunk) => prefixLines(chunk.toString(), target.color, target.name));
  child.stderr.on('data', (chunk) => prefixLines(chunk.toString(), target.color, target.name));

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    process.stdout.write(
      `${COLORS.manager}[dev]${COLORS.reset} ${target.name} exited (code=${code}, signal=${signal ?? 'none'}) — stopping the rest.\n`,
    );
    shutdown(code ?? 1);
  });

  children.push(child);
  return child;
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  // Give children a moment to release their ports, then force-exit.
  setTimeout(() => process.exit(code), 500).unref();
}

process.on('SIGINT', () => {
  process.stdout.write(`\n${COLORS.manager}[dev]${COLORS.reset} shutting down...\n`);
  shutdown(0);
});
process.on('SIGTERM', () => shutdown(0));

process.stdout.write(`${COLORS.manager}[dev]${COLORS.reset} starting LabLens dev servers...\n`);
for (const target of targets) {
  process.stdout.write(`${COLORS.manager}[dev]${COLORS.reset} ${target.name} -> ${target.cwd}\n`);
  start(target);
}
