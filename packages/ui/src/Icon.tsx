const paths = {
  compass:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM16.5 7.5l-3 6-6 3 3-6z',
  mixed:'M3 3H21V11H3ZM3 15H10V21H3ZM14 15H21V21H14Z',
  gallery:'M3 4H21V20H3ZM3 17L9 11L14 16L17 13L21 17M15 9H16',
  star:'M12 2L15 8.4L22 9.4L17 14.3L18.2 21.3L12 18L5.8 21.3L7 14.3L2 9.4L9 8.4Z',
  menu:'M3 6h18M3 12h18M3 18h18',
  close:'m6 6 12 12M6 18 18 6',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  plus:'M5 12h14M12 5v14',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  all:'M3 4h7v9H3zM14 4h7v5h-7zM3 17h7v3H3zM14 13h7v7h-7z',
  list:'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
  bookmark:'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5-7 5Z',
  folder:'M3 18V6Q3 4 5 4H9l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
  mkdir:'M3 18V6Q3 4 5 4H9l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM9 13.5h6M12 10.5v6',
  arrow:'m9 6 6 6-6 6',
  home:'M3 10l9-7 9 7v9q0 2-2 2h-4v-8H9v8H5q-2 0-2-2Z',
  work:'M3 9q0-2 2-2h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM8 7V5q0-2 2-2h4q2 0 2 2v2M3 12q9 3 18 0M12 12v3',
  space:'M3 8l9-5 9 5-9 5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  dots:'M4 12h.5M12 12h.5M20 12h.5',
  settings:'M10.3 2h3.4l.5 2.3 1.7.7 2-1.2 2.3 2.3-1.2 2 .7 1.7 2.3.5v3.4l-2.3.5-.7 1.7 1.2 2-2.3 2.3-2-1.2-1.7.7-.5 2.3h-3.4l-.5-2.3-1.7-.7-2 1.2-2.3-2.3 1.2-2-.7-1.7L2 13.7v-3.4l2.3-.5.7-1.7-1.2-2 2.3-2.3 2 1.2 1.7-.7ZM15.3 12a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 1 1 6.6 0Z',
  moon:'M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4',
  trash:'M3 6h18M5 6l1 13q0 2 2 2h8q2 0 2-2l1-13M9 6V3h6v3M10 10v7m4 0v-7',
  history:'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v6l3 2',
  sync:'M5 18a5 5 0 0 1 0-10 7.5 7.5 0 0 1 14 2 4 4 0 0 1 0 8M12 21V12m-4 4 4-4 4 4',
  edit:'m4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1 1-5ZM14 6l4 4',
  copy:'M9 9h11v12H9zM15 5V3H4v12h1',
  up:'M12 20V4m-7 7 7-7 7 7',
  down:'M12 4v16m7-7-7 7-7-7',
  reload:'M3 4v6h6M3 10a9 9 0 0 1 16-4M21 20v-6h-6m6 0a9 9 0 0 1-16 4'
} as const

export type IconName = keyof typeof paths

export function Icon({ name }: { name: IconName | '' }) {
  if (!name) return null
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'dots' ? 3 : 1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
