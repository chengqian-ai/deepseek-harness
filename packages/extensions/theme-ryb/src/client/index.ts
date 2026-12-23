/**
 * Client entry for the RYB skin plugin. Stacks dual-mode RYB token overrides
 * over the built-in light and dark palettes and installs the Wind-Fire Wheel
 * brand mark and name into the sidebar and conversation hero slots.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ThemeRuntime Context merge (ctx.theme).
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
// Type-only: pulls the SlotRegistry Context merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the sidebar brand slot declarations.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: pulls the conversation hero brand mark slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { RYB_THEME_SOURCE, RYB_THEME_TOKENS } from './tokens.ts'
import { WindFireWheelBrandMark, WindFireWheelBrandName, WindFireWheelHeroMark } from './WindFireWheelLogo.tsx'

export { RYB_THEME_SOURCE, RYB_THEME_TOKENS } from './tokens.ts'
export {
  WindFireWheelBrandMark,
  WindFireWheelBrandName,
  WindFireWheelHeroMark,
  WindFireWheelLogo,
  type WindFireWheelLogoProps,
} from './WindFireWheelLogo.tsx'

/** Cordis services required before applying the RYB skin and brand mark. */
export const inject = ['theme', 'slots'] as const

const RYB_BRAND_PRIORITY = 100

/**
 * Register the RYB token override layer and Wind-Fire Wheel brand slots.
 * @param ctx - Client Cordis context with `theme` and `slots` injected.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.theme.overrideTokens(RYB_THEME_SOURCE, RYB_THEME_TOKENS))
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark', priority: RYB_BRAND_PRIORITY }, WindFireWheelBrandMark))
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', priority: RYB_BRAND_PRIORITY }, WindFireWheelBrandName))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: RYB_BRAND_PRIORITY }, WindFireWheelHeroMark))
}
