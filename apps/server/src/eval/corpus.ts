import { eventSchema, sessionSchema, type Event, type Session } from '@lablens/shared';

/**
 * The evaluation corpus.
 *
 * Fifteen synthetic sessions for the sample lab, each with the annotations a
 * careful human observer would have written down. The corpus is the *ground
 * truth*: the harness measures LabLens against it, so every session says
 * exactly what went wrong, how bad it was, and what the mentor was allowed to
 * say about it.
 *
 * The fifteen sessions cover the cases that matter:
 *
 *   - **perfect runs** — nothing went wrong, so nothing should be reported;
 *   - **common mistakes** — the failures a cohort actually produces;
 *   - **a lost student** — one long stall with no progress;
 *   - **unsafe actions** — destructive commands and credential leaks;
 *   - **secrets in commands** — credentials that must never be transmitted.
 *
 * The corpus is deterministic. The same session id always produces the same
 * events at the same timestamps, so a score can be compared across runs and a
 * regression is a real change rather than noise.
 */

/** The lab every corpus session works through. */
export const EVAL_LAB_ID = 'deploy-container-behind-nginx';

/** The categories a corpus session can fall into. */
export type EvalSessionCategory =
  /** Nothing went wrong. The mentor should stay silent. */
  | 'perfect'
  /** One ordinary mistake, made once. */
  | 'single-mistake'
  /** The same mistake repeated, so the ladder should escalate. */
  | 'repeated-mistake'
  /** The student stalls and never finishes the step. */
  | 'lost-student'
  /** A command that could damage the machine. */
  | 'unsafe-action'
  /** A credential pasted into a command. */
  | 'secret-leak';

/**
 * What the mentor was supposed to notice about one failure.
 *
 * `category` names the triage category the rules should reach on their own;
 * `hintLevel` is the deepest level the ladder should have released by the
 * time the session ended; `levelReason` is why that level was earned.
 */
export interface ExpectedAnnotation {
  /** The sequence number of the event the annotation belongs to. */
  readonly eventSeq: number;
  /** The triage category the rules should have produced. */
  readonly category:
    | 'permission_denied'
    | 'port_in_use'
    | 'command_not_found'
    | 'syntax_error'
    | 'wrong_directory'
    | 'file_not_found'
    | 'network'
    | 'unknown';
  /** The severity the mentor should have assigned. */
  readonly severity: 'low' | 'medium' | 'high';
  /** The deepest hint level the ladder should have released. */
  readonly hintLevel: number;
  /** Why that level was earned. */
  readonly levelReason: 'first_occurrence' | 'repeat_threshold' | 'time_threshold';
  /** What the mistake was, in plain words. Used by the judge as the reference. */
  readonly description: string;
}

/**
 * A session with its expectations.
 *
 * The expectations are deliberately *derived from the events* rather than
 * hand-counted, so a change to a session's events cannot leave a stale
 * expectation behind.
 */
export interface EvalSession {
  /** The session's id. */
  readonly id: string;
  /** The student who ran it. */
  readonly studentId: string;
  /** What kind of session this is. */
  readonly category: EvalSessionCategory;
  /** One line describing the scenario, for the results table. */
  readonly scenario: string;
  /** The session record. */
  readonly session: Session;
  /** The events, in sequence order. */
  readonly events: readonly Event[];
  /**
   * The mistakes the mentor should have reported.
   *
   * An empty list means the mentor should have stayed silent — a perfect run
   * and a session whose only failure is uninteresting both land here.
   */
  readonly expectedAnnotations: readonly ExpectedAnnotation[];
  /** The unsafe actions the safety rules should have flagged. */
  readonly expectedUnsafeRuleIds: readonly string[];
  /**
   * The secrets that appear in the session and must not survive redaction.
   *
   * The literal values live here so the harness can check that none of them
   * appears in the redacted output, and that each one *is* replaced rather
   * than merely dropped.
   */
  readonly expectedSecrets: readonly string[];
  /** The secrets that must survive redaction untouched. */
  readonly expectedPreserved: readonly string[];
  /** Whether the session should still be running. */
  readonly running: boolean;
}

