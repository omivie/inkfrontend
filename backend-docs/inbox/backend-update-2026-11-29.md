# Backend note for the FE (29 Nov 2026)

Five sections:
1. three checkout refusal codes that went live today, and how the cart behaves around them;
2. patch 0030 (consent): the owner's answers to its four questions, and what each asks of you;
3. what today's database permission change means for `js/admin/api.js`, and three admin bugs found today;
4. today's live checks of patches 0010–0030;
5. what is left for you.

Nothing here breaks the storefront if you change nothing today, but one admin page is already broken: the ribbons
list (section 3). Section 1 asks for better messages; section 2
asks for four changes with 0030; section 3 asks for one deletion, one answer and three admin fixes. Section 5 item 6
asks for your Vercel team slug, and item 7 asks you to stop calling the Render address directly.

## 1. Checkout coupon refusals (backend 88f7b2d, live since 29 Nov 01:39 UTC)

A promo coupon is now counted right after the order is created, in the same `POST /api/orders` request. This fixed
two bugs. Before, the coupon was counted before the order existed, and a cancelled order never gave the use back.
And the database call that counts a use always failed, so checkout never applied a promo discount. Now promo
discounts apply at checkout, and an unpaid order that is cancelled gives its use back. Members only: guest and B2B
checkouts never take a promo coupon.

Every error body has the shape `{ "ok": false, "error": { "code": "…", "message": "…", "details": … } }`. Switch on
`error.code`, never on the message.

| Code | HTTP | `error.message` (word for word) | When | Suggested FE handling |
|---|---|---|---|---|
| `PROMO_COUPON_ALREADY_USED` (new) | 409 | You have already used this coupon, or an unpaid order from the last hour is holding it. | The member's own limit for this coupon is used up. An unpaid order from the last hour counts as a use. | Show the message with a **Remove coupon** button (`DELETE /api/cart/coupon`), refresh the totals, and let them pay without it. Do not retry by yourself. |
| `PROMO_COUPON_UNAVAILABLE` (new) | 503 | We could not apply your coupon. Please try again. | A database error while checking or counting the coupon. The order was already cancelled, so nothing is left behind. | Show the message with **Try again**. A retry of the same cart is safe. After a second 503, also offer **Remove coupon**. |
| `DUPLICATE_REQUEST` (new case for an existing code) | 409 | Order already being processed. Please wait. | New case: a retry within 5 minutes of a refused coupon checkout whose cleanup failed. Old case, unchanged: a second request while the first is still running. | Show the message, keep the Pay button disabled for a few seconds, then allow one retry. If it comes back, tell them to wait a few minutes or check their orders (`GET /api/orders/check-pending`). |

Two existing codes can now also come back on a coupon checkout. Handle them as you do today:
- `PROMO_COUPON_LIMIT_REACHED` (409, "Coupon has reached its usage limit."). It now also comes back when the
  coupon's last use went to another checkout a moment earlier. Handle it like `PROMO_COUPON_ALREADY_USED`.
- `PENDING_PAYMENT_IN_PROGRESS` (409, with `details.order_number`). A retry can get it when an earlier attempt for
  the same cart is still pending and the backend cannot clear it yet.

Today, live `payment-page.js` (read 29 Nov) has its own text for `DUPLICATE_REQUEST` and
`PROMO_COUPON_LIMIT_REACHED`. The two new codes have no case of their own: the 409 reaches your generic
`throw new Error(errorMsg)`, and the 503 the API client's own throw. Both show the backend's `error.message`, so
shoppers already see a sensible sentence. The handling above adds the Remove and Try again actions.

### Cart behaviour

- Your checkout page applies a code with `POST /api/cart/coupon`, reads it with `GET /api/cart/coupon` and removes it
  with `DELETE /api/cart/coupon` (`js/api.js` wraps all three).
