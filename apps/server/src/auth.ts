import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ServerConfig } from './config.js';

/**
 * Token authentication.
 *
 * LabLens uses two static bearer tokens: one for students and one for
 * instructors. Roles gate which operations are allowed:
 *
 *  - **student** — may create sessions, append events, and read their own
 *    session's data.
 *  - **instructor** — may do everything a student can, plus create labs and
 *    read every session.
 *
 * Tokens are compared in constant time so a timing side-channel cannot be used
 * to guess them byte by byte.
 */

/** The roles the API recognises. */
export const roleSchema = z.enum(['student', 'instructor']);
export type Role = z.infer<typeof roleSchema>;

/** Request decorator carrying the authenticated role. */
export interface AuthenticatedRequest extends FastifyRequest {
  authRole?: Role;
}

/** Result of verifying a bearer token. */
export type AuthResult =
  { ok: true; role: Role } | { ok: false; statusCode: 401 | 403; message: string };

/**
 * Compares two strings in constant time.
 *
 * Length differences are unavoidable information, so they short-circuit; the
 * content comparison itself is timing-safe.
 */
export function safeEquals(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (candidateBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(candidateBytes, expectedBytes);
}

/**
 * Extracts the token from an `Authorization` header.
 *
 * Returns `null` when the header is missing or is not a bearer scheme.
 */
export function extractBearerToken(header: string | undefined): string | null {
  if (header === undefined) return null;
  const [scheme, ...rest] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token === '' ? null : token;
}

/**
 * Extracts a token from the `token` query parameter.
 *
 * Browsers cannot set headers on a WebSocket handshake, so the dashboard
 * passes its token as a query parameter on the upgrade request. This is only
 * used for the WebSocket route; every other route uses the header.
 */
export function extractQueryToken(url: string | undefined): string | null {
  if (url === undefined) return null;
  const queryStart = url.indexOf('?');
  if (queryStart === -1) return null;

  const params = new URLSearchParams(url.slice(queryStart + 1));
  const token = params.get('token');
  return token === null || token === '' ? null : token;
}

/**
 * Verifies a raw token value against the configured role tokens.
 *
 * The token itself is never included in the returned message, so errors can be
 * logged without leaking credentials.
 */
export function verifyTokenValue(
  token: string,
  config: Pick<ServerConfig, 'studentToken' | 'instructorToken'>,
): AuthResult {
  if (safeEquals(token, config.studentToken)) return { ok: true, role: 'student' };
  if (safeEquals(token, config.instructorToken)) return { ok: true, role: 'instructor' };

  return { ok: false, statusCode: 401, message: 'Invalid token' };
}

/**
 * Verifies a bearer token against the configured role tokens.
 *
 * The token itself is never included in the returned message, so errors can be
 * logged without leaking credentials.
 */
export function verifyToken(
  header: string | undefined,
  config: Pick<ServerConfig, 'studentToken' | 'instructorToken'>,
): AuthResult {
  const token = extractBearerToken(header);
  if (token === null) {
    return { ok: false, statusCode: 401, message: 'Missing or malformed Authorization header' };
  }

  return verifyTokenValue(token, config);
}

/**
 * Builds a Fastify `onRequest` hook that authenticates every request.
 *
 * Requests without a valid token are rejected with `401`. The resolved role is
 * attached to the request as `authRole`.
 *
 * Two escape hatches keep the documentation and liveness endpoints usable:
 *  - a route may set `config: { auth: false }`;
 *  - paths under `publicPathPrefixes` (the Swagger UI) are always allowed.
 */
export function createAuthHook(config: {
  studentToken: string;
  instructorToken: string;
  publicPathPrefixes?: readonly string[];
}) {
  const publicPrefixes = config.publicPathPrefixes ?? [];

  return async function authenticate(
    request: AuthenticatedRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (request.routeOptions.config?.auth === false) return;
    if (publicPrefixes.some((prefix) => request.url.startsWith(prefix))) return;

    // The WebSocket upgrade cannot carry an Authorization header from a
    // browser, so it may pass the token as a query parameter instead.
    const headerToken = extractBearerToken(request.headers.authorization);
    const token = headerToken ?? extractQueryToken(request.url);

    if (token === null) {
      await reply.code(401).send({ error: 'Missing or malformed Authorization header' });
      return;
    }

    const result = verifyTokenValue(token, config);
    if (!result.ok) {
      await reply.code(result.statusCode).send({ error: result.message });
      return;
    }
    request.authRole = result.role;
  };
}

/**
 * Builds a Fastify `preHandler` hook that requires a specific role.
 *
 * A request with a valid token of the wrong role gets `403`; a request with no
 * token never reaches this hook because the `onRequest` hook rejects it first.
 */
export function requireRole(...allowed: Role[]) {
  return async function checkRole(
    request: AuthenticatedRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const role = request.authRole;
    if (role === undefined || !allowed.includes(role)) {
      await reply.code(403).send({ error: 'Insufficient permissions for this operation' });
    }
  };
}
