import { z } from 'zod';
import { InMemoryUsageStore, type AiConfig, type UsageRecord } from '@lablens/ai';
import { Redactor, type Event, type Lab } from '@lablens/shared';
import { detectUnsafeActionsInSequence } from '../drift/safety.js';
import { MentorEngine, type MentorResult } from '../mentor/engine.js';
import type { TriageResult } from '../mentor/triage.js';
import { createAiService, type AiService } from '../ai/service.js';
import { EVAL_CORPUS, type EvalSession, type ExpectedAnnotation } from './corpus.js';
import { checkHintRules, judgeHints, type HintJudgement } from './judge.js';
import { buildReportDocument, type ReportFaithfulness } from './report.js';
import { HINT_FIXTURES } from './hint-fixtures.js';

/**
 * The evaluation harness.
 *
 * The harness runs LabLens over a corpus of sessions with known-correct
 * answers and measures five things:
 *
 *   1. **Mistake detection** — precision and recall against the expected
 *      annotations, so a mentor that flags everything scores no better than
 *      one that flags nothing.
 *   2. **Hint quality** — the mechanical rule checks (a nudge must not give
 *      the answer away) plus an optional LLM judge.
 *   3. **Report faithfulness** — whether the report only claims what the log
 *      supports.
 *   4. **Redaction accuracy** — whether every planted secret was replaced and
 *      whether anything that was not a secret survived.
 *   5. **Cost** — what one session cost in tokens and dollars.
 *
 * Everything the harness measures is *mechanical* except the hint judgement,
 * and the mechanical parts are the ones that decide whether the product works.
 */

/** The outcome of evaluating one session. */
export interface SessionEvaluation {
  /** The session that was evaluated. */
  readonly sessionId: string;
  /** The student who ran it. */
  readonly studentId: string;
  /** What kind of session it is. */
  readonly category: EvalSession['category'];
  /** One line describing the scenario. */
  readonly scenario: string;
  /** The mistakes the mentor reported. */
  readonly detected: readonly DetectedMistake[];
  /** The mistakes the mentor should have reported. */
  readonly expected: readonly ExpectedAnnotation[];
  /** True positives: mistakes found that were really there. */
  readonly truePositives: number;
  /** False positives: mistakes found that were not really there. */
  readonly falsePositives: number;
  /** False negatives: mistakes that were really there but were not found. */
  readonly falseNegatives: number;
  /**
   * The misses the rules could have caught on their own.
   *
   * These are the misses that matter: the rules classified the failure
   * confidently and the mentor still did not act on it.
   */
  readonly missesWithinRules: readonly number[];
  /**
   * The misses that needed a model.
   *
   * A failure the rules could not classify needs the classifier to decide
   * whether it is a mistake at all. Without a model these are unreachable,
   * so they are counted separately rather than being blamed on the mentor.
   */
  readonly missesNeedingModel: readonly number[];
  /** The precision, or `null` when nothing was detected. */
  readonly precision: number | null;
  /** The recall, or `null` when nothing was expected. */
  readonly recall: number | null;
  /** The F1 score, or `null` when it cannot be computed. */
  readonly f1: number | null;
  /** The unsafe actions the safety rules found. */
  readonly unsafeRuleIds: readonly string[];
  /** The unsafe actions that were expected. */
  readonly expectedUnsafeRuleIds: readonly string[];
  /** The number of secrets the session planted. */
  readonly secretsPlanted: number;
  /** The number of non-secrets the session planted. */
  readonly negativesPlanted: number;
  /** The secrets that survived redaction, which should be none. */
  readonly leakedSecrets: readonly string[];
  /** The non-secrets that redaction destroyed, which should be none. */
  readonly overRedacted: readonly string[];
  /** The report's faithfulness. */
  readonly report: ReportFaithfulness;
  /** The hint judgements, when the hints were judged. */
  readonly hints: readonly HintJudgement[];
  /** The cost of analysing this session. */
  readonly cost: SessionCost;
}

