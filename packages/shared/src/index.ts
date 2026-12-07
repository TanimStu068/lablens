import { z } from 'zod';

export * from './domain.js';
export * from './redaction/index.js';
export * from './report.js';
export * from './report-build.js';
export * from './report-verify.js';
export * from './report-markdown.js';
export * from './report-html.js';
export * from './analytics.js';

import {
  annotationSchema,
  eventSchema,
  idSchema,
  labSchema,
  reportSchema,
  sessionSchema,
} from './domain.js';

/**
 * Core domain primitives shared by every LabLens package.
 *
 * Everything that crosses a process boundary (HTTP, WebSocket, CLI, AI
 * responses) is validated with a schema from this file before it is used.
 */

/** Envelope for every message the server broadcasts over the WebSocket. */
export const serverEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('event.recorded'),
    sessionId: idSchema,
    event: eventSchema,
  }),
  z.object({
    type: z.literal('annotation.recorded'),
    sessionId: idSchema,
    annotation: annotationSchema,
  }),
  z.object({
    type: z.literal('session.updated'),
    session: sessionSchema,
  }),
  z.object({
    type: z.literal('report.completed'),
    sessionId: idSchema,
    report: reportSchema,
  }),
  z.object({
    type: z.literal('lab.updated'),
    lab: labSchema,
  }),
  z.object({
    type: z.literal('error'),
    message: z.string().min(1),
  }),
]);
export type ServerEvent = z.infer<typeof serverEventSchema>;

/** Envelope for every message a client may send over the WebSocket. */
export const clientEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.subscribe'),
    sessionId: idSchema,
  }),
  z.object({
    type: z.literal('session.unsubscribe'),
    sessionId: idSchema,
  }),
  z.object({
    type: z.literal('lab.subscribe'),
    labId: idSchema,
  }),
  z.object({
    type: z.literal('ping'),
  }),
]);
export type ClientEvent = z.infer<typeof clientEventSchema>;

/** Hello-world payload proving the shared package is wired up end to end. */
export const helloSchema = z.object({
  package: z.literal('@lablens/shared'),
  message: z.string().min(1),
  version: z.string().min(1),
});
export type Hello = z.infer<typeof helloSchema>;

/** Builds the shared hello-world payload. */
export function createHello(version: string): Hello {
  return helloSchema.parse({
    package: '@lablens/shared',
    message: 'Hello from @lablens/shared',
    version,
  });
}

/** Hello-world payload emitted by the API server. */
export const serverHelloSchema = z.object({
  package: z.literal('@lablens/server'),
  message: z.string().min(1),
  version: z.string().min(1),
});
export type ServerHello = z.infer<typeof serverHelloSchema>;
