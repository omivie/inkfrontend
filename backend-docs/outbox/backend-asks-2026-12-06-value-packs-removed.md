# Backend asks — 2026-12-06 — /value-packs removed

From FE. NOT SENT yet. One ask, one note.

The owner judged the `/value-packs` page redundant on 2026-12-06 and asked for it to be deleted (ERR-415). The
packs themselves are unchanged: the card badge, the PDP pack offer, the cart "Switch to the set" line and
`?pack=value_pack` on a /shop landing all stay. This reverses the "keep `/value-packs`" line in
`remove-popular-and-colour-set-rows-FE-sep2026.md`.

## §1 Please drop `/value-packs` from the sitemap

`src/routes/seo.js` line 138 lists `{ loc: '/value-packs', changefreq: 'weekly', priority: '0.7' }`. After the FE
deploy that URL answers a permanent redirect to `/shop`, so the sitemap would list a redirecting URL.

## §2 Note: `value_packs` in `/api/site/value-props`

The FE no longer reads the `value_packs` section (the promo strip item "Full sets in value packs" linked to the
removed page). Nothing breaks if it stays. Remove it when convenient.

## Not yours

The Google Ads and Microsoft Ads sitelinks to `/value-packs` are the owner's to remove or repoint.
