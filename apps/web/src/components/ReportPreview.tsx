import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReportDocument } from '@lablens/shared';
import { api } from '../api/context.js';
import { queryKeys } from '../hooks/useLiveSession.js';
import { Badge, EmptyState, ErrorState, Skeleton } from './ui.js';
import { DocumentIcon, DownloadIcon, RefreshIcon } from './icons.js';
import { formatDateTime, formatDuration, formatPercent } from '../lib/format.js';

/**
 * The report preview.
 *
 * The report is generated on the server from the session log, verified
 * against it, and stored. The preview shows the structured document; the
 * downloads hand the student the Markdown, HTML or PDF rendering of the same
 * thing.
 */

/** The formats a report can be downloaded in. */
const FORMATS = [
  { id: 'markdown', label: 'Markdown', extension: 'md' },
  { id: 'html', label: 'HTML', extension: 'html' },
  { id: 'pdf', label: 'PDF', extension: 'pdf' },
] as const;

/** The report preview. */
export function ReportPreview({ sessionId }: { sessionId: string }): JSX.Element {
  const [tab, setTab] = useState<'summary' | 'markdown'>('summary');
  const queryClient = useQueryClient();

  const reportQuery = useQuery({
    queryKey: queryKeys.report(sessionId),
    queryFn: () => api().getReportDocument(sessionId),
    // The report is generated on demand, so the first request is slow; it is
    // worth retrying once rather than showing an empty preview.
    retry: 1,
  });

  const generate = useMutation({
    mutationFn: () => api().generateReport(sessionId, { includePdf: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.report(sessionId) });
    },
  });

  const document: ReportDocument | undefined = reportQuery.data;

  const downloadUrl = useMemo(() => api().reportDownloadUrl(sessionId, 'markdown'), [sessionId]);

  if (reportQuery.isPending) {
    return (
      <div className="space-y-3 p-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (reportQuery.isError) {
    const status = (reportQuery.error as { status?: number }).status;
    if (status === 404) {
      return (
        <EmptyState
          icon={<DocumentIcon className="h-6 w-6" />}
          title="No report yet"
          description="Generate a report to turn this session into a written summary — verified against the session log."
          action={
            <button
              type="button"
              onClick={() => generate.mutate()}
              disabled={generate.isPending}
              className="btn btn-primary"
            >
              {generate.isPending ? 'Generating…' : 'Generate report'}
            </button>
          }
        />
      );
    }
    return (
      <ErrorState
        message={
          reportQuery.error instanceof Error
            ? reportQuery.error.message
            : 'The report could not be loaded.'
        }
        action={
          <button type="button" onClick={() => void reportQuery.refetch()} className="btn">
            Try again
          </button>
        }
      />
    );
  }

  if (document === undefined) {
    return (
      <EmptyState
        icon={<DocumentIcon className="h-6 w-6" />}
        title="No report yet"
        description="Generate a report to turn this session into a written summary — verified against the session log."
        action={
          <button
            type="button"
            onClick={() => generate.mutate()}
            disabled={generate.isPending}
            className="btn btn-primary"
          >
            {generate.isPending ? 'Generating…' : 'Generate report'}
          </button>
        }
      />
    );
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-ink">{document.title}</h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            Generated {formatDateTime(document.generatedAt)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => generate.mutate()}
          disabled={generate.isPending}
          className="btn"
          title="Regenerate the report from the current session log"
        >
          <RefreshIcon className="h-4 w-4" />
          {generate.isPending ? 'Regenerating…' : 'Regenerate'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FORMATS.map((format) => (
          <a
            key={format.id}
            href={api().reportDownloadUrl(sessionId, format.id)}
            className="btn"
            download={`lablens-${sessionId}.${format.extension}`}
          >
            <DownloadIcon className="h-4 w-4" />
            {format.label}
          </a>
        ))}
        <a href={downloadUrl} className="btn btn-primary" download={`lablens-${sessionId}.md`}>
          <DownloadIcon className="h-4 w-4" />
          Download
        </a>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-y border-line py-2">
        <Badge tone={document.verification.passed ? 'good' : 'warn'}>
          {document.verification.passed ? 'Verified' : 'Partly verified'}
        </Badge>
        <Badge tone={document.result.status === 'completed' ? 'good' : 'neutral'}>
          {document.result.status}
        </Badge>
        <span className="text-xs text-ink-muted">
          {formatPercent(document.result.progressPercent)} progress ·{' '}
          {formatPercent(document.result.score)} score
        </span>
        {document.totalDurationMs !== null ? (
          <span className="text-xs text-ink-muted">
            · {formatDuration(document.totalDurationMs)}
          </span>
        ) : null}
      </div>

      <div className="flex gap-1 border-b border-line">
        <TabButton active={tab === 'summary'} onClick={() => setTab('summary')}>
          Summary
        </TabButton>
        <TabButton active={tab === 'markdown'} onClick={() => setTab('markdown')}>
          Markdown
        </TabButton>
      </div>

      {tab === 'summary' ? (
        <ReportSummary document={document} />
      ) : (
        <pre className="max-h-[520px] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-sunken p-3 font-mono text-xs leading-relaxed text-ink-muted">
          {renderMarkdownPreview(document)}
        </pre>
      )}
    </div>
  );
}

