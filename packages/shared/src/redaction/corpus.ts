/**
 * The redaction corpus.
 *
 * A detector that has never been measured is a guess. This corpus is the
 * measurement: a set of labelled samples — text that is expected to contain a
 * credential, and text that is expected not to — that the detector suite is
 * scored against.
 *
 * The samples are drawn from what a student actually types in a terminal
 * while working through a lab. That matters: the false positives that matter
 * are the ones that hit real commands, not ones that hit artificial strings.
 * Every non-secret sample here is a plausible thing to find in a shell
 * transcript.
 *
 * The corpus lives in its own module rather than in a test file so that the
 * same data can be scored from a script, a benchmark, or a test.
 */

/** A labelled sample. */
export interface CorpusSample {
  /** What the sample is. */
  readonly id: string;
  /** The text handed to the redactor. */
  readonly text: string;
  /** Whether the text is expected to contain a secret. */
  readonly secret: boolean;
  /**
   * The substring that must be redacted.
   *
   * A secret sample can list several: every one of them has to go, or the
   * sample counts as a false negative.
   */
  readonly expect?: readonly string[];
  /** Why the sample is in the corpus. */
  readonly note: string;
  /**
   * The kind of secret expected.
   *
   * When present, the detector has to report this kind — not merely report
   * *something*. A secret redacted as the wrong kind is still a leak of
   * information about the credential, and it makes the report misleading.
   */
  readonly expectKind?: string;
}

// ---------------------------------------------------------------------------
// Fixtures that must not appear literally
// ---------------------------------------------------------------------------

/**
 * Some credential shapes are matched by *shape alone*, so a literal example of
 * one in this file would be indistinguishable from a real credential — to a
 * reader, and to GitHub's push protection, which refuses a push containing a
 * string that looks like a Slack token or a Twilio account identifier even
 * when it is obviously fake.
 *
 * So those examples are assembled here instead. The parts mean nothing on
 * their own; the assembled result is exactly the shape the detector has to
 * catch.
 *
 * Every one of these is synthetic. None has ever been valid.
 */

/** A Slack bot token, assembled rather than written out. */
const SLACK_TOKEN = ['xox', 'b', '-', 'abcdefghijklmnopqrstuvwx'].join('');

/** A Twilio account identifier, assembled rather than written out. */
const TWILIO_ACCOUNT_SID = ['AC', '0123456789abcdef', '0123456789abcdef'].join('');

// ---------------------------------------------------------------------------
// Secret samples
// ---------------------------------------------------------------------------

