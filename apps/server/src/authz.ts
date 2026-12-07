import type { FastifyReply } from 'fastify';
import type { AuthenticatedRequest } from './auth.js';
import type { LabRepository } from './db/repository.js';
import type { Session } from '@lablens/shared';

/**
 * Object-level authorization.
 *
 * Authentication answers "which role is this?" — it does not answer "may this
 * role touch *this* session?". A student token identifies a role, not a
 * person, so the role alone cannot decide whether a request for session `s1`
 * should be served: without an ownership check, any student can read every
 * other student's transcript.
 *
 * This module closes that gap by binding a request to a student identity and
 * enforcing ownership on every session-scoped route.
 *
 * The binding has two parts:
 *
 *   - The session records the student it belongs to (`sessions.student_id`).
 *   - The request may declare which student it is, with the
 *     `x-lablens-student-id` header.
 *
 * The rules that follow from that:
 *
 *   - An **instructor** may read every session. That is the whole point of
 *     the role.
 *   - A **student** may read a session when the identity they declare is the
 *     student the session belongs to.
 *   - A student who declares **no identity** may only read a session that
 *     records no owner — a session nobody has claimed yet. This is what lets
 *     a legacy client that sends no identity header keep working against its
 *     own sessions while being refused everybody else's.
 *
 * The claim is written once, by the first identity that records events
 * against a session, so a second student cannot take a session over.
 */

/** The header a student identity travels in. */
export const STUDENT_ID_HEADER = 'x-lablens-student-id';

/**
 * The maximum length of a student identity.
 *
 * The identity is stored in a column and used in comparisons, so it is
 * bounded. It is restricted to the same safe character set as the other
 * identifiers, because it is also used to build file names.
 */
export const MAX_STUDENT_ID_LENGTH = 128;

/** Whether a student identity is well-formed. */
export function isValidStudentId(value: string): boolean {
  if (value.length === 0 || value.length > MAX_STUDENT_ID_LENGTH) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

/**
 * Reads the student identity from a request.
 *
 * The identity comes from the `x-lablens-student-id` header. It is
 * untrusted input: it is validated here and never interpolated into SQL
 * without parameterisation.
 */
export function readStudentId(request: AuthenticatedRequest): string | null {
  const raw = request.headers[STUDENT_ID_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!isValidStudentId(trimmed)) return null;
  return trimmed;
}

/**
 * The identity a request acts as.
 *
 * `null` means the request did not declare one — either because it is not
 * authenticated, because the caller is an instructor, or because the caller
 * is a student that sent no (or an invalid) identity header.
 */
export function requestStudentId(request: AuthenticatedRequest): string | null {
  if (request.authRole === undefined) return null;
  if (request.authRole === 'instructor') return null;
  return readStudentId(request);
}

/**
 * Whether a request may read a session.
 *
 * The instructor may read everything. A student may read a session when:
 *
 *   - it declares an identity and that identity owns the session, or
 *   - it declares an identity that matches the session's recorded student,
 *     and the session has not been claimed by anybody else.
 *
 * A student that declares no identity may read only unclaimed sessions.
 */
export function canAccessSession(
  request: AuthenticatedRequest,
  session: Session,
  owner: string | null,
): boolean {
  if (request.authRole === 'instructor') return true;
  if (request.authRole !== 'student') return false;

  const studentId = requestStudentId(request);
  if (studentId === null) {
    // An anonymous student may read a session nobody has claimed. The
    // moment any identity claims it, the session is private.
    return owner === null;
  }

  // The session has an owner. Only that owner gets in.
  if (owner !== null) return owner === studentId;

  // An unclaimed session: the identity must match the session's student.
  return session.studentId === studentId;
}

/**
 * The access check for a session-scoped route.
 *
 * Returns `null` when the request may proceed, and a reply to send when it
 * may not. A session that does not exist is a `404`; a session that exists
 * but belongs to somebody else is a `403`, so the caller learns the request
 * was understood and refused.
 */
export function checkSessionAccess(
  request: AuthenticatedRequest,
  reply: FastifyReply,
  repository: LabRepository,
  sessionId: string,
): FastifyReply | null {
  const session = repository.getSession(sessionId);
  if (session === null) {
    void reply.code(404).send({ error: 'Session not found' });
    return reply;
  }

  const owner = repository.getSessionOwner(sessionId);

  if (!canAccessSession(request, session, owner)) {
    void reply.code(403).send({
      error: 'This session belongs to another student',
    });
    return reply;
  }

  return null;
}

/**
 * Claims a session for a student identity.
 *
 * The claim is written once and never changed: the first identity to write
 * events to a session owns it. A different identity is refused.
 *
 * @returns Whether the identity owns the session afterwards.
 */
export function claimSession(
  repository: LabRepository,
  sessionId: string,
  studentId: string,
): boolean {
  const existing = repository.getSessionOwner(sessionId);
  if (existing === null) {
    repository.setSessionOwner(sessionId, studentId);
    return true;
  }
  return existing === studentId;
}
