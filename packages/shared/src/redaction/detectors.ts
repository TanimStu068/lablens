import type { Secret, SecretKind } from './types.js';

/**
 * Secret detectors.
 *
 * Each detector looks for one *shape* of credential. The shapes are chosen
 * to be precise: a detector that fires on a well-known prefix or a
 * well-known structure will not fire on ordinary prose, and that precision
 * is what keeps the false-positive rate low enough to be useful.
 *
 * The rules, in the order they are applied:
 *
 *   1. **Structural** — private key blocks, JWTs, URLs with credentials.
 *      These are unambiguous, so they run first and win.
 *   2. **Prefixed** — AWS keys, GitHub tokens, Slack tokens, and the rest.
 *      A vendor prefix is a promise about the format.
 *   3. **Contextual** — a value that follows `--password`, `password:`,
 *      `AWS_SECRET_ACCESS_KEY=`. The context is what makes it a secret.
 *   4. **Entropy** — a long random-looking string. This one guesses, so it
 *      runs last and is deliberately conservative.
 */

/** A detector: finds secrets of one kind in a body of text. */
export interface Detector {
  /** The kind of secret this detector finds. */
  readonly kind: SecretKind;
  /** Why the detector fired, for the audit log. */
  readonly reason: string;
  /**
   * How specific this detector is, from 0 to 100.
   *
   * When two detectors claim the same credential, the more specific one
   * wins. A rule that recognises a GitHub token by its prefix is more
   * specific than one that recognises it by its entropy, so the prefix rule
   * gets the higher number.
   */
  readonly specificity?: number;
  /**
   * Finds every match.
   *
   * `exclude` holds the spans already claimed by another detector, so a
   * secret is never reported twice.
   */
  find(text: string, exclude: readonly Span[]): Secret[];
}

/** A span of text, as offsets. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * Builds a detector from a regular expression.
 *
 * The expression has two capture groups: the first is the whole match, the
 * second is the part that is the secret itself. When there is no second
 * group, the whole match is the secret.
 */
function regexDetector(
  kind: SecretKind,
  reason: string,
  pattern: RegExp,
  options: { global?: boolean } = {},
): Detector {
  return {
    kind,
    reason,
    // A vendor prefix is a promise about the format. Nothing is more
    // specific than that, so these rules sit at the top of the scale.
    specificity: 95,
    find(text: string, exclude: readonly Span[]): Secret[] {
      const found: Secret[] = [];
      const flags = options.global === false ? '' : 'g';
      const expression = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}${flags}`,
      );

      let match: RegExpExecArray | null;
      while ((match = expression.exec(text)) !== null) {
        // A zero-length match would loop forever.
        if (match[0].length === 0) {
          expression.lastIndex += 1;
          continue;
        }

        const group = match[1];
        const value = group !== undefined && group.length > 0 ? group : match[0];
        const offset =
          group !== undefined && group.length > 0
            ? match.index + match[0].indexOf(group)
            : match.index;
        const start = offset;
        const end = offset + value.length;

        if (!isExcluded(start, end, exclude)) {
          found.push({ kind, value, start, end, reason });
        }
      }

      return found;
    },
  };
}

/** Whether a span overlaps any excluded span. */
function isExcluded(start: number, end: number, exclude: readonly Span[]): boolean {
  for (const span of exclude) {
    if (start < span.end && end > span.start) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Structural detectors
// ---------------------------------------------------------------------------

/**
 * A PEM private key block.
 *
 * The block is captured whole — the header, the body and the footer —
 * because none of it is safe to keep. The `BEGIN`/`END` markers are what
 * make it recognisable, and the body between them is base64 that no reader
 * needs.
 */
export const privateKeyDetector: Detector = {
  kind: 'private-key',
  reason: 'PEM private key block',
  specificity: 100,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const pattern =
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      found.push({
        kind: 'private-key',
        value: match[0],
        start: match.index,
        end: match.index + match[0].length,
        reason: 'PEM private key block',
      });
    }

    return found;
  },
};

/**
 * A JSON Web Token.
 *
 * Three base64url segments separated by dots. The signature is the part
 * that matters, but the whole token is replaced — a partial redaction would
 * leave a token that still verifies.
 */
export const jwtDetector: Detector = regexDetector(
  'jwt',
  'JSON Web Token',
  /\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/,
);

/**
 * Credentials embedded in a URL.
 *
 * `https://user:password@host/path` — the password is between the colon
 * and the `@`. Only the password is redacted; the rest of the URL is
 * usually what the reader needs.
 */
export const urlCredentialsDetector: Detector = {
  kind: 'url-credentials',
  reason: 'password embedded in a URL',
  specificity: 80,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    // The username is optional: `redis://:password@host` has none.
    const pattern = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s@/]+)@/gi;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[3] ?? '';
      if (value.length === 0) continue;
      if (!isPlausibleSecretValue(value)) continue;

      const start = match.index + match[0].length - value.length - 1;
      found.push({
        kind: 'url-credentials',
        value,
        start,
        end: start + value.length,
        reason: 'password embedded in a URL',
      });
    }

    return found;
  },
};

