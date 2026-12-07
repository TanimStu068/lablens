import { describe, expect, it } from 'vitest';
import { normalizeCommand, tokenize } from './normalize.js';

describe('tokenize', () => {
  it('splits a command on whitespace', () => {
    expect(tokenize('docker build -t app .')).toEqual(['docker', 'build', '-t', 'app', '.']);
  });

  it('keeps a quoted argument together', () => {
    expect(tokenize('docker run --name "my app" image')).toEqual([
      'docker',
      'run',
      '--name',
      'my app',
      'image',
    ]);
  });

  it('collapses repeated whitespace', () => {
    expect(tokenize('ls   -la')).toEqual(['ls', '-la']);
  });

  it('returns nothing for an empty command', () => {
    expect(tokenize('   ')).toEqual([]);
  });
});

describe('normalizeCommand', () => {
  it('reads the program as the first token', () => {
    expect(normalizeCommand('docker build -t app .').program).toBe('docker');
  });

  it('ignores a leading environment assignment', () => {
    const normalized = normalizeCommand('NODE_ENV=production docker build -t app .');
    expect(normalized.canonical).not.toContain('NODE_ENV');
    expect(normalized.program).toBe('docker');
  });

  it('sorts flags so their order does not matter', () => {
    const left = normalizeCommand('docker run -d --name app -p 3000:3000 image');
    const right = normalizeCommand('docker run --name app -p 3000:3000 -d image');

    expect(left.canonical).toBe(right.canonical);
  });

  it('treats a short flag and its long form as the same flag', () => {
    const left = normalizeCommand('docker run --name app image');
    const right = normalizeCommand('docker run -n app image');

    expect(left.canonical).toBe(right.canonical);
  });

  it('replaces a container name with a placeholder', () => {
    const normalized = normalizeCommand(
      'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
    );
    expect(normalized.canonical).not.toContain('lablens-app');
    expect(normalized.canonical).toContain('<name>');
  });

  it('replaces an image reference with a placeholder', () => {
    const normalized = normalizeCommand('docker run -d --name app lablens/app:1.0');
    expect(normalized.canonical).not.toContain('lablens/app:1.0');
    expect(normalized.canonical).toContain('<image>');
  });

  it('keeps a host and port, because the port is what matters', () => {
    const normalized = normalizeCommand('curl -I http://127.0.0.1:3000/');
    expect(normalized.canonical).toContain('3000');
  });

  it('replaces a URL host with a placeholder', () => {
    const normalized = normalizeCommand('curl -I http://localhost/');
    expect(normalized.canonical).not.toContain('localhost');
    expect(normalized.canonical).toContain('<host>');
  });

  it('keeps the identity of a path, because the file matters', () => {
    const normalized = normalizeCommand('cat > /etc/nginx/conf.d/app.conf');
    // The path is normalised, not erased: writing the wrong file is exactly
    // the mistake the drift analysis has to catch.
    expect(normalized.canonical).toContain('etc/nginx/conf.d/app.conf');
  });

  it('treats an absolute and a relative spelling of one file alike', () => {
    const absolute = normalizeCommand('cat > /etc/nginx/conf.d/app.conf');
    const relative = normalizeCommand('cat > etc/nginx/conf.d/app.conf');

    expect(relative.canonical).toBe(absolute.canonical);
  });

  it('does not treat two different files alike', () => {
    const first = normalizeCommand('cat > /etc/nginx/conf.d/app.conf');
    const second = normalizeCommand('cat > /etc/nginx/conf.d/other.conf');

    expect(second.canonical).not.toBe(first.canonical);
  });

  it('keeps the shell operator between two commands', () => {
    const normalized = normalizeCommand('ls -la && cd /tmp');
    expect(normalized.canonical).toContain('ls');
    expect(normalized.canonical).toContain('cd');
  });

  it('normalizes two spellings of the same command to the same form', () => {
    const reference = normalizeCommand(
      'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
    );
    const student = normalizeCommand('docker run -p 3000:3000 --name my-app -d lablens/app:1.0');

    expect(student.canonical).toBe(reference.canonical);
  });

  it('does not treat a different port as the same command', () => {
    const reference = normalizeCommand('docker run -d -p 3000:3000 image');
    const student = normalizeCommand('docker run -d -p 8080:8080 image');

    expect(student.canonical).not.toBe(reference.canonical);
  });
});
