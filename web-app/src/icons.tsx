import type { ComponentChildren } from 'preact';

const P = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  cloud: 'M3 3l18 18M8 17H6.5A4.5 4.5 0 0 1 6 8.03M10 6.2A6 6 0 0 1 17.7 10 4 4 0 0 1 20 17',
  alert: 'M12 3l10 18H2L12 3zM12 10v5M12 18v.01',
  up: 'M12 19V5M6 11l6-6 6 6',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  pause: 'M9 6v12M15 6v12',
  book: 'M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2V5zM4 19a2 2 0 0 1 2-2h12',
  hash: 'M5 9h14M5 15h14M10 4L8 20M16 4l-2 16',
  lines: 'M4 6h16M4 12h16M4 18h10',
  tag: 'M3 12V4h8l10 10-8 8L3 12z',
  clock: 'M12 7v5l3 2',
  cal: 'M8 3v4M16 3v4M4 9h16M5 5h14v15H5z',
  key: 'M11 12l9-9M17 6l3 3',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8',
  plus: 'M12 5v14M5 12h14',
  table: 'M4 4h16v16H4zM4 10h16M10 10v10',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  user: 'M4 21a8 8 0 0 1 16 0',
  search: 'M20 20l-4-4',
} as const;

export type IconName = keyof typeof P;

export function Icon({ name, size }: { name: IconName; size?: number }): ComponentChildren {
  return (
    <svg class="i" viewBox="0 0 24 24" style={size ? { width: size, height: size } : undefined} aria-hidden="true">
      <path d={P[name]} />
      {name === 'key' && <circle cx="8" cy="15" r="4" />}
      {name === 'clock' && <circle cx="12" cy="12" r="9" />}
      {name === 'tag' && <circle cx="7.5" cy="8.5" r="1" />}
      {name === 'sliders' && (<><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>)}
      {name === 'user' && <circle cx="12" cy="8" r="4" />}
      {name === 'search' && <circle cx="11" cy="11" r="7" />}
    </svg>
  );
}
