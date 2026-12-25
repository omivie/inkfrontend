# Backend correspondence — status index

Audited **2026-09-09**; restructured **2026-10-15** (owner): one outgoing file, answered docs deleted. Last updated **2026-12-06**.
`outbox/` = what we still need from the backend. `inbox/` = what the backend sent us. See `README.md`.

---

## 2026-12-06 — `outbox/` emptied: the backend is edited directly now

Owner, 2026-12-06: the backend repo (`~/Desktop/ink_backend`) is open to us, so asks are closed in code, not written up.
All six outbox notes were deleted (ERR-418). Every ask they held, and what happened to it:

| Ask (note) | Result |
|---|---|
| `/value-packs` out of the sitemap (12-06 §1) | **Done** in backend `de26a07a` (pushed 2026-12-06) |
| `value_packs` in `/api/site/value-props` (12-06 §2) | **Left**: the backend's ad-claim registry reads it; the FE ignores it |
| CORS only for `-omivies-projects.vercel.app` (11-29 §0.2) | **Done** in `de26a07a` |
| Refuse direct Render calls (11-29 §0.3) | Already live (ERR-409) |
| Missing-compatibility count on diagnostics (11-29 §0.4) | **Done** in `de26a07a` + the FE tile. NOT run against the live database |
| `compatible_printer_count` on admin rows (11-29 §0.5) | **Done another way**: the FE calls the existing `POST /api/admin/products/compat-counts` once per page |
| "Cookie settings" in the bot footer; bot `/privacy` §6 paragraphs (11-29 §0.6, §2) | **Done** in `de26a07a` |
| Patch resend, `fe-p1-bundle.md` §7, sample URLs (11-29 §0.1, §0.7) | **Dropped**: the patches were found (11-30); the rest is readable in the backend repo |
| `localhost:*` CORS (11-29 §0.8) | **No change**: dev stays on `:3000` |
| cart-summary `suggestion_clicks` zeros; kpi `ads_spend` `\|\| 0` (11-30 mismatches 3, 4) | **Done** in `de26a07a`: null when unknown |
| `supplier_basis` `default` / `source_rule` (11-26 §8) | **Answered** from `resolveLineSupplier` and documented in the backend's `.claude/rules/orders.md`: `source_rule` = genuine ⇒ DSNZ, `default` = compatible with no other fact ⇒ Augmento. No ribbon pack found in the first 100 of 107 public ribbon rows (all `single`) |
| `visitor_id` on cart events (11-30 mismatch 5) | **Answered**: the validator strips it (`stripUnknown`), it is stored nowhere. **Open**: stop sending it, or add a column |
| INV-3275: product-less invoice lines never reach the shadow order (11-26 §7) | **OPEN**. Needs a change to `sync_invoice_shadow_order` (a migration). No database credentials on this machine. The FE fill (ERR-404) stays; tiles still overstate August by $85.51 |
| `traffic/timeseries` cannot carry `offshore_bounce_views_excluded` (11-30 mismatch 2) | **OPEN**. The RPC returns a bare array; needs a migration |
| `/api/search/smart` toner ⇄ drum pairing; `exact_product` on 16 Brother codes (11-29 search §1) | **Not built**: the FE's extra GET (ERR-405) uses the backend's own pairing and stays. Changing `/smart` needs the brand × category replay, which needs the database |
| Five Brother toner codes with no drum: TN200/240/258/259/645 (11-29 search §2) | **OPEN**: catalogue gap, not code. Owner or supplier feed |
| Waitlist status edge-cached under `/api/products/` (11-30 mismatch 1) | **OPEN**: a Cloudflare rule. No client calls the route |
| SEO P1: `middleware.js` conflict at 0002, loud FE-1 shell-fetch failure, FE-1 and the limiter (seo-nov26) | **OPEN**: all three live on our `seo-phase2-preview` branch. Proposed: keep both sides of the conflict. Waits for the owner's staging go-ahead |
| Product `ink_type` and `ink_volume_ml` are not stored (ERR-424, added 2026-12-25) | **OPEN**: built on backend branch `ink-type-dec2026`. Apply migrations 263 and 264 in Supabase FIRST, then merge. No database credentials on this machine |
| Owner: `INDEXNOW_KEY` on Render, MFA enrolment, Ads sitelinks to `/value-packs` | **Owner** |

The sections below are history.

## `outbox/` — the ONE outgoing file (history)

**2026-12-06:** `outbox/backend-asks-2026-12-06-value-packs-removed.md` — **NOT sent.** Owner had `/value-packs` deleted (ERR-415); asks the backend to drop it from the sitemap (`src/routes/seo.js`). `value_packs` in value-props is no longer read.

**2026-11-30:** `outbox/fe-reply-2026-11-29.md` — **NOT sent.** Answers `inbox/backend-update-2026-11-29.md` (coupon refusals ERR-410,
consent 0030 ERR-407, admin grants ERR-406, patch series rebuilt ERR-408, Render address ERR-409) and the 27 Nov note. Asks: resend patches
0011/0013/0016/0023/0024/0026/0029 + `fe-qa-patches-2026-11-28.md`; missing-compatibility count on diagnostics; `compatible_printer_count` on
admin list rows; "Cookie settings" in the bot footer; current `fe-p1-bundle.md` §7 + sample URLs for 27 Nov claims 1/3; optional
`localhost:*` CORS. Gives: Vercel team slug `omivies-projects`; the three `/privacy` §6 paragraphs for their bot copy (send with the
0030 go-live date).