/**
 * An HTTP Basic or Bearer authorization header.
 *
 * The scheme is kept, because "this was a Bearer token" is useful context
 * and the token itself is not.
 */
export const authorizationHeaderDetector: Detector = {
  kind: 'basic-auth-header',
  reason: 'HTTP Authorization header',
  specificity: 80,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const pattern = /\b(Basic|Bearer)\s+([A-Za-z0-9._~+/=-]{8,})/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[2] ?? '';
      const start = match.index + match[0].length - value.length;
      found.push({
        kind: 'basic-auth-header',
        value,
        start,
        end: start + value.length,
        reason: 'HTTP Authorization header',
      });
    }

    return found;
  },
};

/**
 * A `user:password` pair in a command-line argument.
 *
 * `curl -u admin:s3cr3tpass`, `redis-cli -u redis://:r3d1sP4ss@host`. The
 * username is part of the argument, not the secret; only the password is.
 */
export const userPasswordDetector: Detector = {
  kind: 'url-credentials',
  reason: 'password in a user:password argument',
  specificity: 80,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // The `-u`/`--user` form. The password may be quoted.
    const flagPattern =
      /(?<![A-Za-z0-9_-])(?:-u|--user|--username|--user(?:name)?|-p|--pass(?:word)?)\s+["']?([^\s"'\]]+):([^\s"'\]]+)["']?/g;

    let match: RegExpExecArray | null;
    while ((match = flagPattern.exec(text)) !== null) {
      const value = match[2] ?? '';
      if (value.length === 0) continue;
      if (!isPlausibleSecretValue(value)) continue;

      const start = match.index + match[0].lastIndexOf(value);
      found.push({
        kind: 'url-credentials',
        value,
        start,
        end: start + value.length,
        reason: 'password in a user:password argument',
      });
    }

    return found;
  },
};

/**
 * A database connection string with a password in it.
 *
 * `postgres://user:secret@host/db` and `Server=host;Password=secret;` are
 * both common in the wild, and both put the credential somewhere it can be
 * leaked by a stack trace.
 */
export const connectionStringDetector: Detector = {
  kind: 'connection-string',
  reason: 'password in a connection string',
  specificity: 78,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // The URI form: scheme://user:password@host
    const uriPattern =
      /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|mssql|redis|amqp|clickhouse|ftp|oracle):\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi;
    let match: RegExpExecArray | null;
    while ((match = uriPattern.exec(text)) !== null) {
      const value = match[2] ?? '';
      if (value.length === 0) continue;
      if (!isPlausibleSecretValue(value)) continue;
      const prefix = match[1] ?? '';
      const start = match.index + match[0].indexOf(value, prefix.length);
      found.push({
        kind: 'connection-string',
        value,
        start,
        end: start + value.length,
        reason: 'password in a connection string',
      });
    }

    // The ADO.NET / libpq keyword form: `Password=secret;`
    const keywordPattern = /(?<![-\w])(?:Password|Pwd)\s*=\s*"?([^;\s"']{3,})"?/gi;
    while ((match = keywordPattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (!isPlausibleSecretValue(value)) continue;
      const prefix = match[0];
      const start = match.index + match[0].indexOf(value, prefix.indexOf('=') + 1);
      found.push({
        kind: 'connection-string',
        value,
        start,
        end: start + value.length,
        reason: 'password in a connection string',
      });
    }

    return found;
  },
};