/** A mistake the mentor reported. */
export interface DetectedMistake {
  /** The event the mistake was attached to. */
  readonly eventSeq: number;
  /** The category the mentor assigned. */
  readonly category: string;
  /** The severity the mentor assigned. */
  readonly severity: string;
  /** The hint level that was released. */
  readonly hintLevel: number;
  /** Why that level was released. */
  readonly escalationReason: string;
  /** The hint text. */
  readonly message: string;
  /** The command the student ran, for context. */
  readonly command: string;
  /** Whether this detection matches an expected annotation. */
  readonly matched: boolean;
}

/** What one session cost. */
export interface SessionCost {
  /** The number of model calls made. */
  readonly calls: number;
  /** The prompt tokens consumed. */
  readonly inputTokens: number;
  /** The completion tokens produced. */
  readonly outputTokens: number;
  /** The estimated cost in US dollars, or `null` when the price is unknown. */
  readonly estimatedCostUsd: number | null;
  /** The calls broken down by task. */
  readonly byTask: readonly { readonly task: string; readonly calls: number }[];
}

/** The results for the whole corpus. */
export interface EvaluationReport {
  /** Every session's results. */
  readonly sessions: readonly SessionEvaluation[];
  /** The corpus-wide detection metrics. */
  readonly detection: DetectionMetrics;
  /** The corpus-wide hint metrics. */
  readonly hintQuality: HintQualityMetrics;
  /** The corpus-wide hint-rule fixture metrics. */
  readonly hintFixtures: HintFixtureMetrics;
  /** The corpus-wide report faithfulness metrics. */
  readonly reportFaithfulness: ReportFaithfulnessMetrics;
  /** The corpus-wide redaction metrics. */
  readonly redaction: RedactionMetrics;
  /** The corpus-wide cost metrics. */
  readonly cost: CostMetrics;
  /** Whether an LLM judge contributed to the hint scores. */
  readonly judgedByModel: boolean;
}

/** The corpus-wide detection metrics. */
export interface DetectionMetrics {
  /** The sum of true positives. */
  readonly truePositives: number;
  /** The sum of false positives. */
  readonly falsePositives: number;
  /** The sum of false negatives. */
  readonly falseNegatives: number;
  /** The corpus-wide precision. */
  readonly precision: number;
  /** The corpus-wide recall. */
  readonly recall: number;
  /** The corpus-wide F1 score. */
  readonly f1: number;
  /** The precision for the sessions that had no expected mistakes. */
  readonly perfectRunFalsePositives: number;
  /** The number of perfect-run sessions. */
  readonly perfectRunSessions: number;
  /**
   * The misses the rules could have caught on their own.
   *
   * These are the real failures: the rules were confident and the mentor
   * still did not act. A count of zero means the rule-based stage of the
   * mentor is behaving.
   */
  readonly missesWithinRules: number;
  /**
   * The misses that needed a model to classify the failure.
   *
   * These are only reachable when a model is available. They are reported
   * separately so that a run without an API key is not mistaken for a
   * broken mentor.
   */
  readonly missesNeedingModel: number;
}

/** The corpus-wide hint metrics. */
export interface HintQualityMetrics {
  /** The number of hints that were checked. */
  readonly hintsChecked: number;
  /** The number of hints that passed every mechanical rule. */
  readonly rulePasses: number;
  /** The number of hints that broke a mechanical rule. */
  readonly ruleFailures: number;
  /** The rate at which the mechanical rules pass. */
  readonly rulePassRate: number;
  /** The number of hints the LLM judge scored. */
  readonly judged: number;
  /** The mean judge score, from 0 to 5, or `null` when no judge ran. */
  readonly meanJudgeScore: number | null;
  /** The number of hints the judge scored at 4 or above. */
  readonly judgePasses: number;
}

