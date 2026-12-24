/** Sidebar navigation icon for the Plane Autopilot panel. */
import type { ReactNode } from 'react'

/** Props passed by `sidebar.panellist`. */
export interface AutopilotIconProps {
  /** Whether the sidebar is expanded. */
  readonly wide?: boolean
}

/**
 * Render a minimalist monochrome icon representing automated work item pipelines.
 * @param props - sidebar width flag.
 * @returns SVG icon element.
 */
export function AutopilotIcon({ wide }: AutopilotIconProps): ReactNode {
  const size = wide ? 16 : 18
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="2.25" y="2.75" width="5.5" height="5.5" rx="1.25" stroke="currentColor" strokeWidth="1.4" />
      <rect x="10.25" y="9.75" width="5.5" height="5.5" rx="1.25" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M7.75 5.5H12a1.5 1.5 0 0 1 1.5 1.5v2.75M5 8.25V11a1.5 1.5 0 0 0 1.5 1.5h3.75"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
