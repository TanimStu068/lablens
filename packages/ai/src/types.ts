import { z } from 'zod';

/**
 * Wire types for the Puku AI chat-completions API.
 *
 * The API is OpenAI-compatible: `POST /v1/chat/completions` with
 * `Authorization: Token <api_key>`, model identifiers of the form
 * `provider/model_name`, and SSE streaming when `stream: true`.
 */

/**
 * A schema whose *output* type is `T`.
 *
 * Plain `z.ZodType<T>` is ambiguous for schemas that carry defaults: Zod
 * then infers `T` from the schema's *input* side, where defaulted fields are
 * optional, while the value a parse actually returns always has them present.
 * Widening the schema's input type to `unknown` keeps `T` pinned to the
 * parsed output, which is what every caller actually wants.
 */
export type OutputSchema<T> = z.ZodType<T, z.ZodTypeDef, unknown>;

/** Roles accepted in a chat message. */
export const chatRoleSchema = z.enum(['system', 'user', 'assistant']);
export type ChatRole = z.infer<typeof chatRoleSchema>;

/** A single chat message. */
export const chatMessageSchema = z.object({
  role: chatRoleSchema,
  content: z.string(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** Token usage reported by the API. */
export const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().default(0),
  completion_tokens: z.number().int().nonnegative().default(0),
  total_tokens: z.number().int().nonnegative().default(0),
});
export type Usage = z.infer<typeof usageSchema>;

/**
 * A non-streaming chat completion.
 *
 * The schema is strict about the fields it does not know: a response that
 * does not look like a chat completion should fail loudly rather than be
 * coerced into an empty completion.
 */
export const chatCompletionSchema = z.object({
  id: z.string().default(''),
  model: z.string().default(''),
  choices: z.array(
    z.object({
      index: z.number().int().default(0),
      message: z.object({
        role: chatRoleSchema.default('assistant'),
        content: z.string().default(''),
      }),
      finish_reason: z.string().nullable().default(null),
    }),
  ),
  usage: usageSchema.optional(),
});
export type ChatCompletion = z.infer<typeof chatCompletionSchema>;

/** A chunk of a streamed chat completion. */
export const chatCompletionChunkSchema = z.object({
  id: z.string().default(''),
  model: z.string().default(''),
  choices: z
    .array(
      z.object({
        index: z.number().int().default(0),
        delta: z.object({
          role: chatRoleSchema.optional(),
          content: z.string().optional(),
        }),
        finish_reason: z.string().nullable().default(null),
      }),
    )
    .default([]),
  usage: usageSchema.optional(),
});
export type ChatCompletionChunk = z.infer<typeof chatCompletionChunkSchema>;

/** Options for a chat completion request. */
export interface ChatRequest {
  /** Provider model code, e.g. `anthropic/claude-opus-4.8`. */
  model: string;
  /** The conversation. */
  messages: readonly ChatMessage[];
  /** Stream the response as SSE deltas. Defaults to false. */
  stream?: boolean;
  /** Sampling temperature. */
  temperature?: number;
  /** Cap on completion tokens. */
  maxCompletionTokens?: number;
  /** Override the request timeout, in milliseconds. */
  timeoutMs?: number;
  /** Aborts the request when signalled. */
  signal?: AbortSignal;
}

/** The result of a completed call. */
export interface ChatResult {
  /** The full assistant text. */
  content: string;
  /** The model that produced it. */
  model: string;
  /** Token usage, when the provider reported it. */
  usage: Usage;
  /** Wall-clock duration of the call, in milliseconds. */
  latencyMs: number;
  /** How many attempts were made, including the successful one. */
  attempts: number;
}