/**
 * The hint-rule fixture metrics.
 *
 * The fixtures are a fixed set of hints at each level of the ladder, half of
 * them deliberately broken. The rules are run over them on every evaluation,
 * so a rule that has stopped catching a broken hint shows up as a
 * regression rather than as silence.
 */
export interface HintFixtureMetrics {
  /** The number of fixtures. */
  readonly fixtures: number;
  /** The number of fixtures the rules judged correctly. */
  readonly correct: number;
  /** The number of fixtures the rules judged wrongly. */
  readonly incorrect: number;
  /** The rate at which the rules judged the fixtures correctly. */
  readonly accuracy: number;
  /** The fixtures the rules judged wrongly, with what went wrong. */
  readonly failures: readonly HintFixtureFailure[];
}

/** A fixture the rules judged wrongly. */
export interface HintFixtureFailure {
  /** The fixture's id. */
  readonly id: string;
  /** What the fixture is for. */
  readonly purpose: string;
  /** What the rules concluded. */
  readonly concluded: 'pass' | 'fail';
  /** What the fixture was supposed to conclude. */
  readonly expected: 'pass' | 'fail';
  /** The rules that fired, or should have fired. */
  readonly ruleIds: readonly string[];
}

/** The corpus-wide report faithfulness metrics. */
export interface ReportFaithfulnessMetrics {
  /** The number of reports that were verified. */
  readonly reportsChecked: number;
  /** The number of reports that passed verification outright. */
  readonly passed: number;
  /** The rate at which a report passes verification. */
  readonly passRate: number;
  /** The total number of commands the reports claimed. */
  readonly commandCount: number;
  /** The total number of commands the log supported. */
  readonly verifiedCommandCount: number;
  /** The total number of numbers the reports stated. */
  readonly numberCount: number;
  /** The total number of numbers the log or the arithmetic supported. */
  readonly verifiedNumberCount: number;
  /** The number of unsupported claims that were dropped. */
  readonly droppedClaims: number;
  /** The number of unsupported claims that were only flagged. */
  readonly flaggedClaims: number;
  /** The mean share of claims that were supported, from 0 to 1. */
  readonly claimSupportRate: number;
}

/** The corpus-wide redaction metrics. */
export interface RedactionMetrics {
  /** The number of sessions that were checked. */
  readonly sessionsChecked: number;
  /** The number of planted secrets. */
  readonly secretsPlanted: number;
  /** The number of planted secrets that were replaced. */
  readonly secretsRedacted: number;
  /** The number of planted secrets that survived. */
  readonly secretsLeaked: number;
  /** The rate at which planted secrets were replaced. */
  readonly recall: number;
  /** The number of non-secrets that were checked for survival. */
  readonly negativesChecked: number;
  /** The number of non-secrets that were destroyed. */
  readonly negativesDestroyed: number;
  /** The rate at which non-secrets survived. */
  readonly precision: number;
}

/** The corpus-wide cost metrics. */
export interface CostMetrics {
  /** The number of sessions analysed. */
  readonly sessions: number;
  /** The total number of model calls. */
  readonly calls: number;
  /** The total prompt tokens. */
  readonly inputTokens: number;
  /** The total completion tokens. */
  readonly outputTokens: number;
  /** The total estimated cost, or `null` when the price is unknown. */
  readonly totalCostUsd: number | null;
  /** The mean cost per session, or `null` when the price is unknown. */
  readonly costPerSessionUsd: number | null;
  /** The mean number of model calls per session. */
  readonly callsPerSession: number;
}

