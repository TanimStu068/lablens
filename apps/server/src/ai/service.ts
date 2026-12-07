import { z } from 'zod';
import { Redactor } from '@lablens/shared';
import {
  loadAiConfig,
  ModelRouter,
  PukuClient,
  defaultPromptLibrary,
  type AiConfig,
  type OutputSchema,
  type PromptLibrary,
  type RoutedResult,
  type TaskType,
  type UsageStore,
} from '@lablens/ai';

/**
 * The server's AI service.
 *
 * This is the composition root for the AI integration: it owns the client,
 * the router, the prompt library, and the usage store, and exposes the two
 * shapes the server actually needs — a validated structured call and a plain
 * text call.
 *
 * The service is optional. A server started without a Puku AI key still runs
 * every other route; only the AI-backed endpoints are unavailable. That keeps
 * the recorder and the dashboard usable in an environment with no API access.
 */

/** Options for {@link AiService}. */
export interface AiServiceOptions {
  /** The AI configuration. Defaults to the environment. */
  config?: AiConfig;
  /** Where usage records are written. */
  usageStore?: UsageStore;
  /** The prompt library. Defaults to the shipped one. */
  prompts?: PromptLibrary;
  /** Injectable client, for tests. */
  client?: PukuClient;
  /**
   * The redactor used before every request.
   *
   * A redactor is stateful: it remembers the secrets it has seen, so the
   * same credential is replaced with the same placeholder across a whole
   * session. That is what lets a reader follow one key through a report
   * without ever seeing it.
   */
  redactor?: Redactor;
}

/** A service that performs AI calls. */
export interface AiService {
  /** Whether the service is configured and ready to serve calls. */
  readonly enabled: boolean;
  /** The router, for callers that need the full API. */
  readonly router: ModelRouter;
  /** The prompt library. */
  readonly prompts: PromptLibrary;
  /** The configuration in force. */
  readonly config: AiConfig;
  /**
   * The redactor that runs before every request.
   *
   * Exposed so that a caller can read the mapping — the placeholder for
   * each secret — without ever handling the secret itself.
   */
  readonly redactor: Redactor;

  /**
   * Runs a task and returns output that satisfies a schema.
   *
   * @throws When the AI is not configured, or every model in the chain fails.
   */
  run<T>(options: {
    task: TaskType;
    schema: OutputSchema<T>;
    user: string;
    system?: string;
    signal?: AbortSignal;
  }): Promise<RoutedResult<T>>;

  /**
   * Runs a task that expects plain text.
   */
  runText(options: {
    task: TaskType;
    user: string;
    system?: string;
    signal?: AbortSignal;
  }): Promise<{ content: string; modelLabel: string; usedFallback: boolean }>;
}

/** The schema for the structured event classification output. */
export const eventClassificationSchema = z.object({
  kind: z.enum(['on_track', 'mistake', 'hint_needed', 'milestone', 'drift']),
  severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
  confidence: z.number().min(0).max(1),
  message: z.string().min(1).max(2000),
});
export type EventClassification = z.infer<typeof eventClassificationSchema>;

/** The schema for a generated hint. */
export const aiHintSchema = z.object({
  hintLevel: z.number().int().min(1).max(3),
  message: z.string().min(1).max(4000),
  suggestedCommand: z.string().max(4096),
});
export type AiHint = z.infer<typeof aiHintSchema>;

/**
 * Builds the user prompt for a hint request.
 *
 * The session id is included so the model can refer to the attempt, but the
 * prompt stays small: the full transcript would crowd out the question.
 */
export function buildHintPrompt(question: string, sessionId: string): string {
  return [
    `Session: ${sessionId}`,
    '',
    'The student asks for help:',
    question,
    '',
    'Give one hint that unblocks them without giving away the answer.',
  ].join('\n');
}

/**
 * Builds the AI service.
 *
 * @param options Configuration overrides.
 * @returns A service. The service reports `enabled: false` when no API key
 *   is configured, rather than throwing — a missing key is an expected
 *   condition, not a programming error.
 */
export function createAiService(options: AiServiceOptions = {}): AiService {
  const config = options.config ?? loadAiConfigOrNull();
  const prompts = options.prompts ?? defaultPromptLibrary;

  if (config === null) {
    return createDisabledService(prompts, options.redactor ?? new Redactor());
  }

  const client = options.client ?? new PukuClient(config);
  const router = new ModelRouter({
    client,
    ...(options.usageStore === undefined ? {} : { usageStore: options.usageStore }),
  });
  const redactor = options.redactor ?? new Redactor();

  return {
    enabled: true,
    router,
    prompts,
    config,
    redactor,

    async run<T>(runOptions: {
      task: TaskType;
      schema: OutputSchema<T>;
      user: string;
      system?: string;
      signal?: AbortSignal;
    }): Promise<RoutedResult<T>> {
      return router.run({
        task: runOptions.task,
        schema: runOptions.schema,
        // Everything that leaves the machine goes through the redactor
        // first. A transcript can carry a key the student pasted into a
        // command, and that key must not reach the provider.
        user: redactor.redact(runOptions.user).text,
        ...(runOptions.system === undefined
          ? {}
          : { system: redactor.redact(runOptions.system).text }),
        ...(runOptions.signal === undefined ? {} : { signal: runOptions.signal }),
      });
    },

    async runText(runOptions: {
      task: TaskType;
      user: string;
      system?: string;
      signal?: AbortSignal;
    }): Promise<{ content: string; modelLabel: string; usedFallback: boolean }> {
      const result = await router.runText({
        task: runOptions.task,
        user: redactor.redact(runOptions.user).text,
        ...(runOptions.system === undefined
          ? {}
          : { system: redactor.redact(runOptions.system).text }),
        ...(runOptions.signal === undefined ? {} : { signal: runOptions.signal }),
      });

      return {
        content: result.content,
        modelLabel: result.modelLabel,
        usedFallback: result.usedFallback,
      };
    },
  };
}

/**
 * Loads the AI configuration, or returns `null` when no key is present.
 *
 * A missing key is a normal state for a local install, so it is reported
 * rather than raised.
 */
function loadAiConfigOrNull(): AiConfig | null {
  try {
    return loadAiConfig();
  } catch {
    return null;
  }
}

/** A service that refuses every call, used when no API key is configured. */
function createDisabledService(prompts: PromptLibrary, redactor: Redactor): AiService {
  // The rejection is async so that callers can handle it the same way they
  // handle a failure from a configured service.
  const disabled = (): Promise<never> =>
    Promise.reject(
      new Error(
        'The Puku AI integration is not configured. Set PUKU_AI_API_KEY to enable AI-backed features.',
      ),
    );

  return {
    enabled: false,
    prompts,
    config: undefined as unknown as AiConfig,
    router: undefined as unknown as ModelRouter,
    redactor,
    run: disabled,
    runText: disabled,
  };
}