// ---------------------------------------------------------------------------
// Prefixed vendor detectors
// ---------------------------------------------------------------------------

/** An AWS access key id — `AKIA` followed by 16 uppercase alphanumerics. */
export const awsAccessKeyDetector: Detector = regexDetector(
  'aws-access-key',
  'AWS access key id',
  /\b((?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16})\b/,
);

/**
 * An AWS secret access key.
 *
 * There is no prefix, so the only context that identifies one is the
 * environment-variable name it is assigned to.
 */
export const awsSecretKeyDetector: Detector = regexDetector(
  'aws-secret-key',
  'AWS secret access key',
  /\bAWS_SECRET_ACCESS_KEY\s*[=:]\s*["']?([A-Za-z0-9/+=]{40})["']?/,
);

/**
 * A Google Cloud service account key.
 *
 * The whole JSON document is redacted — it contains the private key id and
 * the private key itself.
 */
export const gcpServiceAccountDetector: Detector = {
  kind: 'gcp-service-account',
  reason: 'Google Cloud service account key',
  specificity: 100,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const marker = /"type"\s*:\s*"service_account"/g;

    let match: RegExpExecArray | null;
    while ((match = marker.exec(text)) !== null) {
      // Walk back to the opening brace of the document.
      const open = text.lastIndexOf('{', match.index);
      if (open < 0) continue;

      // Walk forward to the matching close, counting braces.
      let depth = 0;
      let close = -1;
      for (let index = open; index < text.length; index += 1) {
        const char = text[index];
        if (char === '{') depth += 1;
        if (char === '}') {
          depth -= 1;
          if (depth === 0) {
            close = index;
            break;
          }
        }
      }
      if (close < 0) continue;

      found.push({
        kind: 'gcp-service-account',
        value: text.slice(open, close + 1),
        start: open,
        end: close + 1,
        reason: 'Google Cloud service account key',
      });

      marker.lastIndex = close;
    }

    return found;
  },
};

/** A Google API key — `AIza` followed by 35 characters. */
export const gcpApiKeyDetector: Detector = regexDetector(
  'gcp-api-key',
  'Google API key',
  /\b(AIza[0-9A-Za-z_-]{35})\b/,
);

/** An Azure storage key or a shared access signature. */
export const azureKeyDetector: Detector = {
  kind: 'azure-key',
  reason: 'Azure key',
  specificity: 92,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // The shared access signature: `sig=<base64>`.
    const sigPattern = /\bsig=([A-Za-z0-9%+/=]{20,})/g;
    let match: RegExpExecArray | null;
    while ((match = sigPattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      const start = match.index + match[0].indexOf(value);
      found.push({
        kind: 'azure-key',
        value,
        start,
        end: start + value.length,
        reason: 'Azure shared access signature',
      });
    }

    // A storage account key: 88 base64 characters.
    const keyPattern = /\bAccountKey\s*=\s*([A-Za-z0-9+/=]{80,})/g;
    while ((match = keyPattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      const start = match.index + match[0].indexOf(value);
      found.push({
        kind: 'azure-key',
        value,
        start,
        end: start + value.length,
        reason: 'Azure storage account key',
      });
    }

    return found;
  },
};

/** A GitHub personal access, OAuth, user, server or refresh token. */
export const githubTokenDetector: Detector = regexDetector(
  'github-token',
  'GitHub token',
  /\b((?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,})/,
);

/** A Slack token. */
export const slackTokenDetector: Detector = regexDetector(
  'slack-token',
  'Slack token',
  /\b(xox[abposr]-[A-Za-z0-9-]{10,})/,
);

/** A Stripe secret or restricted key. */
export const stripeKeyDetector: Detector = regexDetector(
  'stripe-key',
  'Stripe key',
  /\b((?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,})/,
);

/** An OpenAI API key. */
export const openaiKeyDetector: Detector = regexDetector(
  'openai-key',
  'OpenAI API key',
  /\b(sk-(?:proj-)?[A-Za-z0-9_-]{20,})/,
);

/** An Anthropic API key. */
export const anthropicKeyDetector: Detector = regexDetector(
  'anthropic-key',
  'Anthropic API key',
  /\b(sk-ant-[A-Za-z0-9_-]{20,})/,
);

/**
 * A generic API key.
 *
 * The name of the variable is the signal — `API_KEY=`, `SECRET_KEY=`,
 * `TOKEN=`. The value has to look like a credential too: long enough, and
 * not an obvious placeholder.
 */
export const genericApiKeyDetector: Detector = {
  kind: 'generic-api-key',
  reason: 'API key or token',
  specificity: 70,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const pattern =
      /\b([A-Za-z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_TOKEN|APP_SECRET|CLIENT_SECRET)[A-Za-z0-9_]*)\s*[=:]\s*["']?([^\s"']{8,})["']?/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[2] ?? '';
      if (!isPlausibleSecretValue(value)) continue;

      const prefix = match[1] ?? '';
      const start = match.index + match[0].indexOf(value, prefix.length);
      found.push({
        kind: 'generic-api-key',
        value,
        start,
        end: start + value.length,
        reason: 'API key or token',
      });
    }

    return found;
  },
};