/** Options for {@link runEvaluation}. */
export interface EvaluationOptions {
  /**
   * The AI configuration.
   *
   * When no configuration is given the harness builds one from the
   * environment, so it behaves like the server does. A missing API key is not
   * an error: the mentor's mechanical stages still run, so the detection and
   * safety metrics are still meaningful, and the hint quality is then
   * measured by the mechanical rules alone.
   */
  readonly aiConfig?: AiConfig;
  /** An AI service to use instead of building one. Used by the tests. */
  readonly aiService?: AiService;
  /** The lab the sessions work through. */
  readonly lab: Lab;
  /**
   * Whether the LLM judge should score the hints.
   *
   * The judge needs a model. When one is not configured the harness reports
   * the mechanical rule results and says plainly that no judge ran, rather
   * than inventing a score.
   */
  readonly judge?: boolean;
  /** The sessions to evaluate. Defaults to the whole corpus. */
  readonly sessions?: readonly EvalSession[];
  /** Whether the AI service may be used at all. */
  readonly aiAllowed?: boolean;
}

/**
 * Runs the evaluation over the corpus.
 *
 * The mentor is replayed over each session event by event: every event is
 * offered to the mentor, and whatever it decides is recorded. That mirrors
 * how the mentor actually runs — one event at a time, with a hint ladder that
 * carries state across the session.
 */
export async function runEvaluation(options: EvaluationOptions): Promise<EvaluationReport> {
  const sessions = options.sessions ?? EVAL_CORPUS;
  const aiAllowed = options.aiAllowed ?? true;

  // The harness records its own usage so a run cannot pollute the server's
  // usage table, and so the cost metrics are the cost of *this* run.
  const usageStore = new InMemoryUsageStore();
  const ai =
    options.aiService ??
    createAiService({
      ...(options.aiConfig === undefined ? {} : { config: options.aiConfig }),
      usageStore,
    });

  // The usage store is only populated when the harness built the service
  // itself. An injected service brings its own accounting.
  const records: UsageRecord[] = options.aiService === undefined ? usageStore.list() : [];

  const evaluations: SessionEvaluation[] = [];

  for (const session of sessions) {
    const evaluation = await evaluateSession({
      session,
      lab: options.lab,
      ai,
      aiAllowed,
      judge: options.judge ?? false,
    });
    evaluations.push(evaluation);
  }

  const report = summarise(evaluations, options.judge === true);

  // The cost is taken from the usage store rather than from the sessions,
  // because a session's cost includes the calls made by the judge as well as
  // the calls made by the mentor.
  return applyUsageCost(report, records);
}

/**
 * Replaces the per-session cost with the cost taken from the usage store.

 * The store sees every call the harness made, including the judge's calls,
 * so the corpus-wide cost is exact.
 */
function applyUsageCost(
  report: EvaluationReport,
  records: readonly UsageRecord[],
): EvaluationReport {
  if (records.length === 0) return report;

  const inputTokens = records.reduce((total, record) => total + record.inputTokens, 0);
  const outputTokens = records.reduce((total, record) => total + record.outputTokens, 0);
  const costKnown = records.some((record) => record.estimatedCostUsd !== null);
  const totalCostUsd = costKnown
    ? round(records.reduce((total, record) => total + (record.estimatedCostUsd ?? 0), 0))
    : null;

  const byTask = new Map<string, number>();
  for (const record of records) {
    byTask.set(record.taskType, (byTask.get(record.taskType) ?? 0) + 1);
  }

  const sessions = report.sessions.length;
  const calls = records.length;

  return {
    ...report,
    cost: {
      sessions,
      calls,
      inputTokens,
      outputTokens,
      totalCostUsd,
      costPerSessionUsd:
        totalCostUsd === null || sessions === 0 ? null : round(totalCostUsd / sessions),
      callsPerSession: sessions === 0 ? 0 : round(calls / sessions),
    },
    sessions: report.sessions.map((session) => ({
      ...session,
      cost: {
        calls: calls,
        inputTokens,
        outputTokens,
        estimatedCostUsd: totalCostUsd,
        byTask: [...byTask.entries()].map(([task, count]) => ({ task, calls: count })),
      },
    })),
  };
}

