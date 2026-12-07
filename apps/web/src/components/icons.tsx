import type { SVGProps } from 'react';

/**
 * The icon set.
 *
 * The icons are inline SVG so the dashboard carries no icon-font dependency
 * and every glyph inherits the current colour and stroke width.
 */

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps & { children: React.ReactNode }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export function PlayIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M6.75 5.25v13.5l11-6.75-11-6.75Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function PauseIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M8.25 5.25v13.5M15.75 5.25v13.5" strokeWidth={2.25} />
    </Icon>
  );
}

export function SkipBackIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M18 6 9.75 12 18 18V6ZM6.75 5.25v13.5" />
    </Icon>
  );
}

export function SkipForwardIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M6 6l8.25 6L6 18V6ZM17.25 5.25v13.5" />
    </Icon>
  );
}

export function RestartIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M3.75 12a8.25 8.25 0 1 0 2.6-6" />
      <path d="M3.75 4.5V10h5.5" />
    </Icon>
  );
}

export function TerminalIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M4.5 5.25h15a1.5 1.5 0 0 1 1.5 1.5v10.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.25V6.75A1.5 1.5 0 0 1 4.5 5.25Z" />
      <path d="m7.5 10 2.25 2.25L7.5 14.5M12.75 14.25h3.75" />
    </Icon>
  );
}

export function ListIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M8.25 6.75h11.5M8.25 12h11.5M8.25 17.25h11.5M4.5 6.75h.008M4.5 12h.008M4.5 17.25h.008" />
    </Icon>
  );
}

export function ChartIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M4.5 19.5h15M7.5 16.5V9.75M12 16.5V5.25M16.5 16.5v-4.5" />
    </Icon>
  );
}

export function DocumentIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M14 3.75H7.5A1.5 1.5 0 0 0 6 5.25v13.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V8.25L14 3.75Z" />
      <path d="M13.5 3.75v4.5h4.5M9 13.5h6M9 16.5h4" />
    </Icon>
  );
}

export function DownloadIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M12 3.75v11.25m0 0 4.5-4.5m-4.5 4.5-4.5-4.5M4.5 19.5h15" />
    </Icon>
  );
}

export function SparkIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M12 3.75 13.9 9.1 19.25 11 13.9 12.9 12 18.25 10.1 12.9 4.75 11 10.1 9.1 12 3.75Z" />
      <path d="M18.75 16.5v3M17.25 18h3" />
    </Icon>
  );
}

export function LightBulbIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M9 17.25h6M10 20.25h4M12 3.75a5.25 5.25 0 0 0-3 9.58v1.67h6v-1.67a5.25 5.25 0 0 0-3-9.58Z" />
    </Icon>
  );
}

export function WarningIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M12 4.5 2.75 20.25h18.5L12 4.5Z" />
      <path d="M12 10.5v4.5M12 17.75h.008" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="m5 12.75 4.5 4.5L19 7.5" />
    </Icon>
  );
}

export function CheckCircleIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M20.25 12a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0Z" />
      <path d="m8.25 12.25 2.5 2.5 5-5.5" />
    </Icon>
  );
}

export function CircleIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M20.25 12a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0Z" />
    </Icon>
  );
}

export function ClockIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M20.25 12a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0Z" />
      <path d="M12 7.5V12l3 1.5" />
    </Icon>
  );
}

export function ChevronDownIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="m6.75 9.75 5.25 5.25 5.25-5.25" />
    </Icon>
  );
}

export function ChevronRightIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="m9.75 6.75 5.25 5.25-5.25 5.25" />
    </Icon>
  );
}

export function SunIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M12 4.5v-2M12 21.5v-2M4.5 12h-2M21.5 12h-2M6.7 6.7 5.3 5.3M18.7 18.7l-1.4-1.4M6.7 17.3l-1.4 1.4M18.7 5.3l-1.4 1.4" />
      <path d="M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z" />
    </Icon>
  );
}

export function MoonIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M20.25 14.25A8.25 8.25 0 0 1 9.75 3.75a8.25 8.25 0 1 0 10.5 10.5Z" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="m20.25 20.25-4.5-4.5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z" />
    </Icon>
  );
}

export function RefreshIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M20.25 11.25a8.25 8.25 0 1 0-1.1 5.6" />
      <path d="M20.25 4.5v6.75h-6.75" />
    </Icon>
  );
}

export function LockIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M7.5 10.5V8.25a4.5 4.5 0 0 1 9 0v2.25" />
      <path d="M6.75 10.5h10.5A1.25 1.25 0 0 1 18.5 11.75v7A1.25 1.25 0 0 1 17.25 20H6.75A1.25 1.25 0 0 1 5.5 18.75v-7A1.25 1.25 0 0 1 6.75 10.5Z" />
    </Icon>
  );
}

export function FlaskIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M9.75 3.75v6L4.5 18a1.5 1.5 0 0 0 1.3 2.25h12.4A1.5 1.5 0 0 0 19.5 18l-5.25-8.25v-6" />
      <path d="M8.25 3.75h7.5M7.5 14.25h9" />
    </Icon>
  );
}

export function RouteIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <circle cx="6" cy="6.75" r="2.25" />
      <circle cx="18" cy="17.25" r="2.25" />
      <path d="M8.25 6.75h4.5a3 3 0 0 1 0 6h-1.5a3 3 0 0 0 0 6h5.25" />
    </Icon>
  );
}

export function LayersIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="m12 3.75 8.25 4.5L12 12.75 3.75 8.25 12 3.75Z" />
      <path d="m4.5 12 7.5 4.125L19.5 12M4.5 15.75l7.5 4.125 7.5-4.125" />
    </Icon>
  );
}

export function UsersIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M15.75 19.5v-1.5a3.75 3.75 0 0 0-3.75-3.75H6.75A3.75 3.75 0 0 0 3 17.25v1.5" />
      <circle cx="9.375" cy="7.875" r="3.375" />
      <path d="M21 19.5v-1.5a3.75 3.75 0 0 0-2.625-3.581M15.75 4.666a3.375 3.375 0 0 1 0 6.583" />
    </Icon>
  );
}

export function HelpIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M9.75 9.75a2.25 2.25 0 1 1 3.375 1.956c-.6.3-.975.9-.975 1.544v.5M12 16.875h.008" />
    </Icon>
  );
}

export function FilterIcon(props: IconProps): JSX.Element {
  return (
    <Icon {...props}>
      <path d="M3.75 5.25h16.5l-6.375 7.5v5.25l-3.75 2.25v-7.5L3.75 5.25Z" />
    </Icon>
  );
}