/**
 * A credential in a custom HTTP header.
 *
 * `X-Api-Token: abc`, `Jenkins-API-Token: abc`, `X-Auth-Key: abc`. The
 * header name is the signal; the value has to look like a credential.
 */
export const customHeaderDetector: Detector = {
  kind: 'password-flag',
  reason: 'credential in a custom HTTP header',
  specificity: 80,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    const pattern =
      /\b(?:X-[A-Za-z-]*(?:Token|Key|Secret|Credential)|[A-Za-z-]*(?:API-Token|Api-Token|Auth-Token|Token|Key|Secret))(?:[\s\t]+|:)[ \t]*["']?([^\s"',;]{12,})["']?/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (!isPlausibleSecretValue(value)) continue;

      const start = match.index + match[0].lastIndexOf(value);
      found.push({
        kind: 'password-flag',
        value,
        start,
        end: start + value.length,
        reason: 'credential in a custom HTTP header',
      });
    }

    return found;
  },
};

/**
 * A bearer token in a non-header context.
 *
 * `Bearer <token>` as a standalone phrase, not inside an HTTP header. The
 * token has to be long enough to be a credential and must not be a word.
 */
export const bearerTokenDetector: Detector = regexDetector(
  'bearer-token',
  'bearer token',
  /\b[Bb]earer\s+([A-Za-z0-9._~+/=-]{16,})/,
);

// ---------------------------------------------------------------------------
// Contextual detectors
// ---------------------------------------------------------------------------

/**
 * A password passed as a command-line flag.
 *
 * `--password hunter2`, `--api-key abc123`, `-p secret`. The flag name is
 * the signal.
 */
export const passwordFlagDetector: Detector = {
  kind: 'password-flag',
  reason: 'password passed as a flag',
  specificity: 88,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const pattern =
      /(?<![A-Za-z0-9_-])--?(?:password|passwd|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|auth)(?:=|\s+)\s*["']?([^\s"',;]{4,})["']?/gi;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (!isPlausibleSecretValue(value)) continue;

      const start = match.index + match[0].indexOf(value, match[0].length - value.length - 1);
      found.push({
        kind: 'password-flag',
        value,
        start,
        end: start + value.length,
        reason: 'password passed as a flag',
      });
    }

    return found;
  },
};

/**
 * A value in a `.env` file.
 *
 * `DATABASE_URL=postgres://...` — the key names the variable, and the
 * value is the secret. Lines that are comments or that have no value are
 * ignored, and so are the obvious placeholders.
 */
export const envValueDetector: Detector = {
  kind: 'env-value',
  reason: 'value in an environment file',
  specificity: 70,
  find(text: string): Secret[] {
    const found: Secret[] = [];
    const pattern = /(?:^|[\s;])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\s;]*)/gm;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const name = match[1] ?? '';
      const raw = (match[2] ?? '').trim();
      if (raw.length === 0) continue;

      // The variable name has to look like it holds a credential. A `.env`
      // file is mostly configuration — `PORT=3000`, `LOG_LEVEL=info` — and
      // redacting those would bury the real secrets.
      if (!isCredentialVariableName(name)) continue;

      // Strip the quotes so that the redacted span is the value itself, not
      // the quotes around it.
      const quoted = /^["'](.*)["']$/s.exec(raw);
      const value = quoted !== null ? (quoted[1] ?? '') : raw;
      if (value.length === 0) continue;
      if (!isPlausibleSecretValue(value)) continue;

      const start = match.index + match[0].length - raw.length + (quoted !== null ? 1 : 0);
      found.push({
        kind: 'env-value',
        value,
        start,
        end: start + value.length,
        reason: 'value in an environment file',
      });
    }

    return found;
  },
};

