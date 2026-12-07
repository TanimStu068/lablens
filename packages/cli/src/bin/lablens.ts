#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { CONSENT_TEXT } from '@lablens/shared';
import { createHello, parseArgs } from '../index.js';
import {
  CONSENT_QUESTION,
  buildConsentRecord,
  parseConsentAnswer,
  readConsent,
  writeConsent,
  type ConsentAnswer,
  type ConsentPrompt,
} from '../recorder.js';
import { fetchReport, writeReport } from '../report.js';
import { seedDemo } from '../seed.js';
import { configFilePath, readConfig, resolveSettings, writeConfig } from '../config.js';
import { runInit, silentPrompter, terminalPrompter } from '../init.js';
import { renderDoctor, runDoctor } from '../doctor.js';
import { flushQueue } from '../offline.js';
import { renderError } from '../errors.js';
import { runRecord } from '../record-command.js';

/**
 * The `lablens` command-line entry point.
 *
 * The interesting part of this file is the consent flow. Recording a lab
 * session means sending a transcript somewhere, and that is not something a
 * tool should do behind a student's back. So the first run asks, the answer
 * is remembered, and `--no-ai` overrides everything.
 */

const version = '0.1.0';

/**
 * The bearer token for the server.
 *
 * The flag wins; the environment variable is the fallback; the token saved by
 * `lablens init` is the last resort. The flag exists for a one-off command,
 * the environment variable exists so that a token does not end up in a shell
 * history, and the saved token exists so that the common case needs no
 * argument at all.
 */
async function resolveToken(flag: string | undefined): Promise<string | undefined> {
  if (flag !== undefined && flag.length > 0) return flag;

  const fromEnv = process.env['LABLENS_TOKEN'];
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;

  const config = await readConfig();
  if (config?.token !== undefined) return config.token;

  return undefined;
}

/**
 * Builds the consent prompt.
 *
 * The student is asked whenever stdin can carry an answer — which includes
 * a pipe, not just a terminal, so a scripted run can answer the prompt too.
 *
 * When stdin cannot be read at all, the prompt cannot be answered, and the
 * session proceeds only if the student has already consented or has passed
 * the explicit flag. The safe answer is no.
 */
function buildPrompt(options: {
  /** Whether stdin can carry an answer. */
  readonly readable: boolean;
  readonly assumeYes: boolean;
}): ConsentPrompt {
  const text = CONSENT_TEXT;

  if (!options.readable) {
    return {
      text,
      ask(): Promise<ConsentAnswer | null> {
        if (options.assumeYes) return Promise.resolve('granted');

        stdout.write(`${text}\n`);
        stdout.write(
          '\nNo input is attached, so the consent prompt cannot be answered. ' +
            'Pass --no-ai to record without sending anything to an AI provider.\n',
        );

        return Promise.resolve(null);
      },
    };
  }

  return {
    text,
    async ask(): Promise<ConsentAnswer | null> {
      stdout.write(`${text}\n\n${CONSENT_QUESTION}`);

      const rl = createInterface({ input: stdin, output: stdout });
      try {
        const answer = await rl.question('');
        return parseConsentAnswer(answer);
      } catch {
        return null;
      } finally {
        rl.close();
      }
    },
  };
}