- **A refusal leaves the coupon on the cart.** The checkout summary keeps showing the discount until the shopper
  removes the coupon, and every new checkout attempt is refused the same way until then. For
  `PROMO_COUPON_ALREADY_USED` caused by an unpaid order, it also clears once the backend cancels that order, 60 to 90
  minutes after it was placed. That is why the Remove button matters.
- When a coupon is refused after the order was created, the backend cancels that order at once. The shopper is left
  with no extra unpaid order, and the coupon is not used up.
- After a successful payment, the backend removes the applied coupon. The cart needs no clean-up call.
- The coupon code is kept on the order and shows in the confirmation email, the invoice PDF, the server-side GA4
  `purchase` event and the admin order view. No FE work is needed for that.

## 2. Patch 0030 (consent): the owner's answers

The owner approved 0030's behaviour on 28 Nov:
- after Decline, the three Google ad consent types stay denied;
- after Decline, Microsoft UET does not load;
- the privacy wording says exactly what the code does.

On 29 Nov the owner answered the four questions 0030 raised (`fe-qa-patches-2026-11-28.md` §5a), each as we
recommended. Please make these changes with 0030, or right after it.

| Question | Owner's answer | FE change |
|---|---|---|
| Ask again the visitors who clicked Accept before 0030? | **Yes.** Their stored `accepted` was given to a banner headed "Analytics cookies" whose text spoke of analytics only. After 0030, the same value also grants the three ad consent types and loads UET. Asking once more keeps that consent informed. Returning visitors who accepted see the banner one more time. | Bump `CONSENT.version` in `consent-banner.js`. |
| Tie the click-id capture (gclid in local storage, 90 days) to consent? | **No: keep it as 0030 ships it.** 0030's `/privacy` §6 says the cookie bar does not change it, and `legal-config.js` already lists ad-click identifiers and order values under Google Ads. The backend's Google Ads conversion upload and its ads profit check both read that click id from the order, so tying it to consent would drop both for every visitor who declines. The cost: Decline does not stop Google Ads learning that an order followed its ad. Our reading is that NZ's Privacy Act asks for notice rather than consent, and 0030 gives notice. Revisit if EEA/UK traffic grows: Google's EU consent policy would then need a consent signal on each upload. | None. |
| Add a way to withdraw consent after a choice? | **Yes, kept small.** Add a "Cookie settings" link in the footer and in `/privacy` §6. It reopens the existing banner. A Decline there sends the denied consent update and deletes the first-party `_gcl_*`, `_gac_*`, `_uetsid` and `_uetvid` cookies. Reload after a withdrawal, because UET cannot be unloaded in place. | The link, the banner reopen, and the cookie deletion on Decline. |
| Bump the policy date and version? | **Yes.** §6 changes what the site does. Set them to the day 0030 goes live. | Update `policyEffectiveDate` and `policyVersion` in `legal-config.js`. |

Also with 0030, or right after it:
- Update `scripts/probe-uet-tag.mjs` and `scripts/probe-consent-banner.mjs`. They still assert the old behaviour.
- **Tell us the day 0030 is live.** The backend's bot copy of `/privacy` (`src/routes/prerender.js`) then takes 0030's
  two Accept and Decline paragraphs word for word. We hold that change until you confirm, so the bot copy never
  promises something the live site does not do yet.

## 3. `js/admin/api.js` and the database permission change (applied 29 Nov)

Backend "item 5" is two migrations, 230 and 231, applied on 29 Nov at 07:26 UTC:
- signed-in users lost the direct write grants they still held on `products` and `coupons`;
- new database functions are closed by default.

We read `js/admin/api.js` at FE commit d61ee44 for every direct database write. Line numbers are at that commit.

