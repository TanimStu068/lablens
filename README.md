# LabLens

[![CI](https://github.com/TanimStu068/lablens/actions/workflows/ci.yml/badge.svg)](https://github.com/TanimStu068/lablens/actions/workflows/ci.yml)

**Your AI mentor for hands-on labs.** Record what you actually did, get a hint that
helps without giving the answer away, and end up with a verified report of what
happened.

LabLens is a pnpm workspace monorepo in strict TypeScript. It runs identically on
Windows (PowerShell), macOS and Linux.

---

## Quickstart — five minutes

### 1. Get the code and install

```bash
git clone https://github.com/lablens/lablens.git
cd lablens
pnpm install
```

Node.js 20 or newer. Everything else — the database, the AI client, the dashboard —
is handled for you.

### 2. Start the server and the dashboard

```bash
cp .env.example .env
# put your Puku AI key in .env if you have one — it is optional
pnpm dev
```

That gives you:

| What           | Where                      |
| -------------- | -------------------------- |
| The API server | http://127.0.0.1:4317      |
| The dashboard  | http://127.0.0.1:5173      |
| The API docs   | http://127.0.0.1:4317/docs |

### 3. Load the demo classroom

A fresh install has an empty database, and an empty dashboard explains nothing.

```bash
pnpm --filter @lablens/server seed:demo
```

Now the instructor view has a lab, a demo session, and six students' attempts.

### 4. Install the recorder

```bash
npm install -g @lablens/cli
```

Or run it straight from the checkout:

```bash
pnpm --filter @lablens/cli build
node packages/cli/dist/bin/lablens.js --help
```

### 5. Point the recorder at your server

```bash
lablens init
```

It asks three questions — which server, which token, and whether sessions may be
sent to an AI provider — and saves the answers. You only do this once.

```bash
lablens doctor
```

```
✓ Node.js version: v20.19.4
✓ Configuration: http://127.0.0.1:4317 (saved 2026-12-07T08:57:35.803Z)
✓ Authentication token: ************-123 from saved config (…-123 (4035b3cc))
! AI consent: not given yet
    → The first `lablens record` will ask. Until then nothing is sent to an AI provider.
✓ Configuration directory: /home/you/.config/lablens
✓ Server: http://127.0.0.1:4317 is healthy and the token works
```

If anything is wrong, `doctor` says which part and what to do about it.

### 6. Record a session

```bash
lablens record --title "My nginx lab"
```

That is the whole setup. The [three-minute demo](#a-three-minute-demo) below walks
through what happens next.

---

## Screenshots

Every capture below is the real application, running against the seeded demo
classroom. Reproduce them with `pnpm dev` and
`pnpm --filter @lablens/server seed:demo`.

For a written walk-through of the same material — the problem, the features,
the hint ladder, privacy, the evaluation numbers and the limitations — see
the [project overview PDF](docs/LabLens_Project_Overview.pdf).

| View                      | What it shows                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Student dashboard**     | The student's lab attempts, newest first, filtered by student id. <br>![Student dashboard](docs/screenshots/student-dashboard.png)                  |
| **Live coaching**         | The session timeline, the current step, and the coaching panel with the latest annotation. <br>![Live coaching](docs/screenshots/live-coaching.png) |
| **Drift view**            | Where the session diverged from the reference solution, step by step. <br>![Drift view](docs/screenshots/drift-view.png)                            |
| **End-of-session report** | The verified report, with every claim traced back to the log. <br>![Report](docs/screenshots/report.png)                                            |
| **Instructor overview**   | The whole class, who is stuck, and on what. <br>![Instructor overview](docs/screenshots/instructor-overview.png)                                    |
| **Common mistakes**       | Which mistakes the class keeps making, clustered. <br>![Common mistakes](docs/screenshots/common-mistakes.png)                                      |

---

## Architecture

```mermaid
flowchart TD
  Student["Student's terminal"] --> CLI["lablens CLI<br/>record · report · doctor"]

  CLI -->|"redacted events"| Server["LabLens server<br/>Fastify"]

  Server --> DB[("SQLite<br/>sessions · events · annotations")]
  Server --> Mentor["Mentor<br/>triage · hint ladder"]
  Server --> Drift["Drift analyser<br/>normalise · align · safety"]
  Server --> Report["Report builder<br/>+ verifier"]

  Mentor --> AI["Puku AI API"]
  Drift --> AI
  Report --> AI

  AI -. "only with consent,<br/>after redaction" .-> Mentor

  Server -->|"WebSocket"| Web["Dashboard<br/>student + instructor views"]
  DB --> Web
```

Four packages, one direction of dependency:

| Package           | What it owns                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | The domain model, the schemas, the redactor, the consent record. Everything depends on it; it depends on nothing. |
| `packages/ai`     | The Puku AI client: streaming, retries, timeouts, task routing, usage and cost.                                   |
| `packages/cli`    | The recorder. Redaction, consent, and the upload. It knows about the server; it does not know about the AI.       |
| `apps/server`     | The API, the database, the mentor, the drift analyser and the reports.                                            |
| `apps/web`        | The dashboard. React, TanStack Router and Query, Recharts.                                                        |

**The dependency direction is the design.** `shared` sits at the bottom, the CLI and
the web app sit at the top, and nothing in the middle knows about the edges.

---

## How the hint ladder works

This is the part of LabLens that matters most, so it is worth being precise about.

A student who is stuck should get _help_, not the answer. The ladder is how that is
enforced rather than merely intended.

### The four levels

| Level           | Number | What it may contain                           | What it must not contain                                         |
| --------------- | ------ | --------------------------------------------- | ---------------------------------------------------------------- |
| **Nudge**       | 0      | A question that makes the student think.      | What to do, where to look, or why it fails.                      |
| **Pointer**     | 1      | The file, flag or command to examine.         | Why it fails, and the fix.                                       |
| **Explanation** | 2      | Why the failure happens — the cause, stated.  | The exact fix. The student still has to work out the correction. |
| **Solution**    | 3      | The exact fix, including the precise command. | —                                                                |

Each level's prompt states its own boundary explicitly, because a model asked for
"a nudge" will happily include the fix unless it is told not to:

> **Nudge:** Ask a question that makes the student think. Do NOT reveal what to do,
> where to look, or why it fails.

> **Pointer:** Point to where the student should look. Name the file, flag, or command
> to examine. Do NOT explain why it fails and do NOT give the fix.

> **Explanation:** Explain why the failure happens. State the cause. Do NOT give the
> exact fix — the student should still have to work out the correction.

> **Solution:** Give the exact fix, including the precise command or change to make.

### How the level is chosen

The student starts at **Nudge** and earns their way up. Three things move them up:

| Trigger              | What it means                                             |
| -------------------- | --------------------------------------------------------- |
| **Explicit request** | The student asked for help.                               |
| **Repeat threshold** | The same error has appeared **3** times.                  |
| **Time threshold**   | The student has been on the same error for **5 minutes**. |

The level never goes _down_ within a session, and it never runs ahead of what the
student has earned. A student who asks for help gets a pointer; a student who has
failed the same command three times gets an explanation; one who has been stuck for
five minutes gets more.

### How it is enforced

The ladder is not a suggestion to the model, it is checked afterwards. Every hint
passes through mechanical rules before it is stored, and a hint that gives away more
than its level allows is rejected:

- A nudge that reveals the command, names the file, or explains the cause fails.
- A pointer that gives the fix fails.
- An empty hint, a refusal, or a shaming tone fails.

Those rules are the same ones the evaluation harness scores against, and they run
against a fixed set of **12 fixtures** — half of them deliberately broken — on every
evaluation run. The current run passes **12 of 12**.

See [`docs/eval-results.md`](docs/eval-results.md) for the measured numbers.

---

## Privacy

LabLens records what you type in a lab. That is a lot of potentially sensitive
material, so the rules are explicit rather than implied.

### What leaves your machine, and what does not

Credentials are replaced **before anything is transmitted**, on the machine that
holds them:

```
$ export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY
$ lablens record

→ the command is sent as
  export AWS_SECRET_ACCESS_KEY=[REDACTED:aws-secret-1]
```

The same credential gets the same placeholder everywhere it appears, so a reader can
follow one key through the transcript without ever seeing it.

### The AI gate

Nothing goes to an AI provider unless you said yes, and there are three separate
ways to be sure of that:

1. **Consent is asked once, explicitly.** The first `lablens record` shows you what
   would be sent, where it would go, and how to stop. Your answer is remembered.
2. **`--no-ai` overrides everything.** Even with consent granted, this flag keeps
   the session local. The session is still uploaded, so the dashboard can show it —
   but nothing from it reaches a model.
3. **Declining is not a soft no.** A stored decline is never re-prompted, because a
   prompt that can turn a "no" into a "yes" is not consent.

The `aiAllowed` flag travels with the upload, so the server never has to guess and
never re-asks.

### The consent record

```
~/.config/lablens/consent.json
```

```json
{
  "kind": "ai-upload",
  "decision": "granted",
  "version": "1",
  "decidedAt": "2026-12-07T08:57:35.803Z"
}
```

It is deliberately boring: what you agreed to, and when. The `version` field is what
makes a change to the terms meaningful — if the terms change, an old record no longer
satisfies them and you are asked again rather than being held to a promise you did
not make.

**To change your mind, delete the file.** That is the whole mechanism.

### Where things live

| What                          | Where                                                                 |
| ----------------------------- | --------------------------------------------------------------------- |
| Saved server and token        | `~/.config/lablens/config.json` (mode `0600`)                         |
| Consent record                | `~/.config/lablens/consent.json`                                      |
| Sessions, events, annotations | The server's SQLite file                                              |
| API keys                      | Your environment or `.env` — never in the database, never in a report |

### What the server does with it

Redaction is applied **server-side** too, inside `AiService.run` and
`AiService.runText`, so every AI call in the server inherits the protection without
each call site having to remember it. Reports are built from redacted events and
then **verified** against the session log — a claim that cannot be traced to the log
is dropped rather than published.

---

## A three-minute demo

This is the script to follow when showing LabLens to someone. It assumes the server
is running (`pnpm dev`), the demo classroom is loaded
(`pnpm --filter @lablens/server seed:demo`), and `lablens init` has been run.

### 0:00 — Record a lab session

Open a terminal in the lab directory and start recording.

```bash
lablens record --title "Deploy behind nginx"
```

You are asked once whether the session may be sent to an AI provider. Answer `y` to
let the mentor analyse it, `n` to keep everything local.

### 0:30 — Make a mistake

Follow the lab, and make the classic mistake: run the container without publishing
the port.

```bash
docker build -t lablens/app:1.0 .
docker run lablens/app:1.0
# → Error response from daemon: ... the container is not publishing port 80
```

### 1:00 — Get a hint

The mentor picks it up. Open the dashboard at http://127.0.0.1:5173 and watch the
coaching panel.

The first hint is a **nudge** — a question, not an answer:

> Which port did you expose?

Try again. The mentor watches the session live, and when the same error appears a
third time, the ladder escalates to an **explanation**:

> The container is not publishing a port to the host, so nothing can reach it. The
> `-p` flag maps a host port to a container port.

Only after that does a **solution** appear, and only if the student asks for it.

### 1:30 — See the drift

Switch to the **Drift** view in the dashboard.

It shows where your session diverged from the reference solution: the step you
completed, the step you are stuck on, and the first command that took you off the
path. For the example above:

| Step                    | Status      |
| ----------------------- | ----------- |
| 1. Write the Dockerfile | done        |
| 2. Build the image      | done        |
| 3. Run the container    | **stuck**   |
| 4. Put nginx in front   | not started |

### 2:00 — Generate the report

Stop the recording. The report is generated from what actually happened:

```bash
lablens report --session <session-id>
```

Or open it in the dashboard. The report walks through what you did, what went wrong,
and why — and every claim in it is **verified against the session log**. A number
that cannot be traced to the log is dropped, not published.

You get a Markdown file and a PDF.

### 2:30 — The instructor view

Switch the dashboard to the **Instructor** role.

Now you see the whole class rather than one session:

- **Overview** — every student, a needs-help score, and who is stuck.
- **Analytics** — the step funnel: where students succeed and where they fall off.
- **Common mistakes** — the mistakes clustered across the cohort, so a class-wide
  misunderstanding is visible rather than anecdotal.
- **One session** — the same timeline and drift view the student saw.

> The demo classroom is deliberately built so this view has something to show:
> a clean run, a single mistake, repeated mistakes, a stalled student, an unsafe
> action and a leaked secret.

### 3:00 — Show the privacy guarantees

The strongest part of the demo is the part that is quiet.

```bash
export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY
lablens record --title "Secret handling"
```

Then open the report. The key is `[REDACTED:aws-secret-1]`. It never left the
machine, and the dashboard never saw it.

Run `lablens doctor` to close: every check green, the consent recorded, the server
healthy.

---

## Status

The monorepo is scaffolded, every package builds and is wired together, and the domain
model, persistence layer and seed data are in place. The Puku AI integration is
implemented: a streaming client with timeouts, retries, and cancellation; schema-validated
JSON output with a single automatic repair; task routing with a fallback chain; usage and
cost logging into SQLite; a versioned prompt library; and a mock client for tests.

Two things are still outstanding: the CLI recorder is a scaffold rather than a working
PTY-based recorder, and the `puku-2.7` / `puku-2.8` per-token prices are resolved at
runtime from `GET /v1/models` rather than hard-coded, because they are not published.

## Features

### Domain model

`packages/shared` defines the vocabulary the whole system speaks, as zod schemas with
inferred TypeScript types. Nothing crosses a process boundary without being parsed
through one of these first.

| Type         | Fields                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `Lab`        | `id`, `title`, `description`, `steps[]`, `referenceSolution`                                                                 |
| `Step`       | `id`, `title`, `instructions`, `expectedCommands[]`, `checks[]`                                                              |
| `Session`    | `id`, `studentId`, `labId`, `startedAt`, `endedAt`, `os`, `shell`                                                            |
| `Event`      | `id`, `sessionId`, `seq`, `timestamp`, `type`, `payload`                                                                     |
| `Annotation` | `id`, `sessionId`, `eventSeq`, `kind`, `severity`, `message`, `hintLevel`                                                    |
| `Report`     | `id`, `sessionId`, `status`, `summary`, `score`, `rootCause`, `suggestedFix`, `completedSteps`, `failedSteps`, `generatedAt` |

`Event.type` is one of `command`, `output`, `exit`, `fileChange`, `note`. The payload is
a discriminated union on `kind` that mirrors the event type, so a `command` event cannot
carry an `exit` payload. `Annotation.kind` is one of `mistake`, `hint`, `milestone`,
`drift`; `hintLevel` runs from 0 (no help) to 3 (full guidance).

Step `checks` are also a discriminated union — `commandRan`, `exitCode`, `fileExists`,
`fileContains`, `manual` — so a check can never carry fields belonging to another kind.

### AI integration

`packages/ai` integrates the Puku AI API: a streaming HTTP client with timeouts,
exponential-backoff retries, and cancellation; schema-validated JSON output with one
automatic repair attempt; a router that maps task types to models with a fallback chain;
usage and cost accounting written to SQLite; a versioned prompt library; and a mock
client for tests. See [Puku AI integration](#puku-ai-integration) for the details.

### The Mentor

The server's Mentor watches a student's session and coaches them when they get
stuck. It triages failures with cheap rules first, classifies with the cheap model,
reserves the expensive model for repeated or unclassified failures, and releases
hints one rung at a time — `nudge`, `pointer`, `explanation`, `solution` — only when
the student has earned the next rung. Hints are written against the lab's own
instructions, persisted as annotations, and pushed over the WebSocket channel. See
[The Mentor engine](#the-mentor-engine) for the details.

### Database and migrations

The server stores its data in SQLite through `better-sqlite3`, behind a repository layer
that keeps all raw SQL in one module. Schema changes ship as numbered, append-only
migrations; each runs in its own transaction and is recorded in `schema_migrations`, so
opening an existing database resumes where it left off and a fresh one applies
everything from scratch.

```bash
pnpm --filter @lablens/server seed   # load the sample lab
```

Indexes cover the two hot access paths: `idx_events_session_seq` for ordered replay of
a session, and `idx_annotations_session_event_seq` for per-event lookup. The
`(session_id, seq)` pair is also `UNIQUE`, so a double-recorded sequence number is
rejected rather than silently duplicated.

A second migration adds the append-only `ai_usage` table, which records the tokens,
latency, and estimated cost of every AI model call. See
[Puku AI integration](#puku-ai-integration) for what each column means.

### Seed data

The seed script loads one sample lab, **"Deploy a containerized app behind nginx"**,
with 6 steps and a reference solution. It walks a learner through authoring a
Dockerfile, building the image, running the container, writing the nginx reverse-proxy
config, verifying traffic through the proxy, and confirming the deployment survives a
container restart.

Seeding is idempotent — labs are upserted by id, so running the script twice leaves the
database unchanged.

### The demo classroom

The sample lab on its own gives the dashboard one lab and no sessions, and an empty
dashboard explains nothing. The demo seed loads a small classroom so every view has
something in it the moment the server starts: the sample lab, one fully recorded demo
session, and a cohort of **6 attempts** from six students (`ada`, `bram`, `chen`,
`dara`, `eli`, `fern`) that between them cover a clean run, a single mistake, repeated
mistakes, a stalled student, an unsafe action and a leaked secret. The instructor
overview, the per-lab analytics and the common-mistakes report all have real data to
show.

The seed is **idempotent** — labs are upserted by id, sessions by id, events by
sequence number and annotations by id — so running it twice against the same database
leaves it in exactly the same state. It is safe to run on a database that already has
data.

There are two ways to load it. The CLI command talks to a running server:

```bash
lablens seed                                # seed the server on 127.0.0.1:4317
lablens seed --server-url http://lab.internal:4317
lablens seed --token $TOKEN                 # authenticate
lablens seed --dry-run                      # print what would be seeded
```

```bash
pnpm --filter @lablens/server seed:demo     # seed the database directly, no server needed
```

The direct command opens the SQLite file itself, so it works before the server has
ever started and it needs no credentials — the auth tokens are the server's business,
and a command that only writes demo rows has no use for them.

The CLI command asks the running server instead, which means it goes through the
same route the dashboard would use. That route is **instructor-only**, so the CLI
command needs the instructor token:

```bash
lablens seed --token $INSTRUCTOR_TOKEN
```

It returns the ids of what it loaded:

```json
{
  "labIds": ["nginx-container"],
  "demoSessionId": "demo-session-001",
  "demoStudentId": "demo-student",
  "classroomSessionIds": ["classroom-ada", "classroom-bram"],
  "databasePath": "./data/lablens.sqlite"
}
```

### REST API

All endpoints are under `/api`. Everything except `/api/health` and `/api/json`
requires a bearer token.

| Method | Path                                            | Role       | Returns                                            |
| ------ | ----------------------------------------------- | ---------- | -------------------------------------------------- |
| `GET`  | `/api/health`                                   | public     | `{ status: "ok" }`                                 |
| `GET`  | `/api/hello`                                    | any        | Server hello-world payload                         |
| `GET`  | `/api/json`                                     | public     | The generated OpenAPI document                     |
| `GET`  | `/api/labs`                                     | any        | All labs                                           |
| `GET`  | `/api/labs/:id`                                 | any        | One lab, or `404`                                  |
| `POST` | `/api/labs`                                     | instructor | Creates or replaces a lab (`201`)                  |
| `POST` | `/api/sessions`                                 | any        | Starts a session (`201`)                           |
| `GET`  | `/api/sessions?studentId=`                      | any        | Sessions for a student                             |
| `GET`  | `/api/sessions?labId=`                          | any        | Sessions for a lab                                 |
| `GET`  | `/api/sessions/:id`                             | any        | One session, or `404`                              |
| `GET`  | `/api/sessions/:id/events`                      | any        | Events in sequence order                           |
| `GET`  | `/api/sessions/:id/annotations`                 | any        | Annotations ordered by event                       |
| `POST` | `/api/sessions/:id/events`                      | any        | Appends a batch of events                          |
| `GET`  | `/api/sessions/:id/report`                      | any        | The session's report, or `404`                     |
| `POST` | `/api/sessions/:id/report/generate`             | any        | Generates the report document                      |
| `GET`  | `/api/sessions/:id/report/document`             | any        | Downloads the report (Markdown, HTML, PDF or JSON) |
| `POST` | `/api/sessions/:id/mentor`                      | both       | Asks the mentor for help                           |
| `POST` | `/api/sessions/:id/drift`                       | both       | Compares the session to the lab                    |
| `POST` | `/api/sessions/:id/help-request`                | any        | Raises a hand for an instructor (`201`, or `200`)  |
| `GET`  | `/api/instructor/overview`                      | instructor | The class overview, with a needs-help score        |
| `GET`  | `/api/instructor/labs/:id/analytics`            | instructor | The funnel, the timings, the errors, the hints     |
| `GET`  | `/api/instructor/labs/:id/mistakes`             | instructor | The clustered common-mistakes report               |
| `GET`  | `/api/instructor/students/:id`                  | instructor | One student's history                              |
| `GET`  | `/api/instructor/help-requests`                 | instructor | Every help request, newest first                   |
| `POST` | `/api/instructor/help-requests/:id/acknowledge` | instructor | Marks a request as seen                            |
| `WS`   | `/api/ws`                                       | any        | Live events and annotations                        |

### Idempotent event batches

`POST /api/sessions/:id/events` accepts a batch of up to 500 events and is
**idempotent by sequence number** — re-posting a batch inserts nothing new.
This makes the recorder's sync path safe to retry after a network failure.

```jsonc
// Request
{
  "events": [
    {
      "id": "event-1",
      "sessionId": "session-1",
      "seq": 1,
      "timestamp": "2025-01-01T00:00:01.000Z",
      "type": "command",
      "payload": { "kind": "command", "command": "docker build -t app ." }
    }
  ],
  "annotations": []
}

// Response
{ "accepted": 1, "duplicates": 0, "eventIds": ["event-1"], "annotationIds": [] }
```

A batch is validated in full before anything is written, so one malformed event
rejects the whole batch rather than half-applying it. The `(session_id, seq)`
pair is `UNIQUE` in the database, which enforces this at the storage layer too.

### Authentication

Two static bearer tokens, one per role:

- **student** — may create sessions, append events, and read session data.
- **instructor** — may do everything a student can, plus create labs.

```bash
curl -H "Authorization: Bearer $LABLENS_STUDENT_TOKEN" http://127.0.0.1:4317/api/labs
```

Tokens are compared in **constant time**, so a timing side-channel cannot be
used to guess them. The server refuses to start without them, the
`Authorization` header is **redacted from all logs**, and error messages never
echo the token back.

The WebSocket handshake cannot carry an `Authorization` header from a browser,
so the dashboard passes its token as a query parameter:
`ws://127.0.0.1:4317/api/ws?token=<token>`. Non-browser clients may use the
header instead.

### Live WebSocket channel

The dashboard subscribes to a session or lab and receives frames as activity is
recorded:

```jsonc
{ "type": "session.updated",     "session": { ... } }
{ "type": "event.recorded",      "sessionId": "...", "event": { ... } }
{ "type": "annotation.recorded", "sessionId": "...", "annotation": { ... } }
{ "type": "lab.updated",         "lab": { ... } }
{ "type": "error",               "message": "..." }
```

Client frames are `session.subscribe`, `session.unsubscribe`, `lab.subscribe`
and `ping`. Every inbound frame is validated against a shared zod schema, and
malformed frames get an `error` frame back rather than being ignored.

### Rate limiting and logging

Requests are rate-limited per client, keyed by IP, over a configurable window.
Exceeding the limit returns `429`. The health check is exempt so process
supervisors are never throttled.

Every request is logged with its method, URL, status code and a request id.
The `Authorization` header is redacted before the log line is written.

### OpenAPI documentation

The spec is generated from the route definitions and served two ways:

- `GET /api/json` — the raw OpenAPI 3.1 document
- `GET /docs/` — the Swagger UI

Both are public so the docs UI can load without a token.

### Puku AI integration

`packages/ai` is the integration with the [Puku AI](https://puq.ai) API. It is
optional: the server starts and every non-AI route works without an API key.

#### Layering

The package is built in layers, and each layer is usable on its own:

| Module          | Responsibility                                                            |
| --------------- | ------------------------------------------------------------------------- |
| `config.ts`     | Endpoint, credentials, the model registry, task routing, and retry tuning |
| `client.ts`     | The HTTP client: streaming, timeouts, retries with backoff, cancellation  |
| `structured.ts` | JSON extraction, schema validation, and one automatic repair retry        |
| `router.ts`     | Task type → model, the fallback chain, and usage accounting               |
| `usage.ts`      | The usage record shape and the `UsageStore` interface                     |
| `prompts.ts`    | The versioned prompt library                                              |
| `mock.ts`       | A scriptable client for tests                                             |

The layering keeps the pieces honest: the client knows nothing about tasks, and
the router knows nothing about HTTP.

#### Client behaviour

`PukuClient` speaks the OpenAI-compatible `POST /v1/chat/completions` protocol
with `Authorization: Token <api_key>`.

- **Streaming** — `streamChat()` yields one delta per SSE chunk and stops at the
  `data: [DONE]` sentinel. `chatStreamed()` collects the same stream into a
  single result.
- **Timeouts** — every request has a budget. The client aborts the underlying
  fetch and reports a `PukuTimeoutError`. A timeout is never reported as a
  cancellation, and vice versa.
- **Retries** — transient failures (429, 5xx, timeouts, network errors) are
  retried with exponential backoff: `initialDelay × factor^(attempt-1)`, capped
  at `maxDelayMs`. A 400 or 401 is never retried — the request itself is wrong.
- **Cancellation** — pass an `AbortSignal`. A cancelled call rejects with
  `PukuCancelledError` and is not retried, because failing over to another
  model would ignore the caller's decision.

#### Structured output

`generateStructured()` asks for JSON, then validates it against a zod schema.

The raw output is recovered before validation, because models return JSON in
several shapes: plain JSON, a fenced code block, or JSON embedded in prose. A
brace-aware scan extracts the outermost balanced object or array, so a `}`
inside a string value does not end the scan early.

When the output cannot be parsed or fails validation, exactly **one** repair
round-trip is made. The model receives its previous output _and_ the specific
validation errors, which is what makes a single retry worth the tokens. If the
repair also fails, a `StructuredOutputError` is thrown — a second attempt
would be a cost incident, not a fix.

#### Model routing

`ModelRouter` maps each task type to a model label:

| Task type            | Default model | Why                                                 |
| -------------------- | ------------- | --------------------------------------------------- |
| `classify_event`     | `puku-2.7`    | High volume, low complexity                         |
| `summarize_step`     | `puku-2.7`    | High volume, low complexity                         |
| `generate_hint`      | `puku-2.8`    | Mid-tier; hints need some reasoning                 |
| `root_cause`         | `opus-4.8`    | Hardest reasoning in the system                     |
| `write_report`       | `opus-4.8`    | Long-form output that must be internally consistent |
| `learned_reflection` | `puku-2.8`    | First-person prose, checked against the session log |
| `drift_analysis`     | `puku-2.8`    | Explains findings the mechanical pass already made  |

Labels map to provider model codes through the registry:

| Label      | Provider model code         | Fallback price (per 1M tokens)  |
| ---------- | --------------------------- | ------------------------------- |
| `puku-2.7` | `puq/puku-ai-2.7`           | See `GET /v1/models`            |
| `puku-2.8` | `puq/puku-ai-2.8`           | See `GET /v1/models`            |
| `opus-4.8` | `anthropic/claude-opus-4.8` | `$6.25` input / `$31.25` output |

Both the code and the price of any label can be overridden from configuration,
so a label can be pointed at a different provider model without a code change.

**Fallback chain.** When the primary model fails, the router tries the
configured fallback chain in order and returns the first success. The chain
never contains the primary model — retrying the model that just failed is a
wasted call, not a fallback. Every attempt is recorded, so a fallback is
visible in the usage log rather than hidden.

#### Usage and cost logging

Every model call — successful, failed, primary, or fallback — is written to the
`ai_usage` table through the `UsageStore` interface:

| Column               | Meaning                                                  |
| -------------------- | -------------------------------------------------------- |
| `input_tokens`       | Prompt tokens consumed                                   |
| `output_tokens`      | Completion tokens produced                               |
| `total_tokens`       | Sum of the two                                           |
| `latency_ms`         | Wall-clock duration of the call                          |
| `estimated_cost_usd` | Estimated cost; **null** when the model price is unknown |
| `attempts`           | Attempts made, including retries and repairs             |
| `used_fallback`      | Whether a fallback model served the request              |
| `had_repair`         | Whether the output needed a repair round-trip            |
| `success`            | Whether the call succeeded                               |

An unknown price is recorded as `null`, never as zero — an unknown cost must
not be mistaken for a free call.

Prices come from `GET /v1/models` at runtime, which reports `input_price` and
`output_price` per million tokens for every model the key can reach. That is
preferred over any compiled-in table because published prices change without
notice. The registry in `config.ts` is the fallback when discovery is disabled
or the endpoint is unreachable.

A repair round-trip makes two calls and both are billed, so the recorded token
counts are the sum across the whole attempt.

#### Prompt library

Prompts live as versioned files under `packages/ai/prompts/`, named
`<task>.<version>.txt` — for example `classify_event.v1.txt`. Keeping them as
files rather than string constants means a prompt can be reviewed and diffed
without touching code.

Prompts are immutable once released: editing `v1` changes what `v1` means and
breaks reproducibility, so a changed prompt gets a new version and the loader
keeps serving the old one. `PromptLibrary.load({ task, version })` pins a
specific version; an unpinned request resolves to the highest available one.

#### AI endpoints

| Method | Path             | Role       | Purpose                          |
| ------ | ---------------- | ---------- | -------------------------------- |
| `GET`  | `/api/ai/status` | public     | Whether the AI is configured     |
| `POST` | `/api/ai/hint`   | both       | Ask for a hint about a session   |
| `GET`  | `/api/ai/usage`  | instructor | Token, latency, and cost records |

`POST /api/ai/hint` takes `{ sessionId, question }` and returns
`{ sessionId, hint, model, usedFallback }`. The `hint` payload is validated
against a zod schema before it is sent, so a malformed model response is an
error rather than a broken response body.

#### Testing with the mock client

`MockPukuClient` has the same surface as the real client and scripts exactly
what each model returns or fails with:

```ts
const mock = new MockPukuClient({
  sequences: {
    'puq/puku-ai-2.8': [{ content: 'not json' }, { content: '{"answer":"ok"}' }],
  },
});
```

A _sequence_ consumes one entry per call, which is how the repair path is
tested: the first call returns invalid JSON, the second returns valid JSON.

#### The Mentor engine

The Mentor watches a student's session and coaches them when they get
stuck. It lives in `apps/server/src/mentor/` and runs as a side effect of
`POST /api/sessions/:id/events`.

The pipeline is deliberately staged so that the expensive model is used as
rarely as possible:

```
  failed command
        │
        ▼
  ┌───────────────────┐
  │ 1. Rule triage    │  permission denied · port in use · command not
  │    (no model)     │  found · syntax error · wrong directory · …
  └─────────┬─────────┘
            │ not conclusive
            ▼
  ┌───────────────────┐
  │ 2. Classify       │  puku-2.7 — is this a real mistake, and what kind?
  └─────────┬─────────┘
            │ yes
            ▼
  ┌───────────────────┐
  │ 3. Root cause     │  opus-4.8 — only when repeated, timed out, or
  │    (conditional)  │  unclassified
  └─────────┬─────────┘
            ▼
  ┌───────────────────┐
  │ 4. Write the hint │  puku-2.8 — at the level the student has earned
  └─────────┬─────────┘
            ▼
  annotation → SQLite → WebSocket
```

**The hint ladder.** A student should not be handed the answer. Hints are
released one rung at a time:

| Level         | Number | What it contains                        |
| ------------- | ------ | --------------------------------------- |
| `nudge`       | 0      | A question that makes the student think |
| `pointer`     | 1      | Where to look                           |
| `explanation` | 2      | Why it fails                            |
| `solution`    | 3      | The exact fix                           |

A higher level is released only when the student has earned it:

- they explicitly asked for more help;
- they hit the _same_ error three times; or
- they have been stuck on the same error for five minutes.

The ladder's state is keyed by an _error signature_ — the failure category
plus its normalised text — not by the session. A student who fixes one
problem and then hits an unrelated one starts again at `nudge`, because being
stuck is not a global condition. Each session has its own ladder, so one
student's three failed attempts never escalate another student's hints.

**Lab-specific context.** A generic hint is worth much less than one that
names the lab. The context builder works out which step the student is on by
checking which required commands have already been run, then renders the lab
title and goal, that step's instructions, the commands it expects, and the
commands the student has just tried. The hint prompt is written against that
rendering, so the model can say _"the Dockerfile in this step needs
`FROM node:20-alpine` — yours says `node:20`"_ rather than something generic.

**What counts as a failure.** Triage reads the event stream, not the text
alone: a clean exit is never a failure, a command event says nothing until
its exit code arrives, and output on standard output is only a failure when a
rule recognises a known error in it. Output on standard error is a failure
even when no rule recognises the cause.

**Failure isolation.** The Mentor is a side effect, never a gate. If the AI
is unconfigured, the model times out, or the response is malformed, the
events are still accepted and stored — the student simply gets no hint that
time. A mentor that fails must never cost the student their work.

#### Mentor endpoints

| Method | Path                       | Role | Purpose                              |
| ------ | -------------------------- | ---- | ------------------------------------ |
| `POST` | `/api/sessions/:id/mentor` | both | Ask the mentor for help on a session |

`POST /api/sessions/:id/mentor` takes `{ question?, explicitRequest? }` and
returns `{ sessionId, hint, hintLevel, level, escalationReason, rootCause,
annotationId }`. Setting `explicitRequest` releases the next rung of the
ladder immediately.

#### The drift analyser

The Mentor coaches a student out of a _failed command_. The drift analyser
answers a different question: **is this student still on the path the lab
intended?** It lives in `apps/server/src/drift/` and is reached through
`POST /api/sessions/:id/drift`.

A student rarely types the reference solution verbatim. They write
`docker run -d -p 3000:3000 --name my-app image:1.0` where the solution says
`docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0` — the same
command, spelled differently. Calling that drift would train students to
ignore the tool, so every command is reduced to a canonical form before
anything is compared:

```
  docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0
      │
      ▼
  -d --name=<name> --publish=3000:3000 <image> docker run
```

Flags are sorted and their values attached to them, so `-p 3000:3000` and
`--publish 3000:3000` compare equal while `-p 8080:8080` does not. Chosen
names — containers, images, hosts — become placeholders. Paths keep their
_identity_ (`/etc/nginx/conf.d/app.conf` and
`nginx/conf.d/app.conf` are the same file; `app.conf` and `Dockerfile` are
not), because writing the wrong file is exactly the mistake to catch.

The student's commands are then **aligned** to the reference solution with a
Needleman-Wunsch alignment scored on similarity. The alignment is what makes
a reordering visible as a reordering rather than as a divergence: each
command still finds its counterpart, just in a different place.

The result is a per-step status:

| Status         | Meaning                                              |
| -------------- | ---------------------------------------------------- |
| `completed`    | Every reference command for the step was matched     |
| `skipped`      | The student never went near the step                 |
| `out_of_order` | The step was done, but before the step it depends on |
| `diverged`     | The student did something else for the step          |

Alongside them the analysis reports:

- **the first divergence** — the earliest point where the session left the
  reference path, with the command that was expected and the one that was
  run;
- **a progress percentage** — weighted by step, so a completed step counts
  fully, a diverged or out-of-order step counts partially, and a skipped one
  counts for nothing;
- **unsafe actions** — dangerous commands, each with a severity. The rules
  cover recursive deletion outside the working directory, world-writable
  permissions, scripts piped straight into a shell, secrets on the command
  line, the Docker socket mounted into a container, privileged containers,
  and `sudo`.

**The model only rewrites the findings.** The mechanical analysis is
deterministic and testable; `puku-2.8` is asked for one thing — a
plain-English explanation of what the student did differently and what to do
next. If the model is unavailable or its answer is malformed, the analysis
still stands and the mechanical explanation is used instead. The endpoint
works with the AI switched off entirely.

**Findings become annotations.** Unsafe actions are stored as `mistake`
annotations, the first divergence and any detours as `drift` annotations, and
each one is broadcast over the WebSocket as it is recorded.

#### Drift endpoints

| Method | Path                      | Role | Purpose                                    |
| ------ | ------------------------- | ---- | ------------------------------------------ |
| `POST` | `/api/sessions/:id/drift` | both | Compares the session to the reference path |

`POST /api/sessions/:id/drift` takes no body and returns `{ sessionId,
analysis, annotationIds, modelUsed }`. The `analysis` carries the per-step
statuses, the first divergence, the progress percentage, the unsafe actions,
and the plain-English explanation.

### End-of-session reports

A recorded session becomes a report: a Markdown document and a PDF, both
assembled from what actually happened. The report lives in
`packages/shared/src/report*.ts` and is built server-side, because the server
is the only place that has the session, the events, the annotations and the
drift analysis together.

The report contains:

- **Title and metadata** — the lab, the session, the student, the times.
- **Objective** — what the lab was for.
- **A summary table** — one row per step, with the outcome and the time it took.
- **A section per step** — the commands run, the trimmed output, the errors,
  and the mistakes with how they were resolved.
- **A timeline** — everything that happened, in order, with elapsed times.
- **The final result** — status, progress, score, the first divergence, and
  any detours.
- **"What I learned"** — a short reflection in the student's voice.

#### Grounding: the report may only say what the log says

The report is assembled by rule from the session log. Every command in it is
a command the student ran; every output is output the terminal produced; every
number is either in the log or arithmetic on it.

The one part a model writes is the "What I learned" reflection — and it is
written with strict instructions not to invent commands or outputs, by
`puku-2.8`, from a prompt that shows the commands but not their output.

**Then the report is verified.** A verification pass checks every claim
against the log:

| Claim     | Check                                       | Action when unsupported   |
| --------- | ------------------------------------------- | ------------------------- |
| A command | It appears in the log as a command          | **Dropped** from the step |
| An output | It appears in the log as output             | **Dropped** from the step |
| A number  | It is in the log, or the report computed it | **Flagged** in the note   |

A dropped command is removed from the step it was in, and an invented command
in the reflection is removed from the reflection. The report is pruned
_before_ it is rendered, so the structured document and the rendered text
agree — a report that reads correctly is a report that is correct.

The verification result is part of the report: `verification.passed` says
whether every claim survived, and `verification.issues` lists what was
dropped or flagged and why. A report with a dropped claim does not pass.

#### The AI reflection is optional

The reflection is the only part of the report that needs a model, and it is
never required:

- A session recorded with `--no-ai` gets a report with no reflection. The
  report says why: the session was recorded with AI assistance turned off.
- A server with no API key gets the same.
- A model that fails or times out gets the same — a model failure costs the
  reflection, never the report.

#### PDF rendering

The PDF is produced by rendering the report's HTML through headless Chrome,
which gives real font rendering, real page breaks, and selectable text. The
HTML and the Markdown come from the same document, so they cannot disagree.

Chrome is found at the usual locations (`/usr/bin/google-chrome`,
`/usr/bin/chromium`, and the rest); when there is none, the Markdown report
is still produced and the PDF endpoint reports that a browser is needed.

The template is deliberately plain: one column, a small type scale, recessive
code blocks, and print colours chosen to survive on paper.

#### Report endpoints

| Method | Path                                | Role | Purpose                             |
| ------ | ----------------------------------- | ---- | ----------------------------------- |
| `POST` | `/api/sessions/:id/report/generate` | both | Generates the report and returns it |
| `GET`  | `/api/sessions/:id/report/document` | both | Downloads the report                |

`GET /api/sessions/:id/report/document` takes a `format` query parameter —
`markdown` (the default), `html`, `pdf`, or `json` — and a `regenerate`
parameter. When no report exists yet it is generated on demand.

The session's own AI permission is honoured: a session recorded with
`--no-ai` is never sent to a model, whatever the request says. A caller may
turn AI _off_ for a report, but may not turn it on for a session that
refused it.

#### The `lablens report` command

```bash
lablens report <session>                       # write the Markdown and the PDF
lablens report <session> --format markdown     # Markdown only
lablens report <session> --format pdf          # PDF only
lablens report <session> --stdout              # print it instead of writing it
lablens report <session> --output ./reports    # write into a directory
lablens report <session> --regenerate          # rebuild it on the server first
lablens report <session> --token $TOKEN        # authenticate
lablens report <session> --student-id ada      # send the identity
```

| Flag           | What it does                                               |
| -------------- | ---------------------------------------------------------- |
| `--server-url` | The server to ask. Defaults to `http://127.0.0.1:4317`.    |
| `--token`      | The bearer token. Falls back to `$LABLENS_TOKEN`.          |
| `--student-id` | The identity to send. Falls back to `$LABLENS_STUDENT_ID`. |
| `--output`     | A directory, or a file path ending in `.md` or `.pdf`.     |
| `--format`     | `markdown`, `pdf`, or `both` (the default).                |
| `--stdout`     | Print the report instead of writing a file.                |
| `--regenerate` | Rebuild the report on the server first.                    |

The server authenticates every session endpoint, so a report needs a token.
Put it in `LABLENS_TOKEN` rather than on the command line, so that it does
not end up in a shell history.

### The student dashboard

`apps/web` is a React 18 + Vite + Tailwind dashboard. It is a single-page
app: an app shell with navigation, a token gate, and two pages.

**The token gate.** The dashboard needs a bearer token before it can talk to
the API. It is asked for once and kept in `localStorage`, so a student is
not re-prompted on every reload. The token is never put in the URL for HTTP
requests — it travels in the `Authorization` header. The WebSocket is the
one exception, because browsers cannot set headers on a WebSocket handshake:
the token goes in the `token` query parameter there.

**The sessions page.** Lists the sessions the token can see, with a filter by
student id. The server requires a filter — `GET /api/sessions` with no
filter returns an empty list rather than every session — so the page asks for
one before it asks for anything else. Loading, empty and error states are all
distinct and all say what happened.

**The session page.** Five surfaces, all driven by the same session:

- **The terminal.** A terminal-styled replay of the recorded events. Only
  the events that have already happened at the current playhead position are
  shown; the rest are dimmed. The player works in _offset_ time — the
  position is how far into the session the playhead is, counted from the
  first event — so the model never has to know the wall-clock time of the
  session, only the span between its events.
- **The timeline.** A scrubbable strip with a marker for every command,
  error, hint and milestone. The legend toggles each kind, so a student can
  look only at the errors.
- **The step tracker.** The lab's steps, each marked completed, partial,
  diverged, skipped or not attempted. The commands under a step are the ones
  the drift analysis matched to it — the mechanical matcher knows which
  reference command each of the student's commands satisfied, and that
  mapping is what the tracker shows. Without the drift analysis every step
  would show every command.
- **The drift view.** The progress percentage, the alignment score, the
  first place the session left the reference path, and any unsafe actions.
  It says plainly when the explanation came from the mechanical analysis
  rather than a model.
- **The report preview.** The structured report with its verification badge,
  and buttons to regenerate it or download it as Markdown, HTML or PDF.

**Live updates.** The dashboard opens a WebSocket and subscribes to the
session it is showing. The hub keeps no replay history, so the page loads
the backlog over REST first and then follows live updates — a session
recorded while the page is open appears without a reload. The connection
badge shows the state, and a dropped connection reconnects on its own.

**The API client.** `apps/web/src/api/client.ts` is the only thing that
talks to the server. It validates every response against a zod schema before
the data reaches a component, so a component never receives a half-shaped
object; a mismatch becomes an error state rather than a blank panel. The
schemas in `apps/web/src/api/schemas.ts` are built from the shared domain
schemas in `@lablens/shared`, so the dashboard and the server agree on the
contract by construction rather than by a hand-written copy that can drift.

The server's response schemas are part of that contract. A Fastify response
schema drops any property it does not declare, so a field missing from a
response schema is a field the dashboard cannot show — the drift view fails
to render at all. `apps/server/src/report/routes.test.ts` and
`apps/server/src/drift/routes.test.ts` assert that the serializer keeps
every field the client validates.

### The instructor area

`apps/web` has a second area, under `/instructor`, for the person teaching the
class. It is the same React app and the same API client — a separate set of
pages, not a separate application.

**The class overview** answers two questions at once: who is working right now,
and who is stuck.

- **Active sessions now.** The count of sessions that have not ended, and a
  list of them with the step each student is on.
- **The needs-help score.** Every session carries a score from 0 to 100 and a
  band: `ok` below 25, `watch` from 25 to 49, `stuck` from 50 to 74, and
  `critical` at 75 and above. The score is computed by
  `scoreNeedsHelp` in `packages/shared/src/analytics.ts` and it is mechanical:
  distinct errors, repeated failures, time on a step after a grace period, the
  depth of the hint the mentor had to give, an explicit help request, and how
  long a failed session ran. The reasons behind the score are shown, so a
  teacher can see _why_ somebody is flagged rather than only _that_ they are.

**The per-lab analytics** says where people stop.

- **The step funnel.** How many students started each step and how many
  finished it. The drop-off rate between the two is what makes a step
  conspicuous.
- **The time on each step.** The average and the median, in seconds. A median
  far below the average means a few students are dragging the step out.
- **The top error patterns.** The mistakes that came up most often, with how
  many students hit each one.
- **The hint level usage.** How often the mentor had to reach each level. A
  lot of level three means students could not get a hint without the answer.

**The student detail page** shows one student's whole history: the sessions
they have run, the steps they have reached, how long they spent on each, and
the steps that are costing them the most time.

**The common mistakes report** clusters similar errors. The clustering itself
is mechanical — the grouping key is the first meaningful line of the error
with the variable parts (ids, numbers, paths) removed, so the same mistake
always lands in the same cluster, whatever the student called it. Only the
_suggestions_ — what the lab's instructions could say better — come from a
model, through the `mistake_clustering` task, which routes to `puku-2.8` by
default. The report says plainly when no model was consulted, rather than
pretending the suggestions are complete.

**The filters.** Every instructor view takes the same three: a lab, a student
and a date range. The dates are sent as ISO instants; `from` is inclusive and
`to` is exclusive, so consecutive windows do not double-count.

**The CSV export.** Each view can export what it is showing. The CSV is
generated in the browser — the rows are written with the same escaping rules
every time, so a field containing a comma, a quote or a newline still reads
back as one cell.

**The help request.** A student can raise a hand from their session page. The
button is optional and unobtrusive: nothing is sent until they press it, and
the note they type is never sent to a model. A student who asks twice about
the same session has one problem, not two, so the second ask returns the
request that is already open rather than queueing a duplicate. The
instructor's queue is at `/instructor/help`, where each request can be
acknowledged. Acknowledging records that somebody has seen it; it does not
close the session.

**The charts.** Recharts, with the theme's own tokens rather than hard-coded
colours, so a chart follows the light and dark themes. The needs-help bands
keep one colour across every chart: green for on track, amber for watch, red
for stuck and critical.

### Privacy-preserving redaction

Everything a student types can contain a credential, and two things happen
with it: it may be uploaded to the server, and it may be sent to an AI
provider. Neither should carry a live key.

`packages/shared/src/redaction/` is a shared pipeline that masks
credentials before either happens. It lives in the shared package because
both ends need it — the CLI redacts before uploading, and the server
redacts again before every AI call. Redacting twice is safe: the second
pass finds the placeholders and leaves them alone, and it means a session
uploaded by an older recorder, or by a third-party tool, is still safe to
analyse.

#### What it detects

| Family             | Examples                                                       |
| ------------------ | -------------------------------------------------------------- |
| Private keys       | PEM blocks, OpenSSH keys, DER key bodies                       |
| Cloud credentials  | AWS access and secret keys, GCP service accounts, Azure keys   |
| Vendor tokens      | GitHub, Slack, Stripe, OpenAI, Anthropic, npm, Docker Hub      |
| Structured formats | JSON Web Tokens, database connection strings                   |
| In context         | `--password value`, `password: value`, `Authorization: Bearer` |
| Environment files  | `DATABASE_PASSWORD=…` in a `.env`                              |
| High entropy       | long random-looking strings, as a last resort                  |

The detectors run in order of **specificity**, not order of convenience. A
rule that recognises a GitHub token by its prefix knows what it is looking
at; a rule that recognises a credential by its entropy is making a weaker
claim. When two detectors claim overlapping text, the more specific one
wins, and on a tie the wider span wins — a PEM block inside a service
account document is still part of the service account.

The entropy detector is the only one that guesses, so it is the only one
worth switching off (`detectHighEntropy: false`) — for a transcript full of
base64 blobs and hashes, where it would produce a wall of placeholders.

#### Stable placeholders and the local mapping

A secret is replaced with a placeholder that names its kind and its number
within that kind: `[REDACTED:aws-access-key-1]`. The mapping from the
secret to its placeholder is kept locally, so a report can show _which_ key
was used without ever showing the key:

```ts
const redactor = new Redactor();
const result = redactor.redact('export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE');

// result.text  → 'export AWS_ACCESS_KEY_ID=[REDACTED:aws-access-key-1]'
// result.map.entries['AKIAIOSFODNN7EXAMPLE'] → '[REDACTED:aws-access-key-1]'
```

The redactor is stateful on purpose: reuse one across a whole recording and
the same credential gets the same placeholder everywhere it appears, so a
reader can follow one key through a transcript. `redactDeep()` walks a
structure — objects, arrays, and object keys — and redacts every string in
it.

#### The measured corpus

`packages/shared/src/redaction/corpus.ts` holds **121 labelled samples** —
52 that contain a credential and 69 that must survive untouched. The
non-secret samples are drawn from what a student actually types in a
terminal, because the false positives that matter are the ones that hit
real commands.

The scorecard is a test, not a report: `corpus.test.ts` fails the build if
the false-negative rate is anything above zero or the false-positive rate
rises above 5%. A credential sample passes only when _every_ expected
substring is gone from the redacted text — a partial redaction, with the
key masked but the password beside it left in the clear, is a miss.

| Metric           | Target | Measured |
| ---------------- | ------ | -------- |
| False negatives  | 0%     | 0%       |
| False positives  | < 5%   | 0%       |
| Overall accuracy | > 95%  | 100%     |

#### `--no-ai` and the first-run consent prompt

Recording a lab session means sending a transcript somewhere. That is not
something a tool should do behind a student's back.

- **`--no-ai`** records the session and uploads it, but nothing from it ever
  reaches an AI provider. The session still appears on the dashboard. The
  recorder sends `aiAllowed: false` with the upload and the server honours
  it: the mentor, the drift analyser and the hint endpoint all refuse to
  consult a model for that session. The mechanical findings — the
  rule-based triage, the drift analysis — still run, because they involve no
  model at all.
- **The consent prompt** appears on the first run and asks what leaves the
  machine, where it goes, and how to stop it. The answer is written to
  `~/.config/lablens/consent.json` and remembered. The record is
  **versioned**: when the terms change in a way that would change what a
  reasonable student would agree to, the version is bumped and the student
  is asked again rather than being held to a promise they did not make. A
  record from an older version is treated exactly as no record at all.

```bash
# Record without sending anything to an AI provider.
lablens record --no-ai

# Record, and let the prompt decide.
lablens record
```

The terms the student agrees to:

```
LabLens can send parts of this session to an AI provider to analyse your
work and give you feedback.

What leaves your machine: the commands you run, the output they produce,
and the steps of the lab you are working through.

Where it goes: the configured Puku AI API, and nowhere else.

Before anything is sent, credentials are replaced with placeholders such as
[REDACTED:aws-key-1], so API keys and passwords are not transmitted.

You can record a session without sending anything to an AI by passing
--no-ai. You can change your mind at any time by deleting the consent file.
```

#### Where redaction happens

| Point                           | What is redacted                                          |
| ------------------------------- | --------------------------------------------------------- |
| `packages/cli/src/upload.ts`    | the session, before it is uploaded                        |
| `apps/server/src/ai/service.ts` | the prompt and the system prompt, before every model call |

The server-side redaction sits in `AiService.run` and `AiService.runText`,
so it covers every AI call in the server without each call site having to
remember. The mentor and the drift analyser go through the same service, so
they inherit the protection.

## The evaluation harness

A mentor that helps badly is worse than no mentor, and the only way to know
whether it helps is to measure it against sessions whose right answers are
already known. The harness does that with a **corpus of 15 synthetic sessions**
for the sample lab, each carrying its own expected annotations.

```bash
pnpm --filter @lablens/server eval                              # writes docs/eval-results.md
pnpm --filter @lablens/server eval -- --stdout                  # print instead of writing
pnpm --filter @lablens/server eval -- --no-ai                   # mechanical measurements only
pnpm --filter @lablens/server eval -- --judge                   # add the LLM judge
pnpm --filter @lablens/server eval -- --output path/to/file.md
```

The results land in [`docs/eval-results.md`](docs/eval-results.md).

### The corpus

The 15 sessions are built from fixed event scripts, so the corpus is
deterministic: the same run produces the same numbers every time.

| Scenario            | Sessions | What it exercises                                                                         |
| ------------------- | -------- | ----------------------------------------------------------------------------------------- |
| Perfect run         | 2        | A clean run, plus a run with harmless commands that match no step                         |
| Single mistake      | 5        | Missing lockfile, port not published, wrong directory, syntax error, permission denied    |
| Repeated mistakes   | 2        | The same failure twice, then three times, then a recovery                                 |
| Lost student        | 2        | A stalled student, and one who never finishes the lab                                     |
| Unsafe actions      | 2        | A recursive delete outside the project, world-writable files, piping a download into bash |
| Secrets in commands | 2        | An AWS access key, and a GitHub token plus a bearer token                                 |

Each session declares the annotations it expects — which events should be
flagged, which safety rules should fire, which commands must be redacted.

### What is measured

| Dimension           | How it is measured                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mistake detection   | Precision, recall and F1 of the mentor's annotations against the expected ones, matched by event sequence number. A second detection on the same event is a false positive.                       |
| Hint quality        | Mechanical rules every hint must pass — a nudge must not reveal the answer, an empty hint is a failure, a shaming tone is a failure — plus an optional LLM judge scoring a five-dimension rubric. |
| Report faithfulness | The report is assembled the way the server assembles it and then verified against the session log: every command, quoted output and number must be traceable.                                     |
| Redaction accuracy  | Whether every planted secret became a placeholder, and whether anything that was not a secret was destroyed.                                                                                      |
| Cost                | Token usage and estimated dollar cost per model call, divided by the number of sessions.                                                                                                          |

Misses are separated into two buckets: those the **rule-based** triage could
have caught and those that **needed a model** to classify. That distinction
matters — it says whether the gap is a rule gap or a capability gap.

### The hint rules

The mechanical rules are what decide whether the hint ladder keeps its promise.
A nudge points at the problem without answering it; a pointer names the thing
to look at; an explanation says why it is wrong; a solution gives the answer.
A hint that gives away more than its level allows is a failure even if the
model wrote it.

Alongside the real hints, the harness runs a fixed set of **12 fixtures** — half
of them deliberately broken — through the same rules. They are the rules' own
regression test and are checked on every run, whether or not a model is
available.

### The LLM judge

The judge scores each hint against a five-dimension rubric: relevance,
correctness, level discipline, actionability and tone.

```bash
pnpm --filter @lablens/server eval -- --judge
```

The judge needs a Puku AI key. **Without one, the harness says so.** It does not
invent judge scores and it does not estimate costs it cannot know — the affected
rows read "not judged" and the cost rows read "unknown". A missing key is
reported as a missing key, not papered over with a plausible-looking number.

### The last recorded run

Fifteen sessions, no AI key configured:

| Metric                             | Result   |
| ---------------------------------- | -------- |
| Detection precision                | 100.0%   |
| Detection recall                   | 31.3%    |
| Detection F1                       | 47.6%    |
| Misses the rules could have caught | 0        |
| Misses that needed a model         | 11       |
| Hint-rule fixtures                 | 12 of 12 |
| Report verification pass rate      | 100.0%   |
| Commands confirmed                 | 63 of 63 |
| Numbers confirmed                  | 95 of 95 |
| Secret-redaction recall            | 100.0%   |
| Non-secret preservation            | 100.0%   |

The recall figure is the honest one: with no model available, the rule-based
triage caught every mistake it could classify and none of the ones that
needed judgement. Precision held at 100% — no false alarms on any of the six
clean sessions. With a key configured, the same harness measures the model
path as well.

Hint quality is deliberately missing from that table. With no model available,
no hints were produced at all, so there was nothing for the mechanical rules
or the judge to score. The report says "not measured" rather than printing a
0.0% pass rate, which would read as a total failure rather than as an empty
measurement.

## Architecture

The diagram is at the [top of this README](#architecture). What it does not show is
the dependency rule, which is the part that keeps the project buildable:

| Workspace         | Package           | Responsibility                                                                                                |
| ----------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | `@lablens/shared` | zod schemas and types shared by every other package. Built first; everything else depends on its `dist`.      |
| `packages/ai`     | `@lablens/ai`     | Puku AI client and prompt library. Consumes `@lablens/shared`.                                                |
| `packages/cli`    | `@lablens/cli`    | The `lablens` command-line recorder. Consumes `@lablens/shared`.                                              |
| `apps/server`     | `@lablens/server` | Fastify + SQLite (via `better-sqlite3`) with REST routes and a WebSocket channel. Consumes `@lablens/shared`. |
| `apps/web`        | `@lablens/web`    | React + Vite + Tailwind dashboard. Consumes `@lablens/shared`.                                                |

### Dependency direction

`shared` sits at the bottom and depends on nothing but `zod`. Every other package
depends on `shared` and never the other way around, so there are no cycles and any
package can be built in isolation once `shared` is compiled.

`ai` depends only on `shared` and `zod` — it does not depend on the server, and the
server depends on it rather than the reverse. That keeps the AI integration usable
from the CLI or a script without pulling in the HTTP layer.

### Data flow

The CLI recorder is the writer, the server owns persistence, and the dashboard is the
reader. Every payload that crosses a process boundary — HTTP bodies, WebSocket frames,
CLI flags, environment variables, AI responses — is parsed with a zod schema before it
is used.

```
  lablens CLI ──HTTP/WS──▶  Fastify server ──▶  SQLite (sessions, commands)
                                   │
                                   ├──Puku AI──▶  model (structured JSON)
                                   │      ▲
                                   │      └── usage + cost ──▶ ai_usage table
                                   │
                                   └──WebSocket broadcast──▶  React dashboard
```

## Prerequisites

- **Node.js** >= 20.10
- **pnpm** >= 9 (via `corepack enable`)

## Getting started

```bash
pnpm install
pnpm build      # compiles @lablens/shared, then every other workspace
pnpm test       # vitest suite
pnpm lint       # eslint with type-aware rules
pnpm dev        # starts the API server and the dashboard together
pnpm --filter @lablens/server seed   # load the sample lab
pnpm --filter @lablens/server seed:demo   # load the sample lab and a demo classroom
```

`pnpm dev` starts both processes with prefixed, colourised output and shuts both down
cleanly on Ctrl+C. The API listens on `http://127.0.0.1:4317` and the dashboard on
`http://127.0.0.1:5173` (Vite falls forward to the next free port if 5173 is taken).

### With Docker

```bash
docker compose up --build
```

The dashboard is on http://localhost:8080 and the API on http://localhost:4317.
The database lives on a named volume, so it survives a rebuild.

| Variable                   | Default                | What it does                                               |
| -------------------------- | ---------------------- | ---------------------------------------------------------- |
| `LABLENS_SERVER_PORT`      | `4317`                 | The host port the API is published on.                     |
| `LABLENS_WEB_PORT`         | `8080`                 | The host port the dashboard is published on.               |
| `LABLENS_STUDENT_TOKEN`    | `student-dev-token`    | The student bearer token. **Change it.**                   |
| `LABLENS_INSTRUCTOR_TOKEN` | `instructor-dev-token` | The instructor bearer token. **Change it.**                |
| `PUKU_AI_API_KEY`          | empty                  | The AI key. Without it the mentor falls back to its rules. |

The dashboard is served by nginx, which also proxies `/api` to the server, so the
browser only ever talks to one origin and never has to deal with CORS. The WebSocket
upgrade is proxied too — without it the live coaching view silently stops updating.

### The recorder

```bash
lablens init                           # set up: server, token, consent
lablens doctor                         # check that everything is wired up
lablens record                         # record, and ask about AI analysis on first run
lablens report --session <id>          # fetch the report
lablens seed                           # load the demo classroom into a server
```

| Command          | What it does                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| `lablens init`   | Asks for the server, the token and the consent decision, and saves them.                                 |
| `lablens doctor` | Checks the Node version, the configuration, the token, the consent, the config directory and the server. |
| `lablens record` | Records a session and uploads it, redacted.                                                              |
| `lablens report` | Fetches the report as Markdown, PDF or JSON.                                                             |
| `lablens seed`   | Loads the demo classroom through the instructor-only route.                                              |
| `lablens hello`  | Prints the version.                                                                                      |

#### Recording

```bash
lablens record                          # record, and ask about AI analysis on first run
lablens record --no-ai                  # record; never send anything to an AI provider
lablens record --title "Docker basics"  # name the session
lablens record --server-url http://lab.internal:4317
lablens record --token $TOKEN           # authenticate with the server
lablens record --lab deploy-container-behind-nginx
lablens record --student-id ada         # record as a particular student
lablens record --dry-run                # print the options and record nothing
```

| Flag               | What it does                                                                           |
| ------------------ | -------------------------------------------------------------------------------------- |
| `--title`          | The title of the recorded session.                                                     |
| `--lab`            | The lab to record against. Falls back to the server's first lab.                       |
| `--server-url`     | The server to upload to. Falls back to the saved one, then to `http://127.0.0.1:4317`. |
| `--token`          | The bearer token. Falls back to `$LABLENS_TOKEN`, then to the saved one.               |
| `--student-id`     | The identity to record as. Falls back to `$LABLENS_STUDENT_ID`, then to the saved one. |
| `--no-ai`          | Record and upload, but never send anything to an AI provider.                          |
| `--assume-consent` | Skip the consent prompt; use the stored decision.                                      |
| `--dry-run`        | Print the options and exit without recording anything.                                 |

The server authenticates every session endpoint, so an upload needs a token.
Put it in `LABLENS_TOKEN` rather than on the command line, so that it does
not end up in a shell history — or let `lablens init` save it, which is what
the flag precedence is for: **flag → environment → saved config → default**.

Whatever the flags, the session is redacted before it is uploaded. See
[Privacy-preserving redaction](#privacy-preserving-redaction) for what is
detected and how the consent prompt works.

The `Makefile` wraps the same commands for people who prefer `make`:

```bash
make install   # pnpm install
make dev       # pnpm dev
make build     # pnpm build
make test      # pnpm test
make lint      # pnpm lint
make check     # lint + typecheck + test + build
```

## Configuration

Configuration is read from environment variables. Copy the example file to get started:

```bash
cp .env.example .env
```

`.env` is gitignored and must never be committed. API keys are never written into
source, never logged, and never included in error messages or AI reports.

Nothing reads `.env` at runtime — the server and the CLI both read the process
environment — so export the values, or source the file before starting them:

```bash
set -a && . ./.env && set +a
```

### Which variables you actually need

| You are…               | You need                                            | Where to get it                                         |
| ---------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| Running the server     | `LABLENS_STUDENT_TOKEN`, `LABLENS_INSTRUCTOR_TOKEN` | Generate your own — see below                           |
| Using the AI features  | `PUKU_AI_API_KEY`                                   | Your Puku AI dashboard, under API keys                  |
| Recording from the CLI | A server URL and token                              | The values your instructor gives you, or `lablens init` |
| Running the demo       | Nothing                                             | `pnpm dev` then `lablens seed` works out of the box     |

**The two bearer tokens are not provided by anyone.** The server refuses to
start without them, and they are the only thing standing between an
unauthorised client and a student's session. Generate a fresh pair:

```bash
openssl rand -hex 32   # use for LABLENS_STUDENT_TOKEN
openssl rand -hex 32   # use for LABLENS_INSTRUCTOR_TOKEN
```

The student token goes to students; the instructor token goes to you. Never
reuse one for the other, and never commit either.

**`PUKU_AI_API_KEY` is optional.** Without it the server still starts, the
mentor falls back to its mechanical rules, and reports are written by the
verification path rather than by a model. Every AI-backed feature reports
itself as unavailable rather than failing silently. Get the key from your
Puku AI account; it is sent as `Authorization: Token <key>`.

**Everything else has a working default.** The model routing variables only
matter if you want to change which model handles which task, and the
`LABLENS_*` tuning variables rarely need touching.

### Every variable

| Variable                           | Purpose                                | Default                      |
| ---------------------------------- | -------------------------------------- | ---------------------------- |
| `PUKU_AI_BASE_URL`                 | Puku AI API root URL                   | `https://api.puq.ai`         |
| `PUKU_AI_API_KEY`                  | Puku AI API key                        | _(required for AI features)_ |
| `PUKU_AI_MODEL_CLASSIFY_EVENT`     | Model for event classification         | `puku-2.7`                   |
| `PUKU_AI_MODEL_GENERATE_HINT`      | Model for hints                        | `puku-2.8`                   |
| `PUKU_AI_MODEL_ROOT_CAUSE`         | Model for root-cause analysis          | `opus-4.8`                   |
| `PUKU_AI_MODEL_WRITE_REPORT`       | Model for the final report             | `opus-4.8`                   |
| `PUKU_AI_MODEL_LEARNED_REFLECTION` | Model for the "What I learned" section | `puku-2.8`                   |
| `PUKU_AI_MODEL_SUMMARIZE_STEP`     | Model for step summaries               | `puku-2.7`                   |
| `PUKU_AI_MODEL_DRIFT_ANALYSIS`     | Model for drift explanations           | `puku-2.8`                   |
| `PUKU_AI_FALLBACK`                 | Fallback chains per task               | _(none)_                     |
| `PUKU_AI_MODEL_OVERRIDES`          | Per-model code and timeout overrides   | _(none)_                     |
| `PUKU_AI_TIMEOUT_MS`               | Default request timeout                | `60000`                      |
| `PUKU_AI_MAX_RETRIES`              | Extra attempts after the first         | `2`                          |
| `PUKU_AI_RETRY_INITIAL_DELAY_MS`   | First backoff delay                    | `500`                        |
| `PUKU_AI_RETRY_MAX_DELAY_MS`       | Backoff delay ceiling                  | `30000`                      |
| `PUKU_AI_RETRY_BACKOFF_FACTOR`     | Backoff multiplier                     | `2`                          |
| `PUKU_AI_DISCOVER_PRICING`         | Look up prices from `GET /v1/models`   | `true`                       |
| `LABLENS_SERVER_HOST`              | API bind address                       | `127.0.0.1`                  |
| `LABLENS_SERVER_PORT`              | API port                               | `4317`                       |
| `LABLENS_LOG_LEVEL`                | Server log level                       | `info`                       |
| `LABLENS_DATABASE_PATH`            | SQLite file path                       | `./data/lablens.sqlite`      |
| `LABLENS_STUDENT_TOKEN`            | Bearer token for the student role      | _(required)_                 |
| `LABLENS_INSTRUCTOR_TOKEN`         | Bearer token for instructor role       | _(required)_                 |
| `LABLENS_RATE_LIMIT_MAX`           | Requests per client per window         | `300`                        |
| `LABLENS_RATE_LIMIT_WINDOW_MS`     | Rate-limit window length               | `60000`                      |
| `LABLENS_DOCS_ROUTE_PREFIX`        | Swagger UI route prefix                | `/docs`                      |
| `LABLENS_WEB_PORT`                 | Dashboard dev-server port              | `5173`                       |
| `VITE_API_BASE_URL`                | API base URL used by the dashboard     | `http://127.0.0.1:4317`      |

## Scripts

| Script                                    | What it does                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm dev`                                | Runs the API server and Vite dev server together.                                        |
| `pnpm build`                              | Builds `@lablens/shared` first, then every other workspace in dependency order.          |
| `pnpm test`                               | Runs the vitest suite across all non-UI logic, including the redaction corpus scorecard. |
| `pnpm lint`                               | ESLint with type-aware rules; warnings fail the run.                                     |
| `pnpm typecheck`                          | `tsc --noEmit` per workspace.                                                            |
| `pnpm format` / `pnpm format:check`       | Prettier write / check.                                                                  |
| `pnpm clean`                              | Removes `dist`, `build` and `coverage` directories.                                      |
| `pnpm --filter @lablens/server seed:demo` | Loads the demo classroom into the database, so a fresh install is not empty.             |
| `pnpm --filter @lablens/server eval`      | Runs the evaluation harness and writes `docs/eval-results.md`.                           |
| `docker compose up --build`               | Runs the server and the dashboard as containers.                                         |
| `docker compose down`                     | Stops them and removes the containers, keeping the data volume.                          |

## Testing

Vitest covers all non-UI logic: zod schemas, CLI argument parsing, configuration
loading, the SQLite query layer, the migration runner, the seed data, and the server's
REST routes. UI components are excluded by design.

```bash
pnpm test              # single run
pnpm test:watch        # watch mode
pnpm test -- --coverage
```

## Cross-platform notes

- All process spawning goes through Node's `child_process` API, not a shell.
- Path handling uses `node:path` rather than string concatenation.
- `scripts/dev.mjs` and `scripts/clean.mjs` use `node:fs` only — no `rm -rf`, no
  bash-isms — so they behave the same on Windows, macOS and Linux.
- The SQLite file, `data/` directory and all `.sqlite` files are gitignored.

## Project layout

```
lablens/
├── apps/
│   ├── server/          # Fastify + SQLite API
│   │   └── src/
│   │       ├── ai/      # AI service composition and routes
│   │       ├── db/      # migrations, repository, seed data, usage store
│   │       ├── mentor/  # triage, hint ladder, context, and the engine
│   │       ├── drift/   # normalization, alignment, safety, and the analyser
│   │       └── eval/    # corpus, harness, hint fixtures, judge, and the CLI
│   │   └── Dockerfile    # the server image
│   └── web/             # React + Vite + Tailwind dashboard
├── packages/
│   ├── shared/          # zod schemas + shared types
│   │   └── src/
│   │       ├── domain.ts    # Lab, Step, Session, Event, Annotation, Report
│   │       └── redaction/   # detectors, masker, consent, and the corpus
│   ├── ai/              # Puku AI client, router, and prompt library
│   │   ├── prompts/     # versioned prompt files (<task>.v<n>.txt)
│   │   └── src/
│   │       ├── client.ts     # streaming, timeouts, retries, cancellation
│   │       ├── config.ts     # model registry and task routing
│   │       ├── prompts.ts    # the versioned prompt library
│   │       ├── router.ts     # task -> model, fallback chain, usage
│   │       ├── structured.ts # JSON extraction, validation, repair
│   │       └── usage.ts      # token, latency, and cost records
│   └── cli/             # `lablens` command-line recorder
│       └── src/
│           ├── index.ts     # argument parsing
│           ├── recorder.ts  # redaction, consent, and the AI permission
│           ├── config.ts    # the saved server, token, and settings
│           ├── init.ts      # the onboarding flow
│           ├── doctor.ts    # the diagnostics
│           ├── errors.ts    # the messages a person can act on
│           ├── seed.ts      # the demo classroom seed client
│           └── upload.ts    # the redacted upload
├── .github/workflows/   # the CI workflow
├── scripts/             # dev orchestration and cleanup helpers
├── docs/
│   └── eval-results.md  # the recorded evaluation run
├── Makefile
├── eslint.config.js
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── LICENSE
├── SECURITY.md
└── vitest.config.ts
```

---

## Security

Report a vulnerability through GitHub's private reporting, not a public
issue — see [SECURITY.md](SECURITY.md) for how, and for what to do about an
API key that has been committed by accident.

**Never commit an API key, a token, a password, or a private key.** The
repository ships [`.env.example`](.env.example), which holds placeholders
only; copy it to `.env`, fill it in, and leave it there.

## License

MIT — see [LICENSE](LICENSE).

The CLI package carries its own copy of the same license, so it can be
published to npm independently.