/** The structured summary of the report. */
function ReportSummary({ document }: { document: ReportDocument }): JSX.Element {
  return (
    <div className="space-y-5">
      <section className="space-y-1.5">
        <h4 className="eyebrow">Objective</h4>
        <p className="text-sm leading-relaxed text-ink-muted">{document.objective}</p>
      </section>

      {document.learned.text !== '' ? (
        <section className="space-y-1.5">
          <h4 className="eyebrow">What I learned</h4>
          <div className="rounded-xl border border-brand/25 bg-brand/5 p-3">
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
              {document.learned.text}
            </p>
            {document.learned.writtenByAi === false ? (
              <p className="mt-2 text-2xs text-ink-faint">
                {document.learned.reason ?? 'Written without AI assistance.'}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="space-y-2">
        <h4 className="eyebrow">Steps</h4>
        <ul className="space-y-2">
          {document.steps.map((step, index) => (
            <li key={step.id} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-ink">
                  <span className="mr-1.5 text-ink-faint tabular-nums">{index + 1}.</span>
                  {step.title}
                </span>
                <Badge
                  tone={
                    step.outcome === 'completed'
                      ? 'good'
                      : step.outcome === 'partial'
                        ? 'warn'
                        : step.outcome === 'blocked'
                          ? 'bad'
                          : 'neutral'
                  }
                >
                  {step.outcome.replace('_', ' ')}
                </Badge>
                {step.durationMs !== null ? (
                  <span className="text-2xs tabular-nums text-ink-faint">
                    {formatDuration(step.durationMs)}
                  </span>
                ) : null}
              </div>

              {step.commands.length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {step.commands.map((command) => (
                    <li key={command.seq} className="rounded-lg bg-surface-sunken px-2 py-1.5">
                      <p className="truncate font-mono text-xs text-ink">❯ {command.command}</p>
                      {command.output !== '' ? (
                        <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap font-mono text-2xs leading-relaxed text-ink-faint">
                          {command.output}
                        </pre>
                      ) : null}
                      {command.exitCode !== null && command.exitCode !== 0 ? (
                        <p className="mt-1 text-2xs text-bad">exit {command.exitCode}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              {step.mistakes.length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {step.mistakes.map((mistake) => (
                    <li
                      key={`${step.id}-${mistake.eventSeq}-${mistake.message}`}
                      className="rounded-lg border border-bad/25 bg-bad/5 px-2 py-1.5"
                    >
                      <p className="text-xs text-ink">{mistake.message}</p>
                      {mistake.resolution !== null ? (
                        <p className="mt-0.5 text-2xs text-ink-muted">
                          Resolved: {mistake.resolution}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {document.result.unattributedMistakes.length > 0 ? (
        <section className="space-y-2">
          <h4 className="eyebrow">Mistakes</h4>
          <ul className="space-y-1.5">
            {document.result.unattributedMistakes.map((mistake) => (
              <li
                key={`${mistake.eventSeq}-${mistake.message}`}
                className="rounded-lg border border-bad/25 bg-bad/5 px-2.5 py-2"
              >
                <p className="text-xs text-ink">{mistake.message}</p>
                {mistake.resolution !== null ? (
                  <p className="mt-0.5 text-2xs text-ink-muted">Resolved: {mistake.resolution}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {document.verification.issues.length > 0 ? (
        <section className="space-y-2">
          <h4 className="eyebrow">Verification</h4>
          <ul className="space-y-1.5">
            {document.verification.issues.map((issue) => (
              <li
                key={`${issue.location}-${issue.text}`}
                className="rounded-lg border border-warn/25 bg-warn/5 px-2.5 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="warn">{issue.action}</Badge>
                  <span className="text-xs text-ink-muted">{issue.location}</span>
                </div>
                <p className="mt-1 text-xs text-ink">{issue.reason}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/**
 * A plain-text preview of the report's Markdown.
 *
 * The server renders the Markdown from the same structured document, so the
 * preview is derived from the document rather than fetched separately — the
 * download is the authoritative Markdown.
 */
function renderMarkdownPreview(document: ReportDocument): string {
  const lines: string[] = [];

  lines.push(`# ${document.title}`);
  lines.push('');
  lines.push(`**Objective:** ${document.objective}`);
  lines.push('');

  if (document.learned.text !== '') {
    lines.push('## What I learned');
    lines.push('');
    lines.push(document.learned.text);
    lines.push('');
  }

  for (const [index, step] of document.steps.entries()) {
    lines.push(`## ${index + 1}. ${step.title}`);
    lines.push('');
    lines.push(`*Outcome:* ${step.outcome.replace('_', ' ')}`);
    lines.push('');
    for (const command of step.commands) {
      lines.push('```');
      lines.push(command.command);
      lines.push('```');
      if (command.output !== '') {
        lines.push('');
        lines.push(command.output);
      }
      lines.push('');
    }
  }

  lines.push('## Result');
  lines.push('');
  lines.push(
    `${document.result.status} — ${formatPercent(document.result.progressPercent)} progress, ${formatPercent(document.result.score)} score.`,
  );

  return lines.join('\n');
}

/** A tab button. */
function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      role="tab"
      aria-selected={active}
      className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
        active ? 'border-brand text-ink' : 'border-transparent text-ink-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