**2026-11-26:** `outbox/backend-asks-2026-11-26-dashboard-followup.md` — §1–§6 **ANSWERED** by
`inbox/backend-asks-2026-11-26-dashboard-followup-backend-response.md` (`bc40b01`, migration 221) and deleted from the file;
measured 2026-11-26 by `npm run probe:backend-26nov` (26/27 — the 1 FAIL is §7) and `probe:supplier-freight` (all green).
FE side ERR-397. **§7 was not in the reply** (added late 11-26, possibly after their copy). §8 added after `fe97a98` (ERR-399). The file holds §7 + §8, NOT sent yet.

| § | Ask | Written | Status (2026-11-26) |
|---|---|---|---|
| 1 | `revenue-series` net of refunds | 2026-11-26 | **shipped** — Σ = kpi (6,432.20 / 5,877.15); FE label "after refunds"; Expenses chart now uses it (no 365 cap) |
| 2 | kpi `refund_rate` definition | 2026-11-26 | **shipped** — Oct 0.0, 30d 1.9 = processed ÷ orders |
| 3 | `out_of_stock` 813 vs 608 | 2026-11-26 | **answered** — 813 = shopper view (genuine + packs), 608 = supplier feed; Dashboard tile now 813 |
| 4 | Σ daily buckets = total | 2026-11-26 | **shipped** — exact (probes tightened) |
| 5 | `daily-revenue` ≤ 365 | 2026-11-26 | **answered** — use revenue-series; FE wrapper deleted |
| 6 | Augmento free at $100 INCL GST | 2026-11-26 | **shipped** — 8 orders free ($109); `goods_cost_incl_gst`/`free_threshold_incl_gst` live |
| 7 | Product-less invoice lines (INV-3275) never reach the shadow order | 2026-11-26 | **open, resent** — still 0 items / `cost_complete:false` after `bc40b01` |
| 8 | `supplier_basis` `default` / `source_rule` undocumented; does `default` still send ribbon-built packs to Augmento? | 2026-11-26 | **open, NOT sent** — 67 `default` (Augmento) + 62 `source_rule` (DSNZ) of 306 consignments; FE renders no basis, probe watches for a sixth value (ERR-399) |

**2026-11-25:** `outbox/backend-asks-2026-11-25-dashboard.md` — SENT (owner deleted the file 2026-11-26) and **ANSWERED** by
`inbox/backend-asks-2026-11-25-dashboard-backend-response.md` (all six sections shipped in one deploy, migrations 218–220).
Measured 2026-11-26 by `npm run probe:backend-25nov` (READ-ONLY): every figure in the reply's live-check table matches to the
cent. FE side: ERR-394 — the Dashboard reads `dashboard-summary`, every money-truth adjustment is deleted, Dashboard (new) merged.

| § | Ask | Written | Status (2026-11-26) |
|---|---|---|---|
| 1 | Invoice shadow orders dated by `issue_date` + backfill | 2026-11-25 | **shipped** — 37/37 shadow orders = issue date; Oct `invoice_revenue` 1,074.27 (7) |
| 2 | One P&L definition (pnl by NZ month; bundle series = kpi) | 2026-11-25 | **shipped** — Oct pnl = kpi = dashboard-summary to the cent; pnl now IGNORES `?days` (FE sends `start_date`/`end_date`) |
| 3 | Processed refunds off on `refunded_at`; `refunds` on kpi | 2026-11-25 | **shipped** — 30d revenue 6,432.20 after 59.40; refunds rows carry `order_status` |
| 4 | Operating expenses by `expense_date` (accrual) | 2026-11-25 | **shipped** — Oct opex 2,766.89 reproduced from the expense rows by bill date |
| 5 | Built-in `gst_payment` excluded from opex | 2026-11-25 | **shipped** — listed by `/expense-categories` (kind `tax_payment`); G.S.T row moved; FE `backendPending` removed |
| 6 | One `dashboard-summary` endpoint; `traffic/timeseries` speed | 2026-11-25 | **shipped** — Dashboard cold load: money at 3.3 s, 21 API requests, 0 per-order GETs (was 17.0 s / 147) |

**2026-11-24:** `outbox/backend-asks-2026-11-24.md` — SENT (owner deleted the file 2026-11-26); no reply yet — every § below is still open.