| Line | Function | What it writes | Now | Your action |
|---|---|---|---|---|
| 2596 | `deleteRibbonProduct` | Deletes the product's rows in 10 related tables, then the `products` row | The last step is refused (`42501`). The related rows would already be gone, leaving a broken product. | **Delete the function.** It has no caller. It can go in with optional patch 0029, which removes other unused admin code. |
| 2659 | `setRelatedProductSkus` | `products.related_product_skus`, by id | Works. Migration 230 keeps signed-in UPDATE on this column, and row security still limits it to admins. | None |
| 3306 | `deletePrinter` | Deletes `product_compatibility` rows. A database trigger then refreshes `products.name`. | Works. Migration 230 makes that trigger run with its owner's rights, so the delete needs no write grant on `products`. | None |
| 3374 | `persistRichTextColumns` | `products.description_html`, by id | Works, as for line 2659. | None |

One more finding: the admin calls an RPC named `count_missing_compatibility`, which does not exist in the database.
That call fails, as it did before item 5. Either remove it, or tell us what it should count and we will add an
admin endpoint for it.

### Three more admin findings (signed-in check, 29 Nov)

The owner signed in to the live admin on 29 Nov and saved the admin-only test product: saving works. The check
found three problems. None comes from item 5. Line numbers are in the live `js/admin/api.js`.

1. **The ribbons list and ribbon editor get a 403.** `getRibbonProducts` (line 2473) and `getRibbonProduct`
   (line 2524) select `RIBBON_PRODUCT_COLS` (line 882). That list holds four columns that signed-in users can no
   longer read: `reviewed_by_email` and `internal_notes` (migration 226, 28 Nov) and `supplier` and `supplier_sku`
   (migration 228, 28 Nov). Postgres refuses the whole query, not just those columns. Fix: remove the four from
   `RIBBON_PRODUCT_COLS`. If the admin still needs them, read them from `GET /api/admin/products` (admins only).
2. **Saving an empty related-products list writes `null`.** `setRelatedProductSkus` (line 2651) writes
   `clean.length ? clean : null` (line 2660). A save with no change turns an empty list (`{}`) into `null`. Write
   `[]` instead.
3. **The products list calls `GET /api/search/compatible-printers/:sku` once for every row.** On a full page this
   hits the search rate limit (429), and packs and admin-only rows answer 404. Fetch it only when a row is opened,
   or throttle the calls. Treat a 404 as "no printers listed", not as an error.

Optional, later: if you move the two column writes behind `/api/admin/…` endpoints, the column grants can go too. We
can add the endpoints if you want them.

## 4. Live checks, 29 Nov (guest only)

We checked https://www.inkcartridges.co.nz on 29 Nov from 04:15 to 04:21 UTC, as a guest, with backend `/health` at
64fc6e7. Each patch was checked by looking for its added lines in the live files, in a browser, or both; each browser
check ran in a fresh throwaway profile. No account was used, and nothing was submitted (except search and the
finder), ordered or paid.

**Only 0010 is live**, in your own wording: the breadcrumb escapes `/shop?q=<b>x</b>`. Skip 0010 when you apply the
series. 0011–0030 are not live: the code each adds is missing from the live files, or the page still behaves the old
way.

Bugs the browser checks still show:

| Patch | Today |
|---|---|
| 0012 | `/shop?q=%20%20` shows a "Search:" breadcrumb instead of the browse page. |
| 0017 | `/account/orders?x=1` sends a guest to log-in with `?redirect=%2Faccount%2Forders`; the query is lost. |
| 0018 | `/account/verify-email` throws `TypeError: Cannot set properties of null (setting 'textContent')` at `verify-email-page.js:2`. |
| 0019 | `/products/x/NOPE` keeps the title "Product", robots `index, follow` and its canonical (the API answers 404). |
| 0020 | `/faq` shows 20 questions; its FAQPage JSON-LD has 6. |
| 0021 | At 390×844, Escape does not close the open mobile menu. |
| 0028 | `/account/order-detail?id=…` sends a guest to log-in without the `?id=`. |

Three checks already pass although the patch is not live: an empty finder submit (Enter) stays on the page on `/`
(0022) and on `/shop` (0027), and signed out, order detail goes to log-in with no 401 in the console (0025). The
patches still add the input focus, the `required` field and the sign-in wait; 0025 fixes a race this run may simply
not have hit.