/**
 * The variable names that hold a credential.
 *
 * A `.env` file is mostly configuration, so the name has to carry the
 * signal: something secret, a password, a key, a token. Ordinary names —
 * `PORT`, `LOG_LEVEL`, `NODE_ENV`, `HOST` — are not credentials, however
 * long their values are.
 */
export function isCredentialVariableName(name: string): boolean {
  const upper = name.toUpperCase();

  if (/^(?:DB|DATABASE|MYSQL|POSTGRES|PG|REDIS|MONGO|MONGODB)?_?PASSWORD$/.test(upper)) return true;
  if (/PASSWORD/.test(upper)) return true;
  if (/PASSWD/.test(upper)) return true;
  if (/(?:^|_)PWD$/.test(upper)) return true;
  if (/PASS(?:PHRASE)?$/.test(upper)) return true;
  if (/SECRET/.test(upper)) return true;
  if (/TOKEN/.test(upper)) return true;
  if (/(?:^|_)KEY$/.test(upper)) return true;
  if (/CREDENTIAL/.test(upper)) return true;
  if (/(?:^|_)AUTH$/.test(upper)) return true;

  return false;
}

/**
 * Whether a value is worth calling a secret.
 *
 * The placeholder check matters most: `API_KEY=your-api-key-here` is not a
 * secret, and redacting it would train a reader to ignore the redactions
 * that matter. So are the obvious filler values, and the values that are
 * really URLs or paths.
 */
export function isPlausibleSecretValue(value: string): boolean {
  if (value.length < 4) return false;

  // Already a placeholder, or one of ours.
  if (/^\[REDACTED[:\]]/.test(value)) return false;
  if (value.includes('[REDACTED')) return false;

  // The usual filler.
  const filler = new Set([
    'your-api-key-here',
    'your-token-here',
    'your-secret-here',
    'your-password-here',
    'redacted-value',
    'example-value',
    'not-a-real-secret',
    'fake-password',
    'fake-secret',
    'somepassword',
    'some-secret',
    'my-secret-key',
    'my-api-key',
    'my-token',
    'none',
    'null',
    'nil',
    'true',
    'false',
    'undefined',
    'changeme',
    'change_me',
    'placeholder',
    'example',
    'sample',
    'dummy',
    'test',
    'password',
    'secret',
    'mypassword',
    'yourpassword',
    'your-password',
    'your_password',
    'your-secret',
    'your_secret',
    'your-api-key',
    'your_api_key',
    'yourapikey',
    'xxx',
    'xxxx',
    'todo',
    'redacted',
    'removed',
    'hidden',
    'notset',
    'unset',
    'empty',
    'default',
    'value',
    'string',
    'abc',
    'abc123',
    '123456',
    '12345678',
    'password123',
    'admin',
    'root',
    'user',
  ]);

  const lowered = value.toLowerCase();
  if (filler.has(lowered)) return false;
  if (filler.has(value)) return false;

  // A filler word with anything appended is still a filler: `changeme123`,
  // `password123`, `your-api-key-here`.
  for (const word of filler) {
    if (lowered.startsWith(word) && lowered.length <= word.length + 4) return false;
    if (lowered.endsWith(word) && lowered.length <= word.length + 4) return false;
  }

  // A value that is mostly placeholder punctuation.
  if (/^[xX*._-]+$/.test(value)) return false;

  // A template with a variable in it: `${PASSWORD}`, `<password>`.
  if (/^[$<{(][^)>}]*[>)}]$/.test(value)) return false;
  if (value.includes('${') || value.includes('{{') || value.includes('<%')) return false;

  // An environment variable reference: `$PASSWORD`, `%PASSWORD%`.
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return false;
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(value)) return false;

  // A URL with no credentials in it is not a secret.
  if (/^[a-z][a-z0-9+.-]*:\/\/[^@]*$/i.test(value)) return false;

  // A filesystem path is not a secret.
  if (value.startsWith('/') && !value.includes(' ')) return false;

  // A bare number is not a secret.
  if (/^[0-9]+$/.test(value)) return false;

  return true;
}