try {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.command === 'hello') {
    process.stdout.write(`${JSON.stringify(createHello(version), null, 2)}\n`);
  } else if (parsed.command === 'seed') {
    const options = parsed.options;
    const settings = resolveSettings({
      config: await readConfig(),
      env: process.env,
      ...(options.serverUrl !== undefined ? { flagServerUrl: options.serverUrl } : {}),
    });
    const token = await resolveToken(options.token);

    if (options.dryRun) {
      process.stdout.write(
        `${JSON.stringify(
          {
            command: 'seed',
            serverUrl: settings.serverUrl,
            dryRun: true,
            note: 'This seeds the sample lab, one demo session and a classroom cohort.',
          },
          null,
          2,
        )}\n`,
      );
    } else {
      const credentials = token === undefined ? {} : { token };
      const result = await seedDemo({
        serverUrl: settings.serverUrl,
        ...credentials,
      });

      process.stdout.write(
        `${JSON.stringify(
          {
            command: 'seed',
            serverUrl: settings.serverUrl,
            labIds: result.labIds,
            demoSessionId: result.demoSessionId,
            demoStudentId: result.demoStudentId,
            classroomSessions: result.classroomSessionIds.length,
            databasePath: result.databasePath,
          },
          null,
          2,
        )}\n`,
      );
    }
  } else if (parsed.command === 'init') {
    const options = parsed.options;

    // A fully-specified init is a scripted init. The flags are the answers,
    // so the questions are skipped rather than asked and ignored.
    const scripted =
      options.serverUrl !== undefined ||
      options.token !== undefined ||
      options.yes === true ||
      options.dryRun === true;

    const interactive = !scripted && stdin.isTTY === true;

    const result = await runInit(
      {
        ...(options.serverUrl !== undefined
          ? {
              answers: {
                serverUrl: options.serverUrl,
                ...(options.token !== undefined ? { token: options.token } : {}),
                consent: null,
              },
            }
          : {}),
        ...(options.dryRun ? { interactive: false } : {}),
      },
      interactive ? terminalPrompter() : silentPrompter(),
    );

    for (const line of result.lines) {
      process.stdout.write(`${line}\n`);
    }

    if (options.dryRun) {
      process.stdout.write('\nNothing was written (--dry-run).\n');
    } else {
      await writeConfig(result.config);

      if (result.consent !== null) {
        await writeConsent(result.consent);
      }

      process.stdout.write(`\nSaved to ${configFilePath()}\n`);
      process.stdout.write('Run `lablens doctor` to check the setup.\n');
    }
  } else if (parsed.command === 'doctor') {
    const options = parsed.options;
    const config = await readConfig();
    const settings = resolveSettings({
      ...(options.serverUrl !== undefined ? { flagServerUrl: options.serverUrl } : {}),
      ...(options.token !== undefined ? { flagToken: options.token } : {}),
      config,
      env: process.env,
    });

    const report = await runDoctor({
      config,
      serverUrl: settings.serverUrl,
      token: settings.token,
      tokenSource: settings.tokenSource,
      consent: await readConsent(),
      env: process.env,
    });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderDoctor(report)}\n`);
    }

    if (!report.ok) {
      process.exitCode = 1;
    }
  } else if (parsed.command === 'report') {
    const options = parsed.options;
    const settings = resolveSettings({
      config: await readConfig(),
      env: process.env,
      ...(options.serverUrl !== undefined ? { flagServerUrl: options.serverUrl } : {}),
      ...(options.studentId !== undefined ? { flagStudentId: options.studentId } : {}),
    });
    const token = await resolveToken(options.token);

    // Any upload that was queued while the server was unreachable is sent
    // before the report is fetched, so the report covers the whole session.
    const flushed = await flushQueue({
      serverUrl: settings.serverUrl,
      ...(token === undefined ? {} : { token }),
    });
    if (flushed.sent > 0) {
      process.stderr.write(`Sent ${flushed.sent} queued upload(s).\n`);
    }

    // The Markdown is always fetched: it is the report itself, and it is
    // what the student reads.
    const markdown = await fetchReport({
      sessionId: options.session,
      serverUrl: settings.serverUrl,
      format: 'markdown',
      ...(token === undefined ? {} : { token }),
      ...(options.regenerate ? { regenerate: true } : {}),
      ...(settings.studentId === undefined ? {} : { studentId: settings.studentId }),
    });

    const written: string[] = [];

    if (options.stdout) {
      process.stdout.write(new TextDecoder().decode(markdown.body));
    } else {
      const markdownFile = await writeReport({
        sessionId: options.session,
        body: markdown.body,
        format: 'markdown',
        output: options.output,
      });
      if (markdownFile.path !== null) written.push(markdownFile.path);
    }

    if (options.format === 'pdf' || options.format === 'both') {
      const pdf = await fetchReport({
        sessionId: options.session,
        serverUrl: settings.serverUrl,
        format: 'pdf',
        ...(token === undefined ? {} : { token }),
        ...(options.regenerate ? { regenerate: true } : {}),
        ...(settings.studentId === undefined ? {} : { studentId: settings.studentId }),
      });

      if (options.stdout) {
        process.stdout.write(new TextDecoder().decode(pdf.body));
      } else {
        const pdfFile = await writeReport({
          sessionId: options.session,
          body: pdf.body,
          format: 'pdf',
          output: options.output,
        });
        if (pdfFile.path !== null) written.push(pdfFile.path);
      }
    }

    for (const path of written) {
      process.stdout.write(`Wrote ${path}\n`);
    }
  } else {
    const options = parsed.options;

    // The saved server and token fill in whatever the flags did not say, so
    // that `lablens init` is enough to make every command work.
    const settings = resolveSettings({
      config: await readConfig(),
      env: process.env,
      ...(options.serverUrl !== undefined ? { flagServerUrl: options.serverUrl } : {}),
      ...(options.studentId !== undefined ? { flagStudentId: options.studentId } : {}),
    });
    const resolvedToken = await resolveToken(options.token);

    // The consent check runs before anything is recorded, so that a
    // student who declines is never asked to record anything.
    const stored = await readConsent();
    let consent = stored;
    let aiAllowed = false;

    if (options.noAi) {
      // `--no-ai` is explicit. Nothing is asked, and nothing is sent to an
      // AI provider.
      aiAllowed = false;
    } else if (stored !== null) {
      // The student has already answered. Their answer stands — a decline
      // is not re-asked, because a prompt that can turn a "no" into a "yes"
      // is not consent.
      aiAllowed = stored.decision === 'granted';
    } else if (options.assumeConsent) {
      aiAllowed = true;
    } else {
      const prompt = buildPrompt({
        // A pipe can carry an answer just as well as a terminal, so a
        // scripted run is still asked.
        readable: !stdin.readableEnded && stdin.readable,
        assumeYes: false,
      });

      const answer = await prompt.ask();

      if (answer === null) {
        // The prompt could not be answered. The safe answer is no.
        aiAllowed = false;
        process.stderr.write(
          'Continuing without AI analysis. Re-run with --no-ai to skip this prompt.\n',
        );
      } else {
        consent = buildConsentRecord(answer);
        await writeConsent(consent);
        aiAllowed = answer === 'granted';
      }
    }

    const config = await readConfig();

    const result = await runRecord({
      serverUrl: settings.serverUrl,
      ...(resolvedToken === undefined ? {} : { token: resolvedToken }),
      ...(settings.studentId === undefined ? {} : { studentId: settings.studentId }),
      ...(options.labId === undefined ? {} : { labId: options.labId }),
      ...(config?.lastLabId === undefined ? {} : { fallbackLabId: config.lastLabId }),
      title: options.title,
      aiAllowed,
      dryRun: options.dryRun,
    });

    const summary = {
      command: 'record',
      sessionId: result.sessionId,
      title: result.session.title,
      commands: result.session.commands.length,
      secretsRedacted: result.upload?.secretCount ?? 0,
      aiAllowed,
      queued: result.queued,
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

    if (result.queued) {
      process.stderr.write(
        'The server could not be reached, so the redacted session is waiting on disk. It will be sent the next time the server is available.\n',
      );
    }
  }
} catch (error) {
  process.stderr.write(`${renderError(error)}\n`);
  process.exitCode = 1;
}