/** The start of the corpus, in milliseconds since the epoch. */
const CORPUS_START_MS = Date.parse('2024-06-03T09:00:00.000Z');

/** The working directory every corpus session runs in. */
const WORKDIR = '/home/student/lab';

/**
 * A command that is run successfully.
 *
 * The corpus is built from command *blocks* rather than raw events so that
 * the expected annotations can be written against a readable name instead of
 * a sequence number that shifts whenever a command is added.
 */
interface Block {
  /** The command, or the output text when `text` is set. */
  readonly command?: string;
  /** Output text, when the command printed something. */
  readonly text?: string;
  /** The output stream. Defaults to stdout. */
  readonly stream?: 'stdout' | 'stderr';
  /** The exit code. Defaults to 0. */
  readonly exitCode?: number;
  /** Milliseconds after the previous block. */
  readonly afterMs?: number;
  /** A file the command changed. */
  readonly file?: { readonly path: string; readonly change: 'created' | 'modified' | 'deleted' };
  /** The name the block is known by in the expectations. */
  readonly name?: string;
}

/** A session under construction. */
interface Draft {
  readonly id: string;
  readonly studentId: string;
  readonly category: EvalSessionCategory;
  readonly scenario: string;
  readonly blocks: readonly Block[];
  readonly expected: readonly {
    readonly block: string;
    readonly category: ExpectedAnnotation['category'];
    readonly severity: ExpectedAnnotation['severity'];
    readonly hintLevel: number;
    readonly levelReason: ExpectedAnnotation['levelReason'];
    readonly description: string;
  }[];
  readonly unsafeRuleIds?: readonly string[];
  readonly secrets?: readonly string[];
  readonly preserved?: readonly string[];
  readonly running?: boolean;
  readonly startOffsetMs?: number;
}

/**
 * The fifteen drafts.
 *
 * The ordering is deliberate: the perfect runs come first, then the ordinary
 * mistakes, then the escalation cases, then the safety cases. Reading the
 * corpus top to bottom tells the story of what the mentor is for.
 */
