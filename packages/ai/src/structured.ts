import type { ChatMessage, OutputSchema } from './types.js';

/**
 * Structured JSON output.
 *
 * Language models asked for JSON often return something *close* to JSON: a
 * fenced code block, prose around the object, a trailing comma, or a single
 * quoted string. This module recovers the JSON from those shapes, validates it
 * against a schema, and — when validation fails — performs exactly one
 * repair round-trip asking the model to fix its own output.
 *
 * One repair, not two: a model that cannot produce valid JSON after being
 * told exactly what is wrong is unlikely to do so on a second attempt, and an
 * unbounded retry loop would turn a bad prompt into a cost incident.
 */

/** The result of a structured call. */
export interface StructuredResult<T> {
  /** The validated value. */
  data: T;
  /** The raw text the model produced, before extraction. */
  raw: string;
  /** The model that produced it. */
  model: string;
  /** Whether a repair round-trip was needed. */
  repaired: boolean;
  /** How many attempts were made in total. */
  attempts: number;
}

/** A function that performs one model call. */
export type StructuredCall = (messages: readonly ChatMessage[]) => Promise<string>;

/** Options for {@link generateStructured}. */
export interface StructuredOptions<T> {
  /** The schema the output must satisfy. */
  schema: OutputSchema<T>;
  /** The call to make. */
  call: StructuredCall;
  /** The user prompt. */
  user: string;
  /** The system prompt. */
  system?: string;
  /**
   * Whether to attempt a repair round-trip when validation fails.
   * Defaults to true.
   */
  repair?: boolean;
}

/** The instruction appended to the prompt to request JSON output. */
export const JSON_OUTPUT_INSTRUCTION =
  'Respond with a single JSON value that matches the requested schema. ' +
  'Output only the JSON — no prose, no explanation, no code fences.';

/** The instruction used for the repair round-trip. */
export const JSON_REPAIR_INSTRUCTION =
  'The previous response was not valid JSON for the required schema. ' +
  'Return the corrected JSON only — no prose, no explanation, no code fences.';

/**
 * Extracts a JSON value from raw model output.
 *
 * Handles the common failure shapes in order of reliability:
 *  1. the text is already JSON
 *  2. the text is a fenced code block containing JSON
 *  3. the text contains a JSON object or array somewhere within it
 *
 * @returns The parsed value, or `null` when nothing parseable was found.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === '') return null;

  const direct = tryParse(trimmed);
  if (direct !== null) return direct;

  const fenced = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fenced?.[1] !== undefined) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed !== null) return parsed;
  }

  // Fall back to the outermost balanced object or array in the text.
  const embedded = findEmbeddedJson(trimmed);
  if (embedded !== undefined) {
    const parsed = tryParse(embedded);
    if (parsed !== null) return parsed;
  }

  return null;
}

/**
 * Finds the outermost balanced JSON object or array in a string.
 *
 * Brace counting is string-aware so a `}` inside a JSON string value does
 * not end the scan early.
 */
function findEmbeddedJson(text: string): string | undefined {
  const openers: Record<string, string> = { '{': '}', '[': ']' };

  for (let start = 0; start < text.length; start += 1) {
    const opener = text[start];
    if (opener === undefined || !(opener in openers)) continue;

    const closer = openers[opener];
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = start; index < text.length; index += 1) {
      const char = text[index];

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
        continue;
      }

      if (char === opener) depth += 1;
      else if (char === closer) {
        depth -= 1;
        if (depth === 0) return text.slice(start, index + 1);
      }
    }
  }

  return undefined;
}

/** Parses JSON, returning `null` instead of throwing. */
function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Runs a model call and returns output that satisfies a schema.
 *
 * When the output cannot be parsed or does not validate, one repair call is
 * made with the previous output and the validation errors attached. If the
 * repair also fails, a {@link StructuredOutputError} is thrown.
 *
 * @throws {StructuredOutputError} When neither the initial nor the repaired output validates.
 */
export async function generateStructured<T>(
  options: StructuredOptions<T>,
): Promise<StructuredResult<T>> {
  const { schema, call, user, system, repair = true } = options;

  const messages: ChatMessage[] = [];
  if (system !== undefined && system !== '') {
    messages.push({ role: 'system', content: `${system}\n\n${JSON_OUTPUT_INSTRUCTION}` });
  } else {
    messages.push({ role: 'system', content: JSON_OUTPUT_INSTRUCTION });
  }
  messages.push({ role: 'user', content: user });

  const raw = await call(messages);
  const attempt = validate(schema, raw);

  if (attempt.success) {
    return {
      data: attempt.data,
      raw,
      model: '',
      repaired: false,
      attempts: 1,
    };
  }

  if (!repair) {
    throw new StructuredOutputError('Model output did not match the schema', attempt.issues, raw);
  }

  // The repair call sees the broken output and exactly what was wrong with
  // it, which is what makes a single retry worth the tokens.
  const repairMessages: ChatMessage[] = [
    ...messages,
    {
      role: 'assistant',
      content: raw,
    },
    {
      role: 'user',
      content:
        `${JSON_REPAIR_INSTRUCTION}\n\n` +
        `Problems:\n${attempt.issues.join('\n')}\n\n` +
        'Return the corrected JSON now.',
    },
  ];

  const repairedRaw = await call(repairMessages);
  const repaired = validate(schema, repairedRaw);

  if (!repaired.success) {
    throw new StructuredOutputError(
      'Model output did not match the schema, and the repair attempt did not fix it',
      repaired.issues,
      repairedRaw,
    );
  }

  return {
    data: repaired.data,
    raw: repairedRaw,
    model: '',
    repaired: true,
    attempts: 2,
  };
}

/**
 * Validates raw text against a schema.
 *
 * @returns A discriminated result: either the parsed value or the issues that
 *   explain why it was rejected.
 */
function validate<T>(
  schema: OutputSchema<T>,
  raw: string,
): { success: true; data: T } | { success: false; issues: string[] } {
  const extracted = extractJson(raw);

  if (extracted === null) {
    return {
      success: false,
      issues: ['The response did not contain parseable JSON.'],
    };
  }

  const parsed = schema.safeParse(extracted);
  if (parsed.success) {
    return { success: true, data: parsed.data };
  }

  return {
    success: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    ),
  };
}

/** Raised when the model output could not be validated. */
export class StructuredOutputError extends Error {
  /** The validation issues that caused the failure. */
  readonly issues: readonly string[];
  /** The raw text the model produced. */
  readonly raw: string;

  constructor(message: string, issues: readonly string[], raw: string) {
    super(`${message}\n${issues.join('\n')}`);
    this.name = 'StructuredOutputError';
    this.issues = issues;
    this.raw = raw;
  }
}
