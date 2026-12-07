import { useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ListIcon, MoonIcon, SunIcon, UsersIcon } from './icons.js';
import { useTheme } from '../hooks/useTheme.js';
import { useConnectionStatus } from '../hooks/useLiveSession.js';
import { LiveDot } from './ui.js';

/**
 * The application shell.
 *
 * The header carries the product identity, the live connection state and the
 * theme switch. The navigation is deliberately small: the student area and
 * the instructor area are the two top-level places to be.
 */

/** The navigation items. */
const NAV_ITEMS = [
  { to: '/', label: 'Sessions', icon: ListIcon },
  { to: '/labs', label: 'Labs', icon: ListIcon },
  { to: '/instructor', label: 'Instructor', icon: UsersIcon },
] as const;

export function AppShell({ children }: { children: React.ReactNode }): JSX.Element {
  const { theme, toggle } = useTheme();
  const status = useConnectionStatus();
  const routerState = useRouterState();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <header className="sticky top-0 z-30 border-b border-line bg-canvas/85 backdrop-blur supports-[backdrop-filter]:bg-canvas/70">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 sm:px-6">
          <Link
            to="/"
            className="group flex items-center gap-2.5 rounded-lg outline-none"
            aria-label="LabLens home"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand text-white shadow-sm">
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 3.75h6M10 3.75v6.5l-5 8.25a1.5 1.5 0 0 0 1.3 2.25h11.4a1.5 1.5 0 0 0 1.3-2.25l-5-8.25V3.75" />
                <path d="M7.75 14.25h8.5" />
              </svg>
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-ink">LabLens</span>
          </Link>

          <nav className="ml-2 hidden items-center gap-1 sm:flex" aria-label="Main">
            {NAV_ITEMS.map((item) => {
              const isActive =
                item.to === '/'
                  ? routerState.location.pathname === '/'
                  : routerState.location.pathname.startsWith(item.to);
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-canvas-subtle text-ink'
                      : 'text-ink-muted hover:bg-canvas-subtle hover:text-ink'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <ConnectionPill status={status} />

            <button
              type="button"
              onClick={toggle}
              className="btn btn-ghost btn-icon"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? (
                <SunIcon className="h-4 w-4" />
              ) : (
                <MoonIcon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className="btn btn-ghost btn-icon sm:hidden"
              aria-label="Toggle navigation"
              aria-expanded={menuOpen}
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.75}
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4.5 7.5h15M4.5 12h15M4.5 16.5h15" />
              </svg>
            </button>
          </div>
        </div>

        {menuOpen ? (
          <nav className="border-t border-line px-4 py-2 sm:hidden" aria-label="Mobile">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setMenuOpen(false)}
                className="block rounded-lg px-3 py-2 text-sm font-medium text-ink-muted hover:bg-canvas-subtle hover:text-ink"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        ) : null}
      </header>

      <main className="flex-1">{children}</main>
    </div>
  );
}

/** The pill that shows whether the live channel is connected. */
function ConnectionPill({ status }: { status: string }): JSX.Element {
  const connected = status === 'open';

  const label =
    status === 'open'
      ? 'Live'
      : status === 'connecting'
        ? 'Connecting'
        : status === 'error'
          ? 'Connection error'
          : 'Offline';

  const tone =
    status === 'open' ? 'text-good' : status === 'connecting' ? 'text-warn' : 'text-ink-faint';

  return (
    <span
      className={`hidden items-center gap-2 rounded-full border border-line bg-surface px-2.5 py-1 text-2xs font-medium uppercase tracking-wide sm:inline-flex ${tone}`}
      title={`Live connection: ${label}`}
    >
      {connected ? <LiveDot /> : <span className="h-2 w-2 rounded-full bg-current" />}
      {label}
    </span>
  );
}