| § | Ask | Written | Status (2026-11-24) |
|---|---|---|---|
| 1 | 8 Brother split-black KCMY value packs (LC137XL/LC139XL + LC135, LC237XL/LC239XL + LC235XL), genuine + compatible; tag colour code AND black code in `series_codes` so they list under the CMY set (owner) | 2026-11-24 | open |
| 2 | HP split-black KCMY packs: compatible 932/933; genuine + compatible 934/935 and 950/951 (970/971 + 647A/648A noted, not asked) | 2026-11-24 | open |
| 3 | `CLC137BK` lists 7 printers, `GLC137XLBK` lists 4 (J6 models differ) — check against the maker | 2026-11-24 | open |
| 4 | `C950XLBK` `series_codes` = `['950XL','951']` ⇒ should be `['950']` | 2026-11-24 | open |
| 5 | Search: `q=LC139` puts the 2 LC139XL rows at 19–20 of 20 — rank exact series-code matches first | 2026-11-24 | open |
| 6 | 50 rows: `compatible_printer_slugs` shorter than `compatible_printers_count` (HP 61/62/70/727/728/90) | 2026-11-24 | open |

**2026-10-26:** `outbox/backend-asks-2026-10-26.md` — NOT sent yet. Opens with the measurement of the 25 Oct reply (43/43).

| § | Ask | Written | Status (2026-10-26) |
|---|---|---|---|
| 1 | Guides (item 41, ERR-375): add the 10 `/guides` URLs to `sitemap-static.xml` and link `/guides` from `llms.txt` | 2026-10-26 | open |
| 2 | 11 catalogue defects from the maker check of the guides (DR-258CL missing, HP 72/70 head colours, CCL646XLRD, CL-646XL yield, LC431/LC3317/LC73 printer links, HP 63/65 union + 67XL links, C63XLCLR slug, EcoTank models, typo printer rows, empty yields, plan SKUs that do not exist) | 2026-10-26 | open; `probe:guides` 0 findings (guides avoid them) |
| 3 | CBCI6KCMY live with no redirect to CBCI3KCMY (`probe:lookalike` finding) | 2026-10-26 | open |
| 4 | Item 32: what shipped (ERR-374, sidecar deleted on 0/1,153), minify + pages.css split declined (owner, no build step); ask for their Lighthouse re-run after deploy | 2026-10-26 | open |
| 5 | Handoff 26 Oct items 49–58 (ERR-376): all ten built, `probe:handoff-26oct` re-measures live; ask: does the card `POST /api/orders` 201 (and an `is_duplicate` replay) carry `total_amount`? | 2026-10-28 | open |

**2026-10-20:** `backend-asks-2026-10-20.md` was sent and deleted by the owner (text `git show c835ab71:backend-docs/outbox/backend-asks-2026-10-20.md`). **All four sections, and its §5 checklist notes, are answered by `inbox/backend-response-2026-10-25.md`** and measured 2026-10-26 by `npm run probe:backend-25oct` (43/43): §1 $2.50 unit-profit floor (prices + `min_unit_profit`, ERR-373), §2 kpi-summary NZ days (225 / $34,597.56), §3 `/receipt-rolls` landingPath, §4 aliases / roll prerender / bot footer. Owner decision left open on purpose: the manual rows the backend recommends raising (CT0491..6, CBCI6BK).

**2026-10-18:** `backend-asks-2026-10-18.md` was removed from `outbox/` by the owner on 2026-10-18 (`f9915c73`; text `git show 4a5c7355:backend-docs/outbox/backend-asks-2026-10-18.md`). The rows below are its asks; delivery is not recorded here.
History: `backend-asks-2026-10-15.md` was sent 2026-10-16 (text `git show 2f88c13f:backend-docs/outbox/backend-asks-2026-10-15.md`);
`backend-asks-2026-10-16.md` (§1 `?code=` symmetric / full printer slugs, §2 DCP-1610W toner, §3 colour + Value Pack rows) was sent
and is answered by the same 17 Oct response (text `git show 00e4f7b1:backend-docs/outbox/backend-asks-2026-10-16.md`).
Answered documents are deleted, not archived. `sent/` and `bundles/` were removed 2026-10-15; their text is in
`git show ac61717a:backend-docs/…`.

| § | Ask | Written | Status (2026-10-18) |
|---|---|---|---|
| 1 | Option (b): toner ⇄ drum `series.count` + `?code=` by PRINTER (ERR-361; Brother toner 43 / drums 26 tiles drift) | 2026-10-18 | open; FE keeps `_recountChipsFromListing` until it ships |
| 2 | `GET /products/<current slug>/<SKU>` 301s to `/shop?search=` (claim "passes through" does not hold; ERR-365 guards) | 2026-10-18 | open |
| 3 | `display_name`: PDP drops "<Brand> Genuine" on uncomposed rows; absent on `compatible_alternatives[]` + `pack_suggestion` (ERR-359) | 2026-10-18 | open |
| 4 | Colour mismatches: 13 mono drums (not contradictions) + GCLTP407C + G74C0ZV0 to check | 2026-10-18 | open |
| 5 | CDR233CLKCMY, CDR251CLKCMY still "4-Pack" | 2026-10-18 | open |
| 6 | Confirm DELETE rule (no confirm? job_id?) and PATCH preview shape — not exercised (live reprice) (ERR-363) | 2026-10-18 | open |

