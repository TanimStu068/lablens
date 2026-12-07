import type { ReactNode } from 'react';

/**
 * Small, shared presentational pieces.
 *
 * These are the building blocks every page uses: skeletons while data loads,
 * an empty state when there is nothing to show, and the badges and pills that
 * carry a status.
 */

/** A shimmering placeholder used while a query is loading. */
export function Skeleton({ className = '' }: { className?: string }): JSX.Element {
  return (
    <div
      aria-hidden="true"
      className={`relative overflow-hidden rounded-md bg-canvas-subtle ${className}`}
    >
      <div className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-ink/[0.06] to-transparent" />
    </div>
  );
}

/** A stack of skeleton lines, for a paragraph that is still loading. */
export function SkeletonLines({
  count = 3,
  className = '',
}: {
  count?: number;
  className?: string;
}): JSX.Element {
  return (
    <div className={`space-y-2 ${className}`}>
      {Array.from({ length: count }, (_unused, index) => (
        <Skeleton key={index} className={index === count - 1 ? 'h-3 w-2/3' : 'h-3 w-full'} />
      ))}
    </div>
  );
}

/** The illustration and copy shown when a list has nothing in it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-canvas-subtle text-ink-faint">
        {icon}
      </div>
      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <p className="mx-auto max-w-sm text-sm leading-relaxed text-ink-muted">{description}</p>
      </div>
      {action}
    </div>
  );
}

/** The panel shown when a request failed. */
export function ErrorState({
  title = 'Something went wrong',
  message,
  action,
}: {
  title?: string;
  message: string;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-bad/30 bg-bad/10 text-bad">
        <svg
          viewBox="0 0 24 24"
          className="h-6 w-6"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"
          />
        </svg>
      </div>
      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <p className="mx-auto max-w-sm text-sm leading-relaxed text-ink-muted">{message}</p>
      </div>
      {action}
    </div>
  );
}

/** The tones a badge can carry. */
export type BadgeTone = 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'brand';

/** A small status label. */
export function Badge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}): JSX.Element {
  const tones: Record<BadgeTone, string> = {
    neutral: 'bg-canvas-subtle text-ink-muted border border-line',
    good: 'bg-good/10 text-good border border-good/25',
    warn: 'bg-warn/10 text-warn border border-warn/25',
    bad: 'bg-bad/10 text-bad border border-bad/25',
    info: 'bg-info/10 text-info border border-info/25',
    brand: 'bg-brand/10 text-brand-ink border border-brand/25',
  };

  return <span className={`badge ${tones[tone]} ${className}`}>{children}</span>;
}

/** A coloured dot that marks a live or active thing. */
export function LiveDot({ className = '' }: { className?: string }): JSX.Element {
  return (
    <span className={`relative flex h-2 w-2 ${className}`}>
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-good opacity-60" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-good" />
    </span>
  );
}
