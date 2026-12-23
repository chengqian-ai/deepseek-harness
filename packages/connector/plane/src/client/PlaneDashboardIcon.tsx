/** Left-sidebar navigation icon for the Plane Dashboard panel. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render a crisp 1px-stroke kanban/dashboard glyph matching DSH sidebar icon geometry.
 * @param props - sidebar panel icon props supplying the target edge size.
 * @returns decorative SVG icon.
 */
export function PlaneDashboardIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="3.5" height="11" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <rect x="6.25" y="2.5" width="3.5" height="7.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <rect x="10.5" y="2.5" width="3.5" height="9.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}
