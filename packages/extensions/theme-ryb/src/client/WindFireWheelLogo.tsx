/**
 * Wind-Fire Wheel (风火轮) brand mark component for the RYB theme plugin.
 * Shares the same RYB cobalt, vermilion, and saffron-gold geometry as the
 * Desktop application icons so sidebar chrome and OS icon stay cohesive.
 */
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** Props for {@link WindFireWheelLogo}. */
export interface WindFireWheelLogoProps {
  /** Rendered width and height in px (default 24). */
  size?: number | undefined
  /** Optional class name for layout placement. */
  className?: string | undefined
}

const ROTATIONS = [0, 90, 180, 270] as const

/**
 * Render the RYB Wind-Fire Wheel brand mark SVG.
 * @param props.size - Square icon size in px (default 24).
 * @param props.className - Optional CSS class name.
 * @returns Decorative SVG brand mark.
 */
export function WindFireWheelLogo({ size = 24, className }: WindFireWheelLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ryb-wheel-flame" x1="480" y1="300" x2="770" y2="155" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D63031" />
          <stop offset="48%" stopColor="#EA580C" />
          <stop offset="100%" stopColor="#F4C430" />
        </linearGradient>
        <linearGradient id="ryb-wheel-wisp" x1="620" y1="265" x2="825" y2="290" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D63031" />
          <stop offset="100%" stopColor="#F4C430" />
        </linearGradient>
        <linearGradient id="ryb-wheel-cobalt" x1="280" y1="260" x2="760" y2="780" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3F6DE8" />
          <stop offset="100%" stopColor="#2A52BE" />
        </linearGradient>
      </defs>
      {ROTATIONS.map(angle => (
        <g key={angle} transform={angle === 0 ? undefined : `rotate(${angle} 512 512)`}>
          <path
            d="M 464 304 C 464 214, 536 138, 646 132 C 718 128, 774 158, 808 202 C 756 184, 702 192, 658 224 C 624 248, 606 284, 598 318 C 562 298, 512 294, 464 304 Z"
            fill="url(#ryb-wheel-flame)"
          />
          <path
            d="M 656 266 C 708 238, 768 236, 822 264 C 774 268, 732 284, 700 314 C 686 294, 672 278, 656 266 Z"
            fill="url(#ryb-wheel-wisp)"
          />
          <path
            d="M 502 454 C 492 396, 518 352, 566 328 L 598 350 C 556 372, 536 410, 542 462 Z"
            fill="url(#ryb-wheel-cobalt)"
          />
        </g>
      ))}
      <circle cx="512" cy="512" r="204" stroke="url(#ryb-wheel-cobalt)" strokeWidth="64" />
      <circle cx="512" cy="512" r="82" fill="#F4C430" />
      <circle cx="512" cy="512" r="44" fill="#D63031" />
      <circle cx="512" cy="512" r="18" fill="var(--dsw-alias-bg-base, #FDFBF7)" />
    </svg>
  )
}

/**
 * Sidebar brand mark slot occupant rendering the Wind-Fire Wheel logo.
 * @param props - Brand slot props supplying the target size.
 * @returns The rendered Wind-Fire Wheel mark.
 */
export function WindFireWheelBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <WindFireWheelLogo size={size} />
}

/**
 * Sidebar brand name slot occupant displaying "风火轮".
 * @returns The rendered brand title.
 */
export function WindFireWheelBrandName() {
  return (
    <span
      style={{
        fontSize: '15px',
        fontWeight: 600,
        lineHeight: 1.2,
        letterSpacing: '0.02em',
        color: 'var(--dsw-alias-label-primary)',
        whiteSpace: 'nowrap',
      }}
    >
      风火轮
    </span>
  )
}

/**
 * Conversation empty-hero brand mark slot occupant rendering the Wind-Fire Wheel logo.
 * @param props - Hero slot props supplying the target size.
 * @returns The rendered Wind-Fire Wheel hero mark.
 */
export function WindFireWheelHeroMark({ size }: HeroBrandMarkOwnerProps) {
  return <WindFireWheelLogo size={size} />
}
