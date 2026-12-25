import type { CSSProperties, ReactNode } from 'react'

const PATHS: Record<string, ReactNode> = {
  sidebar: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  folderOpen: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1" />
      <path d="M3 9h18l-2 9a2 2 0 0 1-2 1.6H5A2 2 0 0 1 3 18z" />
    </>
  ),
  filePlus: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      <path d="M12 11v6M9 14h6" />
    </>
  ),
  save: (
    <>
      <path d="M5 4h11l3 3v13H5z" />
      <path d="M8 4v5h7V4" />
      <path d="M8 20v-6h8v6" />
    </>
  ),
  saveAs: (
    <>
      <path d="M5 4h10l3 3v5" />
      <path d="M5 4v16h6" />
      <path d="M8 4v5h6V4" />
      <path d="M14 20h2l4.5-4.5a1.76 1.76 0 0 0-2.5-2.5L13.5 17.5V20z" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </>
  ),
  redo: (
    <>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H10a6 6 0 0 0 0 12h3" />
    </>
  ),
  map: (
    <>
      <circle cx="4.5" cy="12" r="1.8" />
      <circle cx="19" cy="6" r="2" />
      <circle cx="19" cy="18" r="2" />
      <path d="M6.3 12h3.2c3.5 0 4-6 7.5-6" />
      <path d="M6.3 12h3.2c3.5 0 4 6 7.5 6" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12C4 8 8 5 12 5s8 3 9.5 7c-1.5 4-5.5 7-9.5 7s-8-3-9.5-7z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M3 3l18 18" />
      <path d="M10.6 5.2A9.8 9.8 0 0 1 12 5c5 0 8.5 5 9 7-.2.8-.9 2.2-2.2 3.6" />
      <path d="M6.3 6.6C4.2 8 3.2 10.3 3 12c.5 2 4 7 9 7 1.7 0 3.2-.5 4.5-1.3" />
      <circle cx="12" cy="12" r="2.5" />
    </>
  ),
  fit: (
    <>
      <path d="M4 9V4h5" />
      <path d="M20 9V4h-5" />
      <path d="M4 15v5h5" />
      <path d="M20 15v5h-5" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.7L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.7L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
      <path d="M13.5 7.5l3 3" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  chevronUp: <path d="M6 15l6-6 6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  chevronLeft: <path d="M15 6l-6 6 6 6" />,
  play: <path d="M8 5l11 7-11 7z" />,
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M8 11h6M11 8v6" />
      <path d="M20 20l-4-4" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M8 11h6" />
      <path d="M20 20l-4-4" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 15l-5-5-8 8" />
    </>
  ),
  fileText: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      <path d="M9 12h6M9 16h6" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  shortcut: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M7 10h.01M10 10h.01M13 10h.01M16 10h.01M8 14h8" />
    </>
  ),
  github: (
    <>
      <path d="M9 19c-4.3 1.3-4.3-2.2-6-2.7" />
      <path d="M15 22v-3.5c0-.9.1-1.4-.4-1.9 2.2-.2 4.4-1.1 4.4-4.8a3.7 3.7 0 0 0-1-2.6 3.4 3.4 0 0 0-.1-2.6s-.8-.3-2.6 1a9.1 9.1 0 0 0-4.6 0c-1.8-1.3-2.6-1-2.6-1a3.4 3.4 0 0 0-.1 2.6 3.7 3.7 0 0 0-1 2.6c0 3.7 2.2 4.6 4.4 4.8-.4.4-.7 1-.8 1.7V22" />
    </>
  ),
}

interface Props {
  name: keyof typeof PATHS | string
  size?: number
  style?: CSSProperties
}

export default function Icon({ name, size = 15, style }: Props) {
  const content = PATHS[name] ?? PATHS.fileText
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, ...style }}
    >
      {content}
    </svg>
  )
}