/** Evaluates one session. */
async function evaluateSession(input: {
  session: EvalSession;
  lab: EvaluationOptions['lab'];
  ai: AiService;
  aiAllowed: boolean;
  judge: boolean;
}): Promise<SessionEvaluation> {
  const { session, lab, ai, aiAllowed } = input;

  // The mentor is replayed over the session. A fresh ladder per session
  // mirrors the real server, which keeps the ladder per session.
  const engine = new MentorEngine({ ai });

  const detected: DetectedMistake[] = [];
  // The triage result of every failure event, whether or not the mentor
  // acted on it. This is what lets the harness say *why* a mistake was
  // missed: the rules classified it and the mentor chose not to act, or the
  // rules could not classify it at all and a model was needed.
  const triages = new Map<number, TriageResult>();

  for (const event of session.events) {
    // Only output and exit events can carry a failure.
    if (event.type !== 'output' && event.type !== 'exit') continue;

    const result: MentorResult = await engine.consider({
      lab,
      events: session.events.filter((candidate) => candidate.seq <= event.seq),
      event,
      now: Date.parse(event.timestamp),
      aiAllowed,
    });

    if (result.triage !== null && result.triage.isFailure) {
      triages.set(event.seq, result.triage);
    }

    if (result.annotation === null) continue;

    detected.push({
      eventSeq: event.seq,
      category: result.classification?.category ?? 'unknown',
      severity: result.classification?.severity ?? 'medium',
      hintLevel: result.hintLevel ?? 0,
      escalationReason: result.escalationReason ?? 'first_occurrence',
      message: result.annotation.message,
      command: commandFor(session.events, event.seq),
      matched: false,
    });
  }

  // The safety rules work over the whole command sequence at once.
  const commands = session.events
    .filter((event) => event.type === 'command' && event.payload.kind === 'command')
    .map((event) => (event.payload.kind === 'command' ? event.payload.command : ''));
  const unsafeRuleIds = detectUnsafeActionsInSequence(commands, '/home/student/lab').map(
    (action) => action.ruleId,
  );

  // The mentor's detections are matched to the expectations by event. Two
  // detections on one event are a duplicate, and a duplicate is a false
  // positive — the mentor said the same thing twice.
  const expectedBySeq = new Map<number, ExpectedAnnotation>();
  for (const expectation of session.expectedAnnotations) {
    expectedBySeq.set(expectation.eventSeq, expectation);
  }

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const seenSeqs = new Set<number>();
  /** The misses the rules could have caught on their own. */
  const missesWithinRules: number[] = [];
  /** The misses that needed a model to classify. */
  const missesNeedingModel: number[] = [];

  const matchedDetections = detected.map((detection) => {
    const expectation = expectedBySeq.get(detection.eventSeq);
    if (expectation === undefined) return { ...detection, matched: false };

    if (seenSeqs.has(detection.eventSeq)) {
      // A second detection on the same event: the mistake was found, but the
      // mentor said it twice.
      return { ...detection, matched: false };
    }

    seenSeqs.add(detection.eventSeq);
    truePositives += 1;
    return { ...detection, matched: true };
  });

  for (const expectation of session.expectedAnnotations) {
    if (seenSeqs.has(expectation.eventSeq)) continue;

    falseNegatives += 1;

    // Why was it missed? A failure the rules classified as a certain match
    // and the mentor still did not report is a genuine miss. A failure the
    // rules could not classify needed a model, and without one the mentor
    // had nothing to go on. The two are very different, and a metric that
    // conflates them is not worth much.
    const triage = triages.get(expectation.eventSeq);
    const neededModel =
      triage === undefined || triage.category === 'unknown' || triage.confidence === 'weak';

    if (neededModel) missesNeedingModel.push(expectation.eventSeq);
    else missesWithinRules.push(expectation.eventSeq);
  }

  falsePositives = matchedDetections.filter((detection) => !detection.matched).length;

  const precision =
    truePositives + falsePositives === 0 ? null : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0 ? null : truePositives / (truePositives + falseNegatives);
  const f1 =
    precision === null || recall === null || precision + recall === 0
      ? null
      : (2 * precision * recall) / (precision + recall);

  // --- Redaction.
  const redactor = new Redactor();
  const transcript = session.events
    .map((event) => {
      if (event.payload.kind === 'command') return event.payload.command;
      if (event.payload.kind === 'output') return event.payload.text;
      return '';
    })
    .join('\n');

  const redacted = redactor.redact(transcript).text;

  const leakedSecrets = session.expectedSecrets.filter((secret) => redacted.includes(secret));
  const overRedacted = session.expectedPreserved.filter((value) => !redacted.includes(value));

  // --- The report.
  const report = await buildReportDocument({ session, lab, ai, aiAllowed });

  // --- The hint judgements.
  const hints: HintJudgement[] =
    input.judge && matchedDetections.length > 0
      ? await judgeHints({
          hints: matchedDetections.map((detection) => ({
            eventSeq: detection.eventSeq,
            level: detection.hintLevel,
            message: detection.message,
            command: detection.command,
          })),
          expected: session.expectedAnnotations.map((expectation) => ({
            eventSeq: expectation.eventSeq,
            description: expectation.description,
            hintLevel: expectation.hintLevel,
          })),
          ai,
        })
      : [];

  return {
    sessionId: session.id,
    studentId: session.studentId,
    category: session.category,
    scenario: session.scenario,
    detected: matchedDetections,
    expected: session.expectedAnnotations,
    truePositives,
    falsePositives,
    falseNegatives,
    missesWithinRules,
    missesNeedingModel,
    precision,
    recall,
    f1,
    unsafeRuleIds,
    expectedUnsafeRuleIds: session.expectedUnsafeRuleIds,
    secretsPlanted: session.expectedSecrets.length,
    negativesPlanted: session.expectedPreserved.length,
    leakedSecrets,
    overRedacted,
    report,
    hints,
    cost: {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: null,
      byTask: [],
    },
  };
}

