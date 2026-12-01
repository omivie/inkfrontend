---
name: InkCartridges.co.nz storefront
description: Incumbent design system, recorded from inkcartridges/css/base.css (tokens), components.css, layout.css and pages.css.
colors:
  primary: "#267FB5"
  primary-light: "#D4E8F5"
  primary-dark: "#1A5A82"
  primary-text: "#2173A5"
  magenta: "#C71F6E"
  magenta-light: "#F6D6E4"
  magenta-dark: "#7E1244"
  yellow: "#F4C430"
  yellow-light: "#FFF1C2"
  yellow-dark: "#B08A00"
  black: "#111111"
  white: "#FFFFFF"
  steel-50: "#F8FAFC"
  steel-100: "#F1F5F9"
  steel-200: "#E2E8F0"
  steel-300: "#CBD5E1"
  steel-400: "#94A3B8"
  steel-500: "#64748B"
  steel-600: "#475569"
  steel-700: "#334155"
  steel-800: "#1E293B"
  steel-900: "#0F172A"
  ink-wash: "#0C1222"
  success-green: "#16A34A"
  input-error: "#EF4444"
typography:
  body:
    fontFamily: "Inter, Inter Fallback, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
  heading:
    fontFamily: "Plus Jakarta Sans, Plus Jakarta Sans Fallback, system-ui, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.03em"
  label:
    fontFamily: "Inter, Inter Fallback, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.9375rem"
rounded:
  sm: "3px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
  full: "9999px"
spacing:
  1: "4px"
  2: "8px"
  3: "12px"
  4: "16px"
  5: "20px"
  6: "24px"
  8: "32px"
  10: "40px"
  12: "48px"
  16: "64px"
  20: "80px"
  24: "96px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "12px 24px"
  button-primary-hover:
    backgroundColor: "{colors.primary-dark}"
  product-card:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.lg}"
---

# Design System: InkCartridges.co.nz storefront

## Overview

This file records the incumbent system (inferred from the code); it is not a new direction. The look is clean and functional retail: white surfaces, steel-grey text, brand blue for action and trust, with magenta and yellow as accents from the CMYK ink identity. A four-colour accent strip (blue, magenta, yellow, dark steel) is the signature motif (`--accent-strip-gradient`, `.footer-stripe`). Typography is Inter for body and Plus Jakarta Sans for headings. Dark "ink wash" sections (`#0C1222`) are used for atmosphere.

Brand styling that the detector flags (side-tab stripes, Inter, glow on dark, loading dots, progress shine, bounce easing, icon tiles, stripes) is intentional and waived in `.impeccable/config.json`. Do not remove it as part of unrelated work.

## Colors

- **Primary action and trust: brand blue `#267FB5`** (`--cyan-primary`, hover `#1A5A82`, tint `#D4E8F5`). On white it is 4.39:1, under AA, so blue TEXT and small fills on light grounds use `--color-primary-text` `#2173A5` (5.17:1). Filled primary buttons put white on `#267FB5`; the detector reports this as low-contrast and it is a known open fix.
- **Magenta `#C71F6E`**: energy, secondary accent, error (`--color-error` is `#7E1244`).
- **Yellow `#F4C430`**: attention, alerts, warning backgrounds (`#FFF1C2`).
- **Steel greys** carry all text and borders: text `steel-700`, headings `steel-900`, light text `steel-600`, muted `steel-400`, borders `steel-200`.
- **Product photos sit on pure white** (`--product-image-bg`), pinned by a test.
- Success reuses blue; `#16A34A` is only for specific success states.

## Typography

Inter (self-hosted variable woff2, metric-matched Arial fallback to avoid layout shift) for body and UI. Plus Jakarta Sans for headings. System mono for SKUs and technical data. Never use an `@import`; fonts are self-hosted.

Scale (rem): xs 0.8125, sm 0.9375, base 1.0625, md 1.1875, lg 1.3125, xl 1.5625, 2xl 1.875, 3xl 2.375, 4xl 3.125. Fluid steps for mobile: `--step-body` 16 to 17px (never below 16px), `--step-h1` to `--step-h3`. Weights 400/500/600/700/800. Line heights: tight 1.25 (headings), normal 1.5, relaxed 1.75. Tight tracking `-0.03em` on large headings, wide `0.025em` on uppercase labels.

## Layout

Spacing is an 8px-based scale (`--spacing-1` 4px to `--spacing-24` 96px) with aliases xs to 3xl. The container is `--container-max-width` (at least 1200px, wider on big screens, while keeping 100px side gutters clear of the Google reviews badge); gutter is fluid `--container-padding` (16 to 32px). Breakpoints 640, 768, 1024, 1280. The header is mobile-first with its own steps at 480, 768 and 1100px: hamburger below 1100, full nav row above. Mobile ergonomics: `--tap-min` 48px targets, `--tap-gap` 8px, `--header-h` 56px, `--safe-bottom` for iOS. Product cards use container queries (`pcard`).

## Elevation & Depth

Soft slate-tinted shadows `--shadow-xs` to `--shadow-2xl` (rgba(15,23,42)); cards lift on hover with `--shadow-lg`, a blue border and a 4px upward shift. Coloured glows (`--shadow-cyan`, `--shadow-magenta`, `--shadow-yellow`) are brand accents. Z-index scale: dropdown 100, sticky 200, fixed 300, modal-backdrop 400, modal 500, popover 600, tooltip 700. Use the tokens, never raw numbers.

## Shapes

Radii: 3px (sharp small), 6px (buttons, inputs), 8px (cards), 12px (large cards), 16px (modals), full (pills, avatars). Borders are 1px steel-200; 2px for emphasis.

## Components

- **Buttons** (`.btn`): flex, 12px by 24px padding, semibold, 6px radius. Variants `--primary` (blue fill, white text), `--secondary`, `--outline`, `--ghost`/`--text`, `--white`, `--success`, `--error`; sizes `--small`/`--sm`/`--large`; `--full-width`; `--express` for express checkout.
- **Product card** (`.product-card`): white, 1px border, 8px radius, column flex with image wrapper, subtype badge, favourite and cart buttons. Compatible and XL/pack options show as subtype badges, kept compact.
- **Forms** (`.form-input`): 6px radius, steel border, error state `#EF4444`.
- **Header** (`.site-header`, `.header-actions`, `.nav-menu`, mega-menu) and **footer** (`.footer-stripe` accent strip, columns, newsletter, trust list).
- **Money messaging**: Bulk Discount and Reward Points dollar values are prominent, with cart copy "N points ($X.XX value toward your next order)".

## Do's and Don'ts

Do:
- Use CSS variables from `base.css`, never hard-coded colours, sizes or z-indexes.
- Keep tap targets at or above 48px and body text at or above 16px.
- Use `--color-primary-text` for blue text on light backgrounds.
- Keep compatible products under the seller's brand; the OEM appears only as "compatible with".

Don't:
- Never add coupons or promo codes.
- Never write unsubstantiated superlatives ("Save up to N%", "Lowest Price", "Best in NZ", "Guaranteed [result]") or warranty-impact claims.
- Don't introduce a new font, palette or radius scale, and never add an `@import` for fonts.
- Don't commit the output of `scripts/stamp-versions.js`.