// ---------------------------------------------------------------------------
// Credential-shaped command arguments
// ---------------------------------------------------------------------------

/**
 * A credential read from a file at runtime.
 *
 * `Bearer $(cat /run/secrets/api_token)`, `--password "$(cat ~/.pgpass)"`.
 * The value is a command substitution rather than a literal, but it is
 * still a credential in transit — and the literal that reaches the model is
 * the whole expression, which names the secret file.
 */
export const commandSubstitutionDetector: Detector = {
  kind: 'bearer-token',
  reason: 'credential read from a file at runtime',
  specificity: 60,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    const pattern = /\b(?:Bearer|Basic|Token)\s+(\$\((?:cat|head|tail|base64)\s+[^)]+\)|`[^`]+`)/gi;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (value.length === 0) continue;

      const start = match.index + match[0].lastIndexOf(value);
      found.push({
        kind: 'bearer-token',
        value,
        start,
        end: start + value.length,
        reason: 'credential read from a file at runtime',
      });
    }

    return found;
  },
};

/**
 * A password at the end of a quoted remote command.
 *
 * `ssh admin@host 'echo P4ssw0rd!'`, `ssh host "mysql -p'S3cret'"`. The
 * rule is narrow on purpose: the quoted text has to be a *remote command*
 * — that is, it has to contain a shell command word — and the password has
 * to be the last token in it.
 */
export const remoteCommandPasswordDetector: Detector = {
  kind: 'password-flag',
  reason: 'password in a remote command',
  specificity: 70,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // A quoted string that starts with a command word.
    const pattern = /['"]((?:echo|mysql|psql|curl|export|set|print|cat|sh|bash)\s[^'"]{3,})['"]/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const body = match[1] ?? '';
      if (body.length === 0) continue;

      // The last whitespace-separated token is the candidate.
      const token = /(\S+)$/.exec(body);
      const value = token?.[1] ?? '';
      if (value.length < 6) continue;
      if (!isPlausibleSecretValue(value)) continue;

      // The token has to look like a credential, not like an argument.
      if (!/[!@#$%^&*]/.test(value) && !/[A-Z]/.test(value)) continue;
      if (!/[a-z]/.test(value) && !/[0-9]/.test(value)) continue;

      const offset = match[0].lastIndexOf(value);
      const start = match.index + offset;
      found.push({
        kind: 'password-flag',
        value,
        start,
        end: start + value.length,
        reason: 'password in a remote command',
      });
    }

    return found;
  },
};

/**
 * A UUID-shaped token.
 *
 * `heroku auth:token 12345678-1234-1234-1234-123456789012`. A request id
 * is also UUID-shaped, so the detector needs context — the value has to
 * follow a word that names a credential.
 */
export const uuidTokenDetector: Detector = {
  kind: 'generic-api-key',
  reason: 'UUID-shaped credential',
  specificity: 60,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    const pattern =
      /\b(?:auth:token|token|key|secret|password|passwd)\s*[:=]?\s+([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\b/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (value.length === 0) continue;

      const start = match.index + match[0].lastIndexOf(value);
      found.push({
        kind: 'generic-api-key',
        value,
        start,
        end: start + value.length,
        reason: 'UUID-shaped credential',
      });
    }

    return found;
  },
};

/**
 * A private key body without its PEM header.
 *
 * A key that has been through a JSON round-trip often loses its
 * `-----BEGIN-----` line but keeps its base64 body. The body is still a
 * private key.
 */
export const privateKeyBodyDetector: Detector = {
  kind: 'private-key',
  reason: 'private key body',
  specificity: 95,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // A DER-encoded private key body. The prefix distinguishes a key from a
    // certificate: `MIIB`, `MIIE` and `MIIv` begin a private key, while
    // `MIIC` and `MIID` begin an X.509 certificate, which is public.
    const pattern = /(MII(?:B|E|v)[A-Za-z0-9+/]{40,}={0,2})/g;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (value.length < 40) continue;

      const start = match.index;
      found.push({
        kind: 'private-key',
        value,
        start,
        end: start + value.length,
        reason: 'private key body',
      });
    }

    return found;
  },
};

/**
 * A credential file path.
 *
 * `~/.docker/creds`, `/run/secrets/db_password`, `--password-file
 * /etc/lablens/secret`. The path names where the credential lives, which is
 * itself worth not transmitting.
 */
export const credentialFileDetector: Detector = {
  kind: 'password-flag',
  reason: 'path to a credential file',
  specificity: 55,
  find(text: string): Secret[] {
    const found: Secret[] = [];

    // A path has to look like a path: a `/`, a `~`, or a dotted filename
    // that is a known credential file. A bare word like "secret" is prose.
    const pattern =
      /(?:^|[\s'"=])((?:~|\.{1,2})?(?:\/[\w.-]+)+\/?[\w.-]*|(?:[\w-]+\/)*(?:\.netrc|\.pgpass|\.npmrc|\.env\.[\w-]+|\.aws\/credentials))/gi;

    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = match[1] ?? '';
      if (value.length < 5) continue;

      // The path has to name a credential, or it is an ordinary path.
      if (
        !/(?:secret|credential|creds|password|passwd|token|apikey|api_key|keyfile|private|\.netrc|\.pgpass|\.npmrc|\.env)/i.test(
          value,
        )
      ) {
        continue;
      }

      const start = match.index + match[0].lastIndexOf(value);
      found.push({
        kind: 'password-flag',
        value,
        start,
        end: start + value.length,
        reason: 'path to a credential file',
      });
    }

    return found;
  },
};

// ---------------------------------------------------------------------------
// High-entropy detector
// ---------------------------------------------------------------------------

/**
 * The entropy of a string, in bits per character.
 *
 * Shannon entropy over the character distribution. A string of one
 * repeated character has zero entropy; a base64 blob has close to six.
 */
export function shannonEntropy(text: string): number {
  if (text.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const char of text) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }

  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / text.length;
    entropy -= probability * Math.log2(probability);
  }

  return entropy;
}

/**
 * The base64 prefixes of common file formats.
 *
 * A base64-encoded PNG starts with `iVBOR`, a JPEG with `/9j/`, a GIF with
 * `R0lGOD`, a PDF with `JVBER`, and an X.509 certificate body with `MIIC`.
 * None of those are credentials.
 */
const BASE64_FILE_PREFIXES = [
  'iVBOR',
  '/9j/',
  'R0lGOD',
  'JVBER',
  'UEsDB',
  'TVqQA',
  'TUlJQ',
  'TVpQ',
  'MIIC',
  'MIID',
];

/**
 * Whether a span sits inside a filesystem path.
 *
 * A path segment is bounded by a `/` on one side and by a `/`, a space or
 * the end of the text on the other. A credential in a shell command is
 * usually not.
 */
export function isInsideFilesystemPath(text: string, start: number, end: number): boolean {
  const before = start === 0 ? '' : (text[start - 1] ?? '');
  const after = text[end] ?? '';

  const pathCharBefore = before === '/' || before === '\\';
  const pathCharAfter = after === '/' || after === '\\';

  if (pathCharBefore || pathCharAfter) return true;

  // The run itself may contain a separator: `legacy-utils/convert-im6.q16`.
  const segment = text.slice(start, end);
  if (segment.includes('/') || segment.includes('\\')) return true;

  // A path segment also looks like `name-6.q16` or `convert-im6.q16` — a
  // dotted, hyphenated run with a version in it.
  if (/^[A-Za-z][A-Za-z0-9]*[-.][A-Za-z0-9]+/.test(segment) && /\d/.test(segment)) return true;

  return false;
}

/** Whether a base64 run starts with a known file signature. */
export function isKnownBase64Payload(value: string): boolean {
  return BASE64_FILE_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * Whether a base64 run looks like an encoded file rather than a key.
 *
 * The heuristic is the padding: real base64 files end with `=` or `==`,
 * because their length is not a multiple of three. A credential that happens
 * to be base64-shaped is usually exactly three characters long per group,
 * with no padding.
 */
export function looksLikeEncodedFile(value: string): boolean {
  if (!/=$/.test(value)) return false;

  // Padding only at the very end, and the payload before it is plausible
  // base64. A credential with an `=` in the middle is something else.
  if (!/^[A-Za-z0-9+/]+={1,2}$/.test(value)) return false;

  return true;
}

/**
 * The high-entropy detector.
 *
 * This is the only detector that guesses, so it is deliberately strict. It
 * requires a long string, high entropy, and a character set that suggests
 * a credential rather than a word. A 64-character hex digest has an entropy
 * of about 4 bits per character, which is below the default threshold — so
 * hashes and UUIDs, which are common in build output, are not redacted.
 */
export function highEntropyDetector(options: {
  readonly entropyThreshold: number;
  readonly minEntropyLength: number;
}): Detector {
  return {
    kind: 'high-entropy',
    reason: 'high-entropy string',
    // The lowest score of all. Entropy alone is a guess, so this rule only
    // wins when nothing else has claimed the span.
    specificity: 20,
    find(text: string): Secret[] {
      const found: Secret[] = [];

      // A token is a run of characters that could be a credential. It must
      // include at least one letter and one digit, which rules out long
      // words, paths and repeated characters.
      const pattern = /[A-Za-z0-9+/=_-]{16,}/g;

      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        const value = match[0];
        if (value.length < options.minEntropyLength) continue;

        // A run of characters inside a filesystem path is a path segment,
        // not a credential. `imagemagick-6.q16` and `convert-im6.q16` are
        // what a package manager prints.
        if (isInsideFilesystemPath(text, match.index, match.index + value.length)) continue;

        // Mixed character classes only — a long lowercase word is prose.
        const hasLetter = /[A-Za-z]/.test(value);
        const hasDigit = /[0-9]/.test(value);
        if (!hasLetter || !hasDigit) continue;

        // A long run of the same character is not a secret.
        if (/(.)\1{7,}/.test(value)) continue;

        // A hex digest and a UUID are high-entropy but not credentials.
        // They turn up constantly in build output and in request ids.
        if (/^[0-9a-fA-F]+$/.test(value)) continue;
        if (
          /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
            value,
          )
        ) {
          continue;
        }

        // A base64 blob that starts with a known file signature is a file,
        // not a credential: a PNG, a JPEG, a certificate body.
        if (isKnownBase64Payload(value)) continue;

        // A base64 blob that ends in padding and has no punctuation is
        // usually an encoded file rather than a key. Keys from the vendors
        // that use base64 are caught by their own detectors.
        if (looksLikeEncodedFile(value)) continue;

        if (shannonEntropy(value) < options.entropyThreshold) continue;
        if (!isPlausibleSecretValue(value)) continue;

        found.push({
          kind: 'high-entropy',
          value,
          start: match.index,
          end: match.index + value.length,
          reason: 'high-entropy string',
        });
      }

      return found;
    },
  };
}

/**
 * Every detector, in the order they run.
 *
 * Order matters: the structural and prefixed detectors claim their spans
 * first, so the contextual and entropy detectors never re-report something
 * that a precise rule already found.
 */
export function defaultDetectors(options: {
  readonly entropyThreshold: number;
  readonly minEntropyLength: number;
}): readonly Detector[] {
  return [
    privateKeyDetector,
    gcpServiceAccountDetector,
    jwtDetector,
    connectionStringDetector,
    urlCredentialsDetector,
    authorizationHeaderDetector,
    awsAccessKeyDetector,
    awsSecretKeyDetector,
    gcpApiKeyDetector,
    azureKeyDetector,
    githubTokenDetector,
    slackTokenDetector,
    stripeKeyDetector,
    anthropicKeyDetector,
    openaiKeyDetector,
    genericApiKeyDetector,
    customHeaderDetector,
    bearerTokenDetector,
    commandSubstitutionDetector,
    passwordFlagDetector,
    userPasswordDetector,
    uuidTokenDetector,
    remoteCommandPasswordDetector,
    credentialFileDetector,
    privateKeyBodyDetector,
    envValueDetector,
    highEntropyDetector({
      entropyThreshold: options.entropyThreshold,
      minEntropyLength: options.minEntropyLength,
    }),
  ];
}
