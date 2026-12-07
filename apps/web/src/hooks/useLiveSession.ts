import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Annotation, Event, Session } from '@lablens/shared';
import { LiveChannel, type ConnectionStatus } from '../api/live.js';
import type { AnalyticsFilter } from '../api/schemas.js';
import { apiBaseUrl } from '../config.js';
import { currentToken } from '../api/queryClient.js';

/**
 * The live session hook.
 *
 * The server's WebSocket hub keeps no history, so the dashboard loads the
 * backlog over REST and then follows the live stream. This hook owns one
 * socket for the whole application, merges the live events into the query
 * cache, and exposes the connection status to the pages.
 */

/** The query keys the live channel writes into. */
export const queryKeys = {
  sessions: (params: { studentId?: string; labId?: string }) =>
    ['sessions', params.studentId ?? null, params.labId ?? null] as const,
  session: (id: string) => ['session', id] as const,
  events: (sessionId: string) => ['session', sessionId, 'events'] as const,
  annotations: (sessionId: string) => ['session', sessionId, 'annotations'] as const,
  labs: () => ['labs'] as const,
  lab: (id: string) => ['lab', id] as const,
  drift: (sessionId: string) => ['session', sessionId, 'drift'] as const,
  report: (sessionId: string) => ['session', sessionId, 'report'] as const,
  aiStatus: () => ['ai', 'status'] as const,
  // Instructor analytics
  classOverview: (filters: AnalyticsFilter) => ['instructor', 'overview', filters] as const,
  labAnalytics: (labId: string, filters: AnalyticsFilter) =>
    ['instructor', 'lab', labId, 'analytics', filters] as const,
  studentDetail: (studentId: string, filters: AnalyticsFilter) =>
    ['instructor', 'student', studentId, filters] as const,
  commonMistakes: (labId: string, filters: AnalyticsFilter) =>
    ['instructor', 'lab', labId, 'mistakes', filters] as const,
  helpRequests: () => ['instructor', 'help-requests'] as const,
};

/** The live channel, shared by every page. */
let channel: LiveChannel | null = null;
let channelKey = '';

/** Returns the shared live channel, creating it if the token changed. */
export function getLiveChannel(): LiveChannel {
  const token = currentToken();
  if (channel !== null && channelKey === token) return channel;

  channel?.close();
  channel = new LiveChannel({
    baseUrl: apiBaseUrl(),
    token,
    onStatusChange: (status) => {
      for (const listener of statusListeners) listener(status);
    },
  });
  channelKey = token;
  return channel;
}

/** The listeners that want to know the connection status. */
const statusListeners = new Set<(status: ConnectionStatus) => void>();

/** The status of the live connection. */
export function useConnectionStatus(): ConnectionStatus {
  const [status, setStatus] = useState<ConnectionStatus>('connecting');

  useEffect(() => {
    const listener = (next: ConnectionStatus) => setStatus(next);
    statusListeners.add(listener);
    getLiveChannel().connect();
    return () => {
      statusListeners.delete(listener);
    };
  }, []);

  return status;
}

/**
 * Follows a session's live events.
 *
 * The live events are merged into the same query cache entries the REST
 * queries populate, so a page never has to know whether the data came from
 * the backlog or from the socket.
 */
export function useLiveSession(sessionId: string | undefined): ConnectionStatus {
  const queryClient = useQueryClient();
  const status = useConnectionStatus();
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  useEffect(() => {
    if (sessionId === undefined) return;

    const live = getLiveChannel();
    live.connect();
    live.subscribeSession(sessionId);

    const dispose = live.addHandler((event) => {
      const current = sessionIdRef.current;
      if (current === undefined) return;

      if (event.type === 'event.recorded' && event.sessionId === current) {
        queryClient.setQueryData<{ events: Event[] }>(queryKeys.events(current), (previous) => {
          const events = previous?.events ?? [];
          // The recorder is idempotent by sequence number, so a duplicate
          // delivery must not appear twice.
          if (events.some((existing) => existing.seq === event.event.seq)) return previous;
          return { events: [...events, event.event].sort((a, b) => a.seq - b.seq) };
        });
      }

      if (event.type === 'annotation.recorded' && event.sessionId === current) {
        queryClient.setQueryData<{ annotations: Annotation[] }>(
          queryKeys.annotations(current),
          (previous) => {
            const annotations = previous?.annotations ?? [];
            if (annotations.some((existing) => existing.id === event.annotation.id))
              return previous;
            return { annotations: [...annotations, event.annotation] };
          },
        );
      }

      if (event.type === 'session.updated') {
        queryClient.setQueryData<Session>(queryKeys.session(event.session.id), event.session);
        queryClient.setQueryData<{ sessions: Session[] }>(queryKeys.sessions({}), (previous) => {
          if (previous === undefined) return previous;
          const sessions = previous.sessions;
          const index = sessions.findIndex((session) => session.id === event.session.id);
          if (index === -1) return { sessions: [...sessions, event.session] };
          const next = [...sessions];
          next[index] = event.session;
          return { sessions: next };
        });
      }

      if (event.type === 'report.completed' && event.sessionId === current) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.report(current) });
      }

      if (event.type === 'lab.updated') {
        queryClient.setQueryData(queryKeys.lab(event.lab.id), event.lab);
        void queryClient.invalidateQueries({ queryKey: queryKeys.labs() });
      }
    });

    return () => {
      dispose();
      live.unsubscribeSession(sessionId);
    };
  }, [sessionId, queryClient]);

  return status;
}

/** The connection status, for components that only need to show it. */
export function useLiveChannel(): LiveChannel {
  return useMemo(() => getLiveChannel(), []);
}