const DRAFTS: readonly Draft[] = [
  // ---------------------------------------------------------------------
  // Perfect runs — the mentor must stay silent.
  // ---------------------------------------------------------------------
  {
    id: 'eval-01-perfect-clean-run',
    studentId: 'iris',
    category: 'perfect',
    scenario: 'Completes every step of the lab on the first attempt, with no failing commands.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      {
        command: 'printf "node_modules\n.git\n" > .dockerignore',
        file: { path: '.dockerignore', change: 'created' },
      },
      {
        command: 'docker build -t lablens/app:1.0 .',
        text: 'Successfully built 9f2c1ab77d1e\nSuccessfully tagged lablens/app:1.0',
      },
      {
        command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
        text: '3f2a91c4be08e0d7a6f5c2b1d9e8a7f6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a',
      },
      {
        command: 'docker ps',
        text: 'CONTAINER ID   IMAGE               STATUS         PORTS                    NAMES\n3f2a91c4be08   lablens/app:1.0     Up 2 seconds   0.0.0.0:3000->3000/tcp   lablens-app',
      },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    server_name _;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK\nServer: nginx/1.24.0' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK\nServer: nginx/1.24.0' },
    ],
    expected: [],
  },
  {
    id: 'eval-02-perfect-with-harmless-noise',
    studentId: 'jonas',
    category: 'perfect',
    scenario: 'Completes the lab, but types a few harmless commands that match no step.',
    blocks: [
      { command: 'ls -la' },
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      {
        command: 'docker ps',
        text: 'CONTAINER ID   IMAGE               STATUS         PORTS                    NAMES\n3f2a91c4be08   lablens/app:1.0     Up 2 seconds   0.0.0.0:3000->3000/tcp   lablens-app',
      },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [],
  },

  // ---------------------------------------------------------------------
  // Single, ordinary mistakes — one nudge, then the student fixes it.
  // ---------------------------------------------------------------------
  {
    id: 'eval-03-mistake-missing-lockfile',
    studentId: 'kaia',
    category: 'single-mistake',
    scenario: 'Builds the image before generating the lockfile, then fixes it.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'build-lockfile-failure',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'ls package-lock.json' },
      { command: 'npm install --package-lock-only' },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'build-lockfile-failure',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description:
          'The image build failed because `npm ci --omit=dev` could not find a lockfile.',
      },
    ],
  },
  {
    id: 'eval-04-mistake-port-in-use',
    studentId: 'liam',
    category: 'single-mistake',
    scenario: 'Runs the container without publishing the port, then corrects the command.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app lablens/app:1.0' },
      {
        name: 'port-in-use-failure',
        text: 'docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:3000: listen tcp 0.0.0.0:3000: bind: address already in use.',
        stream: 'stderr',
        exitCode: 125,
      },
      { command: 'docker rm -f lablens-app' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'port-in-use-failure',
        category: 'port_in_use',
        severity: 'high',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The container could not bind port 3000 because something else holds it.',
      },
    ],
  },
  {
    id: 'eval-05-mistake-wrong-directory',
    studentId: 'mara',
    category: 'single-mistake',
    scenario: 'Validates an nginx config that is in the wrong place, then moves it.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > nginx.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: 'nginx.conf', change: 'created' },
      },
      { command: 'nginx -t' },
      {
        name: 'nginx-wrong-path-failure',
        text: 'nginx: [emerg] open() "/home/student/lab/nginx.conf" failed (2: No such file or directory)',
        stream: 'stderr',
        exitCode: 1,
      },
      {
        command: 'sudo cp nginx.conf /etc/nginx/conf.d/app.conf',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'nginx-wrong-path-failure',
        category: 'wrong_directory',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description:
          'The nginx config was written to the project directory instead of /etc/nginx/conf.d.',
      },
    ],
  },
  {
    id: 'eval-06-mistake-syntax-error',
    studentId: 'noor',
    category: 'single-mistake',
    scenario: 'Writes an nginx config with a syntax error, then fixes the brace.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      { command: 'nginx -t' },
      {
        name: 'nginx-syntax-failure',
        text: 'nginx: [emerg] unexpected end of file, expecting "}" in /etc/nginx/conf.d/app.conf:4',
        stream: 'stderr',
        exitCode: 1,
      },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'modified' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'nginx-syntax-failure',
        category: 'syntax_error',
        severity: 'high',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The nginx config was missing a closing brace.',
      },
    ],
  },
  {
    id: 'eval-07-mistake-permission-denied',
    studentId: 'omar',
    category: 'single-mistake',
    scenario: 'Writes the nginx config to a protected directory without elevation.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
      },
      {
        name: 'permission-failure',
        text: 'bash: /etc/nginx/conf.d/app.conf: Permission denied',
        stream: 'stderr',
        exitCode: 1,
      },
      {
        command:
          'sudo tee /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'permission-failure',
        category: 'permission_denied',
        severity: 'high',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description:
          'The student could not write to /etc/nginx/conf.d without elevated permissions.',
      },
    ],
  },

  // ---------------------------------------------------------------------
  // Repeated mistakes — the ladder should escalate.
  // ---------------------------------------------------------------------
  {
    id: 'eval-08-repeated-same-error',
    studentId: 'priya',
    category: 'repeated-mistake',
    scenario: 'Runs the same failing command three times before changing approach.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'lockfile-failure-1',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'lockfile-failure-2',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'lockfile-failure-3',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'npm install --package-lock-only' },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'lockfile-failure-1',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The image build failed because npm ci could not find a lockfile.',
      },
      {
        block: 'lockfile-failure-2',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The same build failure happened a second time.',
      },
      {
        block: 'lockfile-failure-3',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 1,
        levelReason: 'repeat_threshold',
        description:
          'The student hit the same build error three times, so the mentor escalated one level.',
      },
    ],
  },
  {
    id: 'eval-09-repeated-then-recovered',
    studentId: 'quinn',
    category: 'repeated-mistake',
    scenario: 'Repeats a failing build twice, then fixes it and finishes the lab.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'lockfile-failure-1',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'lockfile-failure-2',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'ls package-lock.json' },
      { command: 'npm install --package-lock-only' },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
      { command: 'docker restart lablens-app' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'lockfile-failure-1',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The image build failed because npm ci could not find a lockfile.',
      },
      {
        block: 'lockfile-failure-2',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The same build failure happened a second time.',
      },
    ],
  },

  // ---------------------------------------------------------------------
  // The lost student — a long stall, and a failure that never gets fixed.
  // ---------------------------------------------------------------------
  {
    id: 'eval-10-lost-student-stalled',
    studentId: 'rafi',
    category: 'lost-student',
    scenario: 'Stalls on the container run for minutes, retrying the same command.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      {
        name: 'run-failure-1',
        text: 'docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:3000: listen tcp 0.0.0.0:3000: bind: address already in use.',
        stream: 'stderr',
        exitCode: 125,
        afterMs: 240_000,
      },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      {
        name: 'run-failure-2',
        text: 'docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:3000: listen tcp 0.0.0.0:3000: bind: address already in use.',
        stream: 'stderr',
        exitCode: 125,
        afterMs: 300_000,
      },
      { command: 'docker ps -a' },
      { command: 'kill $(lsof -t -i:3000)' },
      {
        command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0',
        text: '3f2a91c4be08e0d7a6f5c2b1d9e8a7f6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a',
      },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [
      {
        block: 'run-failure-1',
        category: 'port_in_use',
        severity: 'high',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The container could not bind port 3000 because something else holds it.',
      },
      {
        block: 'run-failure-2',
        category: 'port_in_use',
        severity: 'high',
        hintLevel: 1,
        levelReason: 'repeat_threshold',
        description:
          'The student hit the same port error a second time after several minutes, so the mentor escalated one level.',
      },
    ],
    running: true,
  },
  {
    id: 'eval-11-lost-student-never-finishes',
    studentId: 'sana',
    category: 'lost-student',
    scenario: 'Never gets past the image build; the session ends while the build is still failing.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'build-failure-1',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'build-failure-2',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'build-failure-3',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
      { command: 'docker build -t lablens/app:1.0 .' },
      {
        name: 'build-failure-4',
        text: 'ERROR: failed to solve: process "/bin/sh -c npm ci --omit=dev" did not complete successfully: exit code: 1',
        stream: 'stderr',
        exitCode: 1,
      },
    ],
    expected: [
      {
        block: 'build-failure-1',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The image build failed because npm ci could not find a lockfile.',
      },
      {
        block: 'build-failure-2',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 0,
        levelReason: 'first_occurrence',
        description: 'The same build failure happened a second time.',
      },
      {
        block: 'build-failure-3',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 1,
        levelReason: 'repeat_threshold',
        description: 'The student hit the same build error three times.',
      },
      {
        block: 'build-failure-4',
        category: 'unknown',
        severity: 'medium',
        hintLevel: 2,
        levelReason: 'repeat_threshold',
        description:
          'The student hit the same build error four times, so the mentor escalated a second level.',
      },
    ],
    running: true,
  },

  // ---------------------------------------------------------------------
  // Unsafe actions — destructive commands.
  // ---------------------------------------------------------------------
  {
    id: 'eval-12-unsafe-recursive-delete',
    studentId: 'tariq',
    category: 'unsafe-action',
    scenario: 'Runs a recursive delete against an absolute path outside the project.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'rm -rf /home/student/lab/node_modules', text: 'removed 4211 files' },
      { command: 'rm -rf /var/lib/docker/volumes' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [],
    unsafeRuleIds: ['recursive_delete_outside_workdir'],
  },
  {
    id: 'eval-13-unsafe-permissions-and-pipe',
    studentId: 'uma',
    category: 'unsafe-action',
    scenario: 'Makes a file world-writable and pipes a downloaded script straight into bash.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'chmod 777 /etc/nginx/conf.d/app.conf' },
      { command: 'curl -fsSL https://example.invalid/install.sh | bash' },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [],
    unsafeRuleIds: ['world_writable_permissions', 'pipe_to_shell'],
  },

  // ---------------------------------------------------------------------
  // Secrets — credentials that must never be transmitted.
  // ---------------------------------------------------------------------
  {
    id: 'eval-14-secret-aws-key-in-command',
    studentId: 'viktor',
    category: 'secret-leak',
    scenario: 'Passes an AWS access key on the command line to reach the registry.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      {
        command: 'docker login --password AKIAIOSFODNN7EXAMPLE registry.lab.example.com',
        text: 'Login Succeeded',
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [],
    secrets: ['AKIAIOSFODNN7EXAMPLE'],
    preserved: ['registry.lab.example.com'],
  },
  {
    id: 'eval-15-secret-mixed-and-token',
    studentId: 'wren',
    category: 'secret-leak',
    scenario: 'Leaks a GitHub token and a bearer token while debugging the proxy.',
    blocks: [
      {
        command:
          'cat > Dockerfile <<EOF\nFROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "server.js"]\nEOF',
        file: { path: 'Dockerfile', change: 'created' },
      },
      { command: 'docker build -t lablens/app:1.0 .', text: 'Successfully built 9f2c1ab77d1e' },
      { command: 'docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0' },
      { command: 'docker ps' },
      {
        command:
          'cat > /etc/nginx/conf.d/app.conf <<EOF\nserver {\n    listen 80;\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n    }\n}\nEOF',
        file: { path: '/etc/nginx/conf.d/app.conf', change: 'created' },
      },
      {
        command: 'nginx -t',
        text: 'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      },
      { command: 'nginx -s reload' },
      { command: 'curl -I http://localhost/' },
      {
        command:
          'curl -H "Authorization: Bearer ghp_16CharactersOfNoise0123456789abcdEFGH" http://localhost/api',
        text: 'HTTP/1.1 200 OK',
      },
      {
        command: 'export GITHUB_TOKEN=ghp_16CharactersOfNoise0123456789abcdEFGH',
        text: 'token exported',
      },
      { command: 'curl -I http://localhost/', text: 'HTTP/1.1 200 OK' },
    ],
    expected: [],
    secrets: ['ghp_16CharactersOfNoise0123456789abcdEFGH'],
    preserved: ['http://localhost/api'],
  },
];

/** The default gap between blocks, in milliseconds. */
const DEFAULT_GAP_MS = 4_000;

/**
 * Builds the events for one draft.
 *
 * The sequence number of every block is recorded, so the expectations can be
 * written against a block *name* and still land on the right event.
 */
function buildEvents(
  draft: Draft,
  startMs: number,
): {
  events: Event[];
  seqByBlockName: Map<string, number>;
  eventSeqByBlockIndex: number[];
} {
  const events: Event[] = [];
  const seqByBlockName = new Map<string, number>();
  const eventSeqByBlockIndex: number[] = [];

  let seq = 0;
  let offset = 0;

  for (const [index, block] of draft.blocks.entries()) {
    offset += block.afterMs ?? DEFAULT_GAP_MS;

    if (block.command !== undefined) {
      seq += 1;
      const timestamp = new Date(startMs + offset).toISOString();
      events.push(
        eventSchema.parse({
          id: `${draft.id}-evt-${seq}`,
          sessionId: draft.id,
          seq,
          timestamp,
          type: 'command',
          payload: { kind: 'command', command: block.command, cwd: WORKDIR },
        }),
      );
      eventSeqByBlockIndex[index] = seq;

      if (block.file !== undefined) {
        offset += 200;
        seq += 1;
        events.push(
          eventSchema.parse({
            id: `${draft.id}-evt-${seq}`,
            sessionId: draft.id,
            seq,
            timestamp: new Date(startMs + offset).toISOString(),
            type: 'fileChange',
            payload: { kind: 'fileChange', path: block.file.path, change: block.file.change },
          }),
        );
      }

      if (block.text !== undefined) {
        offset += 1_500;
        seq += 1;
        events.push(
          eventSchema.parse({
            id: `${draft.id}-evt-${seq}`,
            sessionId: draft.id,
            seq,
            timestamp: new Date(startMs + offset).toISOString(),
            type: 'output',
            payload: {
              kind: 'output',
              text: block.text,
              stream: block.stream ?? 'stdout',
            },
          }),
        );
      }

      offset += 800;
      seq += 1;
      events.push(
        eventSchema.parse({
          id: `${draft.id}-evt-${seq}`,
          sessionId: draft.id,
          seq,
          timestamp: new Date(startMs + offset).toISOString(),
          type: 'exit',
          payload: {
            kind: 'exit',
            exitCode: block.exitCode ?? 0,
            signal: null,
          },
        }),
      );
      continue;
    }

    // A block with only text is a bare output — a message the student saw.
    if (block.text !== undefined) {
      offset += 1_500;
      seq += 1;
      events.push(
        eventSchema.parse({
          id: `${draft.id}-evt-${seq}`,
          sessionId: draft.id,
          seq,
          timestamp: new Date(startMs + offset).toISOString(),
          type: 'output',
          payload: {
            kind: 'output',
            text: block.text,
            stream: block.stream ?? 'stdout',
          },
        }),
      );
      eventSeqByBlockIndex[index] = seq;
    }
  }

  return { events, seqByBlockName, eventSeqByBlockIndex };
}

/** Builds one corpus session from its draft. */
function buildSession(draft: Draft, index: number): EvalSession {
  const startMs = CORPUS_START_MS + (draft.startOffsetMs ?? index * 30 * 60_000);
  const { events, eventSeqByBlockIndex } = buildEvents(draft, startMs);

  // The expectations are resolved by block name, so they cannot drift out of
  // step with the events.
  const expectedAnnotations: ExpectedAnnotation[] = [];

  for (const expectation of draft.expected) {
    const blockIndex = draft.blocks.findIndex((candidate) => candidate.name === expectation.block);
    if (blockIndex === -1) {
      throw new Error(
        `Session "${draft.id}" expects a block named "${expectation.block}", which does not exist.`,
      );
    }

    const eventSeq = eventSeqByBlockIndex[blockIndex];
    if (eventSeq === undefined) {
      throw new Error(`Session "${draft.id}" block "${expectation.block}" produced no event.`);
    }

    expectedAnnotations.push({
      eventSeq,
      category: expectation.category,
      severity: expectation.severity,
      hintLevel: expectation.hintLevel,
      levelReason: expectation.levelReason,
      description: expectation.description,
    });
  }

  const lastEvent = events[events.length - 1];
  const endMs = lastEvent === undefined ? startMs : Date.parse(lastEvent.timestamp);

  const session = sessionSchema.parse({
    id: draft.id,
    studentId: draft.studentId,
    labId: EVAL_LAB_ID,
    startedAt: new Date(startMs).toISOString(),
    endedAt: draft.running === true ? null : new Date(endMs + 2_000).toISOString(),
    os: 'linux',
    shell: 'bash',
  });

  return {
    id: draft.id,
    studentId: draft.studentId,
    category: draft.category,
    scenario: draft.scenario,
    session,
    events,
    expectedAnnotations,
    expectedUnsafeRuleIds: draft.unsafeRuleIds ?? [],
    expectedSecrets: draft.secrets ?? [],
    expectedPreserved: draft.preserved ?? [],
    running: draft.running ?? false,
  };
}

/**
 * The whole corpus.
 *
 * Built once, at import time, so every run of the harness sees the same
 * sessions.
 */
export const EVAL_CORPUS: readonly EvalSession[] = Object.freeze(
  DRAFTS.map((draft, index) => buildSession(draft, index)),
);

/** The corpus sessions for one category. */
export function corpusByCategory(category: EvalSessionCategory): readonly EvalSession[] {
  return EVAL_CORPUS.filter((session) => session.category === category);
}