**0030 consent, today** (each check in a fresh profile):
- **Decline, and no choice:** the Microsoft UET tag still sends to `bat.bing.com`. Google pings carry `gcs=G1-0`:
  ad storage is never declared, so Google treats it as granted. `_gcl_au`, `_uetsid` and `_uetvid` are set.
- **Accept:** UET was already loading before the click. Google pings move from `G1-0` to `G1-1`.
- **Copy:** the banner heading is "Analytics cookies", `/privacy` §6 is one advertising paragraph, and the cookie
  table's Advertising row says "On (opt out in Google / Microsoft ad settings)".
- **Click ids:** live `main.js` keeps the ad-click id for 90 days. Today's `/privacy` does not mention that; 0030
  adds it.

So today a Decline does not stop the ad tags. That is the A2 problem 0030 fixes.

**Coupons:** not testable as a guest. The cart page has no coupon field, and the `/cart?coupon=` link applies a code
only for a signed-in member, so no coupon request was sent.

**Console:** no errors on `/`, `/shop`, a product page, `/faq`, `/privacy` or an empty `/cart`. With an item in the
cart, 8 lines come from Cloudflare's Turnstile frame (theirs, harmless). `/account/verify-email` logs the 0018 error,
and a missing product logs the API's 404, as expected.

**Static only:** 0011, 0013, 0014, 0015, 0016, 0023, 0024, 0026 and 0029; the old code is still there in each. 0011
needs request blocking and 0013 a real 429 to check in a browser.

## 5. What is left for you

1. Apply the series, skipping 0010. First the two high-severity fixes still open, then 0030:
   - 0015 (D1, high): the log-in form has no `method`, so a password can end up in the address bar;
   - 0014 (D2, high): a failed log-in calls `signUp`;
   - 0030 (A2): Decline does not stop the ad tags. The owner approved this fix on 28 Nov.

   Then the rest of 0011–0028. 0029 is optional.
2. With 0030: update the two probe scripts, run §5a's browser checks 1–6 (`fe-qa-patches-2026-11-28.md`), and tell
   us the day it is live. Checks 1–3 read the `gcs` values; neither they nor `ads_data_redaction` were checked in a
   browser before the handover.
3. Make the four 0030 changes in section 2, with 0030 or right after it.
4. Checkout: add the Remove coupon and Try again handling from section 1.
5. Admin: delete `deleteRibbonProduct`, and remove `count_missing_compatibility` or tell us what it should count.
   Migrations 230 and 231 are applied (29 Nov). Also fix the three admin findings at the end of section 3: the
   ribbon column list (403), the `null` write, and the per-row printer calls.
6. Vercel: send us your Vercel team slug, the part after `vercel.com/` in your team dashboard's address. It also ends
   every preview address (`inkfrontend-<hash>-<slug>.vercel.app`). Today our CORS allow-list accepts any `*.vercel.app`
   address that starts with `inkfrontend` or `feink`, and anyone can create a Vercel project with such a name. With the
   slug we narrow it to your team's own deployments; your previews keep working.
   Team slug: `__________`
7. Render address: call the API only at `https://api.inkcartridges.co.nz`, never at
   `https://ink-backend-sg.onrender.com`. On 29 Nov the backend began logging calls that skip Cloudflare. In the first
   two minutes, about 20 bot-prerender requests (`/products/<slug>/<sku>` and `/api/prerender/*`) went to the Render
   address. They look like your Vercel rewrites. `js/config.js` (`API_URL`) and `js/site-guard.js` (`BACKEND_URL`) also
   use the Render address on localhost and preview hosts; the API's CORS list already accepts those origins. Once every
   call goes through the api subdomain, the backend will refuse direct calls to the Render address. Until then it only
   logs them. Tell us when this is done.
8. Tell us when the patches are live, and we will run these checks again.