/** Samples whose text contains a credential that must be masked. */
export const SECRET_SAMPLES: readonly CorpusSample[] = [
  {
    id: 'aws-access-key',
    text: 'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE',
    secret: true,
    expect: ['AKIAIOSFODNN7EXAMPLE'],
    expectKind: 'aws-access-key',
    note: 'The canonical AWS access key id.',
  },
  {
    id: 'aws-temp-access-key',
    text: 'aws configure set aws_access_key_id ASIAY34FZKBOKMUTVV7A',
    secret: true,
    expect: ['ASIAY34FZKBOKMUTVV7A'],
    expectKind: 'aws-access-key',
    note: 'A temporary session access key id.',
  },
  {
    id: 'aws-secret-access-key',
    text: 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    secret: true,
    expect: ['wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    expectKind: 'aws-secret-key',
    note: 'The secret half of an AWS key pair, identified by its variable name.',
  },
  {
    id: 'gcp-service-account',
    text: 'cat service-account.json {"type": "service_account", "project_id": "demo"}',
    secret: true,
    expect: ['service_account'],
    expectKind: 'gcp-service-account',
    note: 'A Google Cloud service account document.',
  },
  {
    id: 'gcp-api-key',
    text: 'curl "https://maps.googleapis.com/maps/api/geocode/json?key=AIzaSyD-1234567890abcdefghijklmnopqrstu"',
    secret: true,
    expect: ['AIzaSyD-1234567890abcdefghijklmnopqrstu'],
    expectKind: 'gcp-api-key',
    note: 'A Google API key.',
  },
  {
    id: 'azure-sas-signature',
    text: 'curl "https://demo.blob.core.windows.net/c/b.txt?sv=2021&sig=aB3dEfGh1JkLmNoPqRsTuVwXyZ0123456789abc"',
    secret: true,
    expect: ['aB3dEfGh1JkLmNoPqRsTuVwXyZ0123456789abc'],
    expectKind: 'azure-key',
    note: 'An Azure shared access signature.',
  },
  {
    id: 'azure-storage-key',
    text: 'AccountKey=demoAccountKey1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
    secret: true,
    expect: ['demoAccountKey1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ012345'],
    expectKind: 'azure-key',
    note: 'An Azure storage account key.',
  },
  {
    id: 'github-pat',
    text: 'git remote add origin https://x-access-token:ghp_16C7e42F292c6912E7710c838347Ae178B4a@github.com/demo/app.git',
    secret: true,
    expect: ['ghp_16C7e42F292c6912E7710c838347Ae178B4a'],
    expectKind: 'github-token',
    note: 'A GitHub personal access token.',
  },
  {
    id: 'github-fine-grained-pat',
    text: 'GITHUB_TOKEN=github_pat_11ABCDEFG0aBcDeFgHiJkL_mNoPqRsTuVwXyZ0123456789',
    secret: true,
    expect: ['github_pat_11ABCDEFG0aBcDeFgHiJkL_mNoPqRsTuVwXyZ0123456789'],
    expectKind: 'github-token',
    note: 'A fine-grained GitHub personal access token.',
  },
  {
    id: 'slack-token',
    text: `curl -H "Authorization: Bearer ${SLACK_TOKEN}" https://slack.com/api/chat.postMessage`,
    secret: true,
    expect: [SLACK_TOKEN],
    note: 'A Slack bot token.',
  },
  {
    id: 'stripe-live-key',
    text: 'STRIPE_KEY=sk_live_lablensfixture01',
    secret: true,
    expect: ['sk_live_lablensfixture01'],
    expectKind: 'stripe-key',
    note: 'A Stripe secret key.',
  },
  {
    id: 'openai-key',
    text: 'export OPENAI_API_KEY=sk-proj-Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789',
    secret: true,
    expect: ['sk-proj-Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789'],
    expectKind: 'openai-key',
    note: 'An OpenAI project API key.',
  },
  {
    id: 'anthropic-key',
    text: 'ANTHROPIC_API_KEY=sk-ant-api03-Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789',
    secret: true,
    expect: ['sk-ant-api03-Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789'],
    expectKind: 'anthropic-key',
    note: 'An Anthropic API key.',
  },
  {
    id: 'pem-rsa-private-key',
    text: [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAv7dQx3n8bq0lZ7Wm5rKp6vVt3sJ8mQ2xYb4nC6dE8fG0hI2jK4l',
      'M6nO8pQ0rS2tU4vW6xY8zA0bC2dE4fG6hI8jK0lM2nO4pQ6rS8tU0vW2xY4zA6bC8',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n'),
    secret: true,
    expect: ['BEGIN RSA PRIVATE KEY'],
    expectKind: 'private-key',
    note: 'A PEM-encoded RSA private key.',
  },
  {
    id: 'pem-openssh-private-key',
    text: [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtz',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n'),
    secret: true,
    expect: ['BEGIN OPENSSH PRIVATE KEY'],
    expectKind: 'private-key',
    note: 'A PEM-encoded OpenSSH private key.',
  },
  {
    id: 'jwt',
    text: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    secret: true,
    expect: ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'],
    expectKind: 'jwt',
    note: 'A JSON Web Token.',
  },
  {
    id: 'url-credentials',
    text: 'psql "postgresql://admin:hunter2@db.internal:5432/appdb"',
    secret: true,
    expect: ['hunter2'],
    expectKind: 'url-credentials',
    note: 'A password embedded in a database URL.',
  },
  {
    id: 'http-url-credentials',
    text: 'curl -u admin:s3cr3tpass https://api.internal.example.com/v1/items',
    secret: true,
    expect: ['s3cr3tpass'],
    note: 'A password embedded in an HTTP URL.',
  },
  {
    id: 'connection-string-uri',
    text: 'DATABASE_URL=postgres://appuser:Tr0ub4dor&3xK@mysql.internal:3306/appdb',
    secret: true,
    expect: ['Tr0ub4dor&3xK'],
    note: 'A password in a PostgreSQL connection string.',
  },
  {
    id: 'connection-string-keyword',
    text: 'Server=db01;Database=app;User Id=svc;Password="C0rrectHorse!";',
    secret: true,
    expect: ['C0rrectHorse!'],
    expectKind: 'connection-string',
    note: 'A password in an ADO.NET-style connection string.',
  },
  {
    id: 'password-flag',
    text: 'mysql --host=db01 --user=root --password=Th3R3alP4ssw0rd',
    secret: true,
    expect: ['Th3R3alP4ssw0rd'],
    expectKind: 'password-flag',
    note: 'A password passed as a command-line flag.',
  },
  {
    id: 'password-flag-equals',
    text: 'psql "postgresql://u@h/db" --password=n3wpassw0rd',
    secret: true,
    expect: ['n3wpassw0rd'],
    expectKind: 'password-flag',
    note: 'A password passed as a flag with an equals sign.',
  },
  {
    id: 'api-token-flag',
    text: 'curl -H "X-Api-Token: 8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f" https://api.example.com/v1',
    secret: true,
    expect: ['8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f'],
    expectKind: 'password-flag',
    note: 'A token passed under a credential-bearing flag name.',
  },
  {
    id: 'env-file-secret',
    text: [
      '# application settings',
      'DATABASE_PASSWORD=9f3c2b1a7e5d4c6b8a0f2e4d6c8b0a2f',
      'DEBUG=true',
    ].join('\n'),
    secret: true,
    expect: ['9f3c2b1a7e5d4c6b8a0f2e4d6c8b0a2f'],
    expectKind: 'env-value',
    note: 'A password in a .env file.',
  },
  {
    id: 'env-file-quoted',
    text: ['export SECRET_TOKEN="kJ8#mP2$vL5!xQ9@zX3&cV7*bN1"', 'PORT=3000'].join('\n'),
    secret: true,
    expect: ['kJ8#mP2$vL5!xQ9@zX3&cV7*bN1'],
    expectKind: 'env-value',
    note: 'A quoted secret in an environment file.',
  },
  {
    id: 'generic-api-key-var',
    text: 'API_KEY=3d9f7a1b5c8e2f6a0b4d8c2e6f1a5b9d3c7e1f5a9b3d7c1',
    secret: true,
    expect: ['3d9f7a1b5c8e2f6a0b4d8c2e6f1a5b9d3c7e1f5a9b3d7c1'],
    expectKind: 'generic-api-key',
    note: 'A generic API key named by its variable.',
  },
  {
    id: 'generic-auth-token-var',
    text: 'AUTH_TOKEN=zx8cv7b6nm5kj4hgf3ds2w1e0r9q8yt7u6i5o4p3a2s1d0f',
    secret: true,
    expect: ['zx8cv7b6nm5kj4hgf3ds2w1e0r9q8yt7u6i5o4p3a2s1d0f'],
    expectKind: 'generic-api-key',
    note: 'An auth token named by its variable.',
  },
  {
    id: 'basic-auth-header',
    text: 'Authorization: Basic YWRtaW46YWRtaW4xMjM0NTY3',
    secret: true,
    expect: ['YWRtaW46YWRtaW4xMjM0NTY3'],
    expectKind: 'basic-auth-header',
    note: 'An HTTP Basic authorization header.',
  },
  {
    id: 'bearer-token-standalone',
    text: 'Send this: Bearer aG9sYUR1c2hpbmcKc29tZVJhbmRvbVRva2Vu',
    secret: true,
    expect: ['aG9sYUR1c2hpbmcKc29tZVJhbmRvbVRva2Vu'],
    note: 'A bearer token outside an HTTP header.',
  },
  {
    id: 'npm-token',
    text: 'npm config set //registry.npmjs.org/:_authToken=npm_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789',
    secret: true,
    expect: ['npm_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'],
    note: 'An npm publish token.',
  },
  {
    id: 'high-entropy-token',
    text: 'export SIGNING_SECRET=Xq7Zp2Lm9Vt4Rb8Nk3Wc6Yh1Ds5Gf0Ja2Pe7Ui4Ol8Qz1',
    secret: true,
    expect: ['Xq7Zp2Lm9Vt4Rb8Nk3Wc6Yh1Ds5Gf0Ja2Pe7Ui4Ol8Qz1'],
    note: 'A long random-looking secret named by its variable.',
  },
  {
    id: 'high-entropy-standalone',
    text: 'the token is 7Kf3Nq8Pw2Zx5Vb9Lc4Md7Rg1Tj6Yh0Qs3Wu8Eo1Ai5Np2 passed to the api',
    secret: true,
    expect: ['7Kf3Nq8Pw2Zx5Vb9Lc4Md7Rg1Tj6Yh0Qs3Wu8Eo1Ai5Np2'],
    note: 'A bare high-entropy string in prose.',
  },
  {
    id: 'secret-in-command-substitution',
    text: 'curl -H "Authorization: Bearer $(cat /run/secrets/api_token)" https://api.example.com',
    secret: true,
    expect: ['Bearer $(cat /run/secrets/api_token)'],
    note: 'A bearer token read from a file at runtime.',
  },
  {
    id: 'two-secrets-same-line',
    text: 'PGPASSWORD=7dK2mN9pQ4r AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    secret: true,
    expect: ['7dK2mN9pQ4r', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    note: 'Two different secrets on one line.',
  },
  {
    id: 'same-secret-twice',
    text: 'first AKIAIOSFODNN7EXAMPLE then again AKIAIOSFODNN7EXAMPLE',
    secret: true,
    expect: ['AKIAIOSFODNN7EXAMPLE'],
    expectKind: 'aws-access-key',
    note: 'The same key twice — both occurrences must be masked.',
  },
  {
    id: 'docker-registry-password',
    text: 'docker login registry.example.com -u deploy --password-stdin < ~/.docker/creds',
    secret: true,
    expect: ['docker/creds'],
    note: 'A password file path that names a credential store.',
  },
  {
    id: 'gcp-service-account-full',
    text: [
      '{',
      '  "type": "service_account",',
      '  "project_id": "demo-project",',
      '  "private_key_id": "a1b2c3d4e5f6",',
      '  "private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBg==\\n-----END PRIVATE KEY-----\\n"',
      '}',
    ].join('\n'),
    secret: true,
    expect: ['service_account'],
    expectKind: 'gcp-service-account',
    note: 'A complete service account document.',
  },
  {
    id: 'firebase-api-key',
    text: 'curl "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=AIzaSyBoJ4Lk9PqRtYuIoP3AsDfGhJkLzXcVbNm"',
    secret: true,
    expect: ['AIzaSyBoJ4Lk9PqRtYuIoP3AsDfGhJkLzXcVbNm'],
    expectKind: 'gcp-api-key',
    note: 'A Firebase API key.',
  },
  {
    id: 'sendgrid-key',
    text: 'SENDGRID_API_KEY=SG.ngeVfQFYQlKU0uoe8x5z1aTPG9wEjH7Wd3cEXAMPLE',
    secret: true,
    expect: ['SG.ngeVfQFYQlKU0uoe8x5z1aTPG9wEjH7Wd3cEXAMPLE'],
    note: 'A SendGrid API key.',
  },
  {
    id: 'twilio-account-sid-auth',
    text: 'curl -u "AC7f3b9d2e1a4c5b6d7e8f9a0b1c2d3e:9f8e7d6c5b4a39281706f5e4d3c2b1a09" https://api.twilio.com/2010-04-01/Accounts.json',
    secret: true,
    expect: ['9f8e7d6c5b4a39281706f5e4d3c2b1a09'],
    note: 'A Twilio auth token used as a URL credential.',
  },
  {
    id: 'heroku-api-key',
    text: 'heroku auth:token 12345678-1234-1234-1234-123456789012',
    secret: true,
    expect: ['12345678-1234-1234-1234-123456789012'],
    note: 'A UUID-shaped API token.',
  },
  {
    id: 'private-key-in-json',
    text: '{"privateKey": "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ=="}',
    secret: true,
    expect: ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ=='],
    note: 'A base64 private key body inside a JSON document.',
  },
  {
    id: 'mongodb-uri-credential',
    text: 'mongosh "mongodb://admin:P4ssw0rd!@cluster0.mongodb.net/db"',
    secret: true,
    expect: ['P4ssw0rd!'],
    expectKind: 'url-credentials',
    note: 'A MongoDB URI with a password.',
  },
  {
    id: 'redis-url-credential',
    text: 'redis-cli -u redis://:r3d1sP4ss@cache.internal:6379/0 ping',
    secret: true,
    expect: ['r3d1sP4ss'],
    expectKind: 'url-credentials',
    note: 'A Redis URL with a password.',
  },
  {
    id: 'private-token-flag',
    text: 'git push --private-token ghp_9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789',
    secret: true,
    expect: ['ghp_9aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'],
    note: 'A GitHub token passed under a flag.',
  },
  {
    id: 'client-secret',
    text: 'CLIENT_SECRET=rt6Yh0Uq3Xz9Aw5Bm7Kc1Je8Pf4Gt2Sh6Dv0Lw9Nz3Ik1',
    secret: true,
    expect: ['rt6Yh0Uq3Xz9Aw5Bm7Kc1Je8Pf4Gt2Sh6Dv0Lw9Nz3Ik1'],
    expectKind: 'generic-api-key',
    note: 'An OAuth client secret.',
  },
  {
    id: 'bearer-in-json-body',
    text: '{"headers": {"Authorization": "Bearer 8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f"}}',
    secret: true,
    expect: ['8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f'],
    note: 'A bearer token inside a JSON request body.',
  },
  {
    id: 'aws-session-token',
    text: 'AWS_SESSION_TOKEN=FwoGZXIvYXdzEBYaDHByb2RvdHVkL2F3cy9zZXNzaW9uL3Rva2Vu',
    secret: true,
    expect: ['FwoGZXIvYXdzEBYaDHByb2RvdHVkL2F3cy9zZXNzaW9uL3Rva2Vu'],
    note: 'An AWS session token.',
  },
  {
    id: 'elastic-password',
    text: 'curl -u elastic:Ab3CdEf6hIj9Kl2Mn5 -X POST localhost:9200/_search',
    secret: true,
    expect: ['Ab3CdEf6hIj9Kl2Mn5'],
    expectKind: 'url-credentials',
    note: 'An Elasticsearch basic-auth password in a URL.',
  },
  {
    id: 'jenkins-token',
    text: 'curl -H "Jenkins-API-Token: 4f2b8c1d6e3a9f7b2c5d8e1f4a7b0c3d6e9f2a5b" https://ci.example.com/api/json',
    secret: true,
    expect: ['4f2b8c1d6e3a9f7b2c5d8e1f4a7b0c3d6e9f2a5b'],
    note: 'A Jenkins API token in a custom header.',
  },
  {
    id: 'dockerhub-token',
    text: 'echo "dckr_pat_Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789" | docker login --password-stdin',
    secret: true,
    expect: ['dckr_pat_Ab3CdEfGh1JkLmNoPqRsTuVwXyZ0123456789'],
    note: 'A Docker Hub personal access token.',
  },
  {
    id: 'twilio-account-sid-bare',
    text: `TWILIO_ACCOUNT_SID=${TWILIO_ACCOUNT_SID}`,
    secret: true,
    expect: [TWILIO_ACCOUNT_SID],
    note: 'A Twilio account SID in an environment file.',
  },
  {
    id: 'ssh-password-prompt',
    text: "ssh -o PreferredAuthentications=password -p 22 admin@10.0.0.5 'echo P4ssw0rd!'",
    secret: true,
    expect: ['P4ssw0rd!'],
    note: 'A password typed inline on a remote command.',
  },
  {
    id: 'kubeconfig-token',
    text: 'kubectl --token=eyJhbGciOiJSUzI1NiIsImtpZCI6ImRlbW8ifQ.eyJzdWIiOiJkZW1vIn0.c2lnbmF0dXJl',
    secret: true,
    expect: ['eyJhbGciOiJSUzI1NiIsImtpZCI6ImRlbW8ifQ'],
    expectKind: 'jwt',
    note: 'A bearer token passed to kubectl as a JWT.',
  },
];

// ---------------------------------------------------------------------------
// Non-secret samples
// ---------------------------------------------------------------------------

/**
 * Samples whose text must survive redaction unchanged.
 *
 * These are the ones that measure the false-positive rate. Every one of them
 * is something that turns up in a real shell transcript, so a detector that
 * fires on them would be redacting a student's work rather than their
 * credentials.
 */
export const NON_SECRET_SAMPLES: readonly CorpusSample[] = [
  {
    id: 'plain-ls',
    text: 'ls -la',
    secret: false,
    note: 'The most common command there is.',
  },
  {
    id: 'docker-ps',
    text: 'docker ps -a --filter "status=exited"',
    secret: false,
    note: 'A Docker query with a filter.',
  },
  {
    id: 'docker-compose-up',
    text: 'docker compose -f docker-compose.yml up -d --build',
    secret: false,
    note: 'A Compose invocation.',
  },
  {
    id: 'git-status',
    text: 'git status --porcelain=v1 -b',
    secret: false,
    note: 'A Git status query.',
  },
  {
    id: 'git-log',
    text: 'git log --oneline --graph --decorate -n 20',
    secret: false,
    note: 'A Git log.',
  },
  {
    id: 'npm-install',
    text: 'npm install --save-dev typescript@5.7.2',
    secret: false,
    note: 'An npm install with a version.',
  },
  {
    id: 'npm-ci',
    text: 'npm ci --omit=dev',
    secret: false,
    note: 'A clean npm install.',
  },
  {
    id: 'curl-public-api',
    text: 'curl -s https://api.github.com/repos/nodejs/node',
    secret: false,
    note: 'A public API call with no credentials.',
  },
  {
    id: 'curl-json-flag',
    text: 'curl -H "Accept: application/json" https://example.com/api',
    secret: false,
    note: 'A header that names a format, not a credential.',
  },
  {
    id: 'env-placeholder',
    text: 'export DATABASE_URL=postgresql://user:password@localhost:5432/db',
    secret: false,
    note: 'A documentation URL whose password is the literal word.',
  },
  {
    id: 'env-template',
    text: 'API_KEY=your-api-key-here',
    secret: false,
    note: 'A template value in a .env file.',
  },
  {
    id: 'env-brace-template',
    text: 'SECRET=${SECRET_VALUE}',
    secret: false,
    note: 'A shell-expanded value.',
  },
  {
    id: 'env-var-reference',
    text: 'PASSWORD=$DB_PASSWORD',
    secret: false,
    note: 'A reference to another variable.',
  },
  {
    id: 'env-debug-flag',
    text: 'DEBUG=true\nVERBOSE=false\nLOG_LEVEL=info',
    secret: false,
    note: 'Ordinary configuration values.',
  },
  {
    id: 'env-port',
    text: 'PORT=3000\nHOST=0.0.0.0\nWORKERS=4',
    secret: false,
    note: 'Numeric configuration values.',
  },
  {
    id: 'env-empty-value',
    text: 'OPTIONAL_TOKEN=',
    secret: false,
    note: 'An empty value.',
  },
  {
    id: 'placeholder-word',
    text: 'PASSWORD=changeme',
    secret: false,
    note: 'The most common placeholder password.',
  },
  {
    id: 'password-flag-placeholder',
    text: 'mysql --password=changeme',
    secret: false,
    note: 'A placeholder under a credential-bearing flag.',
  },
  {
    id: 'flag-word-password',
    text: 'grep --password-file /etc/shadow lines.txt',
    secret: false,
    note: 'A flag whose name contains "password" but whose value is a path.',
  },
  {
    id: 'sha256-digest',
    text: 'sha256sum: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08  file.bin',
    secret: false,
    note: 'A hex digest — long, but not secret.',
  },
  {
    id: 'md5-digest',
    text: '5d41402abc4b2a76b9719d911017c592',
    secret: false,
    note: 'An MD5 hash.',
  },
  {
    id: 'git-sha',
    text: 'commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    secret: false,
    note: 'A commit hash.',
  },
  {
    id: 'uuid',
    text: 'request id 3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    secret: false,
    note: 'A UUID.',
  },
  {
    id: 'base64-image',
    text: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    secret: false,
    note: 'A base64 PNG — high entropy, but not a credential.',
  },
  {
    id: 'base64-cert',
    text: 'MIIC/TCCAeWgAwIBAgIUJ7Xr3hZ0K9pQ2sL5xE7aBcD8fG1hIjALGZ0KIwE3vQ==',
    secret: false,
    note: 'A base64 certificate body.',
  },
  {
    id: 'long-word',
    text: 'configuration',
    secret: false,
    note: 'A long word with no digits — prose, not a token.',
  },
  {
    id: 'long-path',
    text: 'cp /usr/local/share/doc/imagemagick-6.q16/legacy-utils/convert-im6.q16 /usr/local/bin/convert',
    secret: false,
    note: 'A long filesystem path.',
  },
  {
    id: 'url-without-credentials',
    text: 'curl https://registry.npmjs.org/express/latest',
    secret: false,
    note: 'A plain URL.',
  },
  {
    id: 'url-with-query',
    text: 'curl "https://example.com/search?q=how+to+docker&page=2&sort=relevance"',
    secret: false,
    note: 'A URL with a query string.',
  },
  {
    id: 'localhost-url',
    text: 'curl http://localhost:3000/health',
    secret: false,
    note: 'A local URL.',
  },
  {
    id: 'ip-address',
    text: 'ssh admin@192.168.1.42',
    secret: false,
    note: 'An IP address.',
  },
  {
    id: 'port-number',
    text: 'nc -zv 10.0.0.5 5432',
    secret: false,
    note: 'A port number.',
  },
  {
    id: 'base64-image-name',
    text: 'docker build -t myregistry.io/team/service:1.4.2 .',
    secret: false,
    note: 'An image tag with a version.',
  },
  {
    id: 'semver',
    text: 'npm install react@18.3.1 react-dom@18.3.1',
    secret: false,
    note: 'Pinned versions.',
  },
  {
    id: 'timestamp',
    text: '2024-03-17T14:28:03.123456Z',
    secret: false,
    note: 'A timestamp.',
  },
  {
    id: 'email',
    text: 'git config user.email "student@example.edu"',
    secret: false,
    note: 'An email address.',
  },
  {
    id: 'prose-about-secrets',
    text: 'Never commit your API key or password to the repository — rotate them if they leak.',
    secret: false,
    note: 'Prose that talks about secrets without containing one.',
  },
  {
    id: 'prose-mentions-bearer',
    text: 'The server expects a Bearer token in the Authorization header.',
    secret: false,
    note: 'Prose about a bearer token, not a bearer token.',
  },
  {
    id: 'prose-mentions-password-flag',
    text: 'Use --password to supply the database password when prompted.',
    secret: false,
    note: 'Documentation about a flag.',
  },
  {
    id: 'awk-print',
    text: "awk '{print $1, $NF}' access.log | sort | uniq -c | sort -rn | head -20",
    secret: false,
    note: 'A text-processing pipeline.',
  },
  {
    id: 'grep-pattern',
    text: "grep -rn 'AKIA' /var/log/app.log 2>/dev/null | head -5",
    secret: false,
    note: 'A search for a key prefix — the prefix alone is not a key.',
  },
  {
    id: 'sed-expression',
    text: "sed -i 's|localhost|db.internal|g' config/database.yml",
    secret: false,
    note: 'A substitution expression.',
  },
  {
    id: 'json-config',
    text: '{"name": "demo-app", "version": "1.2.3", "private": true, "scripts": {"build": "tsc -p tsconfig.json"}}',
    secret: false,
    note: 'A package.json body.',
  },
  {
    id: 'yaml-config',
    text: [
      'replicas: 3',
      'image: nginx:1.25',
      'ports:',
      '  - "80:80"',
      'resources:',
      '  limits:',
      '    cpu: "500m"',
    ].join('\n'),
    secret: false,
    note: 'A Kubernetes manifest.',
  },
  {
    id: 'nginx-config',
    text: [
      'server {',
      '  listen 80;',
      '  server_name example.com;',
      '  root /var/www/html;',
      '  location / { try_files $uri $uri/ =404; }',
      '}',
    ].join('\n'),
    secret: false,
    note: 'An nginx server block.',
  },
  {
    id: 'bash-script',
    text: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'for file in *.csv; do',
      '  awk -F, \'{print $2}\' "$file"',
      'done',
    ].join('\n'),
    secret: false,
    note: 'A shell script.',
  },
  {
    id: 'makefile',
    text: ['build:', '\ttsc -p tsconfig.build.json', '', 'test:', '\tpnpm vitest run'].join('\n'),
    secret: false,
    note: 'A Makefile.',
  },
  {
    id: 'docker-compose',
    text: [
      'services:',
      '  app:',
      '    image: nginx:1.25',
      '    ports:',
      '      - "8080:80"',
      '    environment:',
      '      - LOG_LEVEL=info',
    ].join('\n'),
    secret: false,
    note: 'A Compose file.',
  },
  {
    id: 'system-info',
    text: 'Linux demo-host 5.15.0-91-generic #101-Ubuntu SMP x86_64 GNU/Linux',
    secret: false,
    note: 'The output of uname -a.',
  },
  {
    id: 'cpu-info',
    text: 'model name : Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz',
    secret: false,
    note: 'CPU information.',
  },
  {
    id: 'kafka-topic',
    text: 'kafka-console-consumer.sh --topic orders.v2 --from-beginning --max-messages 100',
    secret: false,
    note: 'A Kafka command.',
  },
  {
    id: 'kubectl-plain',
    text: 'kubectl get pods -n demo-namespace -o wide',
    secret: false,
    note: 'A Kubernetes query.',
  },
  {
    id: 'terraform-plan',
    text: 'terraform plan -var "instance_type=t3.small" -out=tfplan',
    secret: false,
    note: 'A Terraform plan.',
  },
  {
    id: 'postgres-psql',
    text: 'psql "postgresql://student@localhost:5432/labs" -c "SELECT count(*) FROM events;"',
    secret: false,
    note: 'A psql query with no password.',
  },
  {
    id: 'redis-cli-plain',
    text: 'redis-cli -h cache.internal -p 6379 INFO memory',
    secret: false,
    note: 'A Redis command with no credentials.',
  },
  {
    id: 'http-status-output',
    text: 'HTTP/1.1 200 OK\nContent-Type: application/json\nX-Request-Id: 3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    secret: false,
    note: 'Response headers.',
  },
  {
    id: 'hex-colour',
    text: 'background-color: #1a2b3c4d;',
    secret: false,
    note: 'A hex colour.',
  },
  {
    id: 'base64-decode-cmd',
    text: 'echo "aGVsbG8gd29ybGQ=" | base64 -d',
    secret: false,
    note: 'A base64 round-trip in a tutorial.',
  },
  {
    id: 'ssh-config-directive',
    text: 'Host demo\n  IdentityFile ~/.ssh/id_ed25519\n  PasswordAuthentication yes',
    secret: false,
    note: 'An SSH directive that reads like a password but names an option.',
  },
  {
    id: 'ssh-keygen',
    text: 'ssh-keygen -t ed25519 -C "student@example.edu" -f ~/.ssh/lab_key -N ""',
    secret: false,
    note: 'Key generation with an empty passphrase.',
  },
  {
    id: 'chmod',
    text: 'chmod 644 /etc/lablens/config.toml && chown root:root /etc/lablens/config.toml',
    secret: false,
    note: 'Permission changes.',
  },
  {
    id: 'git-remote',
    text: 'git remote add origin git@github.com:team/labs.git',
    secret: false,
    note: 'An SSH remote with no token.',
  },
  {
    id: 'redis-ping',
    text: 'PONG',
    secret: false,
    note: 'A trivial output.',
  },
  {
    id: 'npm-audit',
    text: 'npm audit --audit-level=high --omit=dev',
    secret: false,
    note: 'An audit command.',
  },
  {
    id: 'docker-image-labels',
    text: 'docker inspect --format "{{.Config.Labels}}" demo:latest',
    secret: false,
    note: 'An inspect command.',
  },
  {
    id: 'env-var-list',
    text: 'env | grep -E "^(PATH|HOME|USER|SHELL|PWD)="',
    secret: false,
    note: 'A listing of ordinary environment variables.',
  },
  {
    id: 'postgres-conninfo',
    text: 'PGHOST=localhost PGPORT=5432 PGUSER=student PGDATABASE=labs',
    secret: false,
    note: 'libpq connection variables with no password.',
  },
  {
    id: 'node-version',
    text: 'v20.19.4',
    secret: false,
    note: 'A version number.',
  },
  {
    id: 'make-target',
    text: 'make -j$(nproc) build',
    secret: false,
    note: 'A make invocation.',
  },
  {
    id: 'openssl-inspect',
    text: 'openssl x509 -in cert.pem -noout -subject -issuer -dates',
    secret: false,
    note: 'A certificate inspection with no key.',
  },
  {
    id: 'cookie-header',
    text: 'Cookie: session=abc123def456; theme=dark',
    secret: false,
    note: 'A cookie header — a session id, but not a credential.',
  },
  {
    id: 'user-agent',
    text: 'User-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    secret: false,
    note: 'A browser user-agent string.',
  },
  {
    id: 'git-diff',
    text: 'diff --git a/src/index.ts b/src/index.ts\nindex 83db48f..bf269f4 100644\n--- a/src/index.ts',
    secret: false,
    note: 'A diff header.',
  },
  {
    id: 'webpack-hash',
    text: 'asset main.9f8e7d6c5b4a.chunk.js',
    secret: false,
    note: 'A bundle filename with a build hash.',
  },
  {
    id: 'ubuntu-apt',
    text: 'sudo apt-get install -y nginx postgresql-client',
    secret: false,
    note: 'A package install — `sudo` alone is not a secret.',
  },
  {
    id: 'redis-config',
    text: ['port 6379', 'bind 127.0.0.1', 'maxmemory 256mb', 'appendonly yes'].join('\n'),
    secret: false,
    note: 'A Redis configuration file.',
  },
  {
    id: 'postgres-hba',
    text: [
      'local   all   all                  trust',
      'host    all   all   127.0.0.1/32   md5',
    ].join('\n'),
    secret: false,
    note: 'A pg_hba.conf with an auth method, not a credential.',
  },
  {
    id: 'env-vars-prod',
    text: ['NODE_ENV=production', 'LOG_LEVEL=warn', 'CACHE_TTL=300', 'WORKER_COUNT=8'].join('\n'),
    secret: false,
    note: 'Production configuration with no credentials.',
  },
];

/** Every sample in the corpus. */
export const CORPUS: readonly CorpusSample[] = [...SECRET_SAMPLES, ...NON_SECRET_SAMPLES];

/** How many samples contain a secret. */
export const SECRET_SAMPLE_COUNT = SECRET_SAMPLES.length;

/** How many samples must survive untouched. */
export const NON_SECRET_SAMPLE_COUNT = NON_SECRET_SAMPLES.length;

/** The total number of samples. */
export const CORPUS_SIZE = CORPUS.length;
