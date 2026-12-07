# Security policy

## Supported versions

LabLens is a pre-1.0 teaching tool. Fixes land on the `main` branch and are
released from there.

| Version | Supported |
| ------- | --------- |
| `main`  | ✅        |

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private reporting instead:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the problem, the version or commit you tested, and the steps to
   reproduce it.

If private reporting is unavailable to you, open an issue that says only
"security report available on request" with no details, and the maintainer
will arrange a private channel.

### What to include

- What an attacker can do, and what they need in order to do it.
- The exact request, command, or configuration that triggers it.
- The impact: whose data, and how much of it.
- Whether you have found a way to exploit it beyond the original report.

### What to expect

- An acknowledgement within a few days.
- A fix, or an explanation of why the behaviour is intended, once the report
  has been confirmed.
- Credit in the release notes, if you want it.

## Never commit a secret

This is the single rule that matters most for anyone contributing.

**No API key, access token, password, private key, or bearer token belongs in
this repository.** Not in source code, not in a test fixture, not in a
configuration file, not in a commit message.

### Where secrets belong

| Secret                         | Where it goes                                                       |
| ------------------------------ | ------------------------------------------------------------------- |
| `PUKU_AI_API_KEY`              | Your shell environment, or a local `.env` file, which is gitignored |
| `LABLENS_STUDENT_TOKEN`        | The same                                                            |
| `LABLENS_INSTRUCTOR_TOKEN`     | The same                                                            |
| Any private key or certificate | Outside the repository entirely                                     |

The repository ships `.env.example`, which holds **placeholders only**. Copy it
to `.env` and fill in the real values there:

```bash
cp .env.example .env
```

`.env` is in `.gitignore`. Nothing reads it at runtime — the server and the
CLI read the process environment — so export the values, or source the file
yourself before starting them.

### Secrets that must never appear in a commit

- **Puku AI API keys.** These are sent as `Authorization: Token <key>`. The
  server refuses to start its AI endpoints without one; the mentor falls back
  to its mechanical rules and the reports are written by the verification path
  instead.
- **The two LabLens bearer tokens.** The server refuses to start without them,
  and anyone holding one can read sessions.
- **AWS keys, GitHub tokens, database URLs, private keys.** The redaction
  module in `packages/shared/src/redaction/` recognises these shapes when they
  appear in a _recorded terminal transcript_, but it cannot protect a file you
  commit by hand.

### Writing a test that needs a credential

Use a fixture that is obviously fake and cannot be mistaken for a real
credential. The repository uses these conventions:

- `AKIAIOSFODNN7EXAMPLE` — the AWS documentation placeholder.
- `ghp_16CharactersOfNoise0123456789abcdEFGH` — a self-describing dummy.

Never use a value copied from a real account, even a throwaway one. A
credential that was ever valid should be treated as leaked.

## What LabLens already does

These are the protections in place, so a report is more likely to be about
something they do not cover:

- **Authorisation is per session.** A student token grants a role, not a
  person. A session is claimed by the first identity that writes to it, and
  every student-facing route checks that claim.
- **Input is validated at the route.** Session and lab ids are constrained to
  a safe character set, and every one of them has a minimum length, so an
  empty or traversal-shaped id is rejected rather than reaching the database.
- **The server creates its own temporary files.** A report PDF is written into
  a directory the server made, under a name the server chose. A caller cannot
  choose a path.
- **CORS is an explicit allow-list.** An unlisted origin is not reflected, and
  request bodies have a size limit.
- **Credentials are redacted before anything leaves the machine.** The
  recorder replaces credential-shaped text with placeholders, and the offline
  queue is written _after_ redaction.
- **Tokens are not written to the log.** The `Authorization` header is
  redacted before a log line is written.

## Known limitations

The gaps are written down in full in
[`docs/KNOWN-LIMITATIONS.md`](docs/KNOWN-LIMITATIONS.md). The two that matter
most for a security review:

- **Identity is self-asserted.** A client that sends somebody else's
  `x-lablens-student-id` header is believed, because the server has no way to
  tell that the header is a lie. Per-student credentials would fix it.
- **There is no multi-user authentication.** The two tokens are static, and
  there is no login, no expiry, and no revocation list short of restarting the
  server. LabLens is a classroom tool, not a multi-tenant service.
