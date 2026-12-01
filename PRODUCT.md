# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing codebase: static HTML, CSS and vanilla JS under `inkcartridges/`, deployed on Vercel. The API is `api.inkcartridges.co.nz` (separate backend repo). Check: `npm test`.

## Users

New Zealand consumers and businesses (B2C and B2B) who search by printer model or cartridge SKU to reorder ink and toner quickly. They are on mobile phones and on office desktops. The job is "find the right cartridge for my printer, add it, check out", usually a repeat purchase.

## Product Purpose

InkCartridges.co.nz sells genuine and compatible ink, toner and related printer supplies in New Zealand. It exists to make the right-cartridge lookup fast and the reorder painless. Success is a short path from printer model or SKU to a confirmed order.

## Positioning

A New Zealand supplier that sells both genuine (OEM) and compatible cartridges under the seller's own brand, with search by printer model or part number as the primary way in. Prices include 15% GST (inferred from the backend contract).

## Operating Context

- Search by printer model or cartridge SKU is the main entry point; browsing by brand and category is secondary.
- Repeat buyers reorder; business buyers use a business account area.
- Mobile phones and office desktops are both first-class.
- Checkout and payment run through the backend (Stripe); static pages must not change that behaviour.

## Capabilities and Constraints

- Never add coupons or promo codes (owner business rule, 1 Dec 2026).
- Never write unsubstantiated superlatives or "guaranteed result" claims, and never write warranty-impact claims. This follows the May 2026 Google Ads suspension. New copy must pass the backend's banned-phrase list (`src/utils/complianceClaims.js` in the backend repo).
- Keep Bulk Discount and Reward Points dollar-value messaging clear and prominent. The cart points copy format is "N points ($X.XX value toward your next order)".
- Show Compatible and XL options cleanly, without clutter.
- Compatible products carry the seller's brand. The OEM brand appears only as "compatible with".
- Preserve existing colours, brand identity and functional behaviour.
- Trust facts (guarantee, returns, shipping, organization) come from the backend's trust-signals source, never typed inline (inferred from backend invariant 9).
- Intent of "do not rewrite" copy: em-dash-heavy copy is compliance-reviewed and is not edited for style.

## Brand Commitments

Brand blue `#267FB5` and the CMYK-inspired palette (blue, magenta, yellow, black), Inter for body text, Plus Jakarta Sans for headings. The owner brief of 2026-12-01 says to strictly preserve the existing brand identity. Detector waivers for intentional brand styling live in `.impeccable/config.json`.

## Evidence on Hand

Real catalogue data and product photos come from the backend. No testimonials, customer counts or benchmark figures are recorded here; do not fabricate any.

## Product Principles

1. Lookup speed first: printer model or SKU to the right product in as few steps as possible.
2. Clarity over decoration: compatible versus genuine and pack size must be unambiguous at a glance.
3. Money messaging is plain and substantiated: dollar values, no superlatives, no promo codes.
4. Mobile and desktop are equal citizens; tap targets stay at or above `--tap-min`.
5. Change what the task needs; preserve brand and behaviour.

## Accessibility & Inclusion

Target WCAG AA. The code already tracks this: `--tap-min` is 48px, body text never drops below 16px, and `--color-primary-text` (#2173A5) exists because brand blue on white is 4.39:1. Known open findings: low-contrast, cramped-padding, skipped-heading and tight-leading (detector output, to be fixed separately).