**Closed 2026-10-18 by `inbox/backend-response-2026-10-17.md`** (all measured, `npm run probe:backend-17oct` 20/20):
10-15 §1 BF-102 tile counts · §2 titles (ERR-341 ⇒ ERR-359) · §3 Admin Pricing (ERR-336 ⇒ ERR-363) · §4 pack contents
(ERR-340 ⇒ ERR-360) · §5 net-margin sort (ERR-311 ⇒ ERR-364) · §6 quote PDF (ERR-316, no change) · §7 confirmations ·
§8 points whole order (ERR-345 ⇒ ERR-362); 10-16 §1 full printer slugs (ERR-358 ⇒ ERR-361) · §2 DCP-1610W TN1070 (43 links) ·
§3 C67XXLRD colour fixed (the "Value Pack" rows stay owner-pending).

**When the backend answers a section:** delete that section from the file and its row here. When nothing is left, delete the file.
New asks go in as a new section of the current file, or in a new dated `backend-asks-YYYY-MM-DD.md` that replaces it. There is never more than one.

---

## `inbox/` — from the backend

| Doc | Note |
|---|---|
| `backend-update-2026-11-27.md` | **2026-11-27, received 2026-11-28** (from a downloads folder; byte-identical copy). "Nothing for you to ship now": crawler printer pages drop discontinued products; 26 printers of 7 brands with no brand page are back in `sitemap-printers.xml` and `/api/shop?brand=` answers 200 for them; 352 retired printers of those brands 301 to `/shop`; FE-2b guidance (`/api/schema/collection` 404 = no brand page). **Measured 2026-11-28 (`probe:brandless-printers` 39 PASS / 0 FAIL):** exactly 26 printers / 7 brands, `/api/shop` 200 with empty counts, backend printer crumbs have no brand crumb, Okin 200, every brand the FE treats as known has a page. **Not measured:** the discontinued-products and 301 claims (the note names no sample URL). Built as ERR-403: brand crumb + `#shop-schema` brand item dropped for brands with no page (main), FE-2b as local commit `3ecf030a` on `seo-phase2-preview` (not pushed, needs owner approval after P1 stages A–C). No reply needed |
| `product-supplier-streamline-FE-handoff-nov2026.md` | **2026-11-26, received 2026-11-26** (from a downloads folder; byte-identical copy). Backend `fe97a98`: 96 ribbon products moved to supplier key `ribbon` ("Streamline", Augmento freight terms); `POST /api/admin/products/bulk-supplier` (preview by default, 1–500 ids). **Measured 2026-11-26 and holds** (`probe:supplier-streamline` 30/30: 92 active + 4 inactive, previews and refusals as documented, ribbon orders say Streamline with `supplier_basis:"product"`). **One gap:** live `supplier_basis` also carries `default` and `source_rule` (outbox §8). Built as ERR-399: Streamline label, `supplierSlug` round-trip, "Unassigned", bulk Set supplier with preview → confirm → same-ids apply, drawer warning. §1 (Orders) needed no code |
| `fe-handoff-26oct2026.md` | **2026-10-26, received 2026-10-28** (from a downloads folder; byte-identical copy). Items 49–58: P0 51 (a refused Pay press re-added the cart: STEP 0.5 POSTed `/api/cart/items`, which ADDS; order 2026100602 charged 9 for 3), P0 50 (privacy phone-call + Google Customer Reviews copy), 52–58, admin 49. **Measured before building:** 51 confirmed in code (plus the spent Turnstile token kept on most branches, and PayPal's hand-copied body); 50 confirmed live (prerender had both, www neither; www has no "How We Use It" heading and lists processors in a table); `/cart/`, `/checkout/paypal-return` and `/paypal-cancel` 404 live; two tests forbade Afterpay (premise changed); item 49's contract held live (GLC233BK $0.50 ⇒ below web, -8674%). All ten built as ERR-376; `probe:handoff-26oct` re-measures live. Answered by `outbox/backend-asks-2026-10-26.md` §5 |
| `backend-response-2026-10-25.md` | **2026-10-25, received 2026-10-26** (from a downloads folder; byte-identical copy). Answers outbox 10-20 §1–§4 and the 22 Oct checklist notes (§5), with the item 41 guides plan (Appendix A) and the item 32 mobile-speed spec (Appendix B). **Measured 2026-10-26 after their deploy (`aa2d157`): `probe:backend-25oct` 43/43.** One shape surprise: `min_unit_profit.applies_to` is a sentence, not a list. **Their guides plan did not hold in 14 places** against the makers' own lists (ERR-375). Built as ERR-373 (floor line, /receipt-rolls canonical), ERR-374 (item 32 fixes 2–6; minify + pages.css split declined by the owner) and ERR-375 (9 guides). Answered by `outbox/backend-asks-2026-10-26.md` |
| `receipt-rolls-FE-handoff-oct2026.md` | **2026-10-23, received 2026-10-23** (from a downloads folder; byte-identical copy). 19 Okin POS rolls, FE-MASTER-CHECKLIST item 48. **Every claim measured 2026-10-24 and held**, with one exception: the API *rejects* the `receipt-rolls`/`receipt_roll` aliases (422), so the FE normalises them before fetching. Shipped as ERR-368: category + aliases, `/receipt-rolls`, a no-brand listing in API order, roll PDP without the cartridge framing, spec pills, neutral placeholder. Its "tell us when /receipt-rolls is live" ask is answered in outbox 10-20 §3. |
| `backend-response-2026-10-17.md` | **2026-10-17, received 2026-10-18** (from a downloads folder; byte-identical copy). Answers 10-15 §1–8 and 10-16 §1–3 in one file. **Measured 2026-10-18 and holds** (`probe:backend-17oct` 20/20, `probe:product-titles` 3,351 composed / 0 missing, `probe:chip-counts` Brother toner+drums 0 wrong). **Two claims do not hold as written:** the slug endpoint 301s a CURRENT slug to a search page; "show `display_name` verbatim everywhere" drops the brand on the PDP for uncomposed rows. **One instruction declined with the owner:** deleting `_recountChipsFromListing` would revert the 16 Oct printer rule (their count pairs by code). Built as ERR-359..365. Answered by `outbox/backend-asks-2026-10-18.md` |
| `series-page-source-filter-FE-handoff-oct2026.md` | **2026-10-08, received 2026-10-08** (from a downloads folder; FE master checklist item 21). Ads in the new "Winners"/"Exclusive" groups land on `/shop?brand=…&code=…&source=compatible|genuine`; the series page ignored `source`. Backend claims re-measured 8 Oct and hold (LC3319XL/LC3319 compatible 6, unfiltered 12, HP 965 pack 4; `source=bogus` ⇒ 400). Fixed by ERR-314: `source` sent on every `/api/shop` call, URL speaks `source` (legacy `type` read), removable chip (the old one had been dead since Mar), canonical without `source`. `probe:series-source`. Answered by `outbox/series-source-filter-FE-reply-oct2026.md` |
| `fe-6oct-combined-reply-backend-response-oct2026.md` | **2026-10-07, received 2026-10-08** (from a downloads folder). Answers `outbox/fe-6oct-combined-FE-reply-oct2026.md` (ERR-308/309) and closes the 6 Oct ERR-307 reply. Built: `compatible_alternatives[].id` (verified live 8 Oct). Confirmed BF-095 with code + test + live 401. Guest-cart cap unchanged (10 new carts / IP / fixed hour; never hit by a shopper in 90 days). **Asked us to fix the compatible PDP fold** — done, ERR-313. Renumbers the admin negative-keyword page as item 18. Answered by `outbox/fe-7oct-backend-response-FE-reply-oct2026.md` (ERR-313) |
| `fe-replies-oct2026-backend-response.md` | **2026-10-06, received 2026-10-06** (from a downloads folder). Answers our eight replies of 29 Sep – 5 Oct, which proves they were received. Built: BF-094, BF-095 (not the credit reference), BF-096, BF-099, BF-101 (tax_invoice, delivery_label; payment methods not built). No change: BF-097/098/100, guest-session cap, Ads purchase. Asks GA4 + Ads skipped on /admin. Its "still open" list is half stale: 14/15 shipped in `b2d07c0f` before their check; 6 is real. Answered by `outbox/fe-6oct-combined-FE-reply-oct2026.md` (ERR-308) |
| `ad-clicks-to-orders-FE-handoff-oct2026.md` | **2026-10-02, received 2026-10-02** (filed from a downloads folder the same day). Google Ads 54 visits / 0 orders; supersedes the two below. Split by FILE between two FE sessions: ERR-302 (§0 deploy, §4 cart reminder, §6 footer link, §7 remarketing) and ERR-301 (§1 PDP, §2 fit line, §3 series page, §5, §6 PDP link, §8). **§0 held, but the cause was ours:** local main was 5 commits ahead of origin. **§7 cause found:** Ads never received the event NAMES the audiences key on. **§5 does not hold as written:** `code=288XL` returns only XL rows (BF-098). Reply: `outbox/ad-clicks-to-orders-FE-reply-oct2026.md`. |
| `FE-MASTER-CHECKLIST-oct2026.md` | **RE-ISSUED 2026-10-22 ("what to build next", items 16–47; inbox copy is now that version, received 2026-10-24 from a downloads folder).** Measured and shipped as ERR-369 (33, 34, 35, 43, 45, 47), ERR-370 (24, 25, 27a, 32 fixes 1–2, 37, 46), ERR-371 (16, 23, 26a, 27b, 28, 29, 30, 31) and ERR-372 (38, 39, 40, 42). **Not done, with reasons in outbox 10-20 §5:** 26b (its premise — the service row — was removed, ERR-329; backend WITHDREW it 10-25), 22 (already true). **41 and 32 fixes 3–6 shipped 2026-10-26** from the specs in the 25 Oct reply (ERR-375, ERR-374; 32's minify + pages.css split declined by the owner). Owner actions: item 34/13 test orders, item 45 GA4 Realtime check, item 42.1 apex 308. **RE-ISSUED again 2026-10-08 (inbox copy is now that version: items 18 admin negative keywords, 19 reorder-reminder box, 20 cart wallet with the page, plus the compatible PDP fold). 18 + fold answered by ERR-313, 19 + 20 by ERR-312, both in `outbox/fe-7oct-backend-response-FE-reply-oct2026.md`.** **2026-10-05, received 2026-10-05; RE-ISSUED 2026-10-06** with a live-check status and items 14/15 (the inbox copy is the 6 Oct version; the 5 Oct text is in git). The 6 Oct re-issue is answered by `outbox/fe-master-checklist-6oct-FE-reply-oct2026.md` (ERR-307). The 6 Oct AFTERNOON re-issue (items 16, 17; inbox copy is now that version) is answered by `outbox/fe-6oct-combined-FE-reply-oct2026.md` (ERR-309). (from a downloads folder). The one work list replacing the eight October handoffs: 13 items to turn ad clicks into paid orders. Split across three FE sessions by file. **Two of its literal instructions did not hold when measured:** item 7's site-wide `right: 16px` (it would cover the right-column Add on the PDP and Proceed to Checkout on the cart, so it is scoped to /shop), and item 5's Afterpay and tax-invoice facts, which have no API field (BF-101). It missed the /about 2–4 days line. Answered by `outbox/fe-master-checklist-FE-reply-oct2026.md` (ERR-304/305/306) |
| `ad-visitor-dropoff-FE-handoff-oct2026.md` | **2026-10-02, received 2026-10-02.** Superseded as a work order by `ad-clicks-to-orders` (same day); kept for its measurements. §5 beacon question answered in that reply (not blocked by uBO/Brave default lists, measured by ERR-301). |
| `paid-traffic-conversion-FE-handoff-oct2026.md` | **2026-10-01, received 2026-10-02.** Superseded as a work order by `ad-clicks-to-orders`; kept for its measurements. §3 Microsoft UET was already live (ERR-278/279); admin-dashboard UET leak fixed (ERR-303). Reply: `outbox/paid-traffic-conversion-FE-reply-oct2026.md` (asks whether GA4/Ads should also skip `/admin`). |
| `backend-audit-fe-handoff-oct2026.md` | **2026-10-01, received 2026-10-02** (filed from a downloads folder the same day). Backend audit `390ae16`: guest-prefill PII leak closed, FAQ answers from trust signals, unsubscribe/reorder confirm pages, CSP form-action fix, same-day wording, API-hosted og image + logo. **§1.2 does not hold** (page not prerendered; BF-097). Two of its "check" items were FE defects (§2.2 no handler, §2.3 toast in try). Answered by `outbox/backend-audit-FE-reply-oct2026.md` (ERR-300) |
| `cro-search-quote-points-FE-handoff-oct2026.md` | **2026-10-04, received 2026-10-05** (from a downloads folder). CRO brief: search-dropdown Add to Cart (no new endpoint), server-side query normalisation, `GET /api/cart/quote.pdf`, `product.reward_points`, cart-recovery email copy (backend only). No coupons. **All measured claims hold.** Answered by `outbox/cro-search-quote-points-FE-reply-oct2026.md` (ERR-304) |
| `fe-turnaround-fixes-sep2026.md` | **2026-09-28, received 2026-09-29** (with the round-2 reply; ERR-294 had recorded it as never received). Scripted first-visit walk + SEO + order data: 18 items + P2 polish + a Soft-404 P0. Half already shipped (ERR-290/293/294); the rest built in ERR-296, #10 in ERR-297. Answered by `outbox/turnaround-fixes-FE-reply-sep2026.md`. |
| `fe-best-sellers-and-four-replies-round2-backend-response-sep2026.md` | **2026-09-29, received 2026-09-29** (filed from a downloads folder the same day). Answers our best-sellers brief (ERR-295) and our four-replies reply (ERR-294) by name; built BF-089/090/091/092/093, declined BF-088 as unneeded, answered §8 `/business` Apply, and sent the turnaround doc. **Every claim measured 2026-09-29 and held.** Answered by `outbox/round2-backend-response-FE-reply-sep2026.md` (ERR-299) and `outbox/business-apply-FE-reply-sep2026.md` (§8, ERR-297). |
| `fe-four-replies-backend-response-sep2026.md` | **2026-09-28, received 2026-09-28** (filed from a downloads folder the same day). Answers our four 09-28 replies by name; built BF-079/080/081/084/085/086, declined BF-087, deleted both popular endpoints; re-checked the live site and listed §5 turnaround + §5a items. Cites `fe-turnaround-fixes-sep2026.md`, **which we never received**. All measured and built (ERR-294). |
| `remove-popular-and-colour-set-rows-FE-sep2026.md` | **2026-09-28, received 2026-09-28** (filed from a downloads folder the same day). Owner's decision: remove "Popular … right now" + "Full colour sets" everywhere; keep `/value-packs`, the pack badge, `pack_suggestion`, `pack_suggestion_for_line`. Backend already dropped `kind:"popular"` from `recovery.rails[]`. **Answered** by `outbox/remove-popular-rows-FE-reply-sep2026.md` (ERR-290). |
| `fe-replies-round-backend-response-sep2026.md` | **2026-09-25, received 2026-09-28.** Answers our four replies (bundle / latency / tier / mobile ATC). Reverses its own Dymo `ZDY` "go" (the nine are compatible; retired). Ships BF-068 2.1–2.4, BF-069, BF-070 a–h; declines BF-064 with reason. **Every claim measured 2026-09-28 and held.** Answered by `outbox/fe-replies-round-FE-reply-sep2026.md` (ERR-291) |
| `fe-post-deploy-fixes-sep2026.md` | **2026-09-28, received 2026-09-28.** Backend verified the ERR-287/288/289 deploy on production and lists five follow-ups (review page on, compatible desktop Add under the bar, card +N, fit before Add, countdown scope) plus the BF-076 scoreboard baseline. It is also the backend's "endpoint is live" note that `Config.DARK_FEATURES.guestReviews` required. Answered by `outbox/post-deploy-fixes-FE-reply-sep2026.md`. **Wrong on two facts:** the checkout cart-email box it calls "working" was never shown, and its toner example `CTN2450` does not exist. |
| `fe-handoff-page-speed-and-backend-move-sep2026.md` | **2026-09-28, received 2026-09-28** (filed from a downloads folder the same day). API moved Render Oregon → Singapore (`ink-backend-sg`); seven FE changes, §0 blocking their switch-off of `ink-backend-zaeq`. Answered by `outbox/backend-move-FE-reply-sep2026.md` (ERR-292). **Every endpoint claim held for ink/toner** (`probe:backend-move`: 15/15 hosts, lock, 63/63 ribbon brands, 19/19 override products). **Wrong for ribbons** (their endpoint lacks the fields; derived codes on un-overridden ribbons) and **for search** (the "three requests" are the miss-only repair). |
| `conversion-fixes-and-value-props-FE-handoff-sep2026.md` | **2026-09-23, §8 added 2026-09-27; received 2026-09-27.** Owner kept mobile and tablet on in Ads, so every overlay, speed and truthfulness defect costs paid clicks. Answered by `outbox/conversion-fixes-FE-reply-sep2026.md`. **Its diagnosis was right about the overlays and CLS, and stale about caching, preflights and the wallet CSP** (already fixed by ERR-282 and ERR-268). Its three-calls-per-search item describes the miss-only fallback. |
| `backend-asks-42-doc-bundle-response-sep2026.md` | **2026-09-21, received 2026-09-25. Answers ALL 42 documents of `bundles/backend-asks-2026-09-20.md`** — the delivery record for the whole bundle (see `sent/`, *The 2026-09-21 bundle round*). Deployed as `372f740`. **Nearly every claim held under measurement** (`npm run probe:bundle-response`, 29/29). What did not: `/api/ribbons` past-the-end `total: null`; its §2 did not mention that `/api/admin/products` default is ACTIVE-ONLY and that `brand=` silently ignores a UUID; BF-027 left 3 STD rows. Its `X-Guest-Session` correction is RIGHT and our record is corrected. Answered by `outbox/bundle-response-FE-reply-sep2026.md` (ERR-286, BF-070) |
| `page-load-latency-findings-sep2026.md` | **2026-09-21. Page-load latency, measured serially in a real browser.** Two backend fixes (popular TTL in ms, `counts?brands=`) verified holding. Its preflight, counts, beacon and site_settings findings were right; **its `immutable` premise was false** (only HTML tags are hashed) and its Cloudflare table was stale by 2026-09-25. Answered by `outbox/page-load-latency-FE-response-sep2026.md` (BF-069). FE refs **ERR-282–285** |
| `tier-multiplier-approval-backend-contract-sep2026.md` | **2026-09-22. Migration 187: tier multipliers and the global offset are approval-gated.** PUT files a proposal; only `POST …/proposals/:id/approve {confirm:true}` moves prices. Verified against production before any code was written — accurate. Implemented in `cc2-pricing.js` + `utils/tierProposal.js`. Answered by `outbox/tier-multiplier-approval-FE-response-sep2026.md` (BF-068). FE ref **ERR-281** |
| `mobile-atc-dead-zone-FE-handoff-sep2026.md` | **2026-09-21. The best-diagnosed handoff we have had: its scroll sweep is what made this findable at all**, and sampling across offsets rather than at one is now how `probe:mobile-cta` works. Its mechanism is correct; two details are not — the visibility test was `threshold: 0`, not 0.6, and it watched the container rather than the button, so the dead zone was wider than its table. Its `--check` command names a file that has never existed here. Answered by `outbox/mobile-atc-dead-zone-FE-response-sep2026.md`. FE ref **ERR-280** |
| `mobile-cta-occlusion-followup-sep2026.md` | 2026-09-21. Follow-up to the ERR-276 round. **Its §2 was already fixed** (ERR-238, and in a better shape than the `:has()` rule it asks for). **Its §1 is real but misattributed** — the larger blocker on `/ink-cartridges` was our own rewards nudge, not the consent banner. **Its 826px figure is a scroll-0 reading and is mostly card, not chrome.** Its report that our verification script always fails names a script that does not exist in this repo. Answered by the same outbox document |
| `stripe-wallets-not-rendering-FE-handoff-sep2026.md` | 2026-09. Apple Pay / Google Pay had taken 0 of 173 live charges. **Its Stripe-side verification is sound and saved us a day** — `payment_method_domains`, the PMC, and the `Permissions-Policy` reading all check out, and we re-verified the last of those independently. **Its diagnosis is wrong and its verification step cannot run** — see the outbox reply before acting on any of it. Its CSP header is correct and is shipped |
| `order-profit-net-of-discount-aug2026.md` | backend-authored (`**From:** backend`), was sitting at the repo root; **byte-identical** to the `~/Downloads` copy |
| `fe-verification-and-remaining-gaps-sep2026.md` | 2026-09-08. **Two of its three fixes are disputed** — see the outbox note above before implementing any of it |
| `FE-open-items-checklist-sep2026.md` | 2026-09-09. Answered by `outbox/printer-canonicals-backend-brief-sep2026.md`; four of its nine items were already shipped when it was written |
| `admin-only-test-product-FE-handoff-sep2026.md` | 2026-09-09. Answers `outbox/admin-only-test-product-backend-brief-sep2026.md`. A **design reply, not a delivery** — nothing in it had shipped when it was filed, verified 2026-09-12. Answered by `outbox/admin-only-test-product-FE-response-sep2026.md`; **its §2 recommendation was declined on a measurement** |
| `security-hardening-sep2026-round2-FE-handoff.md` | 2026-09-08. Answered by `sent/security-hardening-round2-FE-response-sep2026.md`. **This is the document that proves the backend dev can read this repo** — it cites `tests/security-hardening-sep2026.test.js:234` |
| `fe-verification-round-backend-response-sep2026.md` | 2026-09-10. **The delivery record for the whole 09-09/10 batch** — answers eight of our documents section by section. Ships their §1–§7; holds the `authenticated` grant (migration 172) and asks us never to apply it. Answered by `outbox/fe-verification-round-FE-response-sep2026.md`. Six of its seven sections were verified against production and hold; the two corrections are recorded there | **⚠️ ITS §3 ASK IS WITHDRAWN.** It asks us to add the Printronix pair to `PrinterSlug`; the backend retired both rows on 2026-09-16 (neither was a printer — `103.23` is the part number of their own ribbon) and withdrew the request. The entry is out and the table is back to 15. The trailing-full-stop RULE stays and is separately pinned — only the instance is gone. ERR-249 addendum.
| `fe-backend-asks-action-list-sep2026.md` | 2026-09-10. The six FE asks returned as an action list. Answered by `outbox/fe-backend-asks-action-list-FE-response-sep2026.md` — all six done, **three of their statements disputed with measurements** |
| `fe-backend-asks-backend-response-sep2026.md` | 2026-09-10. The reasoning behind the action list above; one round, one reply. **Its §6 invitation to drop our `/api/products/popular` category map must not be taken** — `consumable` means "Drums & Supplies" to us and "all consumable types" to them, so accepting it swaps the shelf contents with a 200 and no error |
| `supplier-freight-FE-handoff-sep2026.md` | 2026-09-10. The wiring checklist for `supplier_freight`. **Its §1 is the load-bearing part** — delete the FE estimator BEFORE reading the new field, because running both double-charges. Implemented 2026-09-12 (ERR-255). **Its §6 was declined**; everything else shipped |
| `supplier-freight-backend-response-sep2026.md` | 2026-09-10. The reasoning and measurements behind the checklist above, and the delivery record for `sent/supplier-freight-backend-brief-sep2026.md`. **Every measurable claim in it was re-verified against the live API and held** — the `delivery_type_basis` and `supplier_basis` spreads reproduce exactly. Two corrections are in our reply: its §2 envelope sample shows the wrong `supplier_basis` for `2026090902`, and its §6 reconciliation proves what the BACKEND does, not what Stripe charges |

| `fe-three-open-asks-backend-response-sep2026.md` | 2026-09-16/17. The three open asks answered. **Two done on their side, one REFUSED and closed a different way** — the Printronix `slug_redirects` rename is withdrawn because neither row was a printer. Answered by `outbox/three-open-asks-FE-response-sep2026.md`; all three verdicts accepted, and §3's own fix appears to have regressed `/api/search/*` (BF-039 reopened). Its §4 claim that "nothing has reached us" is about a BUNDLE, not about delivery — the same §4 quotes a document of ours by name |
| `fe-open-asks-backend-response-sep2026.md` | 2026-09-16. The companion round, answering all four open asks from `sent/fe-verification-round-FE-response-sep2026.md`: BF-062, partial-PUT defaulting, the printer slug gate, the empty `suppliers` table. **Three were real and are fixed; one was already true.** Its most useful content is a correction — **BF-062 was misattributed to the wrong route**: by-id had written the machine list since 6 Aug, while `by-sku` was stripping 27 of 30 fields through `stripUnknown`. **Its §3 is the authoritative account of the printer slug gate**: it now admits `.` and `+`, unblocking 20 of 33 active printer rows that had been 400ing — including the five `+` pairs we refused to canonicalise, vindicating that refusal. Verified end to end (ERR-272), and **two of its own claims are wrong**: the response echo it describes does not exist, and a re-fetch CAN carry the machine list. Answered by `outbox/fe-open-asks-verification-sep2026.md` |

The historical inbox is `readfirst/` at the repo root — frozen, test-pinned, not moved.

---

## Deliberately left at the repo root

| File | Why |
|---|---|
| `errors.md` | pinned by `tests/err-numbering-jul2026.test.js:38` |
| `ADMIN_CENTRE_AUDIT.md` | internal documentation, not correspondence |
