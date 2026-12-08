import type { ReactNode } from 'react'
import { cx } from '../../lib/utils'

export type IconName =
  | 'home'
  | 'search'
  | 'tv'
  | 'star'
  | 'star-filled'
  | 'clock'
  | 'database'
  | 'settings'
  | 'user'
  | 'compass'
  | 'play'
  | 'pause'
  | 'plus'
  | 'close'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'chevron-up'
  | 'check'
  | 'refresh'
  | 'trash'
  | 'edit'
  | 'arrow-up'
  | 'arrow-down'
  | 'filter'
  | 'sort'
  | 'grid'
  | 'list'
  | 'wifi'
  | 'link'
  | 'external'
  | 'eye'
  | 'eye-off'
  | 'volume'
  | 'volume-mute'
  | 'maximize'
  | 'minimize'
  | 'subtitles'
  | 'speed'
  | 'skip-next'
  | 'skip-prev'
  | 'lock'
  | 'unlock'
  | 'cast'
  | 'info'
  | 'alert'
  | 'heart'
  | 'download'
  | 'more'
  | 'sparkles'
  | 'film'
  | 'calendar'
  | 'flame'
  | 'picture'
  | 'layers'
  | 'pip'
  | 'arrow-left'
  | 'music'
  | 'music-2'
  | 'disc'
  | 'headphones'
  | 'radio'
  | 'library'
  | 'queue'
  | 'shuffle'
  | 'repeat'
  | 'repeat-one'
  | 'heart-filled'
  | 'folder'
  | 'file-audio'
  | 'waveform'
  | 'mic'
  | 'plus-circle'
  | 'play-circle'