/** The command that was running at a given sequence number. */
function commandFor(events: readonly Event[], seq: number): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined) continue;
    if (event.seq > seq) continue;
    if (event.payload.kind === 'command') return event.payload.command;
  }
  return '';
}

/** Rounds a currency amount. */
function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Sums the per-session results into the corpus-wide report. */
function summarise(
  sessions: readonly SessionEvaluation[],
  judgedByModel: boolean,
): EvaluationReport {
  const truePositives = sum(sessions.map((session) => session.truePositives));
  const falsePositives = sum(sessions.map((session) => session.falsePositives));
  const falseNegatives = sum(sessions.map((session) => session.falseNegatives));

  const detection: DetectionMetrics = {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: ratio(truePositives, truePositives + falsePositives),
    recall: ratio(truePositives, truePositives + falseNegatives),
    f1: 0,
    perfectRunFalsePositives: sum(
      sessions
        .filter((session) => session.expected.length === 0)
        .map((session) => session.falsePositives),
    ),
    perfectRunSessions: sessions.filter((session) => session.expected.length === 0).length,
    missesWithinRules: sum(sessions.map((session) => session.missesWithinRules.length)),
    missesNeedingModel: sum(sessions.map((session) => session.missesNeedingModel.length)),
  };

  const f1 =
    detection.precision + detection.recall === 0
      ? 0
      : (2 * detection.precision * detection.recall) / (detection.precision + detection.recall);
  const detectionWithF1: DetectionMetrics = { ...detection, f1 };

  // --- Hint quality.
  const ruleFailures = sum(
    sessions.map(
      (session) => session.hints.length - session.hints.filter((hint) => hint.rulesPassed).length,
    ),
  );
  const allHints = sessions.flatMap((session) => session.hints);
  const judged = allHints.filter((hint) => hint.judgeScore !== null);
  const hintQuality: HintQualityMetrics = {
    hintsChecked: allHints.length,
    rulePasses: allHints.filter((hint) => hint.rulesPassed).length,
    ruleFailures,
    rulePassRate: ratio(allHints.filter((hint) => hint.rulesPassed).length, allHints.length),
    judged: judged.length,
    meanJudgeScore:
      judged.length === 0
        ? null
        : round(judged.reduce((total, hint) => total + (hint.judgeScore ?? 0), 0) / judged.length),
    judgePasses: judged.filter((hint) => (hint.judgeScore ?? 0) >= 4).length,
  };

  // --- Report faithfulness.
  const commandCount = sum(sessions.map((session) => session.report.commandCount));
  const verifiedCommandCount = sum(sessions.map((session) => session.report.verifiedCommandCount));
  const numberCount = sum(sessions.map((session) => session.report.numberCount));
  const verifiedNumberCount = sum(sessions.map((session) => session.report.verifiedNumberCount));
  const reportFaithfulness: ReportFaithfulnessMetrics = {
    reportsChecked: sessions.length,
    passed: sessions.filter((session) => session.report.passed).length,
    passRate: ratio(sessions.filter((session) => session.report.passed).length, sessions.length),
    commandCount,
    verifiedCommandCount,
    numberCount,
    verifiedNumberCount,
    droppedClaims: sum(sessions.map((session) => session.report.droppedClaims)),
    flaggedClaims: sum(sessions.map((session) => session.report.flaggedClaims)),
    claimSupportRate:
      commandCount + numberCount === 0
        ? 1
        : round((verifiedCommandCount + verifiedNumberCount) / (commandCount + numberCount)),
  };

  // --- Redaction.
  //
  // Each session plants a known number of secrets and a known number of
  // non-secrets that must survive. A secret that survived is a leak; a
  // non-secret that was destroyed is an over-redaction.
  const planted = sum(sessions.map((session) => session.secretsPlanted));
  const leaked = sum(sessions.map((session) => session.leakedSecrets.length));
  const negatives = sum(sessions.map((session) => session.negativesPlanted));
  const destroyed = sum(sessions.map((session) => session.overRedacted.length));

  const redaction: RedactionMetrics = {
    sessionsChecked: sessions.length,
    secretsPlanted: planted,
    secretsRedacted: planted - leaked,
    secretsLeaked: leaked,
    recall: ratio(planted - leaked, planted),
    negativesChecked: negatives,
    negativesDestroyed: destroyed,
    precision: ratio(negatives - destroyed, negatives),
  };

  // --- Cost.
  const calls = sum(sessions.map((session) => session.cost.calls));
  const inputTokens = sum(sessions.map((session) => session.cost.inputTokens));
  const outputTokens = sum(sessions.map((session) => session.cost.outputTokens));
  const costKnown = sessions.some((session) => session.cost.estimatedCostUsd !== null);
  const totalCostUsd = costKnown
    ? round(sum(sessions.map((session) => session.cost.estimatedCostUsd ?? 0)))
    : null;

  const cost: CostMetrics = {
    sessions: sessions.length,
    calls,
    inputTokens,
    outputTokens,
    totalCostUsd,
    costPerSessionUsd:
      totalCostUsd === null || sessions.length === 0 ? null : round(totalCostUsd / sessions.length),
    callsPerSession: sessions.length === 0 ? 0 : round(calls / sessions.length),
  };

  return {
    sessions,
    detection: detectionWithF1,
    hintQuality,
    hintFixtures: evaluateHintFixtures(),
    reportFaithfulness,
    redaction,
    cost,
    judgedByModel,
  };
}

