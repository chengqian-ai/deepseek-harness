/**
 * RYB (Red-Yellow-Blue) token overrides for both light and dark palettes.
 *
 * Uses warm canvas neutrals paired with painter's cobalt blue (primary),
 * saffron yellow (highlights and active accents), vermilion red (danger),
 * and forest green (success) so both schemes remain legible and cohesive.
 */
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'

/** Layer source identifier passed to `ctx.theme.overrideTokens`. */
export const RYB_THEME_SOURCE = '@deepseek-ai/dsh-theme-ryb'

/** Dual-mode `--dsw-*` token overrides implementing the RYB skin. */
export const RYB_THEME_TOKENS: ThemeTokenOverrides = Object.freeze({
  // Base canvas and layered surfaces (warm paper light / charcoal studio dark)
  '--dsw-alias-bg-base': { light: '#FDFBF7', dark: '#181715' },
  '--dsw-alias-bg-layer-1': { light: '#FFFFFF', dark: '#211F1C' },
  '--dsw-alias-bg-layer-2': { light: '#FAF6EE', dark: '#292622' },
  '--dsw-alias-bg-layer-3': { light: '#F3EDE1', dark: '#322E29' },
  '--dsw-alias-bg-module-platform': { light: '#F6F1E7', dark: '#25221E' },
  '--dsw-alias-bg-overlay': { light: '#EFE8DA', dark: '#38332D' },
  '--dsw-alias-bg-document-preview': { light: '#F4EFE4', dark: '#1B1917' },
  '--dsw-alias-card-fill': { light: '#F8F4EC', dark: '#23201C' },
  '--dsw-alias-card-fill-hover': { light: '#F1EAD9', dark: '#2C2823' },

  // Warm ink typography
  '--dsw-alias-label-primary': { light: '#24211E', dark: '#F5F0E6' },
  '--dsw-alias-label-primary-dimmed': { light: '#332E29', dark: '#E7DFD1' },
  '--dsw-alias-label-primary-bluish': { light: '#1E3A8A', dark: '#F5F0E6' },
  '--dsw-alias-label-secondary': { light: '#665F57', dark: '#BDB4A7' },
  '--dsw-alias-label-tertiary': { light: '#8A8177', dark: '#92887B' },
  '--dsw-alias-label-caption': { light: '#9E958A', dark: '#786F64' },
  '--dsw-alias-label-primary-inverted': { light: '#FDFBF7', dark: '#181715' },
  '--dsw-alias-label-primary-foreground': { light: '#FDFBF7', dark: '#181715' },

  // Warm subtle borders
  '--dsw-alias-border-l1': { light: 'rgba(44, 38, 30, 0.06)', dark: 'rgba(245, 240, 230, 0.07)' },
  '--dsw-alias-border-l2': { light: 'rgba(44, 38, 30, 0.12)', dark: 'rgba(245, 240, 230, 0.14)' },
  '--dsw-alias-border-l3': { light: 'rgba(44, 38, 30, 0.16)', dark: 'rgba(245, 240, 230, 0.19)' },
  '--dsw-alias-border-l4': { light: 'rgba(44, 38, 30, 0.22)', dark: 'rgba(245, 240, 230, 0.25)' },
  '--dsw-alias-border-selected': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-appearance-selected-border': { light: '#2A52BE', dark: '#6B93F5' },

  // RYB Primary: Cobalt Blue
  '--dsw-alias-brand-primary': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-brand-primary-invert': { light: '#1D3B8B', dark: '#F5F0E6' },
  '--dsw-alias-brand-primary-new-colorprimary-new-color': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-brand-text': { light: '#24211E', dark: '#F5F0E6' },
  '--dsw-alias-state-business-primary': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-state-business-tertiary': { light: '#E6EEFC', dark: '#223154' },
  '--dsw-alias-link': { light: '#2A52BE', dark: '#7DA2FA' },
  '--dsw-alias-trajectory-accent': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-button-primary-fill': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-button-primary-hover': { light: '#1F409A', dark: '#85A7F8' },
  '--dsw-alias-button-info-fill': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-button-info-hover': { light: '#3A63D0', dark: '#85A7F8' },
  '--dsw-alias-button-ghost-active-fill': { light: '#F3EBDD', dark: '#302B24' },
  '--dsw-alias-button-ghost-active-hover': { light: '#EAE0CD', dark: '#3B352C' },
  '--dsw-alias-toast-action': { light: '#F4C430', dark: '#F4C430' },

  // RYB Semantic accents: Vermilion Red, Saffron Yellow, Forest Green, Pigment Violet
  '--dsw-alias-state-error-primary': { light: '#D63031', dark: '#F26D6D' },
  '--dsw-alias-state-error-secondary': { light: '#E35D5B', dark: '#F58989' },
  '--dsw-alias-state-warn-primary': { light: '#D99B00', dark: '#F4C430' },
  '--dsw-alias-state-warn-secondary': { light: '#E8B32A', dark: '#F7D25C' },
  '--dsw-alias-state-warn-tertiary': { light: '#FDF3D1', dark: '#3D3114' },
  '--dsw-alias-state-warn-label': { light: '#A67200', dark: '#F4C430' },
  '--dsw-alias-state-success-primary': { light: '#2E8B57', dark: '#4CC38A' },
  '--dsw-alias-state-success-secondary': { light: '#47A370', dark: '#6AD4A1' },
  '--dsw-alias-state-success-tertiary': { light: '#E3F5EB', dark: '#1D382B' },
  '--dsw-alias-state-done-primary': { light: '#7A3E9D', dark: '#B983DE' },

  // Interactive hover & active surfaces
  '--dsw-alias-interactive-bg-hover': { light: 'rgba(42, 82, 190, 0.06)', dark: 'rgba(244, 196, 48, 0.08)' },
  '--dsw-alias-interactive-bg-active': { light: 'rgba(42, 82, 190, 0.11)', dark: 'rgba(244, 196, 48, 0.14)' },
  '--dsw-alias-interactive-bg-hover-accent': { light: 'rgba(244, 196, 48, 0.22)', dark: 'rgba(244, 196, 48, 0.2)' },
  '--dsw-alias-interactive-bg-hover-solid': { light: '#F2ECE0', dark: '#2E2A25' },
  '--dsw-alias-interactive-bg-hover-danger': { light: 'rgba(214, 48, 49, 0.08)', dark: 'rgba(242, 109, 109, 0.16)' },

  // Sidebar, bubbles, composer, menus, and code blocks
  '--dsw-specific-sidebar-fill': { light: '#F5F0E6', dark: '#1E1C19' },
  '--dsw-specific-sidebar-nav-item-active': { light: '#EBE3D3', dark: '#2D2923' },
  '--dsw-specific-sidebar-nav-item-active-accent': { light: '#FBECC8', dark: '#3B311B' },
  '--dsw-specific-bubble': { light: '#EEF2FC', dark: '#242B3A' },
  '--dsw-specific-bubble-highlight': { light: '#DCE5FA', dark: '#2E3950' },
  '--dsw-specific-input-major': { light: '#FFFFFF', dark: '#24211E' },
  '--dsw-specific-selector': { light: '#F6F1E7', dark: '#2A2723' },
  '--dsw-specific-tip': { light: '#F6F1E7', dark: '#2A2723' },
  '--dsw-menu-surface-fill': { light: 'rgba(253, 251, 247, 0.82)', dark: 'rgba(35, 32, 28, 0.78)' },
  '--dsw-alias-menu-group-header-fill': { light: 'rgba(248, 244, 236, 0.94)', dark: 'rgba(35, 32, 28, 0.94)' },
  '--dsw-specific-menu': { light: 'rgba(253, 251, 247, 0.92)', dark: 'rgba(35, 32, 28, 0.92)' },
  '--dsw-alias-markdown-code-block': { light: '#F5F0E6', dark: '#1F1D1A' },
  '--dsw-alias-markdown-code-block-banner': { light: '#EFE8DA', dark: '#272420' },
  '--dsw-alias-markdown-inline-code': { light: '#F3EDE1', dark: '#2C2824' },
  '--dsw-alias-scrollbar-bg-l1': { light: '#DDD4C3', dark: '#423D36' },
  '--dsw-alias-scrollbar-bg-l2': { light: '#D2C7B3', dark: '#4E4840' },
  '--dsw-alias-scrollbar-hover-l1': { light: '#C4B7A0', dark: '#5A5349' },
  '--dsw-alias-scrollbar-hover-l2': { light: '#B8A98F', dark: '#686055' },
  '--dsw-alias-chart-messages': { light: '#2A52BE', dark: '#6B93F5' },
  '--dsw-alias-chart-tools': { light: '#D99B00', dark: '#F4C430' },
  '--dsw-alias-chart-system': { light: '#D63031', dark: '#F26D6D' },
})
