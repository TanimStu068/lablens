import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { HelpIcon } from './icons.js';

/**
 * The "ask for help" button.
 *
 * It is deliberately optional and unobtrusive: a student who is stuck can let
 * their instructor know, but nothing is sent until they press the button, and
 * the note they type is never sent to a model.
 */

/** The button and its note field. */
export function HelpRequestButton({ sessionId }: { sessionId: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: () => api().requestHelp(sessionId, note.trim()),
    onSuccess: () => {
      setSent(true);
      setOpen(false);
      setNote('');
      // The instructor's queue is on another screen, but invalidating keeps
      // the cache honest when the student navigates there.
      void queryClient.invalidateQueries({ queryKey: queryKeys.helpRequests() });
    },
  });

  if (sent) {
    return (
      <span className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-good/25 bg-good/10 px-3 text-sm font-medium text-good">
        <HelpIcon className="h-4 w-4" />
        Instructor notified
      </span>
    );
  }

  if (!open) {
    return (
      <button type="button" className="btn h-9" onClick={() => setOpen(true)} aria-expanded="true">
        <HelpIcon className="h-4 w-4" />
        Ask for help
      </button>
    );
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-start">
      <label className="sr-only" htmlFor="help-note">
        What are you stuck on?
      </label>
      <input
        id="help-note"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="What are you stuck on? (optional)"
        maxLength={4000}
        className="h-9 w-full rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none placeholder:text-ink-faint focus:border-brand/60 sm:w-64"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-primary h-9"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
        >
          {mutation.isPending ? 'Sending…' : 'Send'}
        </button>
        <button
          type="button"
          className="btn h-9"
          onClick={() => {
            setOpen(false);
            setNote('');
          }}
        >
          Cancel
        </button>
      </div>
      {mutation.isError ? (
        <p className="text-xs text-bad">
          {mutation.error instanceof Error
            ? mutation.error.message
            : 'The help request could not be sent.'}
        </p>
      ) : null}
    </div>
  );
}