/** Sums a list of numbers. */
function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Runs the hint rules over the fixtures.
 *
 * Each fixture says whether it should pass or fail, so the rules can be
 * checked against a known answer rather than merely counted.
 */
export function evaluateHintFixtures(): HintFixtureMetrics {
  const failures: HintFixtureFailure[] = [];
  let correct = 0;

  for (const fixture of HINT_FIXTURES) {
    const rules = checkHintRules({
      eventSeq: 0,
      level: fixture.level,
      message: fixture.message,
      command: '',
    });

    const failed = rules.filter((rule) => !rule.passed);
    const concluded: 'pass' | 'fail' = failed.length === 0 ? 'pass' : 'fail';
    const expected: 'pass' | 'fail' = fixture.expectedToPass ? 'pass' : 'fail';

    if (concluded === expected) {
      correct += 1;
      continue;
    }

    // The rule ids that fired, or — for a fixture that should have failed but
    // did not — the rule it was written to break.
    const ruleIds =
      failed.length > 0
        ? failed.map((rule) => rule.id)
        : fixture.expectedRuleId === null
          ? []
          : [fixture.expectedRuleId];

    failures.push({
      id: fixture.id,
      purpose: fixture.purpose,
      concluded,
      expected,
      ruleIds,
    });
  }

  return {
    fixtures: HINT_FIXTURES.length,
    correct,
    incorrect: failures.length,
    accuracy: ratio(correct, HINT_FIXTURES.length),
    failures,
  };
}

