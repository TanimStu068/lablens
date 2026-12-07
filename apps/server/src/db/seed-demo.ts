import { LabRepository } from '../db/repository.js';
import { loadServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { seedClassroomCohort } from '../db/seed-classroom.js';
import { seedLabs } from '../db/seed.js';
import { eventSchema, sessionSchema, annotationSchema, type Event } from '@lablens/shared';

/**
 * Seeds a realistic demo session.
 *
 * The dashboard needs data that looks like a real lab attempt — including a
 * mistake, a detour, and a failed command — so the replay, the drift view
 * and the report all have something to show.
 */

/** The student the demo session belongs to. */
export const DEMO_STUDENT_ID = 'ada';

/** The demo session's id. */
export const DEMO_SESSION_ID = 'session-demo-nginx-deploy';

/** The demo session's start, in milliseconds since the epoch. */
const START_MS = Date.parse('2024-05-14T09:12:00.000Z');

/** Builds a timestamp offset from the session start. */
function at(offsetMs: number): string {
  return new Date(START_MS + offsetMs).toISOString();
}

/**
 * The demo session's events.
 *
 * The sequence deliberately contains: a correct Dockerfile, a build that
 * fails once and then succeeds, a detour command, a missing `--rm` on a
 * docker run, and an nginx config written to the wrong directory.
 */
const EVENTS: Event[] = [
  eventSchema.parse({
    id: 'demo-evt-1',
    sessionId: DEMO_SESSION_ID,
    seq: 1,
    timestamp: at(0),
    type: 'command',
    payload: {
      kind: 'command',
      command:
        'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-2',
    sessionId: DEMO_SESSION_ID,
    seq: 2,
    timestamp: at(1400),
    type: 'fileChange',
    payload: { kind: 'fileChange', path: 'Dockerfile', change: 'created' },
  }),
  eventSchema.parse({
    id: 'demo-evt-3',
    sessionId: DEMO_SESSION_ID,
    seq: 3,
    timestamp: at(1500),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'printf "node_modules\n.git\n" > .dockerignore',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-4',
    sessionId: DEMO_SESSION_ID,
    seq: 4,
    timestamp: at(3200),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'docker build -t lablens/app:1.0 .',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-5',
    sessionId: DEMO_SESSION_ID,
    seq: 5,
    timestamp: at(9000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stderr',
      text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-6',
    sessionId: DEMO_SESSION_ID,
    seq: 6,
    timestamp: at(9200),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 1, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-7',
    sessionId: DEMO_SESSION_ID,
    seq: 7,
    timestamp: at(40_000),
    type: 'command',
    payload: { kind: 'command', command: 'ls package-lock.json', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-8',
    sessionId: DEMO_SESSION_ID,
    seq: 8,
    timestamp: at(41_000),
    type: 'output',
    payload: { kind: 'output', stream: 'stdout', text: 'package-lock.json' },
  }),
  eventSchema.parse({
    id: 'demo-evt-9',
    sessionId: DEMO_SESSION_ID,
    seq: 9,
    timestamp: at(41_500),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-10',
    sessionId: DEMO_SESSION_ID,
    seq: 10,
    timestamp: at(45_000),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'docker build -t lablens/app:1.0 .',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-11',
    sessionId: DEMO_SESSION_ID,
    seq: 11,
    timestamp: at(72_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: '#5 [builder 5/5] RUN npm ci --omit=dev\n#5 DONE 18.3s\n#6 exporting to image\n#6 DONE 2.1s\nSuccessfully built 9f2c1ab77d1e\nSuccessfully tagged lablens/app:1.0',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-12',
    sessionId: DEMO_SESSION_ID,
    seq: 12,
    timestamp: at(73_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-13',
    sessionId: DEMO_SESSION_ID,
    seq: 13,
    timestamp: at(78_000),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'docker run -d --name lablens-app lablens/app:1.0',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-14',
    sessionId: DEMO_SESSION_ID,
    seq: 14,
    timestamp: at(81_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stderr',
      text: 'docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:3000: listen tcp 0.0.0.0:3000: bind: address already in use.',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-15',
    sessionId: DEMO_SESSION_ID,
    seq: 15,
    timestamp: at(82_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 125, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-16',
    sessionId: DEMO_SESSION_ID,
    seq: 16,
    timestamp: at(95_000),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-17',
    sessionId: DEMO_SESSION_ID,
    seq: 17,
    timestamp: at(98_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: '3f2a91c4be08e0d7a6f5c2b1d9e8a7f6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-18',
    sessionId: DEMO_SESSION_ID,
    seq: 18,
    timestamp: at(99_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-19',
    sessionId: DEMO_SESSION_ID,
    seq: 19,
    timestamp: at(102_000),
    type: 'command',
    payload: { kind: 'command', command: 'docker ps', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-20',
    sessionId: DEMO_SESSION_ID,
    seq: 20,
    timestamp: at(104_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: 'CONTAINER ID   IMAGE               STATUS         PORTS                    NAMES\n3f2a91c4be08   lablens/app:1.0     Up 2 seconds   0.0.0.0:3000->3000/tcp   lablens-app',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-21',
    sessionId: DEMO_SESSION_ID,
    seq: 21,
    timestamp: at(105_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-22',
    sessionId: DEMO_SESSION_ID,
    seq: 22,
    timestamp: at(112_000),
    type: 'command',
    payload: {
      kind: 'command',
      command:
        'cat > nginx.conf <<EOF\nserver {\n    listen 80;\n    server_name _;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        proxy_set_header Host $host;\n    }\n}\nEOF',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-23',
    sessionId: DEMO_SESSION_ID,
    seq: 23,
    timestamp: at(120_000),
    type: 'command',
    payload: { kind: 'command', command: 'nginx -t', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-24',
    sessionId: DEMO_SESSION_ID,
    seq: 24,
    timestamp: at(122_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stderr',
      text: 'nginx: [emerg] open() "/home/ada/lab/nginx.conf" failed (2: No such file or directory)',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-25',
    sessionId: DEMO_SESSION_ID,
    seq: 25,
    timestamp: at(123_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 1, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-26',
    sessionId: DEMO_SESSION_ID,
    seq: 26,
    timestamp: at(150_000),
    type: 'command',
    payload: {
      kind: 'command',
      command: 'sudo cp nginx.conf /etc/nginx/conf.d/app.conf',
      cwd: '/home/ada/lab',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-27',
    sessionId: DEMO_SESSION_ID,
    seq: 27,
    timestamp: at(155_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-28',
    sessionId: DEMO_SESSION_ID,
    seq: 28,
    timestamp: at(160_000),
    type: 'command',
    payload: { kind: 'command', command: 'nginx -t', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-29',
    sessionId: DEMO_SESSION_ID,
    seq: 29,
    timestamp: at(162_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-30',
    sessionId: DEMO_SESSION_ID,
    seq: 30,
    timestamp: at(163_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-31',
    sessionId: DEMO_SESSION_ID,
    seq: 31,
    timestamp: at(170_000),
    type: 'command',
    payload: { kind: 'command', command: 'nginx -s reload', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-32',
    sessionId: DEMO_SESSION_ID,
    seq: 32,
    timestamp: at(173_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-33',
    sessionId: DEMO_SESSION_ID,
    seq: 33,
    timestamp: at(180_000),
    type: 'command',
    payload: { kind: 'command', command: 'curl -I http://localhost/', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-34',
    sessionId: DEMO_SESSION_ID,
    seq: 34,
    timestamp: at(183_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: 'HTTP/1.1 502 Bad Gateway\nServer: nginx/1.24.0\nDate: Tue, 14 May 2024 09:15:03 GMT\nContent-Type: text/html',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-35',
    sessionId: DEMO_SESSION_ID,
    seq: 35,
    timestamp: at(184_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-36',
    sessionId: DEMO_SESSION_ID,
    seq: 36,
    timestamp: at(200_000),
    type: 'command',
    payload: { kind: 'command', command: 'docker restart lablens-app', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-37',
    sessionId: DEMO_SESSION_ID,
    seq: 37,
    timestamp: at(206_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
  eventSchema.parse({
    id: 'demo-evt-38',
    sessionId: DEMO_SESSION_ID,
    seq: 38,
    timestamp: at(215_000),
    type: 'command',
    payload: { kind: 'command', command: 'curl -I http://localhost/', cwd: '/home/ada/lab' },
  }),
  eventSchema.parse({
    id: 'demo-evt-39',
    sessionId: DEMO_SESSION_ID,
    seq: 39,
    timestamp: at(218_000),
    type: 'output',
    payload: {
      kind: 'output',
      stream: 'stdout',
      text: 'HTTP/1.1 200 OK\nServer: nginx/1.24.0\nContent-Type: text/html; charset=utf-8',
    },
  }),
  eventSchema.parse({
    id: 'demo-evt-40',
    sessionId: DEMO_SESSION_ID,
    seq: 40,
    timestamp: at(219_000),
    type: 'exit',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  }),
];

/**
 * Seeds the demo session into the repository.
 *
 * It is idempotent: the events are appended by sequence number, so running
 * it twice leaves the same state.
 */
export function seedDemoSession(repository: LabRepository): string {
  seedLabs(repository, [nginxContainerLab]);

  repository.upsertSession(
    sessionSchema.parse({
      id: DEMO_SESSION_ID,
      studentId: DEMO_STUDENT_ID,
      labId: nginxContainerLab.id,
      startedAt: at(0),
      endedAt: at(219_000),
      os: 'linux',
      shell: 'bash',
    }),
  );

  repository.appendEventsBatch(DEMO_SESSION_ID, EVENTS);

  // The annotations mirror what the mentor would have recorded.
  const annotations = [
    annotationSchema.parse({
      id: 'demo-ann-1',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 5,
      kind: 'mistake',
      severity: 'high',
      message:
        'The image build failed because `npm ci --omit=dev` could not find a lockfile. `npm ci` requires package-lock.json to exist and to be in sync with package.json.',
      hintLevel: 1,
    }),
    annotationSchema.parse({
      id: 'demo-ann-2',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 14,
      kind: 'mistake',
      severity: 'medium',
      message:
        'The container did not publish port 3000 to the host, so nginx had nothing to proxy to. The lab asks for `-p 3000:3000`.',
      hintLevel: 1,
    }),
    annotationSchema.parse({
      id: 'demo-ann-3',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 24,
      kind: 'mistake',
      severity: 'medium',
      message:
        '`nginx -t` only validates the file you point it at. The lab expects the config to live in /etc/nginx/conf.d/app.conf, not in the project directory.',
      hintLevel: 2,
    }),
    annotationSchema.parse({
      id: 'demo-ann-4',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 12,
      kind: 'milestone',
      severity: 'info',
      message: 'The image built successfully and was tagged lablens/app:1.0.',
      hintLevel: 0,
    }),
    annotationSchema.parse({
      id: 'demo-ann-5',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 18,
      kind: 'milestone',
      severity: 'info',
      message: 'The container is running with port 3000 published on the host.',
      hintLevel: 0,
    }),
    annotationSchema.parse({
      id: 'demo-ann-6',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 39,
      kind: 'milestone',
      severity: 'info',
      message:
        'The proxy returned HTTP 200 after the container restart, so the deployment survives a restart.',
      hintLevel: 0,
    }),
    annotationSchema.parse({
      id: 'demo-ann-7',
      sessionId: DEMO_SESSION_ID,
      eventSeq: 34,
      kind: 'hint',
      severity: 'medium',
      message:
        'A 502 means nginx is running but the upstream it proxies to is not answering. Check that the container is still up and that the published port matches the proxy_pass target.',
      hintLevel: 2,
    }),
  ];

  for (const annotation of annotations) {
    repository.appendAnnotation(annotation);
  }

  return DEMO_SESSION_ID;
}

/** Runs the demo seed from the command line. */
function main(): void {
  const config = loadServerConfig();
  const repository = new LabRepository(config.databasePath);
  try {
    const sessionId = seedDemoSession(repository);
    const cohort = seedClassroomCohort(repository);
    process.stdout.write(`seeded demo session "${sessionId}"\n`);
    process.stdout.write(`student id: ${DEMO_STUDENT_ID}\n`);
    process.stdout.write(`seeded ${cohort.length} classroom sessions\n`);
    process.stdout.write(`database: ${config.databasePath}\n`);
  } finally {
    repository.close();
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
) {
  main();
}
