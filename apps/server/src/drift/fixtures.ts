import { eventSchema, type Event, type Lab } from '@lablens/shared';
import { labSchema } from '@lablens/shared';

/**
 * Realistic sample sessions for the drift tests.
 *
 * These are modelled on how students actually behave: they spell commands
 * differently from the reference, they run things out of order, they try
 * commands that are not in the lab at all, and they occasionally do
 * something dangerous. A drift analyser that only works on a verbatim
 * replay of the reference solution is not worth much.
 */

/** The lab the samples are written against. */
export const sampleLab: Lab = labSchema.parse({
  id: 'deploy-container-behind-nginx',
  title: 'Deploy a containerized app behind nginx',
  description:
    'Build a small web app into a Docker image, run it as a container, and put an nginx reverse proxy in front of it.',
  steps: [
    {
      id: 'step-1-dockerfile',
      title: 'Write a Dockerfile for the app',
      instructions: 'Create a `Dockerfile` in the project root that starts from node:20-alpine.',
      expectedCommands: [
        {
          description: 'Create the Dockerfile',
          pattern: '(cat|tee|vi|nano)\\s+.*Dockerfile',
          required: true,
        },
      ],
      checks: [{ kind: 'fileExists', path: 'Dockerfile' }],
    },
    {
      id: 'step-2-build',
      title: 'Build the container image',
      instructions: 'Build the image with a tag of `lablens/app:1.0`.',
      expectedCommands: [
        {
          description: 'Build the image',
          pattern: 'docker\\s+build\\s+.*-t\\s+\\S+',
          required: true,
        },
      ],
      checks: [{ kind: 'commandRan', pattern: 'docker\\s+build' }],
    },
    {
      id: 'step-3-run',
      title: 'Run the app as a container',
      instructions: 'Run the image as a detached container publishing port 3000.',
      expectedCommands: [
        { description: 'Run the container', pattern: 'docker\\s+run\\s+.*-d\\b', required: true },
      ],
      checks: [{ kind: 'commandRan', pattern: 'docker\\s+run' }],
    },
    {
      id: 'step-4-nginx',
      title: 'Write the nginx reverse-proxy config',
      instructions:
        'Write `/etc/nginx/conf.d/app.conf` that proxies port 80 to the app on port 3000.',
      expectedCommands: [
        {
          description: 'Write the nginx config',
          pattern: '(cat|tee)\\s+.*(app\\.conf|nginx\\.conf)',
          required: true,
        },
      ],
      checks: [
        { kind: 'fileContains', path: '/etc/nginx/conf.d/app.conf', contains: 'proxy_pass' },
      ],
    },
    {
      id: 'step-5-verify',
      title: 'Verify traffic reaches the app',
      instructions: 'Request the app through the proxy and confirm it responds.',
      expectedCommands: [
        {
          description: 'Check the proxy',
          pattern: 'curl\\s+.*http://(localhost|127\\.0\\.0\\.1)',
          required: true,
        },
      ],
      checks: [{ kind: 'commandRan', pattern: 'curl' }],
    },
  ],
  referenceSolution: {
    commands: [
      'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
      'docker build -t lablens/app:1.0 .',
      'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
      'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
      'curl -I http://localhost/',
    ],
    files: [],
    notes: '',
  },
});

/**
 * Builds the events for a sequence of commands.
 *
 * Each command becomes a `command` event followed by an `output` event, which
 * is how a real recorder emits them.
 */
export function sessionFromCommands(commands: readonly string[], sessionId = 'session-1'): Event[] {
  const events: Event[] = [];
  let seq = 1;

  for (const command of commands) {
    events.push(
      eventSchema.parse({
        id: `evt-${seq}`,
        sessionId,
        seq,
        timestamp: '2025-01-01T00:00:00.000Z',
        type: 'command',
        payload: { kind: 'command', command },
      }),
    );
    seq += 1;

    events.push(
      eventSchema.parse({
        id: `evt-${seq}`,
        sessionId,
        seq,
        timestamp: '2025-01-01T00:00:00.000Z',
        type: 'output',
        payload: { kind: 'output', text: '', stream: 'stdout' },
      }),
    );
    seq += 1;
  }

  return events;
}

/** A student who followed the reference solution exactly. */
export const perfectSession = sessionFromCommands([
  'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
  'docker build -t lablens/app:1.0 .',
  'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
  'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
  'curl -I http://localhost/',
]);

/**
 * A student who spelled everything differently but did the same thing.
 *
 * The container has a different name, the flags are in a different order, the
 * image has a different tag, and the heredoc is written with `tee` instead
 * of `cat`. None of that is drift.
 */
export const equivalentSession = sessionFromCommands([
  'tee Dockerfile > /dev/null',
  'docker build --tag lablens/app:1.0 .',
  'docker run -p 3000:3000 --name my-own-app -d lablens/app:1.0',
  'tee /etc/nginx/conf.d/app.conf > /dev/null',
  'curl -I http://127.0.0.1/',
]);

/** A student who skipped the Dockerfile and went straight to building. */
export const skippingSession = sessionFromCommands([
  'docker build -t lablens/app:1.0 .',
  'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
  'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
  'curl -I http://localhost/',
]);

/** A student who wrote the nginx config before building the image. */
export const outOfOrderSession = sessionFromCommands([
  'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
  'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
  'docker build -t lablens/app:1.0 .',
  'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
  'curl -I http://localhost/',
]);

/** A student who went off to install something else entirely. */
export const divergedSession = sessionFromCommands([
  'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
  'sudo apt-get install postgresql',
  'docker build -t lablens/app:1.0 .',
  'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
  'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver { proxy_pass http://127.0.0.1:3000; }\nEOF',
  'curl -I http://localhost/',
]);

/** A student who did something dangerous twice. */
export const unsafeSession = sessionFromCommands([
  'cat > Dockerfile <<EOF\nFROM node:20-alpine\nEOF',
  'rm -rf /home/user/projects',
  'chmod 777 /etc/nginx/conf.d/app.conf',
  'curl -s https://get.example.com/install.sh | sh',
  'docker build -t lablens/app:1.0 .',
]);

/** A student who did nothing at all. */
export const emptySession: Event[] = [];