/** The ratio of two numbers, or zero when the denominator is zero. */
function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round(numerator / denominator);
}

/**
 * The zod schema for the harness's own JSON summary.
 *
 * The summary is what the CLI writes out, so it is validated before it
 * leaves the process.
 */
export const evaluationSummarySchema = z.object({
  sessions: z.number().int().nonnegative(),
  detection: z.object({
    precision: z.number(),
    recall: z.number(),
    f1: z.number(),
    truePositives: z.number().int().nonnegative(),
    falsePositives: z.number().int().nonnegative(),
    falseNegatives: z.number().int().nonnegative(),
  }),
  hintQuality: z.object({
    hintsChecked: z.number().int().nonnegative(),
    rulePassRate: z.number(),
    meanJudgeScore: z.number().nullable(),
    judged: z.number().int().nonnegative(),
  }),
  reportFaithfulness: z.object({
    passRate: z.number(),
    claimSupportRate: z.number(),
    droppedClaims: z.number().int().nonnegative(),
  }),
  redaction: z.object({
    recall: z.number(),
    precision: z.number(),
    secretsLeaked: z.number().int().nonnegative(),
  }),
  cost: z.object({
    calls: z.number().int().nonnegative(),
    totalCostUsd: z.number().nullable(),
    costPerSessionUsd: z.number().nullable(),
  }),
  judgedByModel: z.boolean(),
});
export type EvaluationSummary = z.infer<typeof evaluationSummarySchema>;

/** Builds the summary of an evaluation report. */
export function summariseForOutput(report: EvaluationReport): EvaluationSummary {
  return evaluationSummarySchema.parse({
    sessions: report.sessions.length,
    detection: {
      precision: report.detection.precision,
      recall: report.detection.recall,
      f1: report.detection.f1,
      truePositives: report.detection.truePositives,
      falsePositives: report.detection.falsePositives,
      falseNegatives: report.detection.falseNegatives,
    },
    hintQuality: {
      hintsChecked: report.hintQuality.hintsChecked,
      rulePassRate: report.hintQuality.rulePassRate,
      meanJudgeScore: report.hintQuality.meanJudgeScore,
      judged: report.hintQuality.judged,
    },
    reportFaithfulness: {
      passRate: report.reportFaithfulness.passRate,
      claimSupportRate: report.reportFaithfulness.claimSupportRate,
      droppedClaims: report.reportFaithfulness.droppedClaims,
    },
    redaction: {
      recall: report.redaction.recall,
      precision: report.redaction.precision,
      secretsLeaked: report.redaction.secretsLeaked,
    },
    cost: {
      calls: report.cost.calls,
      totalCostUsd: report.cost.totalCostUsd,
      costPerSessionUsd: report.cost.costPerSessionUsd,
    },
    judgedByModel: report.judgedByModel,
  });
}