const paths: Record<IconName, ReactNode> = {
  home: (
    <>
      <path d="M3 10.5 12 3l9 7.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 9.5V21h14V9.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-3.8-3.8" strokeLinecap="round" />
    </>
  ),
  tv: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="m8 3 4 3 4-3" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  star: <path d="m12 3.5 2.7 5.6 6 .8-4.4 4.2 1.1 6L12 17.3 6.6 20l1.1-6L3.3 9.9l6-.8Z" strokeLinejoin="round" />,
  'star-filled': (
    <path
      d="m12 3.5 2.7 5.6 6 .8-4.4 4.2 1.1 6L12 17.3 6.6 20l1.1-6L3.3 9.9l6-.8Z"
      strokeLinejoin="round"
      fill="currentColor"
    />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5.3l3.4 2" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="8" ry="2.8" />
      <path d="M4 5.5v13c0 1.5 3.6 2.8 8 2.8s8-1.3 8-2.8v-13" />
      <path d="M4 12c0 1.5 3.6 2.8 8 2.8s8-1.3 8-2.8" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19 12a7 7 0 0 0-.14-1.4l2.1-1.63-2-3.46-2.48 1a7 7 0 0 0-2.42-1.4L13.7 2.5h-3.4l-.36 2.6a7 7 0 0 0-2.42 1.4l-2.48-1-2 3.46 2.1 1.64A7 7 0 0 0 5 12c0 .48.05.94.14 1.4l-2.1 1.63 2 3.46 2.48-1a7 7 0 0 0 2.42 1.4l.36 2.61h3.4l.36-2.6a7 7 0 0 0 2.42-1.4l2.48 1 2-3.47-2.1-1.63c.09-.46.14-.92.14-1.4Z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 21c.8-4 3.9-6 7.5-6s6.7 2 7.5 6" strokeLinecap="round" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9 4.9-2.1Z" strokeLinejoin="round" />
    </>
  ),
  play: <path d="M8 5.5v13l11-6.5L8 5.5Z" fill="currentColor" strokeLinejoin="round" />,
  pause: (
    <>
      <rect x="7" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none" />
      <rect x="13.6" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" strokeLinecap="round" />,
  close: <path d="m6 6 12 12M18 6 6 18" strokeLinecap="round" />,
  'chevron-left': <path d="m14.5 5-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />,
  'chevron-right': <path d="m9.5 5 7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />,
  'chevron-down': <path d="m5 9.5 7 7 7-7" strokeLinecap="round" strokeLinejoin="round" />,
  'chevron-up': <path d="m5 14.5 7-7 7 7" strokeLinecap="round" strokeLinejoin="round" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />,
  refresh: (
    <>
      <path d="M20 11a8 8 0 1 0-2.3 6" strokeLinecap="round" />
      <path d="M20 4.5V11h-6.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 13h9.4l.8-13" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 11v5.5M14 11v5.5" strokeLinecap="round" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4.5L20 8.5 15.5 4 4 15.5V20Z" strokeLinejoin="round" />
      <path d="m13.5 6 4.5 4.5" />
    </>
  ),
  'arrow-up': <path d="M12 19V5m0 0-6 6m6-6 6 6" strokeLinecap="round" strokeLinejoin="round" />,
  'arrow-down': <path d="M12 5v14m0 0 6-6m-6 6-6-6" strokeLinecap="round" strokeLinejoin="round" />,
  filter: <path d="M4 6h16M7 12h10M10 18h4" strokeLinecap="round" />,
  sort: (
    <>
      <path d="M7 4v16m0 0-3-3m3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 7h6M14 12h4M14 17h2" strokeLinecap="round" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" strokeLinecap="round" />
      <circle cx="4.8" cy="6" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="4.8" cy="12" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="4.8" cy="18" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  wifi: (
    <>
      <path d="M3 9.5a14 14 0 0 1 18 0M6.5 13a9 9 0 0 1 11 0M10 16.5a4 4 0 0 1 4 0" strokeLinecap="round" />
      <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4.5 4.5 0 0 0 6.4 0l2.4-2.4a4.5 4.5 0 0 0-6.4-6.4L11 6.6" strokeLinecap="round" />
      <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-2.4 2.4a4.5 4.5 0 0 0 6.4 6.4l1.4-1.4" strokeLinecap="round" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-8 8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M18 14v5.5H4.5V6H10" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M4 4l16 16" strokeLinecap="round" />
      <path d="M9.9 5.9A10.4 10.4 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a15 15 0 0 1-3 3.6M6.3 7.8A15.7 15.7 0 0 0 2.5 12S6 18.5 12 18.5c1.2 0 2.3-.2 3.3-.7" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  volume: (
    <>
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4v-5Z" strokeLinejoin="round" />
      <path d="M15.5 9a4.3 4.3 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" strokeLinecap="round" />
    </>
  ),
  'volume-mute': (
    <>
      <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4v-5Z" strokeLinejoin="round" />
      <path d="m16 9.5 4 5M20 9.5l-4 5" strokeLinecap="round" />
    </>
  ),
  maximize: (
    <>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  minimize: (
    <>
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  subtitles: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M6.5 11h4M13.5 11h4M6.5 15h5M14.5 15h3" strokeLinecap="round" />
    </>
  ),
  speed: (
    <>
      <path d="M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z" />
      <path d="M12 12l4-3.5" strokeLinecap="round" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  'skip-next': (
    <>
      <path d="M6 5.5v13l9.5-6.5L6 5.5Z" fill="currentColor" strokeLinejoin="round" />
      <path d="M18.5 5v14" strokeLinecap="round" />
    </>
  ),
  'skip-prev': (
    <>
      <path d="M18 5.5v13L8.5 12 18 5.5Z" fill="currentColor" strokeLinejoin="round" />
      <path d="M5.5 5v14" strokeLinecap="round" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" strokeLinecap="round" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 7.5-2" strokeLinecap="round" />
    </>
  ),
  cast: (
    <>
      <path d="M3 18.5a2.5 2.5 0 0 1 2.5 2.5M3 14a7 7 0 0 1 7 7M3 9.5a11.5 11.5 0 0 1 11.5 11.5" strokeLinecap="round" />
      <path d="M7.5 4H20v13h-5.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.5v.5" strokeLinecap="round" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 2.8 20h18.4L12 4Z" strokeLinejoin="round" />
      <path d="M12 9.5v4.5M12 17v.5" strokeLinecap="round" />
    </>
  ),
  heart: <path d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3c0 5.4-7.5 10-7.5 10Z" strokeLinejoin="round" />,
  download: (
    <>
      <path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 19h14" strokeLinecap="round" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 4.5 13.4 9 18 10.4 13.4 11.8 12 16.3 10.6 11.8 6 10.4 10.6 9 12 4.5Z" strokeLinejoin="round" />
      <path d="M18.5 15.5l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3Z" strokeLinejoin="round" />
    </>
  ),
  film: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="M7.5 4.5v15M16.5 4.5v15M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2" />
      <path d="M8 3v5M16 3v5M3.5 10.5h17" strokeLinecap="round" />
    </>
  ),
  flame: (
    <path
      d="M12 21c3.9 0 6.5-2.5 6.5-6 0-2.5-1.3-4.6-3.2-6.3.2 1.8-.6 3-1.8 3.6.4-3.4-1.5-6-4-7.8.3 3.2-1.2 4.6-2.5 6.6A7 7 0 0 0 5.5 15c0 3.5 2.6 6 6.5 6Z"
      strokeLinejoin="round"
    />
  ),
  picture: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2" />
      <path d="m3.5 16 5-5 4 4 3.5-3.5 4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 9 5-9 5-9-5 9-5Z" strokeLinejoin="round" />
      <path d="m3 12.5 9 5 9-5M3 16.5l9 5 9-5" strokeLinejoin="round" />
    </>
  ),
  pip: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <rect x="12.5" y="11" width="6.5" height="5.5" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  'arrow-left': <path d="M19 12H5m0 0 6-6m-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />,
  music: (
    <>
      <path d="M9 18V6.5l10-2v11.5" strokeLinecap="round" strokeLinejoin="round" />
      <ellipse cx="6.5" cy="18" rx="2.5" ry="2.2" />
      <ellipse cx="16.5" cy="16" rx="2.5" ry="2.2" />
    </>
  ),
  'music-2': (
    <>
      <circle cx="7" cy="17.5" r="2.4" />
      <circle cx="17.5" cy="15.5" r="2.4" />
      <path d="M9.4 17.5V7l10.5-2v10.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.4 10.5 19.9 8.5" strokeLinecap="round" />
    </>
  ),
  disc: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <circle cx="12" cy="12" r="2.2" />
      <path d="M12 3.4a8.6 8.6 0 0 1 8.5 7.4" strokeLinecap="round" opacity=".55" />
    </>
  ),
  headphones: (
    <>
      <path d="M4 14v-2a8 8 0 0 1 16 0v2" strokeLinecap="round" />
      <rect x="3" y="13.5" width="4" height="7" rx="2" />
      <rect x="17" y="13.5" width="4" height="7" rx="2" />
    </>
  ),
  radio: (
    <>
      <rect x="3" y="8" width="18" height="12" rx="2.5" />
      <circle cx="15.5" cy="14" r="2.8" />
      <path d="M7 12h4M7 16h4M16.5 4 8 8" strokeLinecap="round" />
    </>
  ),
  library: (
    <>
      <path d="M4 5v14M8 5v14" strokeLinecap="round" />
      <rect x="11.5" y="4.5" width="4" height="15" rx="1" />
      <path d="m17 6 3 12.5" strokeLinecap="round" />
    </>
  ),
  queue: (
    <>
      <path d="M4 6h11M4 12h8M4 18h6" strokeLinecap="round" />
      <path d="M17 12v7.5" strokeLinecap="round" />
      <path d="m17 12 4-1.5v5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="15.6" cy="19.4" r="1.5" />
    </>
  ),
  shuffle: (
    <>
      <path d="M4 7h3.2c4.8 0 4.8 10 9.6 10H20" strokeLinecap="round" />
      <path d="m17.5 14.5 3 2.5-3 2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 17h3.2c1.9 0 3-1.6 4-3.4M13.8 9.2c1-1.5 2.1-2.2 3.8-2.2H20" strokeLinecap="round" />
      <path d="m17.5 4.5 3 2.5-3 2.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  repeat: (
    <>
      <path d="M17 4.5 20 7l-3 2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H20" strokeLinecap="round" />
      <path d="M7 19.5 4 17l3-2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H4" strokeLinecap="round" />
    </>
  ),
  'repeat-one': (
    <>
      <path d="M17 4.5 20 7l-3 2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 11V9.5A2.5 2.5 0 0 1 6.5 7H20" strokeLinecap="round" />
      <path d="M7 19.5 4 17l3-2.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 13v1.5a2.5 2.5 0 0 1-2.5 2.5H4" strokeLinecap="round" />
      <path d="M11.5 10.5 13 9.5V14.5" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  'heart-filled': (
    <path
      d="M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3c0 5.4-7.5 10-7.5 10Z"
      strokeLinejoin="round"
      fill="currentColor"
    />
  ),
  folder: (
    <>
      <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" strokeLinejoin="round" />
      <path d="M3.5 10.5h17" />
    </>
  ),
  'file-audio': (
    <>
      <path d="M6 3.5h7.5L19 9v11.5H6V3.5Z" strokeLinejoin="round" />
      <path d="M13 3.5V9h6" strokeLinejoin="round" />
      <path d="M10 17.5v-5l4.5-1v4.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="9.2" cy="17.6" r="1.3" />
      <circle cx="13.7" cy="16" r="1.3" />
    </>
  ),
  waveform: (
    <>
      <path d="M4 10v4M7 7.5v9M10 5v14M13 8.5v7M16 6v12M19 9.5v5" strokeLinecap="round" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" strokeLinecap="round" />
    </>
  ),
  'plus-circle': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8v8M8 12h8" strokeLinecap="round" />
    </>
  ),
  'play-circle': (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10 8.5v7l5.5-3.5L10 8.5Z" fill="currentColor" strokeLinejoin="round" />
    </>
  )
}

interface Props {
  name: IconName
  size?: number
  className?: string
  strokeWidth?: number
}

export default function Icon({ name, size = 18, className, strokeWidth = 1.8 }: Props): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      aria-hidden
      className={cx('shrink-0', className)}
    >
      {paths[name]}
    </svg>
  )
}
