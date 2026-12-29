/**
 * AdminAPI — Admin-specific API layer
 * Uses window.API for REST calls + Supabase RPC for analytics
 */
import { PRODUCT_TYPE_TO_SHOP_CATEGORY, SHOP_CATEGORIES } from './utils/product-codes.js';
import { normalisePurgeResult } from './utils/order-deletability.js';
import { BusinessAccountRegistry } from './utils/business-accounts.js';
// One vocabulary for "when was this order's invoice sent", shared with
// pages/orders.js — see the module header for why it is not defined twice.
import { INVOICE_SENT_KIND, INVOICE_SENT_MARK, isInvoiceSendEvent } from './utils/order-invoice-sent.js';
import { pgrstLike } from './utils/pgrst.js';
import { PARTNER_TYPE, crossTypePlainCodes, plainCandidateCodes } from './utils/catalogue-pathway.js';
import { TOP_PRODUCTS_MAX_LIMIT, normalizeRows } from './utils/best-sellers.js';
import { SUPPLIER_KEY_RE } from './utils/sourcing.js';
import { MAX_IDS_PER_CALL as SUPPLIER_BULK_MAX } from './utils/supplier-bulk.js';

// The carrier registry (GET /api/admin/shipping/carriers) is a constant per
// deploy — names, number labels, whether a product code is required, whether the
// backend can build a tracking URL, whether the number can be polled. It is
// fetched once per admin session and shared by the order modal and the Update
// Status modal, so those two can never offer different carriers.
//
// The in-flight promise is cached as well as the result: opening two orders
// quickly would otherwise fire two identical requests against the shared admin
// limiter. A FAILED fetch caches neither — see getShippingCarriers().
let _carrierRegistry = null;
let _carrierRegistryPromise = null;

// Warn in console and show a user-visible toast for silent read failures.
// Toast may not exist in all contexts (e.g. tests) so we guard with typeof.
function adminApiWarn(label, e) {
  DebugLog.warn(`[AdminAPI] ${label} failed:`, e.message);
  if (typeof Toast !== 'undefined') Toast.error(`${label}. Please try again.`);
}

// Build an Error from a non-OK API envelope. The invoices backend uses the
// house object error shape `{ ok:false, error:{ code, message, details } }`,
// so pull `.error.message` (never let an object coerce to "[object Object]");
// stay tolerant of a legacy string `error`. Mirrors the createCoupon pattern.
/**
 * The saved invoice, carrying the server's `warnings[]` (ERR-286).
 *
 * Since 2026-09-21 a create/update whose post-RPC link patch fails for an
 * infrastructure reason answers 201 WITH `warnings[]`: the invoice EXISTS, but
 * something about it (the business-account link) did not land. Returning only
 * `data.invoice` dropped that on the floor and the page said "saved". The
 * warnings ride as a NON-enumerable `_warnings`, so nothing that spreads or
 * serialises the record (buildPayload, documentDrift) can mistake them for a
 * document field.
 */
function withInvoiceWarnings(resp) {
  const inv = resp?.data?.invoice ?? resp?.data ?? null;
  const raw = resp?.data?.warnings ?? resp?.warnings;
  const warnings = Array.isArray(raw)
    ? raw.map((w) => (typeof w === 'string' ? w : (w?.message || w?.code || ''))).filter(Boolean)
    : [];
  if (inv && typeof inv === 'object') {
    Object.defineProperty(inv, '_warnings', { value: warnings, enumerable: false, configurable: true });
  }
  return inv;
}

function invoiceError(resp, fallback) {
  const e = resp?.error;
  let msg = (e && typeof e === 'object' ? e.message : e) || fallback;
  // VALIDATION_FAILED carries field-level specifics in details[]; surface them
  // so the operator sees what to fix, not just a generic "Validation failed".
  if (e && typeof e === 'object' && Array.isArray(e.details) && e.details.length) {
    msg += ': ' + e.details.map((d) => d.message || d).join(', ');
  }
  const err = new Error(msg);
  if (e && typeof e === 'object') { err.code = e.code; err.details = e.details; }
  // String-error envelopes (e.g. 404 "Endpoint not found") carry the machine
  // code at the top level — keep it so callers can branch on NOT_FOUND. Branch on
  // it to say "this record is gone", never "this endpoint isn't built": every
  // admin invoice/contact/quick-order route was probed live on 2026-07-31 (ERR-138).
  if (!err.code && resp?.code) err.code = resp.code;
  // The shared client FLATTENS a VALIDATION_FAILED envelope to a string `error`
  // plus a top-level `details` (js/api.js) — so `e` above is a string and the
  // object branch never sets err.details. Carry the top-level details through, or
  // surfaceUnresolvedCodes (invoices.js / quick-order.js) can't pin the offending
  // line and the ERR-071 fail-soft net silently degrades to a generic toast.
  if (err.details == null && resp?.details != null) err.details = resp.details;
  return err;
}

/**
 * Dig the §5 `evaluation` block out of a `PRICE_BELOW_COST` refusal.
 *
 * ── WHY THIS IS NOT JUST `err.details.evaluation` ──────────────────────────
 *
 * A 409 is the ONE refusal contract pricing has, and it is designed to be
 * overridden: the operator confirms, we re-send with `acknowledge_below_cost`.
 * To write that confirmation honestly we need `details.evaluation` — the
 * break-even figure and the margin the price would actually produce. A dialog
 * that asks "are you sure?" and cannot say what you are agreeing to is worse
 * than an error.
 *
 * The shared client does not deliver it by the usual route. js/api.js
 * special-cases a 409-with-code and returns
 *
 *     { ok:false, error: <the MESSAGE STRING>, code, data: <the raw body> }
 *
 * so `resp.error` is a string, `invoiceError()`'s object branch never runs, its
 * `resp.details` fallback finds nothing (a 409 has no top-level `details`), and
 * `err.details` comes out **null**. The evaluation survives only at
 * `resp.data.error.details`. On the throw path it is at `err.details`.
 *
 * Both shapes are read here. Returns `null` — never `{}` — when there is
 * genuinely nothing, so the caller can say "we can't show you the numbers"
 * instead of rendering a dialog full of blanks. Total by construction: this is
 * called while handling an error and must not throw a second one.
 */
function contractEvaluation(source) {
  try {
    if (!source || typeof source !== 'object') return null;
    // Envelope path (409): { ok:false, code, data: { error: { details: {...} } } }
    const fromEnvelope = source?.data?.error?.details?.evaluation;
    if (fromEnvelope && typeof fromEnvelope === 'object') return fromEnvelope;
    // Throw path: err.details.evaluation
    const fromDetails = source?.details?.evaluation;
    if (fromDetails && typeof fromDetails === 'object') return fromDetails;
    // Already-unwrapped details object.
    const direct = source?.evaluation;
    if (direct && typeof direct === 'object') return direct;
    return null;
  } catch { return null; }
}

/**
 * `invoiceError()` plus the evaluation, for the contract-price write paths.
 *
 * The 409 arrives as an envelope whose `error` is a string, so the message the
 * backend wrote — which contains the break-even figure — is at `resp.error`
 * and must not be replaced by the fallback.
 */
function contractPriceError(resp, fallback) {
  const err = invoiceError(resp, fallback);
  const evaluation = contractEvaluation(resp);
  if (evaluation) err.evaluation = evaluation;
  // A 409's machine code rides at the top level of the envelope, not inside a
  // (string) `error`. invoiceError already copies it; assert it here because
  // describeSaveError branches on nothing else.
  if (!err.code && resp?.code) err.code = resp.code;
  return err;
}

// The only three states PATCH /api/admin/invoices/:id/status accepts.
//
// `void` is deliberately absent. Voiding also has to cancel the invoice's shadow
// order, so it lives on POST /:id/void; the backend rejects it here with a 400
// precisely so a paid/unpaid toggle can never cancel an order as a side effect.
const INVOICE_STATUSES = Object.freeze(['draft', 'unpaid', 'paid']);

// Orders per POST /api/admin/orders/purge call. The selection that feeds a purge
// survives pagination, so it is unbounded; every purge also writes an audit-log
// snapshot per order against the backend's 60/min limiter. The endpoint's own cap
// would have been in the contract doc that was never delivered, so we chunk
// conservatively and sequentially rather than assume there is no ceiling.
const PURGE_CHUNK = 25;

// `GET /api/admin/business/applications` rejects limit > 100 with a 400 — it does
// NOT clamp — so the page size is a hard ceiling, not a preference. Ten pages is
// the walk-away point: it covers 1,000 applications, and beyond that the honest
// answer ("we only read part of the queue") is better than an unbounded loop
// against a 30/min admin limiter.
const BUSINESS_APPLICATION_PAGE_MAX = 100;
const BUSINESS_APPLICATION_MAX_PAGES = 10;

// `GET /api/admin/business/accounts` (migration 165) has the same ceiling and
// the same refusal: `?limit=101` is a 400 reading `"limit" must be less than or
// equal to 100`, measured live 2026-09-06. This constant exists because the
// first caller of this endpoint asked for 200 and silently got nothing back for
// as long as nobody looked (ERR-221).
const BUSINESS_ACCOUNT_PAGE_MAX = 100;
const BUSINESS_ACCOUNT_MAX_PAGES = 10;

/**
 * Turn a non-ok `{ ok:false, error, code, status, request_id }` envelope into an
 * Error that KEEPS its code.
 *
 * `js/api.js` request() does not throw for 401/403/404/429/5xx — it RETURNS that
 * envelope so callers can render targeted UI. Every AdminAPI method that unwraps
 * one used to do it as `new Error(resp.error || '…')`, which discarded the
 * machine-readable code and left English prose as the only thing left to branch
 * on. That is the ERR-077 trap, and the "there is no err.code" folklore it
 * produced was written into BF-010 and into a test comment before anyone checked
 * (ERR-132). The message is unchanged, so no existing caller sees a difference —
 * there is simply now a `.code` to branch on instead of a sentence to parse.
 *
 * Never construct a bare Error from an envelope again.
 */
/**
 * Ids per bulk-delete call. The server's own cap is 500 (measured); this is well
 * under it because the catalogue rate-limiter is shared with the storefront and a
 * 500-id delete that trips it fails halfway through an irreversible operation.
 * Mirrors CHUNK_SIZE in utils/product-deletability.js.
 */
const BULK_DELETE_CHUNK = 100;

function errorFromEnvelope(resp, fallbackMessage) {
  // `resp.error` is a STRING on the envelopes js/api.js builds, but a few admin
  // endpoints pass the backend's `{code, message}` object straight through. Both
  // shapes must yield a readable message and a branchable code — `new Error(obj)`
  // would have produced the literal "[object Object]".
  const err = resp?.error;
  const message = (err && typeof err === 'object' ? err.message : (typeof err === 'string' ? err : null))
    || fallbackMessage;
  const e = new Error(message);
  e.code = resp?.code || (err && typeof err === 'object' ? err.code : null) || null;
  e.status = resp?.status ?? null;
  // VALIDATION_FAILED carries the offending FIELD in details[], and for the
  // shipping endpoints that is the only way to know which input to mark: the
  // documented `INVALID_TRACKING_URL` code is not what production returns — a bad
  // tracking_url comes back as VALIDATION_FAILED with details[0].field
  // 'tracking_url' (measured 2026-09-01). Purely additive for every other caller.
  const details = resp?.details ?? (resp?.error && typeof resp.error === 'object' ? resp.error.details : undefined);
  if (details !== undefined) e.details = details;
  if (resp?.request_id) e.request_id = resp.request_id;
  return e;
}

/**
 * errorFromEnvelope + the two things a PRODUCT write envelope carries that the
 * generic helper has no business knowing about:
 *
 *   - `details` — a per-field validation LIST. Appended, because for a product
 *     save that list IS the user-facing copy ("name: required, sku: too long").
 *     An object `details` is machine payload and is attached, never stringified
 *     (js/api.js:420 documents why — a stringified object once went into an
 *     alert() verbatim).
 *   - `(ref XXXXXXXX)` — the 8-char Render request_id, so an admin looking at a
 *     generic 500 can hand support something greppable. CORS has exposed
 *     x-request-id since 2026-05-11.
 *
 * updateProduct had both and built its Error by hand; createProduct had the
 * details append, no ref, and threw a BARE `new Error(msg)` that discarded
 * `code`, `status` and `request_id` entirely (ERR-164). So the one write an
 * admin performs least often — creating a product — was the one that told them
 * the least when it failed. Both go through here now.
 */
function productWriteError(resp, fallbackMessage) {
  const e = errorFromEnvelope(resp, fallbackMessage);
  const details = resp?.details ?? (resp?.error && typeof resp.error === 'object' ? resp.error.details : undefined);
  let msg = e.message;
  if (Array.isArray(details) && details.length) {
    msg += ': ' + details.map(d => (d && d.message) || d).join(', ');
  } else if (details != null && typeof details !== 'object') {
    msg += ': ' + details;
  }
  if (details !== undefined) e.details = details;
  if (e.request_id) msg += ` (ref ${String(e.request_id).slice(0, 8)})`;
  e.message = msg;
  return e;
}


// Rich-text product columns that the backend's HTML sanitiser mangles.
//
// The backend's `PUT/POST /api/admin/products` runs an allowlist sanitiser
// that keeps only `p, strong, em, br, ul, ol, li` — it strips `b, i, u, a,
// span, h2` (probed live 2026-05-18). The admin rich-text editor's Bold,
// Italic, Underline and Link buttons emit exactly `<b>/<i>/<u>/<a>`, so every
// formatting change the user made was silently destroyed on save.
//
// Fix: after the backend write, re-persist these two columns straight to
// Supabase (admin RLS already permits product updates), so the editor's HTML
// round-trips losslessly. The customer PDP reads these same columns directly
// from Supabase (product-detail-page.js), so the formatting reaches the
// storefront intact. See errors.md ERR-034.
//
// ERR-244 — WHY THIS LIST IS ONE NAME SHORT. It used to carry
// `compatible_devices_html` too; backend migration 132 dropped that column on
// 2026-09-10. Removing it is not a tidy-up, it is what makes the remaining
// column work: the writer below used to send both names in ONE `update()`, the
// dead one answered 42703, and PostgREST refuses the whole statement — so
// `description_html`'s repair died with it and every save silently re-stripped
// the operator's <b>/<i>/<u>/<a>, reported only through DebugLog.warn, a no-op
// off localhost (ERR-193). One statement per column now. Do not re-add it, and
// do not re-batch the loop.
//
// (Restated so it survives next to the const: this manifest exists BECAUSE the
// backend's PUT/POST sanitiser strips <b>, <i>, <u> and <a> — the exact tags
// the rich-text toolbar emits — so the columns are re-written to Supabase
// directly afterwards. See errors.md ERR-034, and ERR-244 for migration 132.)
const RICH_TEXT_PRODUCT_COLUMNS = ['description_html'];

/**
 * Hang a rich-text repair outcome off a write's return value without changing
 * that value's shape for anyone already reading it.
 *
 * The key is non-enumerable so it cannot leak into a JSON.stringify of the
 * product, a form re-hydrate, or a deepEqual in a test that predates it. The
 * repair is a fact ABOUT the write, not a field OF the product.
 */
function attachRepairOutcome(payload, repair) {
  const target = (payload && typeof payload === 'object') ? payload : { _empty: true };
  try {
    Object.defineProperty(target, '_richTextRepair', {
      value: repair, enumerable: false, configurable: true, writable: true,
    });
  } catch (_) { /* frozen payload — the write still succeeded */ }
  return payload && typeof payload === 'object' ? payload : target;
}

/**
 * Operator-facing sentence for a rich-text repair that did not fully land, or
 * null when there is nothing to say.
 *
 * Named here rather than in the page so the two product editors (the drawer and
 * the full-page form) cannot drift into two different explanations of the same
 * failure — the ERR-187/192 shape, where one rule grew six copies.
 */
function describeRichTextRepair(repair) {
  if (!repair || repair.ok) return null;
  if (repair.failed && repair.failed.length) {
    const cols = repair.failed.join(', ');
    return `The product saved, but its formatting did not: ${cols} could not be written back, `
      + 'so bold, italic, underline and links in that field have been stripped by the server’s '
      + 'sanitiser. Re-apply the formatting and save again; if it keeps happening, the column may '
      + 'have been dropped server-side (ERR-244).';
  }
  if (repair.skipped) {
    return `The product saved, but its rich-text formatting was not written back (${repair.skipped}). `
      + 'Check the description before relying on it.';
  }
  return null;
}

// ===========================================================================
// Admin analytics — resilient HTTP wiring (ERR-010 permanent fix, Jun 2026)
// ===========================================================================
//
// The dashboard's headline analytics (KPIs, revenue series, refunds, top
// products, customer stats) used to call the Supabase Postgres RPCs DIRECTLY
// from the browser (analytics_kpi_summary, …). Those RPCs depend on a
// `GRANT EXECUTE TO authenticated` that backend redeploys keep dropping — so
// the calls intermittently 403 ("permission denied for function") and the
// dashboard silently degrades to "—" or the order-reconstructed fallback.
// (Probed live 2026-06-04: analytics_customer_stats was 403 right then.)
//
// The backend now exposes a service-role HTTP wrapper for every one of these
// under /api/admin/analytics/… (see Downloads/analytics-api-spec.md). The
// (… not `*`: a slash-star inside a `//` line opens a block comment for every
//  source-stripping test that reads this file, silently deleting live code
//  from what it asserts against — ERR-154.) The
// wrapper holds its own grants — immune to the authenticated-role GRANT being
// dropped — and falls back to a JS-computed equivalent server-side, flagging
// `data.fallback = true`. So we route through HTTP FIRST and keep the direct
// RPC only as a secondary fallback (covers the inverse outage: backend down
// but Postgres grant healthy). Either side of the outage, the strip self-heals.
//
// The live HTTP payloads were verified to be byte-shape-identical to the RPCs
// the dashboard already consumed, so this is a near drop-in. `normalizeKpiSummary`
// additionally tolerates the metric-keyed shape the spec DOC describes, so the
// dashboard survives a future backend reshape without code changes.

// Convert a FilterState URLSearchParams (from/to/brands/suppliers/statuses)
// into the query string the analytics HTTP endpoints expect. Accepts a
// URLSearchParams, a plain object, or a query string.
function analyticsQuery(filterParams, extra = {}) {
  const p = filterParams instanceof URLSearchParams
    ? filterParams
    : new URLSearchParams(filterParams || '');
  const q = new URLSearchParams();
  const from = p.get('from');
  const to = p.get('to');
  if (from) q.set('date_from', from);
  if (to) q.set('date_to', to);
  if (p.get('brands'))     q.set('brand_filter', p.get('brands'));
  if (p.get('suppliers'))  q.set('supplier_filter', p.get('suppliers'));
  if (p.get('statuses'))   q.set('status_filter', p.get('statuses'));
  if (p.get('categories')) q.set('category_filter', p.get('categories'));
  if (p.get('granularity')) q.set('granularity', p.get('granularity'));
  for (const [k, v] of Object.entries(extra)) {
    if (v != null && v !== '') q.set(k, String(v));
  }
  return q.toString();
}

// Normalize a kpi-summary payload (from HTTP or the direct RPC) to the
// { current, previous } shape the dashboard's resolveKpiCurrent consumes.
//   - Live shape ({ current, previous }) passes straight through (and keeps
//     any `fallback` flag the HTTP wrapper set).
//   - Spec-doc metric-keyed shape ({ revenue: {current, previous}, … } plus
//     flat scalars like new_customers) is folded into current/previous.
//   - Anything unrecognised → null, so callers can try the next source.
const ADS_SYNC_KEYS = ['ads_spend_through', 'ads_spend_stale', 'warnings'];
function carryAdsSync(from, to) {
  for (const k of ADS_SYNC_KEYS) if (from[k] !== undefined) to[k] = from[k];
}
function normalizeKpiSummary(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.current && typeof data.current === 'object') return data;

  // 🚨 THIS LIST IS AN ALLOW-LIST, AND ANYTHING NOT NAMED IS SILENTLY DROPPED.
  //
  // `supplier_freight` joined it on 2026-09-12 (ERR-255), and the reason is
  // nastier than a missing tile. This branch only runs on the METRIC-KEYED
  // shape, and per the backend's own response §2 that is precisely what their
  // kpi-summary RPC-ERROR FALLBACK returns. So the path that drops the key is
  // the path taken when the backend is already degraded — and the fallback's
  // `net_profit` has freight deducted server-side. Drop the term and the tiles
  // render a net profit with no line explaining it, while any client-side
  // rebuild (dashboard.js recoverProfitFromSeries) over-states net by the whole
  // freight bill: $502.64 over the last 30 live days.
  //
  // NOT OBSERVED, REASONED. The live payload uses the {current, previous} shape
  // and returns on the line above, so this branch is not reachable from a
  // healthy backend and the drop could not be triggered against production. It
  // follows from the backend's documented fallback shape plus this code, and it
  // is pinned by a unit test that drives this branch directly.
  // (Found by wire-backend-supplier-freight.)
  const METRIC_KEYS = [
    'revenue', 'gross_profit', 'net_profit', 'gross_margin',
    'net_margin', 'stripe_fees', 'orders', 'aov',
    'supplier_freight', 'supplier_freight_incl_gst', 'supplier_freight_unpriced_orders',
    // Since the 2026-11-25 deploy `revenue` is NET of processed refunds; these say by how
    // much. The fallback branch must not drop them or the netting becomes invisible.
    'refunds', 'refunds_ex_gst',
    // Google Ads spend (backend 2026-11-30): `ads_spend: {current, previous}` in this shape.
    'ads_spend',
  ];
  const current = {};
  const previous = {};
  let sawMetric = false;
  for (const k of METRIC_KEYS) {
    const m = data[k];
    if (m && typeof m === 'object' && ('current' in m || 'previous' in m)) {
      sawMetric = true;
      if (m.current != null)  current[k]  = m.current;
      if (m.previous != null) previous[k] = m.previous;
    }
  }
  if (!sawMetric) return null;
  // Flat scalars ride along on `current` so the side panel / KPI tiles can read
  // them the same way they read RPC fields.
  const FLAT_KEYS = [
    'new_customers', 'returning_rate', 'returning_pct', 'runway_months',
    'total_customers', 'avg_ltv', 'churn_rate', 'nps_score', 'cash_balance',
    // Invoiced-sales provenance. This branch rebuilds `current` from a fixed key
    // list, so anything not named here is SILENTLY DROPPED. These three say whether
    // the backend has already counted invoiced (phone / walk-in / B2B) sales in the
    // numbers above — losing them means a caller can't tell, and any future
    // client-side top-up would double-count the revenue. Carry them through.
    'includes_invoices', 'invoice_revenue', 'invoice_orders',
  ];
  for (const k of FLAT_KEYS) {
    if (data[k] != null) current[k] = data[k];
  }
  const out = { current, previous };
  if (data.fallback) out.fallback = true;
  // Ads-sync state sits at the TOP level of every profit payload; rebuilding {current, previous}
  // must not drop it (money-truth.js adsSyncHtml reads it).
  carryAdsSync(data, out);
  return out;
}

// GET /api/admin/analytics/dashboard-summary (backend 2026-11-25 §6). ONE call for the
// Dashboard's money boxes, its graph series and its action lists, on the owner's money
// definitions (invoices on issue date, processed refunds off on refunded_at, expenses by
// expense_date, GST payments not an expense).
//
// Fail-soft must be LOUD, so this normaliser never turns "not reported" into 0:
//   - no `current` object                 ⇒ null (the caller shows "could not load")
//   - a money field that is not a number  ⇒ null on that field (the box says so)
//   - an action list that failed server-side ({count:null, error}) ⇒ {count:null, rows:[],
//     error} kept as UNAVAILABLE, never { count: 0 }
const DSUM_MONEY_KEYS = [
  'revenue_incl_gst', 'revenue_ex_gst', 'refunds', 'cogs', 'gross_profit', 'stripe_fees',
  'supplier_freight', 'operating_expenses', 'net_profit', 'orders', 'aov', 'owed_unpaid_invoices',
];
const DSUM_ACTION_KEYS = ['needs_tracking', 'missing_cost', 'under_margin_floor', 'out_of_stock'];
function dsumNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function normalizeDashboardSummary(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (!data.current || typeof data.current !== 'object') return null;
  const win = (w) => {
    if (!w || typeof w !== 'object') return null;
    const out = {};
    for (const k of DSUM_MONEY_KEYS) out[k] = dsumNum(w[k]);
    out.cogs_unknown_orders = Array.isArray(w.cogs_unknown_orders) ? w.cogs_unknown_orders : null;
    return out;
  };
  const actions = {};
  const rawActions = data.actions && typeof data.actions === 'object' ? data.actions : {};
  for (const k of DSUM_ACTION_KEYS) {
    const a = rawActions[k];
    const count = a && typeof a === 'object' ? dsumNum(a.count) : null;
    actions[k] = count == null
      ? { count: null, rows: [], error: (a && a.error) || 'unavailable' }
      : { count, rows: Array.isArray(a.rows) ? a.rows : [], error: null };
  }
  // Top-level, not per window. null = the backend's query failed or the key is absent: shown as a
  // dash, never as 0 overdue.
  const od = data.overdue_unpaid_invoices;
  const overdue = od && typeof od === 'object'
    ? { count: dsumNum(od.count), amount_incl_gst: dsumNum(od.amount_incl_gst) } : null;
  const ads = {};
  carryAdsSync(data, ads);
  return {
    ...ads,
    date_range: data.date_range || null,
    previous_range: data.previous_range || null,
    overdue_unpaid_invoices: overdue && overdue.count != null && overdue.amount_incl_gst != null ? overdue : null,
    current: win(data.current),
    previous: win(data.previous),
    series: Array.isArray(data.series) ? data.series : null,
    actions,
    // Strictly true/false. Anything else is "not said", which the money builder treats as
    // a reason to qualify net profit rather than as "no failure".
    supplier_freight_failed: data.supplier_freight_failed === true ? true
      : data.supplier_freight_failed === false ? false : null,
  };
}

// Adapt the always-on /summary/customers payload into the { current, previous }
// shape the dashboard's customer KPIs consume. This is the fallback source for
// "New Customers" when the analytics_customer_stats RPC's grant is dropped —
// it has no returning-% figure, so that tile honestly stays "—". The
// new_customers_30d value is a rolling-30d count regardless of the active
// filter window; we surface it rather than show nothing.
function adaptCustomerSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const hasAny = summary.new_customers_30d != null
    || summary.total_customers != null
    || summary.avg_ltv != null;
  if (!hasAny) return null;
  return {
    current: {
      new_customers:   summary.new_customers_30d ?? null,
      total_customers: summary.total_customers ?? null,
      avg_ltv:         summary.avg_ltv ?? null,
      churn_rate:      summary.churn_rate ?? null,
      nps_score:       summary.nps_score ?? null,
      // returning_pct intentionally absent — no source in /summary/customers.
    },
    previous: {},
    _summaryFallback: true,
  };
}

// GET an analytics HTTP endpoint, unwrap the { ok, data } envelope, and return
// `data` (or null on any failure / non-200 / abort). Mirrors the swallow-and-
// return-null convention of the other read methods so one dead tile never
// blanks the whole dashboard.
// The backend rejects a too-fine granularity for a wide range with a 400 whose
// message is "Too many buckets (N) for granularity 'X'…". (Its week-bucket cap is
// currently miscounted — week@1y and week@all both report the same 751 as day@all —
// so `week`/`day` get rejected well before the real 750-bucket limit. Backend bug,
// tracked in errors.md.) We detect that specific error so the dashboard can step to
// a coarser grain instead of blanking every chart.
function isTooManyBucketsError(msg) {
  return typeof msg === 'string' && /too many buckets/i.test(msg);
}

async function analyticsHttpGet(path, signal) {
  try {
    if (signal?.aborted) return null;
    const resp = await window.API.get(path, { signal });
    if (resp && resp.ok === false) return null;
    return resp?.data ?? null;
  } catch (e) {
    if (e?.name === 'AbortError') return null;
    DebugLog.warn(`[AdminAPI] analytics GET ${path} failed:`, e.message);
    return null;
  }
}

/**
 * THE ANALYTICS FAMILY IS RATE-LIMITED, AND analyticsHttpGet CANNOT SAY SO.
 * ========================================================================
 * Measured 2026-09-03 against production: the /api/admin/analytics/* family is
 * rate-limited, and the headers describe the WRONG limiter. A 200 advertises
 * `ratelimit-policy: 30;w=60` and counts `ratelimit-remaining` down to 10 —
 * and then the 21st request is refused by a second, stricter limiter whose own
 * headers say `20;w=60`. Reproduced twice.
 *
 * So the real budget is TWENTY per user per minute, shared across the whole
 * family, and `ratelimit-remaining` overstates the headroom by ten. Nothing
 * here reads that header. The 21st request gets
 *
 *     429  {"ok":false,"error":{"code":"RATE_LIMITED", ...}}
 *     retry-after: 45
 *
 * `analyticsHttpGet` above returns `null` for that, exactly as it returns null
 * for a 500, a 403 and an abort. A page built on it renders a rate limit as an
 * empty table: an outage wearing the costume of a measurement, which is the
 * ERR-063/068/188 family and the reason for the "fail-soft must be LOUD" rule.
 * It stays as it is — thirty-odd existing callers depend on that shape, and
 * removing a fallback is a behaviour change, not cleanup (ERR-158).
 *
 * This is its loud sibling. It reports WHICH failure happened, carries
 * `retry-after` so a page can count down instead of guessing, and returns
 * `meta` intact — `window.API.get` would otherwise staple meta onto
 * `data.pagination`, which on these endpoints means hanging a property off the
 * returned ARRAY.
 *
 *   { ok: true, data, meta }                      success
 *   { ok: false, rateLimited: true, retryAfter }  429 — a NUMBER of seconds
 *   { ok: false, status }                         any other non-2xx
 *   { ok: false, aborted: true }                  the filter changed under us
 *   { ok: false, network: true, message }         fetch threw (offline/CORS)
 */
async function analyticsHttpGetLoud(path, signal) {
  try {
    if (signal?.aborted) return { ok: false, aborted: true };
    const token = window.Auth?.session?.access_token;
    const resp = await fetch(`${Config.API_URL}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
      signal,
    });
    if (resp.status === 429) {
      // The seconds come from the HEADER. The 429 body carries no retry_after,
      // so a body-only reader would count down from a guess.
      const hdr = Number(resp.headers.get('retry-after'));
      return {
        ok: false,
        rateLimited: true,
        retryAfter: Number.isFinite(hdr) && hdr > 0 ? hdr : 60,
      };
    }
    if (!resp.ok) return { ok: false, status: resp.status };
    const json = await resp.json();
    if (json && json.ok === false) return { ok: false, status: resp.status, code: json?.error?.code || null };
    return { ok: true, data: json?.data ?? null, meta: json?.meta ?? null };
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, aborted: true };
    DebugLog.warn(`[AdminAPI] analytics GET ${path} failed:`, e.message);
    return { ok: false, network: true, message: e.message };
  }
}

/**
 * A 20-per-minute budget is generous for one paint and thin for an operator
 * dragging a date range. Two cheap guards, both keyed on the FULL url so a
 * different filter is a different request:
 *
 *   - in-flight dedupe: two panels asking for the same thing at the same time
 *     make one request, not two.
 *   - a short TTL: flipping back to a tab you were just on is free.
 *
 * Deliberately small (20s). This is throttling, not caching — analytics that
 * silently answers from five minutes ago is its own kind of lie, and the pages
 * show the range they actually asked for.
 */
const _analyticsInFlight = new Map();
const _analyticsCache = new Map();
const ANALYTICS_TTL_MS = 20000;

function analyticsHttpGetShared(path, signal) {
  const now = Date.now();
  const hit = _analyticsCache.get(path);
  if (hit && (now - hit.at) < ANALYTICS_TTL_MS) return Promise.resolve(hit.value);

  const pending = _analyticsInFlight.get(path);
  if (pending) return pending;

  const p = analyticsHttpGetLoud(path, signal).then((res) => {
    _analyticsInFlight.delete(path);
    // Never cache a failure — a rate limit that stuck around for 20 seconds
    // would outlive its own retry-after and block the recovery it describes.
    if (res && res.ok) _analyticsCache.set(path, { at: Date.now(), value: res });
    return res;
  }).catch((e) => {
    _analyticsInFlight.delete(path);
    throw e;
  });
  _analyticsInFlight.set(path, p);
  return p;
}

/* ───────────────────────────────────────────────────────────────────────────
 * AnalyticsHealth — where a retired RPC fallback's honesty went (ERR-247)
 * ───────────────────────────────────────────────────────────────────────────
 *
 * Six analytics methods used to end `return rpc('analytics_…')`. That arm is
 * dead: `authenticated` has no EXECUTE on any of them and is not getting it
 * back. Measured 2026-09-12 with an owner JWT and each function's REAL named
 * params (an empty `{}` answers 404 PGRST202 and proves nothing):
 *
 *     POST /rest/v1/rpc/analytics_kpi_summary      403  42501 permission denied
 *     POST /rest/v1/rpc/analytics_brand_breakdown  403  42501 permission denied
 *     POST /rest/v1/rpc/get_suppliers              403  42501 permission denied
 *     GET  /api/admin/analytics/<each of the 7>    200  with real data
 *
 * The grant was revoked ON PURPOSE on 2026-09-07, after a plain customer read
 * the live P&L straight from PostgREST. The backend now asks us never to apply
 * the re-grant migration, and has put all seven behind `requireAdmin` +
 * service_role instead. So the browser needs EXECUTE on a SECURITY DEFINER
 * function for nothing at all, and this class of outage — ERR-010 / 029 / 035 /
 * 232, four recurrences — has nothing left to recur over.
 *
 * REMOVING A FALLBACK IS A BEHAVIOUR CHANGE, NOT CLEANUP (ERR-158). What the
 * fallback actually contributed at the end was not data — it could not return
 * any — it was the fact that SOMETHING had gone wrong. `rpc()` swallows its
 * error and returns `null`, and `null` renders as an empty chart, so even that
 * was being thrown away. The upgrade is silent → LOUD, never present → absent:
 * the transport goes, and the reason it failed is recorded here by name where a
 * page can render it.
 *
 * Not a cache and not a retry — a record of the last answer per endpoint, so a
 * dashboard can say "the analytics service refused (403)" instead of drawing an
 * empty axis that looks like a quiet week.
 */
/**
 * A loud envelope for the SEVEN retired-RPC endpoints — sourced from
 * `window.API.get`, not from a raw fetch.
 *
 * WHY NOT `analyticsHttpGetLoud`, WHICH ALREADY RETURNS THIS SHAPE. Because it
 * does its own `fetch()`, and that skips everything `API.request()` does on the
 * way past — in particular the ONE-SHOT 401 TOKEN REFRESH. These seven are the
 * dashboard's headline panels and an admin leaves that page open for hours, so
 * an access token expiring underneath it is the common case, not the exotic
 * one. Routing through `API.get` means it refreshes and retries; routing around
 * it means the KPI strip empties and says "sign in again" to someone who is
 * signed in. `analyticsHttpGetLoud` keeps its raw fetch for the ERR-204
 * catalogue/acquisition endpoints, which need `meta` un-stapled and are the
 * reason it exists — two different jobs, two functions, both documented.
 *
 * `API.request()` hands back an `{ok:false, code}` ENVELOPE (it does not throw)
 * for exactly the cases worth naming — 429/RATE_LIMITED, 403/FORBIDDEN,
 * 401/UNAUTHORIZED, 404/NOT_FOUND, 5xx — so the mapping below is a translation,
 * not a guess. Anything else throws and lands in the catch.
 *
 *   { ok: true, data }                            success
 *   { ok: false, rateLimited: true, retryAfter }  429
 *   { ok: false, status }                         a named refusal
 *   { ok: false, aborted: true }                  the filter changed under us
 *   { ok: false, network: true, message }         transport failure
 */
async function analyticsHttpGetNamed(path, signal) {
  const STATUS_FOR = { RATE_LIMITED: 429, FORBIDDEN: 403, UNAUTHORIZED: 401, NOT_FOUND: 404 };
  try {
    if (signal?.aborted) return { ok: false, aborted: true };
    const resp = await window.API.get(path, { signal });
    if (resp && resp.ok === false) {
      if (resp.code === 'RATE_LIMITED') {
        const secs = Number(resp.retry_after);
        return { ok: false, rateLimited: true, retryAfter: Number.isFinite(secs) && secs > 0 ? secs : 60 };
      }
      // A 400 VALIDATION_FAILED resolves with per-field details (API.request);
      // keep the server's words so a strict route's refusal can be SHOWN.
      const message = Array.isArray(resp.details) && resp.details.length
        ? resp.details.map(d => d?.message || String(d)).join('; ')
        : (resp.error || null);
      return { ok: false, status: resp.status || STATUS_FOR[resp.code] || null, code: resp.code || null, message };
    }
    return { ok: true, data: resp?.data ?? null, meta: resp?.meta ?? null };
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, aborted: true };
    if (e?.status) return { ok: false, status: e.status, code: e.code || null };
    DebugLog.warn(`[AdminAPI] analytics GET ${path} failed:`, e.message);
    return { ok: false, network: true, message: e.message };
  }
}

/**
 * Dedupe + 20s TTL over analyticsHttpGetNamed, for the same reason
 * analyticsHttpGetShared exists: all seven of these sit under a 20-per-minute
 * limiter (measured `ratelimit-limit: 20` on every one, 2026-09-12) and the
 * dashboard fans out ~16 requests in a single paint. Failures are never cached.
 */
const _namedInFlight = new Map();
const _namedCache = new Map();

function analyticsNamedShared(path, signal) {
  const hit = _namedCache.get(path);
  if (hit && (Date.now() - hit.at) < ANALYTICS_TTL_MS) return Promise.resolve(hit.value);
  const pending = _namedInFlight.get(path);
  if (pending) return pending;
  const p = analyticsHttpGetNamed(path, signal).then((res) => {
    _namedInFlight.delete(path);
    if (res && res.ok) _namedCache.set(path, { at: Date.now(), value: res });
    return res;
  }).catch((e) => { _namedInFlight.delete(path); throw e; });
  _namedInFlight.set(path, p);
  return p;
}

const _analyticsHealth = new Map();

/** Record one endpoint's outcome. Returns `res` so it can wrap a call inline. */
function noteAnalyticsHealth(key, res) {
  if (res && res.aborted) return res;   // a filter changed under us: not news
  _analyticsHealth.set(key, { at: Date.now(), res });
  return res;
}

/** One sentence for a failed analytics read, or null when it succeeded. */
function describeAnalyticsFailure(res) {
  if (!res || res.ok) return null;
  if (res.aborted) return null;
  if (res.rateLimited) {
    return `Analytics is rate-limited (20 requests a minute across this section). `
      + `Try again in ${Math.max(1, Math.round(res.retryAfter || 60))}s.`;
  }
  if (res.network) return 'The analytics service could not be reached. Nothing is wrong with your data.';
  if (res.status === 401) return 'Your sign-in expired. Sign in again to load analytics.';
  if (res.status === 403) {
    return 'The analytics service refused this request (403). Your account may not be permitted '
      + 'to read it — this is an access answer, not an empty result.';
  }
  if (res.status) return `The analytics service answered ${res.status}. This is not an empty result.`;
  return 'Analytics could not be read. This is not the same as there being no data.';
}

/**
 * The health of every analytics endpoint asked for so far: `{ key: {at, res,
 * message} }`. Read by pages that want to explain a blank panel.
 */
function analyticsHealthSnapshot() {
  const out = {};
  for (const [key, entry] of _analyticsHealth) {
    out[key] = { at: entry.at, res: entry.res, message: describeAnalyticsFailure(entry.res) };
  }
  return out;
}

/** Build a query string, dropping empties, for the Sep-2026 analytics endpoints.
 *  These take `from`/`to` — NOT the `date_from`/`date_to` that analyticsQuery()
 *  emits — so they deliberately do not route through it (same reason
 *  getTrafficTimeseries does not).
 *
 *  Only params VERIFIED to be honoured are emitted — and as of 2026-09-12 that
 *  includes product_type, sort, offset and search, which were accepted and
 *  silently dropped by the validator's stripUnknown until the backend's
 *  migration 170 (ERR-251). This function passes through whatever it is handed;
 *  the decision about what is honest to send lives with the PAGE, next to the
 *  measurements. What must never happen is a filter reaching the URL that the
 *  server ignores — that is how an operator comes to trust an unfiltered
 *  leaderboard (ERR-151). */
function catalogQueryString(opts = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(opts)) {
    if (v === null || v === undefined || v === '') continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/**
 * Product columns the ribbon admin reads. Deliberately EXCLUDES every
 * cost-bearing column — cost_price, profit_ex_gst, margin_pct — see ERR-170.
 *
 * `compatible_devices_html` WAS in this list and had to come out (ERR-244).
 * Backend migration 132 DROPPED that column on 2026-09-10, and PostgREST does
 * not skip a column it cannot find — it refuses the whole statement:
 *
 *     {"code":"42703","message":"column products.compatible_devices_html does not exist"}  400
 *
 * So one dead name here took every other column with it and the ribbon admin
 * read nothing at all. The machine list now lives in `product_compat_devices`
 * (RLS, service-role only) behind GET /api/products/:sku/for-use-in.
 *
 * A column list is a JOINT claim about the schema: it is only as live as its
 * deadest member. `npm run probe:mig132-admin` asserts every name in here still
 * resolves, so the next drop is caught by a probe rather than by an operator.
 */
// reviewed_by_email + internal_notes (migration 226) and supplier + supplier_sku
// (migration 228) are no longer readable by `authenticated`; PostgREST refuses
// the WHOLE statement for one of them (403 / 42501, measured 29 Nov). Read them
// from GET /api/admin/products (admins only) — ERR-406.
const RIBBON_PRODUCT_COLS = 'id, sku, brand_id, name, manufacturer_part_number, retail_price, compare_price, stock_quantity, low_stock_threshold, stock_status, color, color_hex, page_yield, barcode, category, weight_kg, image_url, product_type, is_active, is_featured, is_reviewed, reviewed_at, import_locked, source, pack_type, description, description_html, related_product_skus, slug, meta_title, meta_description, meta_keywords, tags, ribbon_brand_id, created_at, updated_at';

function productListParams(filters, page, limit) {
  const params = new URLSearchParams();
  params.set('page', page);
  params.set('limit', limit);
  if (filters.brand) params.set('brand', filters.brand);
  if (filters.search) params.set('search', filters.search);
  if (filters.active !== undefined && filters.active !== '') params.set('is_active', filters.active);
  if (filters.sort) params.set('sort', filters.sort);
  if (filters.order) params.set('order', filters.order);
  if (filters.source) params.set('source', filters.source);
  if (filters.product_type) params.set('product_type', filters.product_type);
  if (filters.category) params.set('category', filters.category);
  if (filters.has_images !== undefined && filters.has_images !== '') params.set('has_images', filters.has_images);
  if (filters.stock_status) params.set('stock_status', filters.stock_status);
  if (filters.is_reviewed !== undefined && filters.is_reviewed !== '') params.set('is_reviewed', filters.is_reviewed);
  // Added by the backend 2026-09-21 (BF-044a / ERR-286). The endpoint is
  // strictQuery since that deploy: an unknown param or out-of-enum value is
  // a 400, which this method turns into `null` — an empty table. Values are
  // the backend's enums, not ours: pack_type = single|value_pack|multipack|packs.
  if (filters.pack_type) params.set('pack_type', filters.pack_type);
  if (filters.supplier) params.set('supplier', filters.supplier);
  if (filters.product_type_group) params.set('product_type_group', filters.product_type_group);
  if (filters.color) params.set('color', filters.color);
  // Live since 2026-10-16 (measured, ERR-336 Pricing page).
  for (const k of ['has_manual', 'cost_min', 'cost_max', 'price_min', 'price_max']) {
    if (filters[k] !== undefined && filters[k] !== '') params.set(k, filters[k]);
  }
  return params;
}

const AdminAPI = {
  // ---- Orders ----
  async getOrders(filters = {}, page = 1, limit = 20, signal = null) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.from) params.set('date_from', filters.from);
      if (filters.to) params.set('date_to', filters.to);
      if (filters.statuses?.length) params.set('status', filters.statuses.join(','));
      if (filters.user_id) params.set('user_id', filters.user_id);
      if (filters.search) {
        // Send as customer_email if it looks like an email, otherwise as generic search
        if (filters.search.includes('@')) {
          params.set('customer_email', filters.search);
        } else {
          params.set('search', filters.search);
        }
      }
      // Map sort+order to backend's single sort param (newest|oldest|total-high|total-low)
      if (filters.sort) {
        const sortMap = {
          'created_at': filters.order === 'asc' ? 'oldest' : 'newest',
          // Deliberate: the Order # column sorts CHRONOLOGICALLY, not by the
          // order-number string. Sorting those as strings was equivalent only
          // while they were fixed-width, and stopped being so at migration 157
          // (ERR-198) — '2026090199' > '20260901100' though order 99 came first.
          'order_number': filters.order === 'asc' ? 'oldest' : 'newest',
          'total': filters.order === 'asc' ? 'total-low' : 'total-high',
          'status': 'newest', // status sort not supported, fallback to newest
        };
        params.set('sort', sortMap[filters.sort] || 'newest');
      }
      // `signal` was accepted but silently dropped here — every caller that passed one
      // (the dashboard passes it on three separate calls) was un-cancellable.
      const resp = await window.API.get(`/api/admin/orders?${params}`, signal ? { signal } : {});
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load orders', e);
      return null;
    }
  },

  // Earliest date the store has data for, as YYYY-MM-DD — the oldest order's created_at.
  // Used to anchor the dashboard's 'all' period at real data instead of a far-past floor.
  // Returns null on any failure so callers keep their fallback. The backend has no
  // dedicated min-date field (pagination.range only echoes the requested window), so we
  // read the single oldest order via the existing sort=oldest path.
  async getEarliestOrderDate() {
    try {
      const data = await this.getOrders({ sort: 'created_at', order: 'asc' }, 1, 1);
      const arr = Array.isArray(data) ? data : (data?.orders || data?.items || data?.data || []);
      const created = arr?.[0]?.created_at;
      return typeof created === 'string' && created.length >= 10 ? created.slice(0, 10) : null;
    } catch (e) {
      adminApiWarn('Failed to load earliest order date', e);
      return null;
    }
  },

  // `signal` matters here: the dashboard's missing-cost scan fans out up to 120 of these.
  // Without it, leaving the page left them all in flight, burning the 60/min limiter budget
  // against whatever page the user actually navigated to.
  async getOrder(orderId, signal = null) {
    try {
      const resp = await window.API.get(`/api/admin/orders/${orderId}`, signal ? { signal } : {});
      // Backend wraps single order in data.order
      return resp?.data?.order ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load order', e);
      return null;
    }
  },

  async updateOrderStatus(orderId, status, body = {}) {
    try {
      const payload = { ...body, status };
      const resp = await window.API.put(`/api/admin/orders/${orderId}`, payload);
      if (resp && resp.ok === false) {
        throw errorFromEnvelope(resp, 'Update failed');
      }
      return resp?.data ?? null;
    } catch (e) {
      // A refused transition is the order state machine saying no. It used to be
      // forced through admin_force_order_status from the browser, but that
      // SECURITY DEFINER function grants EXECUTE to postgres + service_role only,
      // so the force always failed — after a toast saying it had succeeded.
      DebugLog.warn('[AdminAPI] updateOrderStatus failed:', e.message);
      throw e;
    }
  },

  // ---- SHIPPING INFORMATION (Sep 2026, migration 158, ERR-200) ----
  //
  // Replaces the old `updateTracking()`, which was dead code (zero call sites)
  // and a SECOND write path to the same four columns. Two writers to one set of
  // columns is how they drift, and this one skipped the state machine entirely.
  //
  //   GET  /api/admin/shipping/carriers        the registry — NEVER hard-code it
  //   GET  /api/admin/orders/:id/shipping      current values + send history
  //   PUT  /api/admin/orders/:id/shipping      merge-semantics save
  //   POST /api/admin/orders/:id/shipping/send-email
  //
  // Roles on the writes: super_admin, order_manager. Merge semantics on the PUT:
  // an OMITTED field keeps its stored value, an EMPTY STRING clears it to null —
  // utils/shipping-info.js `buildPayload()` is the only place that is encoded.

  /**
   * The carrier registry, cached for the session.
   *
   * Cached because it is a constant per deploy and the order modal would
   * otherwise refetch it on every open. THROWS rather than returning a default
   * list: a guessed set of carriers is worse than a panel that says it could not
   * load one, because the operator cannot tell a guess from the truth (and NZ
   * Couriers — the whole reason this exists — would be the entry missing from any
   * list old enough to be worth guessing).
   */
  async getShippingCarriers() {
    if (_carrierRegistry) return _carrierRegistry;
    if (_carrierRegistryPromise) return _carrierRegistryPromise;
    _carrierRegistryPromise = (async () => {
      try {
        const resp = await window.API.get('/api/admin/shipping/carriers');
        if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not load the carrier list');
        const carriers = resp?.data?.carriers;
        if (!Array.isArray(carriers) || carriers.length === 0) {
          throw new Error('The server returned no carriers.');
        }
        _carrierRegistry = carriers;
        return carriers;
      } catch (e) {
        // Not cached: a transient failure must not poison the whole session.
        _carrierRegistryPromise = null;
        DebugLog.warn('[AdminAPI] getShippingCarriers failed:', e.message);
        throw e;
      }
    })();
    return _carrierRegistryPromise;
  },

  /**
   * Current shipping details for one order, including the email send history.
   *
   * Deliberately NOT fail-soft. Its sibling `getOrder()` returns null on error,
   * which is right for a read whose absence degrades a cell — but here null would
   * be indistinguishable from "this order has no shipping details yet", and the
   * panel would invite an operator to re-send an email it simply failed to count
   * (ERR-063/068/073/075/076 — absence-as-zero, and ERR-180 for this exact field).
   */
  async getOrderShipping(orderId, signal = null) {
    const resp = await window.API.get(`/api/admin/orders/${orderId}/shipping`, signal ? { signal } : {});
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not load the shipping details');
    return resp?.data ?? null;
  },

  /**
   * Save shipping details. `payload` comes from shipping-info `buildPayload()`.
   *
   * Returns the whole envelope's data — `status_changed` and `email` matter to the
   * caller as much as `shipping` does, because `mark_shipped: true` emails the
   * customer even when `send_email` was not asked for (`reason: 'auto_on_ship'`).
   */
  async updateOrderShipping(orderId, payload) {
    const resp = await window.API.put(`/api/admin/orders/${orderId}/shipping`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not save the shipping details');
    return resp?.data ?? null;
  },

  /**
   * Email the customer their shipping details without touching any stored value.
   *
   * `force` defaults to TRUE, matching the endpoint's own default: the operator
   * pressed a button labelled "Send", typically to correct a mistyped number that
   * already went out once, and a silent no-op would look exactly like a send.
   * The confirm dialog is where a repeat send is questioned, not here.
   */
  async sendShippingEmail(orderId, { force = true } = {}) {
    const resp = await window.API.post(`/api/admin/orders/${orderId}/shipping/send-email`, { force });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not send the shipping email');
    return resp?.data ?? null;
  },

  async addOrderNote(orderId, note, type = 'note') {
    try {
      const resp = await window.API.post(`/api/admin/orders/${orderId}/events`, {
        type, payload: { note }
      });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] addOrderNote failed:', e.message);
      throw e;
    }
  },

  async getOrderEvents(orderId) {
    try {
      const resp = await window.API.get(`/api/admin/orders/${orderId}/events`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load order history', e);
      return null;
    }
  },

  async deleteOrder(orderId) {
    try {
      const resp = await window.API.delete(`/api/admin/orders/${encodeURIComponent(orderId)}`);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Delete failed');
      return true;
    } catch (e) {
      DebugLog.warn(`[AdminAPI] deleteOrder failed (${e.code || 'no code'}):`, e.message);
      throw e;
    }
  },

  /**
   * Owner-only hard purge — `POST /api/admin/orders/purge` with `{ order_ids }`.
   *
   * Three things about this endpoint drive the whole shape of this method:
   *
   * 1. **It returns 200 even on partial failure.** The body carries
   *    `data.deleted` and `data.failed[] {id, code, message}`. A resolved
   *    response is therefore NEVER an error — branch on `failed[].code`.
   * 2. **It is irreversible.** So an id the server did not mention comes back as
   *    `unaccounted`, never as a success. See normalisePurgeResult().
   * 3. **It is super_admin only.** A non-owner gets 403, which js/api.js delivers
   *    as a resolved `{ok:false, code:'FORBIDDEN'}` envelope, not a rejection.
   *    Missing that check would turn "you are not allowed" into "outcome unknown".
   *
   * Chunked at 25 and sequential: the selection survives pagination so it is
   * unbounded, every purge writes audit rows, and the backend runs a 60/min
   * limiter — the same budget reasoning as the orders list's PROFIT_BATCH. The
   * server's own cap would have been in the contract doc that was never
   * delivered, so we pick a conservative one rather than assume none.
   *
   * Throws ONLY when nothing was accomplished (first-chunk refusal / network /
   * auth) so the caller can abort the whole operation. Once any chunk has come
   * back, a later failure degrades into `failed[]` entries carrying the transport
   * code — throwing then would destroy the record of what was already
   * irreversibly purged.
   *
   * @param {string[]} orderIds
   * @returns {Promise<{deleted: string[], failed: Array<{id,code,message}>,
   *                    unaccounted: string[], unexpected: string[]}>}
   */
  async purgeOrders(orderIds) {
    // Dedupe first: a doubled id would come back once and read as unaccounted.
    const ids = [...new Set((orderIds || []).map((id) => String(id ?? '')).filter(Boolean))];
    const out = { deleted: [], failed: [], unaccounted: [], unexpected: [] };
    if (ids.length === 0) return out;

    let anySucceeded = false;

    for (let i = 0; i < ids.length; i += PURGE_CHUNK) {
      const chunk = ids.slice(i, i + PURGE_CHUNK);
      let resp;
      try {
        resp = await window.API.post('/api/admin/orders/purge', { order_ids: chunk });
      } catch (e) {
        if (!anySucceeded) {
          DebugLog.warn(`[AdminAPI] purgeOrders failed (${e.code || 'no code'}):`, e.message);
          throw e;
        }
        for (const id of chunk) {
          out.failed.push({ id, code: e.code || 'REQUEST_FAILED', message: e.message || 'Request failed' });
        }
        continue;
      }

      if (!resp || resp.ok === false) {
        const err = errorFromEnvelope(resp, 'Purge failed');
        if (!anySucceeded) {
          DebugLog.warn(`[AdminAPI] purgeOrders refused (${err.code || 'no code'}):`, err.message);
          throw err;
        }
        for (const id of chunk) {
          out.failed.push({ id, code: err.code || 'REQUEST_FAILED', message: err.message });
        }
        continue;
      }

      anySucceeded = true;
      const part = normalisePurgeResult(chunk, resp.data);
      out.deleted.push(...part.deleted);
      out.failed.push(...part.failed);
      out.unaccounted.push(...part.unaccounted);
      out.unexpected.push(...part.unexpected);
    }

    // Loud, in the return value AND in the log — an unaccounted id after a
    // destructive call is a fact the operator has to see, not a rounding error.
    if (out.unaccounted.length) {
      DebugLog.warn(`[AdminAPI] purgeOrders: ${out.unaccounted.length} id(s) in neither deleted nor failed`, out.unaccounted);
    }
    if (out.unexpected.length) {
      DebugLog.warn('[AdminAPI] purgeOrders: server named ids we never requested', out.unexpected);
    }
    return out;
  },

  // ---- Refunds ----
  async getRefunds(filters = {}, page = 1, limit = 20) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.from) params.set('dateFrom', filters.from);
      if (filters.to) params.set('dateTo', filters.to);
      if (filters.type) params.set('type', filters.type);
      if (filters.status) params.set('status', filters.status);
      if (filters.search) params.set('search', filters.search);
      const resp = await window.API.get(`/api/admin/refunds?${params}`);
      if (!resp?.data) return null;
      // The row count is in `meta`. Without it the list ends at the first 20 rows.
      return { ...resp.data, pagination: resp.meta ?? null };
    } catch (e) {
      adminApiWarn('Failed to load refunds', e);
      return null;
    }
  },

  async createRefund(orderId, { type, amount, reasonCode, reasonNote }) {
    try {
      const resp = await window.API.post('/api/admin/refunds', {
        order_id: orderId,
        type: type || 'refund',
        amount,
        reason_code: reasonCode,
        reason_note: reasonNote || null,
      });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'The refund was not saved');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] createRefund failed:', e.message);
      throw e;
    }
  },

  async updateRefundStatus(refundId, status) {
    try {
      const resp = await window.API.put(`/api/admin/refunds/${refundId}`, { status });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'The refund was not updated');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateRefundStatus failed:', e.message);
      throw e;
    }
  },

  async deleteRefund(refundId) {
    try {
      const resp = await window.API.delete(`/api/admin/refunds/${refundId}`);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'The refund was not deleted');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteRefund failed:', e.message);
      throw e;
    }
  },

  // ---- Dashboard Analytics ----
  //
  // ONE TRANSPORT: `requireAdmin` + service_role, over HTTP. The direct
  // Supabase RPC arm that used to sit under each of these was retired in
  // ERR-247 — `authenticated` holds EXECUTE on none of these functions and is
  // deliberately never getting it back (see the AnalyticsHealth block above for
  // the measurements and the reasoning). Every failure is recorded by name via
  // noteAnalyticsHealth() so a blank panel can explain itself instead of
  // looking like a quiet week.

  async getDashboardKPIs(filterParams, signal) {
    const qs = analyticsQuery(filterParams);
    const res = noteAnalyticsHealth('kpi-summary',
      await analyticsHttpGetNamed(`/api/admin/analytics/kpi-summary?${qs}`, signal));
    return res.ok ? normalizeKpiSummary(res.data) : null;
  },

  /**
   * The Dashboard's ONE money call (backend 2026-11-25 §6, `requireAdmin`, 60/min).
   * `range` = { from, to } as plain NZ `YYYY-MM-DD` (FilterState.getDateRange()) — a
   * timestamp would be read as ITS NZ day. Whole-business: it takes no brand/supplier
   * filters. Returns normalizeDashboardSummary() or null.
   */
  async getDashboardSummary(range, granularity = 'day', signal) {
    const q = new URLSearchParams();
    if (range?.from) q.set('date_from', range.from);
    if (range?.to) q.set('date_to', range.to);
    q.set('granularity', ['day', 'week', 'month'].includes(granularity) ? granularity : 'day');
    const res = noteAnalyticsHealth('dashboard-summary',
      await analyticsHttpGetNamed(`/api/admin/analytics/dashboard-summary?${q}`, signal));
    return res.ok ? normalizeDashboardSummary(res.data) : null;
  },

  // GET /api/analytics/cart-summary?period=Nd (requireAdmin; the backend reads ONLY `period`, as
  // "<days>d"). Returns its `data` (carries `suggestion_clicks`) or null on any failure.
  async getCartSummary(days, signal) {
    try {
      const n = Math.max(1, Math.min(Math.round(Number(days)) || 30, 730));
      const resp = await window.API.get(`/api/analytics/cart-summary?period=${n}d`, signal ? { signal } : {});
      return resp && resp.ok !== false ? (resp.data ?? null) : null;
    } catch (e) { if (e?.name !== 'AbortError') adminApiWarn('cart-summary', e); return null; }
  },

  async getRevenueSeries(filterParams, signal) {
    const qs = analyticsQuery(filterParams);
    const res = noteAnalyticsHealth('revenue-series',
      await analyticsHttpGetNamed(`/api/admin/analytics/revenue-series?${qs}`, signal));
    return res.ok ? res.data : null;
  },

  /**
   * Brand breakdown — the only one of the seven that had NO server-side route,
   * which is the sole reason the dashboard called any RPC directly at all. The
   * backend built `GET /api/admin/analytics/brand-breakdown` for exactly this.
   *
   * 🚨 THE SHAPE IS `{ brands: [...] }`, AND IT MUST STAY THAT WAY.
   * `renderBrandTable()` (pages/analytics.js) reads `data.brands.length`, so
   * returning the bare array here — the obvious "unwrap it" move — renders
   * "Brand data unavailable" over a perfectly good payload. The old RPC
   * happened to produce the same object because `rpc()` unwraps a
   * single-element RETURNS TABLE result, i.e. the object shape was an accident
   * of the transport we just removed. Measured live 2026-09-12: the route
   * answers `{brands:[…]}`. A bare array is tolerated and re-wrapped rather
   * than passed through, so a future backend reshape cannot blank the table.
   *
   * It sits under the 20/min limiter (`ratelimit-limit: 20`) with the other
   * six, so it goes through the SHARED getter — the dashboard's fan-out cannot
   * afford a second uncached request for the same panel.
   */
  async getBrandBreakdown(filterParams, metric = 'revenue', signal) {
    const qs = analyticsQuery(filterParams, { metric });
    const res = noteAnalyticsHealth('brand-breakdown',
      await analyticsNamedShared(`/api/admin/analytics/brand-breakdown?${qs}`, signal));
    if (!res.ok) return null;
    const d = res.data;
    if (Array.isArray(d)) return { brands: d };
    if (d && Array.isArray(d.brands)) return d;
    return d ?? null;
  },

  async getRefundAnalytics(filterParams, signal) {
    const qs = analyticsQuery(filterParams);
    const res = noteAnalyticsHealth('refunds-series',
      await analyticsHttpGetNamed(`/api/admin/analytics/refunds-series?${qs}`, signal));
    return res.ok ? res.data : null;
  },

  async getCustomerStats(filterParams, signal) {
    // The direct analytics_customer_stats RPC was locked to the service role
    // long before the other five — a browser .rpc() here 403'd BY DESIGN, and
    // the comment that used to sit at this spot said so. ERR-247 simply brought
    // the other six into line with it.
    const res = noteAnalyticsHealth('customer-stats',
      await analyticsHttpGetNamed(`/api/admin/analytics/customer-stats?${analyticsQuery(filterParams)}`, signal));
    const http = res.ok ? res.data : null;
    if (http?.current && (http.current.new_customers != null || http.current.returning_pct != null)) {
      return http;
    }
    // /summary/customers is a DIFFERENT ENDPOINT, not a different transport for
    // the same one, so it stays: it carries New Customers but no returning_pct,
    // and that tile then honestly reads "—" rather than guessing. This is the
    // distinction ERR-158 is about — the arm removed above could not return
    // data at all; this one can.
    const sum = noteAnalyticsHealth('summary/customers',
      await analyticsHttpGetNamed('/api/admin/analytics/summary/customers', signal));
    return adaptCustomerSummary(sum.ok ? sum.data : null) ?? http;
  },

  /**
   * Every product sold in the filter range, one row per product, with the brand /
   * type / pack / sale_skus the server now attaches (BF-089, ERR-299 — facts in
   * utils/best-sellers.js). The input to every Best Sellers ranking.
   * On failure returns `{ error }` (no `items`): a 400 carries the server's own
   * message (e.g. an unknown status), so the page never reads a refusal as "no sales".
   * `truncated`: the server filled its row cap, so rankings cover a cut, not the set.
   * `dupSkus`: SKUs the server returned on several rows (a regression of BF-089).
   */
  async getBestSellers(filterParams, signal) {
    const qs = analyticsQuery(filterParams, { result_limit: TOP_PRODUCTS_MAX_LIMIT });
    const res = noteAnalyticsHealth('top-products-rpc',
      await analyticsHttpGetNamed(`/api/admin/analytics/top-products-rpc?${qs}`, signal));
    const raw = res.ok && Array.isArray(res.data) ? res.data : null;
    if (!raw) {
      return { error: res.code === 'VALIDATION_FAILED' && res.message
        ? `The server refused this filter: ${res.message}`
        : 'The sales ranking could not be loaded. Change the period or reload to retry.' };
    }
    const { items, dupSkus } = normalizeRows(raw);
    return { items, dupSkus, truncated: raw.length >= TOP_PRODUCTS_MAX_LIMIT };
  },

  // ---- Dashboard graph series (paired-row redesign, Jun 2026) ----
  // Every chart below pulls a backend-computed, backend-bucketed payload — the
  // frontend never aggregates or computes margins/profit itself. `granularity`
  // (the bar width: hour|day|week|month|quarter) is resolved by the dashboard
  // and forwarded so the backend returns one row per bucket. Each method
  // returns the raw `data` (or null when the endpoint is missing) so a not-yet-
  // implemented endpoint renders an "awaiting data" empty state, never a crash.

  // Preferred path: one request for every chart (backend buckets + computes all).
  // Avoids the per-chart parallel fan-out that tripped the rate limiter. Returns
  // the `data` map ({ revenue_series, top_skus_revenue, ... }) or null on failure.
  async getDashboardBundle(filterParams, granularity, signal) {
    // Auto-escalate on the backend's bucket-cap rejection: try the requested grain,
    // then step coarser (…→week→month→quarter) until one is accepted. Stamp the grain
    // that actually served on the payload (`_granularity`) so the x-axis labels match
    // the bars. A non-cap failure (or running out of grains) returns null → the chart's
    // normal "awaiting data" empty state. See isTooManyBucketsError above.
    const order = ['day', 'week', 'month', 'quarter'];
    const start = order.indexOf(granularity);
    const ladder = start === -1 ? [granularity || 'day'] : order.slice(start);
    for (const g of ladder) {
      if (signal?.aborted) return null;
      try {
        const resp = await window.API.get(
          `/api/admin/analytics/dashboard-bundle?${analyticsQuery(filterParams, { granularity: g })}`,
          { signal }
        );
        if (resp && resp.ok === false) {
          if (isTooManyBucketsError(resp.error || resp.message)) continue;
          return null;
        }
        const data = resp?.data ?? null;
        if (data && typeof data === 'object') {
          data._granularity = g;
          // The bundle's provenance (includes_invoices, invoice_revenue, approximate_keys,
          // partial_failures…) rides in the ENVELOPE's `meta`, which the shared client
          // blindly copies onto `data.pagination` (see js/api.js — envelope meta is
          // assumed to be pagination). Re-expose it under an honest name so callers
          // don't have to know about that rename to find it.
          const meta = resp?.meta ?? data.pagination ?? null;
          if (meta && typeof meta === 'object') data._meta = meta;
        }
        return data;
      } catch (e) {
        if (e?.name === 'AbortError') return null;
        if (isTooManyBucketsError(e?.message)) continue;
        DebugLog.warn(`[AdminAPI] dashboard-bundle (${g}) failed:`, e.message);
        return null;
      }
    }
    return null;
  },

  async getSeriesRevenue(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/revenue?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getSeriesGrossProfit(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/gross-profit?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getSeriesOrders(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/orders?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getSeriesAOV(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/aov?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getSeriesRefundRate(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/refund-rate?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getRevenueByCustomerType(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/revenue-by-customer-type?${analyticsQuery(filterParams, { granularity })}`, signal);
  },
  async getRevenueForecast(filterParams, granularity, signal) {
    return analyticsHttpGet(`/api/admin/analytics/forecast/revenue?${analyticsQuery(filterParams, { granularity })}`, signal);
  },

  async getTopSkusByRevenue(filterParams, limit = 10, signal) {
    return analyticsHttpGet(`/api/admin/analytics/top-skus/revenue?${analyticsQuery(filterParams, { result_limit: limit })}`, signal);
  },
  async getTopSkusByProfit(filterParams, limit = 10, signal) {
    return analyticsHttpGet(`/api/admin/analytics/top-skus/gross-profit?${analyticsQuery(filterParams, { result_limit: limit })}`, signal);
  },
  async getMarginByBrand(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/margin/by-brand?${analyticsQuery(filterParams)}`, signal);
  },
  async getMarginByCategory(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/margin/by-category?${analyticsQuery(filterParams)}`, signal);
  },

  async getTrafficBySource(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/series/traffic-by-source?${analyticsQuery(filterParams)}`, signal);
  },

  // ─── Catalogue engagement + acquisition (Sep 2026, ERR-204) ───────────────
  // All six use analyticsHttpGetShared so a rate limit is REPORTED rather than
  // rendered as an empty table, and so a fast filter change cannot burn the
  // 20-req/60s budget. They return the LOUD envelope, not bare data — the
  // pages need to tell "no rows" apart from "could not ask".

  /** Most-viewed / most-clicked cartridges.
   *  Honoured: from, to, source, brand_id, limit (1–500), include_offshore_bounces. */
  async getCatalogProductEngagement(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/catalog/products${catalogQueryString(opts)}`, signal);
  },

  /** Brand hub + product engagement, ranked.
   *  Honoured: from, to, limit (1–200), include_offshore_bounces.
   *  NOTE: this endpoint does NOT return offshore_bounce_views_excluded at all
   *  (measured) — utils/catalog-engagement.js reports that as UNKNOWN, not 0. */
  async getCatalogBrandEngagement(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/catalog/brands${catalogQueryString(opts)}`, signal);
  },

  /** Channel totals + the meta.sources block that says which integrations are live. */
  async getAcquisitionSummary(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/acquisition/summary${catalogQueryString(opts)}`, signal);
  },

  /** Entry URLs ranked by entry_sessions. Honoured: from, to, channel, limit.
   *  Rows are per path+channel and REPEAT Google's per-URL SEO figures — never
   *  sum a SEO column down this table (utils/acquisition.js collapseByPath). */
  async getAcquisitionLandingPages(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/acquisition/landing-pages${catalogQueryString(opts)}`, signal);
  },

  /** Organic + paid queries. The paid_* columns are 0 on every row while Google
   *  Ads is unconnected — read meta.sources, never the cell (ERR-204 trap 1). */
  async getAcquisitionSearchTerms(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/acquisition/search-terms${catalogQueryString(opts)}`, signal);
  },

  /** Retention cohorts (item 39, ERR-372). Takes NO query params (an unknown
   *  one 400s); server-cached 10 min; 403 for non-owner admins — a named
   *  refusal, so the panel can say so. */
  async getRetention(signal = null) {
    return analyticsHttpGetNamed('/api/admin/analytics/retention', signal);
  },

  /** { buckets, channels, series: [{ channel, points: [{bucket_start, sessions, pageviews}] }] } */
  async getAcquisitionTimeseries(opts = {}, signal = null) {
    return analyticsHttpGetShared(
      `/api/admin/analytics/acquisition/timeseries${catalogQueryString(opts)}`, signal);
  },

  // Traffic time-series (daily sessions + pageviews) for the Performance overview overlay. This
  // endpoint keys on `from`/`to` (NOT the `date_from`/`date_to` analyticsQuery emits), so build
  // the query directly. Caller supplies a wide fallback range so the all-time view still returns.
  async getTrafficTimeseries(from, to, signal) {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to)   q.set('to', to);
    return analyticsHttpGet(`/api/admin/analytics/traffic/timeseries?${q.toString()}`, signal);
  },
  /**
   * GET /api/admin/analytics/conversion-funnel — visitors → cart → checkout → order.
   *
   * data-tracking-capture-fe-handoff-aug2026 §2.3. It previously computed the top
   * of the funnel as `(distinct cart_viewed sessions × 10) || 1000` — an invented
   * multiplier with a hardcoded fallback — and derived every rate from it.
   * Migration 155 replaced that with a real aggregate over `traffic_events`.
   *
   * ⚠️ IT TAKES NO PARAMETERS. Measured 2026-08-31: `?window_days=7`, `=90`,
   * `=999` and `?date_from=…&date_to=…` all return the byte-identical payload
   * with `meta.window_days: 30`. The window is fixed at 30 days server-side and
   * every filter is a DECOY — accepted, ignored (the ERR-151 shape). Nothing is
   * sent here for exactly that reason: a query string that changes nothing
   * teaches the next reader that the card follows the page filter, and the card
   * must label itself from `meta.window_days` (the ECHO — ERR-145/147) instead.
   *
   * `meta.data_gap: true` means migration 155 is missing and the arrays are
   * empty — surfaced, never smoothed over.
   */
  async getConversionFunnel(signal) {
    return analyticsHttpGet('/api/admin/analytics/conversion-funnel', signal);
  },

  async getConversionBySource(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/conversion-by-source?${analyticsQuery(filterParams)}`, signal);
  },

  async getSupplierRevenue(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/suppliers/revenue?${analyticsQuery(filterParams)}`, signal);
  },
  async getSupplierProblemRate(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/suppliers/problem-rate?${analyticsQuery(filterParams)}`, signal);
  },

  async getReorderInterval(filterParams, signal) {
    return analyticsHttpGet(`/api/admin/analytics/customers/reorder-interval?${analyticsQuery(filterParams)}`, signal);
  },

  async getTopConvertingSearches(filterParams, limit = 10, signal) {
    return analyticsHttpGet(`/api/admin/analytics/search/top-converting?${analyticsQuery(filterParams, { result_limit: limit })}`, signal);
  },
  async getZeroResultSearches(filterParams, limit = 10, signal) {
    return analyticsHttpGet(`/api/admin/analytics/search/zero-result?${analyticsQuery(filterParams, { result_limit: limit })}`, signal);
  },

  // Product Demand Ranking — composite "what to stock for same-day shipping"
  // score. This endpoint has its OWN query params (product_type/source/packs/
  // window_days/limit) — it does NOT use the date/brand FilterState convention,
  // so we build the query directly here instead of via analyticsQuery(). Returns
  // the full `data` object ({ ranking, weights, signal_coverage, ... }) or null.
  async getDemandRanking(opts = {}, signal) {
    const q = new URLSearchParams();
    const { product_type, source, packs, window_days, limit } = opts || {};
    if (product_type) q.set('product_type', product_type);
    if (source)       q.set('source', source);
    if (packs)        q.set('packs', packs);
    if (window_days)  q.set('window_days', window_days);
    if (limit)        q.set('limit', String(limit));
    return analyticsHttpGet(`/api/admin/analytics/demand-ranking?${q.toString()}`, signal);
  },

  async getNewOrders24h(signal) {
    const to = new Date();
    const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    const data = await this.getOrders({
      from: from.toISOString().split('T')[0],
      to: to.toISOString().split('T')[0],
    }, 1, 1, signal);
    return data?.pagination?.total ?? data?.total ?? null;
  },

  // ---- Customers ----
  async getCustomers(filters = {}, page = 1, limit = 20) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.search) params.set('search', filters.search);
      if (filters.sort) params.set('sort', filters.sort);
      if (filters.order) params.set('order', filters.order);
      const resp = await window.API.get(`/api/admin/customers?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load customers', e);
      return null;
    }
  },

  // ---- Customer loyalty points (admin) ----
  // Contract documented in admin-loyalty-endpoints-jun2026.md (repo root). Read is fail-soft
  // (returns null so the drawer degrades gracefully); adjust throws so the modal
  // can surface the backend message. Both 404 until the backend ships them.
  async getCustomerLoyalty(customerId) {
    try {
      const resp = await window.API.get(`/api/admin/customers/${customerId}/loyalty`);
      return resp?.data?.loyalty ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load customer loyalty', e);
      return null;
    }
  },

  async adjustCustomerPoints(customerId, { points, reason, type = 'adjust' }) {
    const resp = await window.API.post(`/api/admin/customers/${customerId}/loyalty/adjust`, { points, reason, type });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Adjustment failed');
    return resp?.data?.loyalty ?? resp?.data ?? null;
  },

  // Save a customer's reusable invoicing profile (bill-to / deliver-to defaults
  // used to pre-fill invoices). Fail-soft like loyalty: the backend route
  // PUT /api/admin/customers/:id/invoicing is pending and 404s until it ships,
  // so the drawer surfaces a clean toast and nothing breaks. The saved profile
  // is echoed back on the customer row as `invoicing` (tolerant if absent).
  async updateCustomerInvoicing(customerId, payload) {
    const resp = await window.API.put(`/api/admin/customers/${customerId}/invoicing`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Save invoicing details failed');
    return resp?.data?.customer ?? resp?.data ?? null;
  },

  // ---- Contacts (manually-entered billing/delivery parties for invoicing) ----
  // Standalone address book that lives alongside Customers. Reads fail soft
  // (return null/empty so the page degrades); writes throw so the editor can
  // surface the backend message. All routes 404 until the backend ships them.
  async listContacts(filters = {}, page = 1, limit = 20) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.search) params.set('search', filters.search);
      if (filters.sort) params.set('sort', filters.sort);
      if (filters.order) params.set('order', filters.order);
      const resp = await window.API.get(`/api/admin/contacts?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load contacts', e);
      return null;
    }
  },

  async getContact(contactId) {
    try {
      const resp = await window.API.get(`/api/admin/contacts/${encodeURIComponent(contactId)}`);
      return resp?.data?.contact ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load contact', e);
      return null;
    }
  },

  async createContact(payload) {
    const resp = await window.API.post('/api/admin/contacts', payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Create contact failed');
    return resp?.data?.contact ?? resp?.data ?? null;
  },

  async updateContact(contactId, payload) {
    const resp = await window.API.put(`/api/admin/contacts/${encodeURIComponent(contactId)}`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update contact failed');
    return resp?.data?.contact ?? resp?.data ?? null;
  },

  async deleteContact(contactId) {
    const resp = await window.API.delete(`/api/admin/contacts/${encodeURIComponent(contactId)}`);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Delete contact failed');
    return resp?.data ?? null;
  },

  // ---- Products ----
  async getProducts(filters = {}, page = 1, limit = 200) {
    try {
      const params = productListParams(filters, page, limit);
      const resp = await window.API.get(`/api/admin/products?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load products', e);
      return null;
    }
  },

  // Same list, but a refusal THROWS. getProducts() turns a strictQuery 400 into
  // null, which a page renders as "no products" — on the Pricing page (ERR-336)
  // an empty grid would read as "nothing matches this filter" and a bulk action
  // could be judged against it. Callers show the message instead.
  async listProductsStrict(filters = {}, page = 1, limit = 100) {
    const resp = await window.API.get(`/api/admin/products?${productListParams(filters, page, limit)}`);
    if (!resp || resp.ok === false) throw invoiceError(resp, 'The product list request was refused');
    return resp.data ?? null;
  },

  // Every id the filter matches, in ONE call (`ids_only=true`, backend
  // 2026-10-17 §2; measured 2026-10-18: Brother compatible toner ⇒ 89 ids,
  // total 89). Up to 10,000. Throws on refusal — e.g. 400 UNSUPPORTED_FILTER
  // for stock_status=low_stock — so a half selection never looks complete.
  async listProductIds(filters = {}) {
    const params = productListParams(filters, 1, 100);
    params.set('ids_only', 'true');
    const resp = await window.API.get(`/api/admin/products?${params}`);
    if (!resp || resp.ok === false) throw invoiceError(resp, 'The id list request was refused');
    const d = resp.data || {};
    if (!Array.isArray(d.ids)) throw new Error('The server sent no id list');
    return { ids: d.ids.map(String), total: Number.isFinite(Number(d.total)) ? Number(d.total) : null };
  },

  // ---- Product CRUD ----
  async getProduct(productId) {
    try {
      const resp = await window.API.get(`/api/admin/products/${productId}`);
      return resp?.data?.product ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load product', e);
      return null;
    }
  },

  async generateProductSEO(sku) {
    try {
      const resp = await window.API.post(`/api/admin/products/${encodeURIComponent(sku)}/generate-seo`, {});
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Generate SEO failed');
      return resp?.data ?? resp;
    } catch (e) {
      DebugLog.warn('[AdminAPI] generateProductSEO failed:', e.message);
      throw e;
    }
  },

  // Per-product margin offsets were RETIRED Jul 2026 (market-aware hybrid
  // pricing engine). The write endpoint PUT /products/:id/margin-offset is now a
  // deprecated 200-noop. The per-product hard lever is `manual_retail_price`
  // (sent as a field on updateProduct); competitor undercutting is automatic via
  // the backend market cap. No FE method calls the offset endpoint any more.

  async updateProduct(productId, data) {
    try {
      const resp = await window.API.put(`/api/admin/products/${productId}`, data);
      if (resp && resp.ok === false) throw productWriteError(resp, 'Update failed');
      // Repair the rich-text columns the backend sanitiser strips. The product
      // itself saved fine above, so this is intentionally non-fatal — but
      // "non-fatal" is not "unreported" (ERR-244). A failed repair means the
      // operator's Bold/Italic/Underline/Link are gone from a field they just
      // edited, and the only previous trace was a DebugLog line nobody sees in
      // production. The outcome rides back on the payload so the page can say
      // so; a caller that ignores it is at worst where we already were.
      const repair = await this.persistRichTextColumns(productId, data);
      return attachRepairOutcome(resp?.data ?? null, repair);
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateProduct failed:', e.message);
      throw e;
    }
  },

  async updateProductOverrides(productId, overrides) {
    try {
      const resp = await window.API.put(`/api/admin/products/${productId}/overrides`, { overrides });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update overrides failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateProductOverrides failed:', e.message);
      throw e;
    }
  },

  async toggleImportLock(productId) {
    try {
      const resp = await window.API.put(`/api/admin/products/${productId}/import-lock`);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Toggle import lock failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] toggleImportLock failed:', e.message);
      throw e;
    }
  },

  async toggleProductReviewed(productId) {
    try {
      const resp = await window.API.put(`/api/admin/products/${productId}/reviewed`);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Toggle reviewed failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] toggleProductReviewed failed:', e.message);
      throw e;
    }
  },

  async createProduct(data) {
    try {
      const resp = await window.API.post('/api/admin/products', data);
      if (resp && resp.ok === false) throw productWriteError(resp, 'Create failed');
      const result = resp?.data ?? resp;
      // Repair the rich-text columns the backend sanitiser strips on create.
      const newId = result?.product?.id ?? result?.id;
      if (!newId) {
        // No id means the repair never ran. That is not the same answer as
        // "it ran and worked", so it must not return the same shape (ERR-244).
        return attachRepairOutcome(result, {
          attempted: [], written: [], failed: [], ok: false,
          skipped: 'the create response carried no product id — rich text was never repaired',
        });
      }
      const repair = await this.persistRichTextColumns(newId, data);
      return attachRepairOutcome(result, repair);
    } catch (e) {
      DebugLog.warn('[AdminAPI] createProduct failed:', e.message);
      throw e;
    }
  },

  async uploadProductImage(productId, file) {
    try {
      return await window.API.uploadProductImage(productId, file);
    } catch (e) {
      DebugLog.warn('[AdminAPI] uploadProductImage failed:', e.message);
      throw e;
    }
  },

  /**
   * Delete one product.
   *
   * The `resp.ok === false` check is the whole point of this function and it was
   * MISSING until 2026-08-31 — this was the only product write helper without one
   * (`createProduct`, `updateProduct` and `updateProductOverrides` all had it).
   *
   * `window.API.request()` RETURNS an `{ok:false}` envelope for 404/409/403 instead
   * of throwing, so without this check the promise RESOLVED on every failure and
   * `Promise.allSettled` in the bulk path counted it as a deletion. For seventeen
   * days the button reported "N products deleted" while deleting nothing (ERR-166
   * documented the dead route; nobody noticed the toast was lying about it).
   *
   * DO NOT remove this check to make a caller simpler. Resolving on failure here is
   * indistinguishable from success at every call site.
   */
  async deleteProduct(productId) {
    try {
      const resp = await window.API.deleteProduct(productId);
      if (resp && resp.ok === false) throw productWriteError(resp, 'Delete failed');
      return resp?.data ?? { deleted: true };
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteProduct failed:', e.message);
      throw e;
    }
  },

  /**
   * Delete many products, chunked, reporting per row.
   *
   * Returns the RAW merged `{deleted, failed}` payload; `normaliseBulkDeleteResult`
   * in utils/product-deletability.js turns it into buckets. Two behaviours matter:
   *
   *   1. It throws ONLY when nothing was accomplished at all. Once any chunk has
   *      come back, a later failure degrades into `failed[]` entries rather than
   *      throwing away the record of what was already IRREVERSIBLY deleted.
   *   2. Ids are de-duplicated first. A doubled id comes back once, and the caller
   *      would otherwise read the missing copy as "unaccounted".
   *
   * @param {string[]} productIds
   * @param {{dryRun?: boolean}} [options]
   */
  async deleteProductsBulk(productIds, options = {}) {
    const ids = [...new Set((productIds || []).map(String))].filter(Boolean);
    const merged = { dry_run: !!options.dryRun, requested: ids.length, deleted: [], failed: [] };
    if (!ids.length) return merged;

    let anySucceeded = false;
    let firstError = null;

    for (let i = 0; i < ids.length; i += BULK_DELETE_CHUNK) {
      const chunk = ids.slice(i, i + BULK_DELETE_CHUNK);
      try {
        const resp = await window.API.deleteProductsBulk(chunk, options);
        if (resp && resp.ok === false) throw productWriteError(resp, 'Bulk delete failed');
        const data = resp?.data ?? {};
        anySucceeded = true;
        if (Array.isArray(data.deleted)) merged.deleted.push(...data.deleted);
        if (Array.isArray(data.failed)) merged.failed.push(...data.failed);
      } catch (e) {
        DebugLog.warn('[AdminAPI] deleteProductsBulk chunk failed:', e.message);
        if (!firstError) firstError = e;
        // Record the chunk as refused rather than losing it. Its rows are neither
        // deleted nor accounted for, and the caller must be able to say which.
        for (const id of chunk) {
          merged.failed.push({ id, sku: null, code: e.code || null, reason: e.message || '' });
        }
      }
    }

    // Nothing at all got through — the caller should see the real error, not an
    // empty result that reads like "you selected nothing".
    if (!anySucceeded && firstError) throw firstError;
    return merged;
  },

  /**
   * ONE bulk-supplier call (ERR-399; contract in utils/supplier-bulk.js).
   * `dry_run` is ALWAYS sent: the server previews when it is missing, and a
   * caller must never be one forgotten flag away from a write — or from a
   * preview it believes was applied. Only `{ dryRun: false }` applies.
   * The caller chunks (≤ MAX_IDS_PER_CALL) so a part-applied run can say which
   * chunk landed. Returns the response `data`; throws on any refusal.
   */
  async bulkSetSupplier(productIds, supplier, { dryRun = true } = {}) {
    const ids = [...new Set((productIds || []).filter((v) => v != null && v !== '').map(String))];
    const key = String(supplier || '');
    if (!SUPPLIER_KEY_RE.test(key)) throw new Error(`"${key}" is not a supplier key (lowercase letters, digits, _).`);
    if (!ids.length || ids.length > SUPPLIER_BULK_MAX) throw new Error(`Send 1 to ${SUPPLIER_BULK_MAX} products per request (got ${ids.length}).`);
    const resp = await window.API.post('/api/admin/products/bulk-supplier',
      { product_ids: ids, supplier: key, dry_run: dryRun !== false });
    if (!resp || resp.ok === false) throw productWriteError(resp, 'Set supplier failed');
    return resp.data ?? null;
  },

  async deleteProductImage(productId, imageId) {
    try {
      return await window.API.deleteProductImage(productId, imageId);
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteProductImage failed:', e.message);
      throw e;
    }
  },

  async deleteProductImageUrl(productId) {
    try {
      return await window.API.deleteProductImageUrl(productId);
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteProductImageUrl failed:', e.message);
      throw e;
    }
  },

  async reorderProductImages(productId, images) {
    try {
      return await window.API.reorderProductImages(productId, images);
    } catch (e) {
      DebugLog.warn('[AdminAPI] reorderProductImages failed:', e.message);
      throw e;
    }
  },

  async getProductDiagnostics() {
    try {
      return await window.API.getAdminProductDiagnostics();
    } catch (e) {
      adminApiWarn('Failed to load product diagnostics', e);
      return null;
    }
  },

  async bulkGenerateAllSeo() {
    return await window.API.post('/api/admin/products/bulk-generate-seo', {});
  },

  async bulkActivate(data) {
    try {
      return await window.API.bulkActivateProducts(data);
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkActivate failed:', e.message);
      throw e;
    }
  },

  async bulkDeactivate(data) {
    try {
      return await window.API.bulkDeactivateProducts(data);
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkDeactivate failed:', e.message);
      throw e;
    }
  },

  /**
   * Update a product by SKU. NOT USED BY ANY SURFACE, deliberately \u2014 and this
   * note is the reason it is kept rather than deleted.
   *
   * The by-sku route was broken for six weeks (its Joi schema declared three
   * fields and `stripUnknown` deleted the rest), which is what BF-062 was
   * originally reported against. It was fixed on 2026-09-16 and now takes the
   * full body; `probe:product-write` \u00a76 measures that on every write run.
   *
   * We still write by UUID everywhere, for a reason that is not inertia:
   * `persistRichTextColumns` below repairs `description_html` with
   * `.eq('id', productId)`, so a save routed through here would land the product
   * and then quietly skip the rich-text repair \u2014 re-opening ERR-034, where the
   * backend sanitiser strips `<b>/<i>/<u>/<a>` out of every description.
   *
   * Use this only where a UUID genuinely is not available (an importer keyed on
   * SKU, say), and re-key the repair if you do.
   */
  async updateBySku(sku, data) {
    try {
      return await window.API.updateProductBySku(sku, data);
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateBySku failed:', e.message);
      throw e;
    }
  },

  // ---- Genuine Image Audit ----
  // Lower-level fetch that preserves response body regardless of HTTP status.
  // /refetch and /bulk-refetch return their result envelope on 422 (e.g. when
  // candidates are rejected) — the generic API helper would throw and lose it.
  async _imageAuditFetch(path, { method = 'GET', body } = {}) {
    const baseUrl = Config.API_URL;
    const token = window.Auth?.session?.access_token;
    if (!token) throw new Error('Unauthorized');
    const headers = { 'Authorization': `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await resp.json(); } catch (_) { /* non-JSON */ }
    if (resp.status === 429) {
      const code = json?.error?.code || 'RATE_LIMITED';
      const msg = json?.error?.message || 'Rate limited. Please slow down.';
      const err = new Error(msg);
      err.code = code;
      err.status = 429;
      throw err;
    }
    // 2xx + 422 (semantic failure with body): return the body directly so callers
    // can inspect data.ok / data.reason. Other errors throw.
    if (resp.ok || resp.status === 422) {
      return json;
    }
    const msg = json?.error?.message || json?.error || `HTTP ${resp.status}`;
    // Carry the status and code: a caller cannot branch on a message string, and
    // restore-legacy's 409 ("nothing archived") needs a different answer from a
    // 500 (ERR-286).
    const err = new Error(msg);
    err.status = resp.status;
    err.code = json?.error?.code || null;
    throw err;
  },

  async getImageAuditStats({ source, pack, exclude_ribbons, brand } = {}) {
    try {
      const params = new URLSearchParams();
      if (source) params.set('source', source);
      if (pack) params.set('pack', pack);
      if (exclude_ribbons) params.set('exclude_ribbons', 'true');
      if (brand) params.set('brand', brand);
      const qs = params.toString();
      const resp = await window.API.get(`/api/admin/image-audit/stats${qs ? `?${qs}` : ''}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load image audit stats', e);
      return null;
    }
  },

  async getImageAuditList(filters = {}, page = 1, limit = 50) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.source) params.set('source', filters.source);
      if (filters.pack) params.set('pack', filters.pack);
      if (filters.verdict) params.set('verdict', filters.verdict);
      if (filters.exclude_ribbons) params.set('exclude_ribbons', 'true');
      if (filters.missing_only) params.set('missing_only', 'true');
      if (filters.external_only) params.set('external_only', 'true');
      if (filters.brand) params.set('brand', filters.brand);
      if (filters.search) params.set('search', filters.search);
      if (filters.status) params.set('status', filters.status);
      if (filters.sort) params.set('sort', filters.sort);
      if (filters.recoverable_only) params.set('recoverable_only', 'true');
      const resp = await window.API.get(`/api/admin/image-audit/list?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load image audit list', e);
      return null;
    }
  },

  async verifyImageWithVision(productId, useVision = true) {
    const json = await this._imageAuditFetch(
      `/api/admin/image-audit/${encodeURIComponent(productId)}/verify-with-vision`,
      { method: 'POST', body: { use_vision: useVision } }
    );
    if (json && json.ok === false) {
      throw new Error(json.error?.message || 'Verification failed');
    }
    return json?.data ?? null;
  },

  async refetchImage(productId, { useVision = true, directApply = false } = {}) {
    const json = await this._imageAuditFetch(
      `/api/admin/image-audit/${encodeURIComponent(productId)}/refetch`,
      { method: 'POST', body: { use_vision: useVision, direct_apply: directApply } }
    );
    // Spec: HTTP 422 returns { ok: true, data: { ok: false, reason, ... } }
    // Spec: HTTP 200 returns { ok: true, data: { ok: true, chosen_url, ... } }
    if (json && json.ok === false) {
      throw new Error(json.error?.message || 'Refetch failed');
    }
    return json?.data ?? null;
  },

  async bulkRefetchImages(productIds, { useVision = true, directApply = false } = {}) {
    const json = await this._imageAuditFetch(
      '/api/admin/image-audit/bulk-refetch',
      { method: 'POST', body: { product_ids: productIds, use_vision: useVision, direct_apply: directApply } }
    );
    if (json && json.ok === false) {
      throw new Error(json.error?.message || 'Bulk refetch failed');
    }
    return json?.data ?? null;
  },

  async bulkQuarantineImages(productIds) {
    try {
      const resp = await window.API.post('/api/admin/image-audit/bulk-quarantine', { product_ids: productIds });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Bulk quarantine failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkQuarantineImages failed:', e.message);
      throw e;
    }
  },

  async setImageAuditStatus(productId, status) {
    // Backend `PUT /api/admin/image-audit/:id/status` accepts only
    // `pending | checked_clean` — the third state `replaced` is set by
    // the dedicated `/replace` endpoint (per backend dev note 2026-05-11).
    // Fail fast on the wrong shape so callers can't silently no-op.
    if (status !== 'pending' && status !== 'checked_clean') {
      throw new Error(`setImageAuditStatus: status must be 'pending' or 'checked_clean' (got "${status}"). For 'replaced' use the /replace endpoint.`);
    }
    try {
      const resp = await window.API.put(
        `/api/admin/image-audit/${encodeURIComponent(productId)}/status`,
        { status }
      );
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update status failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] setImageAuditStatus failed:', e.message);
      throw e;
    }
  },

  /**
   * Promote a product's archived `legacy_image_url` back to its live `image_url`.
   *
   * Quarantine clears `image_url` and archives it; nothing in the product read
   * path ever looks at the archive, so a quarantine taken on a bad Vision verdict
   * leaves the storefront showing a placeholder with no route back through the UI.
   *
   * Live since the backend's 2026-09-21 deploy (our contract, to the letter):
   *   409  nothing archived — the error carries `status: 409` so the page can
   *        say so instead of printing a generic failure;
   *   a row holding BOTH a live and an archived image is refused unless
   *        `overwrite_live: true` is sent — that is a /replace, and the page asks
   *        for it explicitly.
   * `bulk-restore-legacy` exists server-side and is deliberately NOT wrapped
   * here: the archive column mixes old casualties with the 730-row watermark
   * hold, and the backend asked that nobody sweep it (ERR-286).
   */
  async restoreLegacyImage(productId, { overwriteLive = false } = {}) {
    const json = await this._imageAuditFetch(
      `/api/admin/image-audit/${encodeURIComponent(productId)}/restore-legacy`,
      overwriteLive ? { method: 'POST', body: { overwrite_live: true } } : { method: 'POST' }
    );
    if (json && json.ok === false) {
      throw new Error(json.error?.message || 'Restore failed');
    }
    return json?.data ?? null;
  },

  imageAuditSearchUrl(productId) {
    return `${Config.API_URL}/api/admin/image-audit/${encodeURIComponent(productId)}/search-url`;
  },

  // ---- Pending Changes (import review queue) ----
  async getPendingChangesSummary() {
    try {
      const resp = await window.API.get('/api/admin/pending-changes/summary');
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load pending changes summary', e);
      return null;
    }
  },

  async getPendingChanges(filters = {}, page = 1, limit = 50) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.status) params.set('status', filters.status);
      if (filters.change_type) params.set('change_type', filters.change_type);
      if (filters.field) params.set('field', filters.field);
      if (filters.search) params.set('search', filters.search);
      const resp = await window.API.get(`/api/admin/pending-changes?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load pending changes', e);
      return null;
    }
  },

  async reviewPendingChange(id, decisions, note = '') {
    try {
      const body = { decisions };
      if (note) body.note = note;
      const resp = await window.API.post(`/api/admin/pending-changes/${id}/review`, body);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Review failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] reviewPendingChange failed:', e.message);
      throw e;
    }
  },

  async bulkReviewPendingChanges(ids, action, note = '') {
    try {
      const body = { ids, action };
      if (note) body.note = note;
      const resp = await window.API.post('/api/admin/pending-changes/bulk-review', body);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Bulk review failed');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkReviewPendingChanges failed:', e.message);
      throw e;
    }
  },

  // ---- Suppliers ----
  //
  // Was `rpc('get_suppliers')`. That function carried the OLD fail-open guard
  // (`auth.uid() IS NOT NULL AND NOT is_owner()`, which skips itself when uid is
  // null) and was handing the supplier list to ANONYMOUS callers — only the
  // revoked ACL was holding it shut. Backend migration 173 brought it in line
  // with its six siblings; this route is how we reach it now (ERR-247).
  //
  // Measured 2026-09-12: the route answers `{ok:true,data:[]}` and the
  // `suppliers` table is genuinely empty, so an empty supplier filter is real
  // data and not a swallowed failure. Worth stating, because the RPC returned
  // `null` on a 403 and an empty filter looked identical either way.
  async getSuppliers(signal) {
    const res = noteAnalyticsHealth('suppliers',
      await analyticsNamedShared('/api/admin/analytics/suppliers', signal));
    if (!res.ok) return null;
    return Array.isArray(res.data) ? res.data : (res.data?.suppliers ?? null);
  },

  // ---- Brands: write path (owner / super_admin only) ----
  //
  // Measured live 2026-08-31, because none of this was in the backend's handover:
  //   POST   /api/admin/brands            201 -> data.brand   (name + slug REQUIRED)
  //   PUT    /api/admin/brands/:id        200 -> data.brand   (MERGES; absent keys survive)
  //   DELETE /api/admin/brands/:id        200 -> {deleted, id, slug}
  //   PATCH                               404 — does not exist, use PUT
  //
  // Writable: name, slug, logo_url, show_on_shop, sort_order.
  // NOT writable: `logo_path` — it is derived. Sending it echoes back null, which
  // is why the UI only ever offers logo_url.
  //
  // Unknown keys are SILENTLY STRIPPED rather than rejected, so a typo'd field
  // name would return 200 and change nothing. That is why every write here reads
  // the row back and the caller compares (see brandEchoMissing in pages/brands.js).

  async createBrand(data) {
    const resp = await window.API.post('/api/admin/brands', data);
    if (resp && resp.ok === false) throw productWriteError(resp, 'Could not create the brand');
    return resp?.data?.brand ?? resp?.data ?? null;
  },

  async updateBrand(brandId, data) {
    const resp = await window.API.put(`/api/admin/brands/${encodeURIComponent(brandId)}`, data);
    if (resp && resp.ok === false) throw productWriteError(resp, 'Could not save the brand');
    return resp?.data?.brand ?? resp?.data ?? null;
  },

  async deleteBrand(brandId) {
    const resp = await window.API.delete(`/api/admin/brands/${encodeURIComponent(brandId)}`);
    if (resp && resp.ok === false) throw productWriteError(resp, 'Could not delete the brand');
    return resp?.data ?? null;
  },

  // ---- Brands (for filter options) ----
  //
  // Delegates to window.API.getBrands() rather than calling
  // window.API.get('/api/brands') itself (ERR-124). Two reasons, both real:
  //   1. /api/brands is Cloudflare edge-cached. A direct .get() attaches the
  //      admin's bearer token, and a token does NOT change the cache key — so
  //      an admin response is eligible to land in the SHARED public entry.
  //   2. API.getBrands() is SWR-cached (5 min). Eight admin controllers call
  //      this; each was paying a full round-trip for an identical brand list.
  // The try/catch + `?.data ?? null` shape is preserved so no caller changes.
  async getBrands() {
    try {
      const resp = await window.API.getBrands();
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load brands', e);
      return null;
    }
  },

  // ---- Ribbons (admin CRUD) ----
  async getAdminRibbons(filters = {}, page = 1, limit = 200) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.search) params.set('search', filters.search);
      if (filters.brand) params.set('brand', filters.brand);
      if (filters.type) params.set('type', filters.type);
      if (filters.is_active !== undefined) params.set('is_active', filters.is_active);
      if (filters.sort) params.set('sort', filters.sort);
      const resp = await window.API.get(`/api/admin/ribbons?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load ribbons', e);
      return null;
    }
  },

  async getAdminRibbon(ribbonId) {
    try {
      const resp = await window.API.get(`/api/admin/ribbons/${ribbonId}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load ribbon', e);
      return null;
    }
  },

  async createAdminRibbon(data) {
    try {
      const resp = await window.API.post('/api/admin/ribbons', data);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] createAdminRibbon failed:', e.message);
      throw e;
    }
  },

  async updateAdminRibbon(ribbonId, data) {
    try {
      const resp = await window.API.put(`/api/admin/ribbons/${ribbonId}`, data);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateAdminRibbon failed:', e.message);
      throw e;
    }
  },

  async deleteAdminRibbon(ribbonId) {
    try {
      const resp = await window.API.delete(`/api/admin/ribbons/${ribbonId}`);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteAdminRibbon failed:', e.message);
      throw e;
    }
  },

  // ---- Ribbon Products (Supabase direct — includes new columns) ----
  //
  // getRibbonProducts / getRibbonProduct (direct Supabase products reads, no callers) DELETED, patch 0029.

  async createRibbonProduct(data) {
    try {
      // Route through backend so compatible_devices auto-parsing from description fires.
      const payload = { ...data };
      if (payload.description_html != null && payload.description == null) payload.description = payload.description_html;
      const resp = await window.API.request('/api/admin/ribbons', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Create failed');
      return resp?.data || resp;
    } catch (e) {
      DebugLog.warn('[AdminAPI] createRibbonProduct failed:', e.message);
      throw e;
    }
  },

  async updateRibbonProduct(productId, data) {
    try {
      const payload = { ...data };
      if (payload.description_html != null && payload.description == null) payload.description = payload.description_html;
      const resp = await window.API.request(`/api/admin/ribbons/${encodeURIComponent(productId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update failed');
      return resp?.data || resp;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateRibbonProduct failed:', e.message);
      throw e;
    }
  },

  // deleteRibbonProduct DELETED (ERR-406, backend note 29 Nov §3): it had no
  // caller, and since migration 230 its last step (DELETE on products) is
  // refused (42501) AFTER it has already deleted the product's rows in ten
  // related tables — a broken product, not a deleted one.

  // ---- Product ↔ Ribbon Brand assignments (junction table) ----
  async getProductRibbonBrands(productId) {
    try {
      const sb = this._sb();
      if (!sb) return [];
      const { data, error } = await sb.from('product_ribbon_brands')
        .select('ribbon_brand_id, ribbon_brands!product_ribbon_brands_ribbon_brand_id_fkey(id, name, slug)')
        .eq('product_id', productId);
      if (error) throw error;
      return data || [];
    } catch (e) {
      adminApiWarn('Failed to load product ribbon brands', e);
      return [];
    }
  },

  async setProductRibbonBrands(productId, brandIds) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      // Delete existing assignments
      const { error: delErr } = await sb.from('product_ribbon_brands')
        .delete().eq('product_id', productId);
      if (delErr) throw delErr;
      // Insert new assignments
      if (brandIds.length > 0) {
        const rows = brandIds.map(bid => ({ product_id: productId, ribbon_brand_id: bid }));
        const { error: insErr } = await sb.from('product_ribbon_brands').insert(rows);
        if (insErr) throw insErr;
      }
      return true;
    } catch (e) {
      DebugLog.warn('[AdminAPI] setProductRibbonBrands failed:', e.message);
      throw e;
    }
  },

  /**
   * Persist a ribbon's OWNER-CURATED related products (products.related_product_skus).
   *
   * Direct Supabase write (owner-authenticated), mirroring persistRichTextColumns:
   * the backend product PUT doesn't round-trip this column. Ribbons are manual-only
   * (ERR-085) — this array IS the entire "Products related to …" section on the PDP,
   * with no backend inference. SKUs are trimmed + de-duped (order preserved). An
   * empty list is written as [] — never null: a save with no change used to turn
   * an empty list ({}) into null (backend note 29 Nov §3, ERR-406).
   */
  async setRelatedProductSkus(productId, skus) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const seen = new Set();
      const clean = (Array.isArray(skus) ? skus : [])
        .map(s => String(s == null ? '' : s).trim())
        .filter(s => s && !seen.has(s.toUpperCase()) && seen.add(s.toUpperCase()));
      const { error } = await sb.from('products')
        .update({ related_product_skus: clean })
        .eq('id', productId);
      if (error) throw error;
      return true;
    } catch (e) {
      DebugLog.warn('[AdminAPI] setRelatedProductSkus failed:', e.message);
      throw e;
    }
  },

  // ---- Product Codes (Supabase direct — /shop categorisation codes) ----
  // A product's codes are the drilldown chips it appears under (LC40, 200XL…).
  // Stored normalised UPPERCASE alphanumeric — see sql/product_codes.sql. The
  // table is an OVERRIDE layer: a product with rows here has its backend-derived
  // series_codes fully replaced on the storefront; a product with none is
  // untouched.

  /**
   * Normalise a raw code: uppercase, strip everything but A-Z/0-9 and "/".
   *
   * "/" survives because the backend emits merged PAIR codes for cartridges sold
   * as a black+colour set — PG40/CL41, PGI5/CLI8 — and those land verbatim as
   * /shop chips. Stripping the slash (as this did until Jul 2026) turned
   * "PG40/CL41" into "PG40CL41", which matches no product: renaming or deleting
   * such a chip silently touched 0 products while reporting success.
   *
   * Slashes are collapsed and trimmed so the result can never violate the
   * table's CHECK — see sql/product_codes.sql. A bare "/" normalises to "".
   */
  normalizeProductCode(raw) {
    return String(raw == null ? '' : raw)
      .toUpperCase()
      .replace(/[^A-Z0-9/]/g, '')
      .replace(/\/{2,}/g, '/')
      .replace(/^\/+|\/+$/g, '');
  },

  /**
   * ERR-384 — refuse a plain (no chip_category) code row that names the other
   * type's code: a DR code on a toner, a TN code on a drum. The backend asked
   * for this on 2026-11-20 (ERR-379 follow-up): a plain row REPLACES the
   * product's derived codes, so seven such rows had filed the TN3605 toners
   * under DR3605 only, and the backend cannot tell one from a deliberate
   * override. The rule is `crossTypePlainCodes` (utils/catalogue-pathway.js).
   *
   * Two reads, only when needed: the product's type + MPN, then partner-type
   * MPNs matching the candidate codes. A failed read REFUSES the save — it runs
   * before the delete, so "nothing was changed" is literally true, and letting
   * the write through unchecked is exactly how the bug came back last time.
   */
  async _refuseCrossTypePlainCodes(sb, productId, codes, visits) {
    const { data: product, error } = await sb.from('products')
      .select('product_type, manufacturer_part_number, brand:brands(name)').eq('id', productId).maybeSingle();
    if (error) throw new Error(`couldn’t check the codes against the catalogue (${error.message}) — nothing was changed`);
    const partner = PARTNER_TYPE[product?.product_type];
    if (!partner) return;
    const candidates = plainCandidateCodes({ mpn: product.manufacturer_part_number, codes, visits });
    if (!candidates.length) return;
    const halves = [...new Set(candidates.flatMap(c => c.split('/')).filter(Boolean))];
    const { data: rows, error: pErr } = await sb.from('products')
      .select('manufacturer_part_number').eq('product_type', partner)
      .or(halves.map(h => `manufacturer_part_number.ilike.${pgrstLike(h)}`).join(','))
      .limit(500);
    if (pErr) throw new Error(`couldn’t check the codes against the catalogue (${pErr.message}) — nothing was changed`);
    const bad = crossTypePlainCodes({
      productType: product.product_type, mpn: product.manufacturer_part_number,
      codes, visits, partnerMpns: (rows || []).map(r => r.manufacturer_part_number),
    });
    if (!bad.length) return;
    const own = product.product_type === 'drum_unit' ? 'drum' : 'toner';
    const other = own === 'drum' ? 'toner' : 'drum';
    // The Product Codes page's own picker labels (utils/product-codes.js SHOP_CATEGORIES).
    const otherTab = SHOP_CATEGORIES.find(c => c.value === (other === 'drum' ? 'drums' : 'toner'))?.label
      || (other === 'drum' ? 'Drums & Kits' : 'Toner');
    const brand = product.brand?.name || '<brand>';
    const list = bad.join(', ');
    const err = new Error(`${list} ${bad.length === 1 ? 'is a' : 'are'} ${other} code${bad.length === 1 ? '' : 's'}. `
      + `A ${own} can show under ${bad.length === 1 ? 'that' : 'those'} tile${bad.length === 1 ? '' : 's'} only as a visitor — `
      + `open Product Codes → ${brand} → ${otherTab} → ${bad[0]} and tick this ${own} there. Nothing was changed.`);
    err.code = 'CROSS_TYPE_CODE';
    err.codes = bad;
    throw err;
  },

  /** Codes assigned to one product, ascending. Returns null on error. */
  async getProductCodes(productId) {
    try {
      const sb = this._sb();
      if (!sb) return null;
      const { data, error } = await sb.from('product_codes')
        .select('code').eq('product_id', productId).order('code', { ascending: true });
      if (error) throw error;
      return (data || []).map(r => r.code);
    } catch (e) {
      adminApiWarn('Failed to load product codes', e);
      return null;
    }
  },

  /**
   * Replace a product's entire code set (delete-then-insert). Codes are
   * normalised + de-duped here so a malformed UI value can never reach the
   * table's CHECK constraint. Passing [] clears the product's codes, reverting
   * it to backend-derived series_codes on the storefront. Returns the cleaned
   * list that was actually persisted.
   */
  /**
   * Replace a product's manual codes. `chipCategory` maps code → the /shop
   * category whose chip the product VISITS (a drum in the toner TN155 chip),
   * or null to put it back under its own type. `renamed` ({from, to}) carries
   * a visited chip across a rename. Every other code keeps the chip_category
   * it already had — this is a delete-then-insert, so anything not carried
   * forward would be silently dropped.
   */
  async setProductCodes(productId, codes, { chipCategory = {}, renamed = null } = {}) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const clean = [...new Set((codes || [])
        .map(c => this.normalizeProductCode(c))
        .filter(c => c.length >= 2 && c.length <= 24))];

      // Read what each code visits BEFORE deleting anything.
      const visits = {};
      const { data: prev, error: prevErr } = await sb.from('product_codes')
        .select('code, chip_category').eq('product_id', productId).not('chip_category', 'is', null);
      if (!prevErr && Array.isArray(prev)) prev.forEach(r => { visits[r.code] = r.chip_category; });
      if (renamed && visits[renamed.from]) visits[renamed.to] = visits[renamed.from];
      Object.assign(visits, chipCategory);
      // ERR-384 — never write a plain row naming the OTHER type's code (a DR
      // code on a toner). Checked BEFORE the delete, so a refusal changes nothing.
      await this._refuseCrossTypePlainCodes(sb, productId, clean, visits);
      const wantsVisit = clean.some(code => visits[code]);
      if (prevErr && wantsVisit) {
        // The column isn't there (sql/product_codes.sql's Sep 2026 block hasn't
        // been run). Refuse now — after the delete, the insert would fail and
        // leave this product with NO codes.
        throw new Error('Putting a product under another type’s code needs the database update in '
          + 'sql/product_codes.sql (chip_category) — nothing was changed');
      }

      const { error: delErr } = await sb.from('product_codes')
        .delete().eq('product_id', productId);
      if (delErr) throw delErr;
      if (clean.length) {
        // Only visitor rows name the column, so ordinary writes work with or
        // without the migration.
        const rows = clean.map(code => (visits[code]
          ? { product_id: productId, code, chip_category: visits[code] }
          : { product_id: productId, code }));
        const { error: insErr } = await sb.from('product_codes').insert(rows);
        // 23505 = duplicate (product_id, code) PK. Delete-then-insert on a
        // de-duped Set means this should never fire, but per the backend
        // contract an already-present code is a no-op, not a failure.
        if (insErr && insErr.code !== '23505') throw insErr;
      }
      // ERR-353 — read it back. An RLS-filtered delete answers 200 with zero
      // rows, and the duplicate insert after it is swallowed above, so a write
      // the database refused looked exactly like one it kept.
      const { data: kept, error: keptErr } = await sb.from('product_codes')
        .select('code').eq('product_id', productId);
      if (keptErr) throw keptErr;
      const keptSet = new Set((kept || []).map(r => r.code));
      if (keptSet.size !== clean.length || !clean.every(c => keptSet.has(c))) {
        throw new Error('the database did not keep the change (saved codes: '
          + ([...keptSet].join(', ') || 'none') + ')');
      }
      // Every code write funnels through here — including the product drawer's
      // Save, which reaches setProductCodes directly. Invalidate at the choke
      // point so no caller can forget to.
      this._clearStorefrontCodeCache();
      return clean;
    } catch (e) {
      DebugLog.warn('[AdminAPI] setProductCodes failed:', e.message);
      throw e;
    }
  },

  /**
   * The distinct-code catalogue (code + product_count) that powers the picker's
   * autocomplete list. Reads the product_code_catalogue view. Returns null on
   * error — the picker stays usable (search + inline create) without it.
   */
  async getCodeCatalogue() {
    try {
      const sb = this._sb();
      if (!sb) return null;
      const { data, error } = await sb.from('product_code_catalogue')
        .select('code, product_count').order('code', { ascending: true });
      if (error) throw error;
      return data || [];
    } catch (e) {
      adminApiWarn('Failed to load code catalogue', e);
      return null;
    }
  },

  /**
   * EVERY code that exists, across every brand and category — the universe both
   * code surfaces search (the Product Codes page and the product drawer's tab).
   *
   * WHY THE FAN-OUT. There is no endpoint for this and no table to read:
   * `series_codes` is derived backend-side, not a column, and Supabase's
   * `product_codes` holds only the manual OVERRIDE layer. The one authoritative
   * source is `/api/shop?brand=&category=` → `series[]`, which the backend only
   * returns when BOTH params are given. So we fan out across the brand+category
   * pairs that actually have products (51 of the 27×6 possible) and union the
   * result: ~1,214 codes, ~2s wall-clock through the CF-cached api subdomain.
   *
   * Do NOT be tempted to rebuild this from a /api/products walk instead. Products
   * carry `series_codes`, but ZERO of them carry the merged PAIR codes — PG40/CL41,
   * PGI5/CLI8, the 18 chips the backend synthesises at series[] aggregation time.
   * Those are precisely the codes these surfaces exist to fix, and a product walk
   * drops all of them silently.
   *
   * A code is not unique to one brand+category: 41 of them span several (HP's "410"
   * ink and Brother's "410" toner are one chip label, two scopes). Every entry
   * therefore carries its `scopes`, and every write walks THEM — a caller that
   * assumes the current page's brand+category would edit the wrong products.
   *
   * A pair that won't load is REPORTED, never quietly skipped. The first cut of
   * this passed `limit: 1` to make the fan-out cheap — series[] is an aggregate,
   * so a page size of 1 still returns it in full. It did, for 50 of the 51 pairs.
   * Canon+ink — the biggest scope, and the one whose merged pair codes this whole
   * feature exists to fix — answered 504 through the CF edge on that URL, every
   * time. The catalogue came back looking complete and simply had no Canon in it.
   * So: the fan-out now sends the SAME shape the storefront sends (no `limit`),
   * which is both already warm in CF and not a 504, and anything that still fails
   * comes back in `missed` for the UI to own up to.
   *
   * @returns {Promise<{codes:Array<{code, count, scopes:Array<{brandSlug, category}>}>,
   *                    missed:Array<{brandSlug, category}>}|null>}
   *   null when nothing could be read at all — callers fall back to their own
   *   single-scope lookup rather than showing an empty catalogue.
   */
  async getCodeUniverse({ force = false } = {}) {
    if (!force) {
      const cached = this._readCodeUniverseCache();
      if (cached) return cached;
    }
    try {
      if (this._dirtyScopes.size) await this._awaitAdminCatalog();
      const pairs = await this._codeUniverseScopes();
      if (!pairs.length) return null;

      // GENTLE, NOT FAST. The origin rate-limits bursts: fire a dozen uncached
      // /api/shop requests at once and it starts answering 429, which cost this
      // build 40 of its 51 pairs the first time it was measured. A CF HIT is free,
      // but only the URLs real storefront traffic warms are hits — the rest go to
      // the origin. So: a small pool, and a retry with backoff that actually waits
      // out a 429 instead of hammering through it.
      //
      // Cost: ~2s when CF is warm, up to a couple of minutes cold. That is why the
      // result is banked for 6h across tabs, and why the drawer merges it in the
      // BACKGROUND rather than making the admin watch.
      const CONCURRENCY = 3;
      const ATTEMPTS = 4;
      const backoff = (n) => new Promise(r => setTimeout(r, 400 * Math.pow(3, n)));

      const byCode = new Map();   // code → { code, count, scopes[] }
      const missed = [];
      let ok = 0;
      let next = 0;

      const fetchSeries = async (brandSlug, category) => {
        // No `limit`. The obvious optimisation — limit=1, since series[] is an
        // aggregate and comes back whole regardless — is a trap: it mints a cache
        // key nothing else uses, so it always misses CF, and for Canon+ink it
        // answered 504 every single time. The storefront's own shape is the one
        // that is already warm and actually works.
        // ERR-353 — a scope this tab just wrote to is read past the SWR memo.
        const key = `${brandSlug}|${category}`;
        const fresh = this._dirtyScopes.has(key);
        const resp = await window.API.getShopData({ brand: brandSlug, category }, { fresh });
        if (fresh && resp && resp.ok) this._dirtyScopes.delete(key);
        return (resp && resp.ok && resp.data && Array.isArray(resp.data.series))
          ? resp.data.series : null;
      };

      const worker = async () => {
        while (next < pairs.length) {
          const { brandSlug, category } = pairs[next++];
          let series = null;
          for (let attempt = 0; attempt < ATTEMPTS && !series; attempt++) {
            if (attempt) await backoff(attempt - 1);
            try { series = await fetchSeries(brandSlug, category); } catch (_) { series = null; }
          }
          if (!series) { missed.push({ brandSlug, category }); continue; }
          ok++;
          for (const s of series) {
            const code = this.normalizeProductCode(s && s.code);
            if (code.length < 2) continue;
            let entry = byCode.get(code);
            if (!entry) { entry = { code, count: 0, scopes: [] }; byCode.set(code, entry); }
            entry.count += Number(s.count) || 0;
            entry.scopes.push({ brandSlug, category });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pairs.length) }, worker));
      if (!ok) return null;

      const codes = [...byCode.values()]
        .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true, sensitivity: 'base' }));
      const universe = { codes, missed };
      // Only bank a COMPLETE catalogue. Caching a partial one would freeze a
      // transient outage into the UI for hours.
      if (!missed.length) this._writeCodeUniverseCache(universe);
      return universe;
    } catch (e) {
      adminApiWarn('Failed to build the code universe', e);
      return null;
    }
  },

  /**
   * The (brand, category) pairs that actually have products — the fan-out list.
   * One ranged read of products(brand_id, product_type); PostgREST caps a page at
   * 1000 rows, so it pages. Types with no /shop category (fax_film, printer) drill
   * down nowhere and are skipped.
   */
  async _codeUniverseScopes() {
    const sb = this._sb();
    if (!sb || typeof window === 'undefined' || !window.API
        || typeof window.API.getShopData !== 'function') return [];

    const brands = await this.getBrands();
    const slugById = new Map();
    for (const b of (Array.isArray(brands) ? brands : [])) {
      if (b && b.id && b.slug) slugById.set(String(b.id), String(b.slug));
    }
    if (!slugById.size) return [];

    const PAGE = 1000;
    const seen = new Set();
    const pairs = [];
    for (let from = 0; from < 20000; from += PAGE) {
      const { data, error } = await sb.from('products')
        .select('brand_id, product_type').range(from, from + PAGE - 1);
      if (error) throw error;
      const rows = data || [];
      for (const r of rows) {
        const brandSlug = slugById.get(String(r && r.brand_id));
        const category = PRODUCT_TYPE_TO_SHOP_CATEGORY[r && r.product_type];
        if (!brandSlug || !category) continue;
        const key = `${brandSlug}|${category}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ brandSlug, category });
      }
      if (rows.length < PAGE) break;
    }
    return pairs;
  },

  // The build is expensive when the CF cache is cold (~50s), so the snapshot is
  // persisted in localStorage, not sessionStorage: a second tab, or tomorrow's
  // first drawer, must not pay for it again.
  //
  // Staleness is bounded from both ends. Every admin code write clears it
  // outright (see _clearStorefrontCodeCache), so an admin never sees their own
  // edit go missing. The TTL only covers the other source of change — a backend
  // product import re-deriving codes — which is additive and rare; a few hours of
  // lag on a purely additive list is worth not re-paying 50s per tab.
  _codeUniverseCache: null,
  _CODE_UNIVERSE_KEY: 'admin_code_universe_v1',
  _CODE_UNIVERSE_TTL: 21600000,   // 6 h

  _readCodeUniverseCache() {
    // The stored value is the whole { codes, missed } object, NOT an array —
    // `_writeCodeUniverseCache(universe)` banks `universe` verbatim. Testing
    // `Array.isArray(hit.value)` here (as this once did) can never pass for that
    // shape, so the 6h cache never hit and every drawer/page open re-ran the
    // ~2s–50s fan-out. Check the actual shape: a fresh hit has a codes array.
    const fresh = (hit) => hit && (Date.now() - hit.at) < this._CODE_UNIVERSE_TTL
      && hit.value && Array.isArray(hit.value.codes) && hit.value.codes.length;
    if (fresh(this._codeUniverseCache)) return this._codeUniverseCache.value;
    try {
      const raw = localStorage.getItem(this._CODE_UNIVERSE_KEY);
      const hit = raw ? JSON.parse(raw) : null;
      if (fresh(hit)) { this._codeUniverseCache = hit; return hit.value; }
    } catch (_) { /* private mode / bad JSON — just rebuild */ }
    return null;
  },

  _writeCodeUniverseCache(universe) {
    const hit = { at: Date.now(), value: universe };
    this._codeUniverseCache = hit;
    try { localStorage.setItem(this._CODE_UNIVERSE_KEY, JSON.stringify(hit)); } catch (_) { /* quota */ }
  },

  /** Every code write changes the universe — drop it so the next read rebuilds. */
  _clearCodeUniverseCache() {
    this._codeUniverseCache = null;
    try { localStorage.removeItem(this._CODE_UNIVERSE_KEY); } catch (_) { /* non-fatal */ }
  },

  /**
   * Walk a brand+category's /shop products, optionally filtered to one code.
   *
   * getShopData already merges the manual override layer and rewrites
   * `series_codes` to the EFFECTIVE set, so what comes back is authoritative:
   * it is exactly what the customer sees. Every write path below starts from
   * these codes — never from an empty list — because product_codes is an
   * override table with "manual replaces auto" semantics, so persisting a
   * partial set would silently erase a product's other chips.
   *
   * @returns {Map<string, {id, name, sku, image, codes: string[]}>} keyed by id
   */
  async _walkShopProducts({ brandSlug, category, code = null }) {
    if (!brandSlug || !category || typeof window === 'undefined'
        || !window.API || typeof window.API.getShopData !== 'function') {
      throw new Error('Cannot resolve the brand’s products');
    }
    const want = code ? this.normalizeProductCode(code) : null;
    const out = new Map();
    // ERR-353 — every write starts from this walk, so it reads the origin: the
    // uncached admin mirror (once AdminPreview has settled) and never the SWR
    // memo. A stale walk wrote the previous edit's codes back over it.
    await this._awaitAdminCatalog();
    for (let page = 1; page <= 30; page++) {
      let resp;
      try {
        const q = { brand: brandSlug, category, page, limit: 200 };
        if (want) q.code = want;
        resp = await window.API.getShopData(q, { fresh: true });
      } catch (e) {
        throw new Error('Couldn’t load the affected products: ' + e.message);
      }
      // API.request() RESOLVES a structured 5xx / RATE_LIMITED as { ok:false }
      // (ERR-188/264). Read as "no more pages", that failure became an EMPTY
      // brand+type: the membership drawer listed nothing and never said so.
      if (resp && resp.ok === false) {
        throw new Error('Couldn’t load the affected products: ' + (resp.code || 'request failed'));
      }
      const products = (resp && resp.ok && resp.data && Array.isArray(resp.data.products))
        ? resp.data.products : [];
      for (const p of products) {
        if (!p || !p.id || out.has(p.id)) continue;
        const codes = [...new Set((p.series_codes || [])
          .map(c => this.normalizeProductCode(c)).filter(c => c.length >= 2))];
        // The code filter is the backend's; re-check against the effective set
        // so a product the filter matched loosely can't slip through.
        if (want && !codes.includes(want)) continue;
        out.set(p.id, {
          id: p.id,
          name: p.name || '',
          sku: p.sku || '',
          image: p.image_thumbnail_url || p.image_url || '',
          codes,
        });
      }
      if (products.length < 200) break;
    }
    return out;
  },

  /** Products in brandSlug+category whose effective codes include `code`. */
  async listProductsForCode({ brandSlug, category, code }) {
    const want = this.normalizeProductCode(code);
    if (want.length < 2) return [];
    const map = await this._walkShopProducts({ brandSlug, category, code: want });
    return [...map.values()];
  },

  /** Every product in brandSlug+category — the candidate pool for a code. */
  async listBrandCategoryProducts({ brandSlug, category }) {
    const map = await this._walkShopProducts({ brandSlug, category });
    return [...map.values()];
  },

  /**
   * Our code-universe snapshot is stale after any write (a rename adds one code
   * and drops another). Called from every write path below. The storefront's
   * manual-code cache it also used to clear no longer exists (ERR-299).
   */
  _clearStorefrontCodeCache() {
    this._clearCodeUniverseCache();
  },

  /** brand|category scopes written this session — re-read fresh (ERR-353). */
  _dirtyScopes: new Set(),

  /**
   * Wait (≤6s) for AdminPreview to decide, so catalogue reads go to the
   * uncached /api/admin/catalog/* mirror instead of the public route, which
   * Cloudflare holds for up to 15 min. Returns true when the mirror is in use;
   * false means the page must SAY its view can lag (ERR-353).
   */
  async _awaitAdminCatalog() {
    const P = typeof window !== 'undefined' ? window.AdminPreview : null;
    if (!P || typeof P.ensure !== 'function') return false;
    P.ensure();
    if (P.state === 'unknown') {
      await new Promise(resolve => {
        const done = () => { clearTimeout(t); window.removeEventListener('admin-preview:change', done); resolve(); };
        const t = setTimeout(done, 6000);
        window.addEventListener('admin-preview:change', done);
      });
    }
    return P.isGranted();
  },

  /**
   * Add/remove a single code across specific products, leaving each product's
   * OTHER codes intact. Backs both the membership editor and "+ Add code" (an
   * add-only call on a code no product carries yet).
   *
   * Ticking a product in materialises its full override set (its auto-derived
   * codes plus this one) — that's inherent to the override layer, not a quirk
   * of this method, and the UI says so.
   *
   * @returns {{ changed:number, failed:number }}
   */
  async setCodeMembership({ brandSlug, category, code, add = [], remove = [], chipCategory = null }) {
    const c = this.normalizeProductCode(code);
    if (c.length < 2 || c.length > 24) {
      throw new Error('The code must be 2–24 letters, numbers or “/”');
    }
    const addSet = new Set(add.filter(Boolean).map(String));
    const removeSet = new Set(remove.filter(Boolean).map(String));
    if (!addSet.size && !removeSet.size) return { changed: 0, failed: 0 };

    // Re-read effective codes at write time rather than trusting ids the UI has
    // been holding — a concurrent edit elsewhere must not be clobbered.
    const pool = await this._walkShopProducts({ brandSlug, category });

    let changed = 0, failed = 0, error = null;
    for (const id of new Set([...addSet, ...removeSet])) {
      const entry = pool.get(id);
      if (!entry) { failed++; continue; }
      const next = entry.codes.filter(x => x !== c);
      if (addSet.has(id)) next.push(c);
      // Nothing to do — the product already reflects the desired state.
      if (next.length === entry.codes.length
          && next.every(x => entry.codes.includes(x))) continue;
      try {
        // An added product visits `chipCategory`'s chip when it lives in another
        // type; null puts it under its own type.
        await this.setProductCodes(id, next, addSet.has(id) ? { chipCategory: { [c]: chipCategory } } : {});
        changed++;
      } catch (e) {
        failed++;
        error = error || e.message;   // the page shows WHY, not just how many
        DebugLog.warn('[AdminAPI] setCodeMembership row failed:', id, e.message);
      }
    }
    this._dirtyScopes.add(`${brandSlug}|${category}`);
    if (chipCategory) this._dirtyScopes.add(`${brandSlug}|${chipCategory}`);
    this._clearStorefrontCodeCache();
    return { changed, failed, error };
  },

  /**
   * Brand-wide code edit: delete `fromCode`, or rename it to `toCode`, across
   * EVERY product in brandSlug+category whose effective codes include it.
   *
   * Walks the /shop code-filtered drilldown (which already merges manual codes)
   * to find affected products, then writes a product_codes override on each:
   * the product's effective codes with `fromCode` removed (delete) or swapped
   * for `toCode` (rename). Materialising the override is the only storefront
   * lever — codes the backend auto-derives can't be erased at the source, so a
   * future import may re-derive `fromCode`; the UI flags that caveat.
   *
   * @returns {{ changed:number, failed:number, products:number }}
   */
  async applyBrandCodeChange({ brandSlug, category, fromCode, toCode = null }) {
    const from = this.normalizeProductCode(fromCode);
    if (from.length < 2) throw new Error('No code to change');
    const to = toCode == null ? null : this.normalizeProductCode(toCode);
    if (toCode != null && (to.length < 2 || to.length > 24)) {
      throw new Error('The new code must be 2–24 letters, numbers or “/”');
    }
    if (to === from) return { changed: 0, failed: 0, products: 0 };

    const affected = await this._walkShopProducts({ brandSlug, category, code: from });

    let changed = 0, failed = 0;
    for (const { id, codes } of affected.values()) {
      const next = codes.filter(c => c !== from);
      if (to && !next.includes(to)) next.push(to);
      try {
        await this.setProductCodes(id, next, to ? { renamed: { from, to } } : {});
        changed++;
      } catch (e) {
        failed++;
        DebugLog.warn('[AdminAPI] applyBrandCodeChange row failed:', id, e.message);
      }
    }
    this._dirtyScopes.add(`${brandSlug}|${category}`);
    this._clearStorefrontCodeCache();
    return { changed, failed, products: affected.size };
  },

  // ---- Printer Models (Supabase direct) ----

  /**
   * Printer models for the compatibility picker.
   *
   * Returns null — NOT an empty list — when the query could not be run
   * (ERR-202). It used to swallow every failure into `{ printers: [], total: 0 }`,
   * so a 400 from a malformed filter, an RLS refusal and a genuine "no printer
   * is called that" all painted the same empty picker. That is the ERR-193
   * swallow-to-empty pattern: an unanswered question rendered as an answer.
   * Callers must tell the two apart — null means say so, [] means say "none".
   */
  async getPrinters({ search = '', brandId = '', sort = 'full_name', order = 'asc', page = 1, limit = 200 } = {}) {
    try {
      const sb = this._sb();
      if (!sb) return null;
      let query = sb.from('printer_models')
        .select('id, full_name, model_name, slug, brand_id, brands(name)', { count: 'exact' });
      // Quoted — see utils/pgrst.js (ERR-202). A printer model legitimately
      // carries brackets ("HL-L2350DW (series)"), which used to hard-400 here.
      if (search) query = query.or(`full_name.ilike.${pgrstLike(search)},model_name.ilike.${pgrstLike(search)}`);
      if (brandId) query = query.eq('brand_id', brandId);
      const col = ['full_name', 'model_name', 'slug'].includes(sort) ? sort : 'full_name';
      query = query.order(col, { ascending: order !== 'desc' });
      const offset = (page - 1) * limit;
      query = query.range(offset, offset + limit - 1);
      const { data, count, error } = await query;
      if (error) throw error;
      return { printers: data || [], total: count || 0 };
    } catch (e) {
      adminApiWarn('Failed to load printers', e);
      return null;   // couldn't ask — never an empty result
    }
  },

  async updatePrinter(id, data) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const { data: printer, error } = await sb.from('printer_models').update(data).eq('id', id).select().single();
      if (error) throw error;
      return printer;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updatePrinter failed:', e.message);
      throw e;
    }
  },

  async deletePrinter(id) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const { error: compatError } = await sb.from('product_compatibility').delete().eq('printer_model_id', id);
      if (compatError) throw compatError;
      const { error } = await sb.from('printer_models').delete().eq('id', id);
      if (error) throw error;
      return true;
    } catch (e) {
      DebugLog.warn('[AdminAPI] deletePrinter failed:', e.message);
      throw e;
    }
  },

  // ---- Ribbon Brands (Supabase direct) ----
  _sb() {
    return (typeof Auth !== 'undefined' && Auth.supabase) ? Auth.supabase : null;
  },

  /**
   * Re-persist the rich-text product columns straight to Supabase, undoing the
   * backend sanitiser that strips `<b>/<i>/<u>/<a>` (see RICH_TEXT_PRODUCT_COLUMNS).
   *
   * Called after every createProduct / updateProduct. Only columns actually
   * present on `data` are written, so a partial update (e.g. a bulk price
   * edit) never blanks a rich-text field it wasn't touching. A `null` value is
   * written through deliberately — that is how the editor clears a field.
   *
   * Non-fatal: the backend write already succeeded, so a Supabase hiccup here
   * is logged but never thrown. Returns true when the repair was applied.
   *
   * @param {string} productId
   * @param {Object} data - the same payload sent to the backend
   * @returns {Promise<boolean>}
   */
  async persistRichTextColumns(productId, data) {
    const result = { attempted: [], written: [], failed: [], skipped: null, ok: false };
    if (!productId || !data) {
      result.skipped = 'no product id or payload';
      return result;
    }
    const cols = RICH_TEXT_PRODUCT_COLUMNS.filter(
      (col) => Object.prototype.hasOwnProperty.call(data, col)
    );
    if (!cols.length) {
      // Nothing to repair is a genuine pass: a bulk price edit touches no
      // rich text, and reporting that as a failure would cry wolf on the
      // commonest write in the admin.
      result.skipped = 'payload carries no rich-text column';
      result.ok = true;
      return result;
    }
    const sb = this._sb();
    if (!sb) {
      result.skipped = 'no Supabase client';
      result.failed = cols.slice();
      DebugLog.warn('[AdminAPI] rich-text repair skipped — no Supabase client');
      return result;
    }

    // ONE STATEMENT PER COLUMN (ERR-244). A single combined `update()` is a
    // joint claim about the schema, and PostgREST refuses the whole statement
    // for one unknown name (42703). That is how a column dropped by backend
    // migration 132 silently stopped `description_html` from ever being
    // repaired. Per-column, a name that dies takes only itself with it — and
    // the caller is TOLD which one, rather than being handed a bare `false`
    // that reads the same as "nothing to do".
    for (const col of cols) {
      result.attempted.push(col);
      const patch = { [col]: data[col] == null ? null : data[col] };
      try {
        const { error } = await sb.from('products').update(patch).eq('id', productId);
        if (error) {
          result.failed.push(col);
          DebugLog.warn(`[AdminAPI] rich-text repair failed for ${col}:`, error.message);
        } else {
          result.written.push(col);
        }
      } catch (e) {
        result.failed.push(col);
        DebugLog.warn(`[AdminAPI] rich-text repair threw for ${col}:`, e.message);
      }
    }
    result.ok = result.failed.length === 0;
    return result;
  },

  // ─── Per-admin UI preferences ──────────────────────────────────────────────
  // A tiny key/value store scoped to ONE admin account, so each admin can shape
  // their own admin surface (which table columns are visible, etc.) without
  // affecting anyone else.
  //
  //   Durable layer  — Supabase table `admin_ui_prefs` (one JSONB row per user,
  //                    RLS-locked to auth.uid()). Follows the account to any
  //                    browser or device.
  //   Instant layer  — localStorage, keyed by the account id, so the saved
  //                    layout paints on first frame and survives the table
  //                    being briefly unreachable (Render/Supabase cold start).
  //
  // Fail-open by design: if the table does not exist yet, or the network is
  // down, getUiPrefs() still returns the localStorage copy and setUiPref()
  // still persists locally — the feature degrades to per-browser, never breaks.
  // The SQL to create the table lives in sql/admin_ui_prefs.sql.
  _uiPrefsCache: null,    // the RESOLVED prefs object (set only once reconciled)
  _uiPrefsPromise: null,  // the in-flight getUiPrefs() promise — shared by
                          // concurrent callers so a second call can never
                          // observe the half-resolved (local-only) state.

  _uiPrefsUnsaved: {},                // keys set here that the account does not hold yet
  _uiPrefsWrite: Promise.resolve(),   // the last write, so writes run in order

  _uiPrefsAccountId() {
    return (typeof Auth !== 'undefined' && Auth.user && Auth.user.id) ? Auth.user.id : 'anon';
  },

  /** Another account signed in: what is kept in memory belongs to the last one. */
  _uiPrefsSwitch() {
    const uid = this._uiPrefsAccountId();
    if (this._uiPrefsOwner === uid) return;
    this._uiPrefsOwner = uid;
    this._uiPrefsCache = null;
    this._uiPrefsPromise = null;
    this._uiPrefsUnsaved = {};
  },

  _uiPrefsLocalKey() {
    return `admin_ui_prefs:${this._uiPrefsAccountId()}`;
  },

  _uiPrefsReadLocal() {
    try {
      const raw = localStorage.getItem(this._uiPrefsLocalKey());
      const parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch { return {}; }
  },

  _uiPrefsWriteLocal(prefs) {
    try { localStorage.setItem(this._uiPrefsLocalKey(), JSON.stringify(prefs)); } catch { /* quota / private mode */ }
  },

  /**
   * What the account holds right now: an object ({} when nothing is saved yet),
   * or null when nobody is signed in. Throws when the store does not answer, so
   * a caller can tell "nothing saved" from "could not look".
   */
  async fetchUiPrefs() {
    const row = await this._uiPrefsRow();
    return row && row.prefs;
  },

  /** The row as it is now: { prefs, stamp }. `stamp` is null when there is no row yet. */
  async _uiPrefsRow() {
    const sb = this._sb();
    const uid = (typeof Auth !== 'undefined' && Auth.user) ? Auth.user.id : null;
    if (!sb || !uid) return null;
    const { data, error } = await sb
      .from('admin_ui_prefs').select('prefs, updated_at').eq('user_id', uid).maybeSingle();
    if (error) throw error;
    if (this._uiPrefsAccountId() !== uid) return null; // someone else signed in meanwhile
    const prefs = data && data.prefs;
    return {
      prefs: (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) ? prefs : {},
      stamp: data ? data.updated_at : null,
    };
  },

  /**
   * Read this admin's full preference object — the localStorage copy reconciled
   * against Supabase. Always resolves to an object.
   *
   * Race-safe: the reconciliation runs exactly once and every caller (even ones
   * that arrive mid-fetch) awaits the SAME promise. An earlier version cached
   * the local-only value synchronously before the Supabase round-trip, so a
   * second caller arriving during the fetch got stale per-browser defaults
   * instead of the durable cross-device prefs.
   */
  getUiPrefs() {
    this._uiPrefsSwitch();
    const uid = this._uiPrefsAccountId();
    if (this._uiPrefsCache) return Promise.resolve(this._uiPrefsCache);
    if (this._uiPrefsPromise) return this._uiPrefsPromise;
    this._uiPrefsPromise = (async () => {
      let resolved = this._uiPrefsReadLocal();
      try {
        const stored = await this.fetchUiPrefs();
        if (stored && Object.keys(stored).length) {
          resolved = stored;
          this._uiPrefsWriteLocal(stored);
        }
      } catch (e) {
        adminApiWarn('getUiPrefs: using local cache (table missing or offline)', e);
      }
      if (this._uiPrefsAccountId() !== uid) return resolved; // also after a failed read
      this._uiPrefsCache = resolved;  // publish only the fully-reconciled value
      return resolved;
    })();
    return this._uiPrefsPromise;
  },

  /**
   * Persist a single preference key. Writes localStorage synchronously (so the
   * change is durable even if Supabase rejects) then writes the whole object
   * to Supabase, only over the row it has just read. Returns true when the
   * durable write succeeded.
   *
   * The row holds every key, so the write starts from what the account holds
   * now, not from what this tab read an hour ago: otherwise a column choice in
   * an old tab puts back an old China stock order saved from another device.
   * Writes run one at a time, and a key that failed goes out with the next one.
   * `still(prefs)`: for a caller that checked the account copy before this save.
   * The value is written only while this says true for the row as it is now, and
   * a failed one is never sent later: an old value sent blindly undoes the check.
   */
  async setUiPref(key, value, still = null) {
    value = value && JSON.parse(JSON.stringify(value)); // a caller may go on changing its own object
    const born = Date.now();
    this._uiPrefsSwitch();
    const uid = this._uiPrefsAccountId();
    const next = { ...(this._uiPrefsCache || this._uiPrefsReadLocal()), [key]: value };
    // Keep cache AND the shared promise pointing at the new value, so a later
    // getUiPrefs() (or one still in flight) can never resurrect a stale object.
    if (!still) {
      this._uiPrefsCache = next;
      this._uiPrefsPromise = Promise.resolve(next);
      this._uiPrefsWriteLocal(next);
      this._uiPrefsUnsaved = { ...this._uiPrefsUnsaved, [key]: value };
    }
    // A write that never ends must not hold back the later ones.
    const before = new Promise(resolve => {
      const timer = setTimeout(resolve, 4000);
      this._uiPrefsWrite.then(() => { clearTimeout(timer); resolve(); });
    });
    const write = before.then(async () => {
      try {
        for (let tries = 0; tries < 3; tries += 1) {
          const row = await this._uiPrefsRow();
          // Signed out, or someone else signed in. The owner check: they did, and left again.
          if (!row || this._uiPrefsAccountId() !== uid || this._uiPrefsOwner !== uid) return false;
          if (still && (Date.now() - born > 8000 || !still(row.prefs))) return false;
          const sent = still ? { ...this._uiPrefsUnsaved, [key]: value } : this._uiPrefsUnsaved;
          // No row yet: what only this browser has goes in too, but never an unchecked order.
          const { 'chinaStock.draft': _, ...own } = row.stamp ? {} : this._uiPrefsReadLocal();
          const prefs = { ...own, ...row.prefs, ...sent };
          // Only over the row that was just read. A write from another tab or device in
          // between, or this one landing minutes late, changes nothing.
          const next = { prefs, updated_at: new Date(Math.max(Date.now(), (Date.parse(row.stamp) || 0) + 1)).toISOString() };
          const table = this._sb().from('admin_ui_prefs');
          const { data, error } = await (row.stamp
            ? table.update(next).eq('user_id', uid).eq('updated_at', row.stamp)
            : table.insert({ user_id: uid, ...next })).select('user_id');
          if (error && error.code !== '23505') throw error; // 23505: another tab made the row first
          if (!data?.length) continue;
          if (this._uiPrefsAccountId() !== uid) return true;
          // Keep only what was set while this write was on its way.
          this._uiPrefsUnsaved = Object.fromEntries(
            Object.entries(this._uiPrefsUnsaved).filter(([k, v]) => sent[k] !== v));
          this._uiPrefsCache = { ...prefs, ...this._uiPrefsUnsaved };
          this._uiPrefsPromise = Promise.resolve(this._uiPrefsCache);
          this._uiPrefsWriteLocal(this._uiPrefsCache);
          return true;
        }
        return false;
      } catch (e) {
        adminApiWarn('setUiPref: saved locally only (table missing or offline)', e);
        return false;
      }
    });
    this._uiPrefsWrite = write;
    return write;
  },

  async getRibbonBrands() {
    try {
      const sb = this._sb();
      if (!sb) return null;
      const { data, error } = await sb.from('ribbon_brands').select('*').eq('is_active', true).order('sort_order', { ascending: true });
      if (error) throw error;
      return data;
    } catch (e) {
      adminApiWarn('Failed to load ribbon brands', e);
      return null;
    }
  },

  async getAdminRibbonBrands() {
    try {
      const sb = this._sb();
      if (!sb) return null;
      const { data, error } = await sb.from('ribbon_brands').select('*').order('sort_order', { ascending: true });
      if (error) throw error;
      return data;
    } catch (e) {
      adminApiWarn('Failed to load admin ribbon brands', e);
      return null;
    }
  },

  async createRibbonBrand(data) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const { data: brand, error } = await sb.from('ribbon_brands').insert(data).select().single();
      if (error) throw error;
      return brand;
    } catch (e) {
      DebugLog.warn('[AdminAPI] createRibbonBrand failed:', e.message);
      throw e;
    }
  },

  async updateRibbonBrand(id, data) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const { data: brand, error } = await sb.from('ribbon_brands').update(data).eq('id', id).select().single();
      if (error) throw error;
      return brand;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateRibbonBrand failed:', e.message);
      throw e;
    }
  },

  async deleteRibbonBrand(id) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      const { error } = await sb.from('ribbon_brands').delete().eq('id', id);
      if (error) throw error;
      return true;
    } catch (e) {
      DebugLog.warn('[AdminAPI] deleteRibbonBrand failed:', e.message);
      throw e;
    }
  },

  async reorderRibbonBrands(brands) {
    try {
      const sb = this._sb();
      if (!sb) throw new Error('Supabase not available');
      for (let i = 0; i < brands.length; i++) {
        const { error } = await sb.from('ribbon_brands').update({ sort_order: (i + 1) * 10 }).eq('id', brands[i].id);
        if (error) throw error;
      }
      return true;
    } catch (e) {
      DebugLog.warn('[AdminAPI] reorderRibbonBrands failed:', e.message);
      throw e;
    }
  },

  async uploadRibbonBrandImage(brandId, file) {
    try {
      const sb = (typeof Auth !== 'undefined' && Auth.supabase) ? Auth.supabase : null;
      if (!sb) throw new Error('Supabase client not available');
      // `product-images` is a PUBLIC bucket and serves the file with the type we
      // send: only an image whose extension and MIME type agree goes up.
      const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
      const ext = String(file.name.split('.').pop() || '').toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(IMAGE_TYPES, ext) || file.type !== IMAGE_TYPES[ext]) {
        throw new Error('Brand image must be a PNG, JPEG, WebP or GIF file (.png, .jpg, .jpeg, .webp or .gif).');
      }
      const path = `ribbon-brands/${brandId}.${ext}`;
      const { error: upErr } = await sb.storage.from('product-images').upload(path, file, { upsert: true, contentType: file.type });
      if (upErr) throw upErr;
      const { data: urlData } = sb.storage.from('product-images').getPublicUrl(path);
      const publicUrl = urlData?.publicUrl;
      if (!publicUrl) throw new Error('Failed to get public URL');
      // Update the ribbon_brands record with the image URL
      const { error: dbErr } = await sb.from('ribbon_brands').update({ image_url: publicUrl }).eq('id', brandId);
      if (dbErr) throw dbErr;
      return { image_url: publicUrl };
    } catch (e) {
      DebugLog.warn('[AdminAPI] uploadRibbonBrandImage failed:', e.message);
      throw e;
    }
  },

  // ---- Contact Emails ----
  async getContactEmails() {
    try {
      const resp = await window.API.get('/api/admin/contact-emails');
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load contact emails', e);
      return null;
    }
  },

  async addContactEmail(email) {
    try {
      const resp = await window.API.post('/api/admin/contact-emails', { email });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] addContactEmail failed:', e.message);
      throw e;
    }
  },

  async removeContactEmail(id) {
    try {
      const resp = await window.API.delete(`/api/admin/contact-emails/${id}`);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] removeContactEmail failed:', e.message);
      throw e;
    }
  },

  // ---- Tracking Requests (customer-initiated, June 2026) ----
  // Customers submit their order number on /track-order; the backend records a
  // row in `order_tracking_requests` (migration 083) and emails the opted-in
  // admins. Fulfilment is AUTOMATIC — there is no fulfil/dismiss endpoint. When
  // an admin sets a tracking number on the order — via PUT /api/admin/orders/:id
  // OR, since Sep 2026, via PUT /api/admin/orders/:id/shipping with
  // `send_email: true` — the backend flips any pending request for that order to
  // `fulfilled` and emails the customer their tracking. So this surface LISTS and
  // routes the admin to the order to add tracking (see pages/tracking-requests.js).
  //
  // Contract (verified against the live backend, June 2026):
  //   GET /api/admin/tracking-requests?status=pending|fulfilled|all
  //     → { ok:true, data:{ requests:[{ id, order_number, email, status,
  //         fulfilled_at, created_at, order:{ status, tracking_number, carrier } }],
  //         total } }
  //   Flat `data.total` — there is no `pagination` object and no page/limit/search.

  /**
   * List tracking requests. `status` is 'pending' | 'fulfilled' | 'all'.
   * Returns { requests, total } or null on error.
   */
  async getTrackingRequests(filters = {}, signal = null) {
    try {
      const status = filters.status || 'pending';
      const params = new URLSearchParams({ status });
      const resp = await window.API.get(`/api/admin/tracking-requests?${params}`, signal ? { signal } : {});
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load tracking requests', e);
      return null;
    }
  },

  /** Count of pending tracking requests (for the nav badge). 0 on error. */
  async getPendingTrackingRequestCount() {
    try {
      const resp = await window.API.get('/api/admin/tracking-requests?status=pending');
      const data = resp?.data ?? null;
      if (typeof data?.total === 'number') return data.total;
      // null = could not count (sidebar badge shows "?"), never a silent 0.
      return Array.isArray(data?.requests) ? data.requests.length : null;
    } catch (e) {
      return null;
    }
  },

  // ---- Compatibility ----
  async addCompatiblePrinter(sku, printerId) {
    try {
      const resp = await window.API.post('/api/admin/compatibility', { sku, printer_id: printerId });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] addCompatiblePrinter failed:', e.message);
      throw e;
    }
  },

  async removeCompatiblePrinter(sku, printerId) {
    try {
      const resp = await window.API.delete(`/api/admin/compatibility/${encodeURIComponent(sku)}/${encodeURIComponent(printerId)}`);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] removeCompatiblePrinter failed:', e.message);
      throw e;
    }
  },

  async bulkUpsertCompatibility(sku, models) {
    try {
      const resp = await window.API.post('/api/admin/compatibility/bulk-upsert', { sku, models });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkUpsertCompatibility failed:', e.message);
      throw e;
    }
  },

  async bulkApplyCompatibility(skuPrefix, printerIds) {
    try {
      const resp = await window.API.post('/api/admin/compatibility/bulk-by-prefix', {
        sku_prefix: skuPrefix,
        printer_ids: printerIds,
      });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkApplyCompatibility failed:', e.message);
      throw e;
    }
  },

  async createPrinter(name) {
    try {
      const resp = await window.API.post('/api/admin/printers', { name });
      // 409 — printer already exists; return the existing record so callers work transparently
      if (resp?.ok === false) {
        const existing = resp?.data?.error?.details?.printer;
        if (existing) return existing;
        throw new Error(resp?.error || 'Failed to create printer');
      }
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] createPrinter failed:', e.message);
      throw e;
    }
  },

  /**
   * Search for a printer by name; create it if not found.
   * Returns { id, name, wasCreated }
   */
  async getOrCreatePrinterId(rawName) {
    const name = rawName.trim();
    if (!name) throw new Error('Printer name cannot be empty');
    // Search first to detect existing without relying on 409
    const searchResp = await window.API.searchPrinters(name);
    const results = searchResp?.data?.printers || searchResp?.data || [];
    const existing = Array.isArray(results) ? results[0] : null;
    if (existing?.id) {
      return { id: String(existing.id), name: existing.full_name || name, wasCreated: false };
    }
    const printer = await this.createPrinter(name);
    const id = String(printer?.id || printer?.printer_id || '');
    if (!id) throw new Error(`Could not get ID for printer: ${name}`);
    return { id, name: printer?.full_name || printer?.name || name, wasCreated: true };
  },

  /**
   * Link a printer to a product by SKU — skips if already linked locally.
   * linkedIds: string[] of already-linked printer IDs from local state.
   * Returns { status: 'added' | 'already_linked' }
   */
  async ensureCompatibility(sku, printerId, linkedIds = []) {
    if (linkedIds.includes(String(printerId))) return { status: 'already_linked' };
    await this.addCompatiblePrinter(sku, printerId);
    return { status: 'added' };
  },

  // ---- Margin Analysis ----
  async getMarginSummary(params = {}) {
    try {
      const qs = new URLSearchParams(params).toString();
      return await window.API.get(`/api/admin/margin/summary${qs ? '?' + qs : ''}`);
    } catch (e) { adminApiWarn('Margin summary', e); return null; }
  },

  async getRecommendedPrices(params = {}) {
    try {
      const qs = new URLSearchParams(params).toString();
      return await window.API.get(`/api/admin/margin/recommended-prices${qs ? '?' + qs : ''}`);
    } catch (e) { adminApiWarn('Recommended prices', e); return null; }
  },

  async getPriceChanges(params = {}) {
    try {
      const qs = new URLSearchParams(params).toString();
      return await window.API.get(`/api/admin/margin/price-changes${qs ? '?' + qs : ''}`);
    } catch (e) { adminApiWarn('Price changes', e); return null; }
  },

  async getOutOfStock(params = {}, signal = null) {
    try {
      const qs = new URLSearchParams(params).toString();
      return await window.API.get(`/api/admin/margin/out-of-stock${qs ? '?' + qs : ''}`, signal ? { signal } : {});
    } catch (e) { adminApiWarn('Out of stock', e); return null; }
  },

  // ---- Data Export (streaming from backend) ----
  async exportCSV(type, filterParams) {
    return this.exportData(type, 'csv', filterParams);
  },

  async exportData(type, format = 'csv', filterParams) {
    try {
      const baseUrl = Config.API_URL;
      const token = window.Auth?.session?.access_token;
      if (!token) throw new Error('Not authenticated');

      const url = `${baseUrl}/api/admin/export/${type}?format=${format}&${filterParams}`;
      const resp = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (!resp.ok) throw new Error(`Export failed: ${resp.status}`);

      const truncated = resp.headers.get('X-Export-Truncated') === 'true';
      const limit = resp.headers.get('X-Export-Limit');

      const ext = { csv: 'csv', excel: 'xlsx', pdf: 'pdf' }[format] || format;
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${type}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
      if (truncated && typeof Toast !== 'undefined') {
        Toast.warning(`Export truncated${limit ? ` to ${limit} rows` : ''}. Narrow filters for a complete export.`);
      }
      return true;
    } catch (e) {
      DebugLog.warn(`[AdminAPI] exportData(${type}, ${format}) failed:`, e.message);
      throw e;
    }
  },

  // ---- Control Center: Profit & Pricing ----
  async getPricingHeatmap(source = 'genuine') {
    try {
      const resp = await window.API.get(`/api/admin/pricing/heatmap?source=${encodeURIComponent(source)}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Pricing heatmap', e); return null; }
  },

  async getUnderMarginProducts(source = 'genuine', page = 1, limit = 50, mode = 'under-margin', sort_by = 'net_margin', sort_order = 'asc', signal = null) {
    try {
      const qs = new URLSearchParams({ source, page, limit, mode, sort_by, sort_order });
      const resp = await window.API.get(`/api/admin/pricing/under-margin?${qs}`, signal ? { signal } : {});
      return resp ?? null;
    } catch (e) { adminApiWarn('Under-margin products', e); return null; }
  },

  async getGlobalOffset() {
    try {
      const resp = await window.API.get('/api/admin/pricing/global-offset');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Global offset', e); return null; }
  },

  // PUT /global-offset FILES A PROPOSAL (migration 187, ERR-281): 202
  // {applied:false, status:'pending_approval', proposal, impact}. It moves no
  // price and starts no reprice. Kept as a thin alias so the Performance tab
  // and the Control Center share one implementation that throws on refusal —
  // the old version returned null on a resolved {ok:false} and the caller
  // toasted "Saved" over a 403/409/429.
  async updateGlobalOffset(offset, notes) {
    return this.controlCenter.proposeGlobalOffset(offset, notes);
  },

  async getRepriceJob(jobId) {
    return this.controlCenter.getRepriceJob(jobId);
  },

  // ---- Control Center: SEO & Trust ----
  async getSeoIndexingStatus() {
    try {
      const resp = await window.API.get('/api/admin/seo/indexing-status');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('SEO indexing status', e); return null; }
  },

  async getSerpRankings(keyword = '') {
    try {
      const params = keyword ? `?keyword=${encodeURIComponent(keyword)}` : '';
      const resp = await window.API.get(`/api/admin/seo/serp-rankings${params}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('SERP rankings', e); return null; }
  },

  async bulkApproveReviews(minRating, dryRun = true) {
    try {
      const resp = await window.API.post('/api/admin/reviews/bulk-approve', {
        min_rating: minRating,
        dry_run: dryRun,
      });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkApproveReviews failed:', e.message);
      throw e;
    }
  },

  // ---- Control Center: Inventory & Supplier ----
  async getSupplierImportStatus() {
    try {
      const resp = await window.API.get('/api/admin/supplier/import-status');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Import status', e); return null; }
  },

  async getPriceDiscrepancies(params = {}) {
    try {
      const qs = new URLSearchParams({
        min_change_pct: params.min_change_pct ?? 20,
        days: params.days ?? 30,
        page: params.page ?? 1,
        limit: params.limit ?? 50,
      });
      const resp = await window.API.get(`/api/admin/supplier/price-discrepancies?${qs}`);
      return resp ?? null;
    } catch (e) { adminApiWarn('Price discrepancies', e); return null; }
  },

  async triggerReconcile() {
    try {
      const resp = await window.API.post('/api/admin/supplier/trigger-reconcile');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] triggerReconcile failed:', e.message);
      throw e;
    }
  },

  // ---- Orders → Compliance (audit log only; payment breakdown + invoice preview deleted 2026-12-21) ----

  // The PDF the customer was emailed for this order (receipt, or invoice on Net 30),
  // rendered by the same backend function. Returns a Blob object URL.
  // 404 = no receipt exists yet: one is only created once the order is paid.
  async getOrderReceiptUrl(orderId) {
    const token = window.Auth?.session?.access_token;
    if (!token) throw new Error('Not authenticated');
    const resp = await fetch(`${Config.API_URL}/api/admin/audit/invoice-preview/${encodeURIComponent(orderId)}`, {
      credentials: 'omit',
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!resp.ok) {
      const err = new Error(`Receipt fetch failed: ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return URL.createObjectURL(await resp.blob());
  },

  async getAuditLogs(params = {}) {
    try {
      const qs = new URLSearchParams();
      if (params.action) qs.set('action', params.action);
      qs.set('page', params.page ?? 1);
      qs.set('limit', params.limit ?? 50);
      const resp = await window.API.get(`/api/admin/audit/logs?${qs}`);
      return resp ?? null;
    } catch (e) { adminApiWarn('Audit logs', e); return null; }
  },

  // ---- Order Integrity ----
  async getOrderBreakdown(orderId) {
    try {
      const resp = await window.API.get(`/api/admin/audit/order-breakdown/${encodeURIComponent(orderId)}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Order breakdown', e); return null; }
  },

  // ---- Pricing: Tier Multipliers ----
  // Read-only here (Performance → Pricing shows the live ladder). Every write
  // goes through AdminAPI.controlCenter.* — since migration 187 a PUT only
  // files a proposal (ERR-281). The old flat-map `updateTierMultipliers` was
  // dead code with the wrong body shape and is gone.
  async getTierMultipliers() {
    try {
      const resp = await window.API.get('/api/admin/pricing/tier-multipliers');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Tier multipliers', e); return null; }
  },

  // ---- Market Intel ----
  async getMarketIntelReport() {
    try {
      const resp = await window.API.get('/api/admin/market-intel/report');
      return resp?.data ?? null;
    } catch (e) {
      // Distinguish "no report yet" (expected) from real errors
      if (e.status === 404 || /NOT_FOUND|No reconciliation report/i.test(e.message || '')) {
        return { _empty: true, _hint: 'No report yet — run a competitive price check to generate one.' };
      }
      adminApiWarn('Market intel report', e);
      return null;
    }
  },

  async getOverpricedProducts(page = 1, limit = 50, brand = '') {
    try {
      const qs = new URLSearchParams({ page, limit });
      if (brand) qs.set('brand', brand);
      const resp = await window.API.get(`/api/admin/market-intel/overpriced?${qs}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Overpriced products', e); return null; }
  },

  async getMarketDiscrepancies(minVariance = 15) {
    try {
      const qs = new URLSearchParams({ min_variance: minVariance });
      const resp = await window.API.get(`/api/admin/market-intel/discrepancies?${qs}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Market discrepancies', e); return null; }
  },

  async matchPrice(sku, targetPrice) {
    try {
      const resp = await window.API.post('/api/admin/market-intel/match-price', {
        sku, target_price: targetPrice,
      });
      // A refusal comes back as { ok:false } (not a throw) — it must never read as "matched".
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Price match refused');
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] matchPrice failed:', e.message);
      throw e;
    }
  },

  // ---- Tech Monitoring ----
  async getCronHistory(params = {}) {
    try {
      const qs = new URLSearchParams();
      if (params.job_name) qs.set('job_name', params.job_name);
      if (params.status) qs.set('status', params.status);
      qs.set('page', params.page ?? 1);
      qs.set('limit', params.limit ?? 50);
      const resp = await window.API.get(`/api/admin/monitoring/cron-history?${qs}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Cron history', e); return null; }
  },

  async getCronSummary() {
    try {
      const resp = await window.API.get('/api/admin/monitoring/cron-summary');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Cron summary', e); return null; }
  },

  async getHealthCheck() {
    try {
      const resp = await window.API.get('/api/admin/monitoring/health');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Health check', e); return null; }
  },

  async getRlsStatus() {
    try {
      const resp = await window.API.get('/api/admin/monitoring/rls-status');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('RLS status', e); return null; }
  },

  // ---- Customer Reviews ----
  async getReviews(filters = {}, page = 1, limit = 20) {
    try {
      const qs = new URLSearchParams({ page, limit });
      if (filters.status) qs.set('status', filters.status);
      if (filters.search) qs.set('search', filters.search);
      if (filters.min_rating) qs.set('min_rating', filters.min_rating);
      const resp = await window.API.get(`/api/admin/reviews?${qs}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('Reviews', e); return null; }
  },

  async updateReview(reviewId, data) {
    try {
      const resp = await window.API.put(`/api/admin/reviews/${encodeURIComponent(reviewId)}`, data);
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] updateReview failed:', e.message);
      throw e;
    }
  },


  // ---- Feed Sync Report & Bulk Publish ----

  /**
   * Get the latest feed sync report with summary and item details.
   * @param {object} filters - { import_run_id, action, priority, source, has_price_anomaly, page, limit }
   */
  async getSyncReport(filters = {}, signal = null) {
    try {
      if (signal?.aborted) return null;
      const params = new URLSearchParams();
      if (filters.import_run_id) params.set('import_run_id', filters.import_run_id);
      if (filters.action) params.set('action', filters.action);
      if (filters.priority) params.set('priority', filters.priority);
      if (filters.source) params.set('source', filters.source);
      if (filters.has_price_anomaly !== undefined) params.set('has_price_anomaly', filters.has_price_anomaly);
      params.set('page', filters.page || 1);
      params.set('limit', filters.limit || 50);
      const resp = await window.API.get(`/api/admin/sync-report?${params}`);
      return resp ?? null;
    } catch (e) {
      adminApiWarn('Failed to load sync report', e);
      return null;
    }
  },

  /**
   * Publish staged new products by SKU list.
   * @param {string[]} skus - Array of SKUs to publish
   */
  async bulkPublish(skus) {
    try {
      const resp = await window.API.post('/api/admin/bulk-publish', { skus });
      return resp?.data ?? null;
    } catch (e) {
      DebugLog.warn('[AdminAPI] bulkPublish failed:', e.message);
      throw e;
    }
  },

  // =========================================================================
  // Admin P1 — Resend invoice
  // =========================================================================
  async resendInvoice(orderId) {
    const resp = await window.API.post(`/api/admin/orders/${orderId}/resend-invoice`, {});
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Resend failed');
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — "Last invoice sent" for an order
  // -------------------------------------------------------------------------
  // TWO SEPARATE INVOICE SYSTEMS EXIST. Do not conflate them:
  //
  //   public.invoices    ONE row per ORDER (order_id, invoice_number "INV-2026-0128",
  //                      invoice_date, emailed_at). Auto-created at checkout. This is
  //                      what `resendInvoice` above emails, and the only one the
  //                      Orders page may read.
  //   admin_invoices     the standalone Invoicing page (/api/admin/invoices, integer
  //                      invoice_number, its own emailed_at/email_count). NOT this.
  //
  // Reading the wrong table shows a send date from an unrelated document.
  // =========================================================================

  // Columns verified against the live schema 2026-08-28. Selecting a column that
  // isn't there is a hard 400, so this list is deliberately short and checked —
  // `npm run probe:invoice-sent` re-checks it against production.
  ORDER_INVOICE_COLUMNS: 'id,order_id,invoice_number,invoice_date,emailed_at',

  // Upper bound on one page's note-event scan. Generous: 20 orders would have to
  // carry 500 notes between them to reach it. Hitting it sets `truncated`, which
  // the UI must surface rather than quietly under-count.
  SEND_EVENT_SCAN_LIMIT: 500,

  /**
   * Order-derived invoice rows for a page of orders, in ONE request per 50 ids.
   *
   * Returns { byOrderId: Map, failed: boolean } — the partial-ness is in the
   * RETURN VALUE, not just a console warning. A caller must be able to tell
   * "this order has no invoice row" apart from "we could not look it up";
   * collapsing those two into an empty map is the absence-as-zero bug this repo
   * has now shipped seven times (ERR-063/068/073/075/076/149/150).
   */
  async getOrderInvoicesByOrderIds(orderIds, signal = null) {
    const ids = [...new Set((orderIds || []).filter(Boolean).map(String))];
    const byOrderId = new Map();
    if (!ids.length) return { byOrderId, failed: false };

    let failed = false;
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const list = chunk.map(id => `"${id}"`).join(',');
      try {
        const rows = await supabaseREST(
          'GET',
          `invoices?select=${this.ORDER_INVOICE_COLUMNS}&order_id=in.(${encodeURIComponent(list)})`,
          null,
          signal,
        );
        for (const row of (rows || [])) {
          if (row?.order_id) byOrderId.set(String(row.order_id), row);
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        adminApiWarn('Failed to load order invoices', e);
        failed = true;   // LOUD: the caller renders a distinct "lookup failed" state
      }
    }
    return { byOrderId, failed };
  },

  /**
   * Invoice-send records WE wrote, for a page of orders, in one request.
   *
   * The backend's event endpoint only accepts type "note" (probed 2026-08-28:
   * POST with type "invoice_sent" → 400 `"type" must be [note]`), so a send is
   * stored as a note carrying the INVOICE_SENT_MARK sentinel. See recordInvoiceSend.
   */
  async getInvoiceSendEventsByOrderIds(orderIds, signal = null) {
    const ids = [...new Set((orderIds || []).filter(Boolean).map(String))];
    const byOrderId = new Map();
    if (!ids.length) return { byOrderId, failed: false, truncated: false };

    let failed = false;
    let truncated = false;
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const list = chunk.map(id => `"${id}"`).join(',');
      try {
        const rows = await supabaseREST(
          'GET',
          `order_events?select=order_id,type,payload,created_at`
            + `&order_id=in.(${encodeURIComponent(list)})`
            + `&type=eq.note&order=created_at.desc`
            + `&limit=${this.SEND_EVENT_SCAN_LIMIT}`,
          null,
          signal,
        );
        // A cap that is silently hit turns "3 recorded sends" into a number the
        // operator reads as complete when it isn't. Say so instead.
        if ((rows || []).length >= this.SEND_EVENT_SCAN_LIMIT) truncated = true;
        for (const row of (rows || [])) {
          if (!isInvoiceSendEvent(row)) continue;
          const key = String(row.order_id);
          // EVERY send, not just the newest — the list IS the feature. Rows
          // arrive created_at.desc, so each order's array is newest-first free.
          const bucket = byOrderId.get(key);
          if (bucket) bucket.push(row);
          else byOrderId.set(key, [row]);
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        adminApiWarn('Failed to load invoice send history', e);
        failed = true;
      }
    }
    return { byOrderId, failed, truncated };
  },

  /**
   * Record that an order's invoice email was just sent.
   *
   * Called ONLY after resendInvoice() resolves — never before, and never
   * optimistically. Throws on failure so the caller can tell the operator the
   * send happened but the date did not stick; a silent failure here shows a
   * green "sent" toast above a row that still reads "Not recorded".
   */
  async recordInvoiceSend(orderId, when = null) {
    const resp = await window.API.post(`/api/admin/orders/${orderId}/events`, {
      // type MUST be "note" — the backend validates against exactly [note].
      type: 'note',
      // THE BACKEND STORES `note` AND NOTHING ELSE. Read back on 2026-08-28, a
      // record written as {kind, at, note} came back as {note} alone: the extra
      // keys were silently dropped. That is why the sentinel lives in the note
      // TEXT — it is the only field proven to survive.
      //
      // `kind` is still written: it costs nothing and is read FIRST, so the day
      // the backend preserves payloads (or grows a real event type) no reader
      // changes. `at` is deliberately NOT written — a timestamp that never
      // arrives is worse than no timestamp, and a send's time is always the
      // event row's own `created_at`, which is the SERVER's clock rather than
      // whatever the admin's laptop thinks the time is.
      payload: { kind: INVOICE_SENT_KIND, note: `${INVOICE_SENT_MARK} Invoice email sent from the admin Orders page.` },
    });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not record the send');
    // The caller repaints from this, so return the same clock the reader will
    // use on the next load: the server's, when it tells us, else our own.
    return resp?.data?.created_at || resp?.data?.event?.created_at || when || new Date().toISOString();
  },

  // =========================================================================
  // Admin — Standalone Invoices (manual / order-sourced invoicing page)
  // ---------------------------------------------------------------------
  // Backend endpoints are NOT live yet — these follow the agreed contract so
  // the frontend is wired ahead of the backend handoff. Reads fail soft
  // (null + toast); writes throw so the page can surface a clean error.
  // The backend is the authority on invoice_number and the saved totals.
  // =========================================================================
  async listInvoices(filters = {}, page = 1, limit = 20) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.search) params.set('search', filters.search);
      if (filters.status) params.set('status', filters.status);
      if (filters.sort) params.set('sort', filters.sort);
      if (filters.order) params.set('order', filters.order);
      // Portal link, server-side since 2026-09-25 (BF-070 g): 'true' | 'false'.
      if (filters.linked === 'true' || filters.linked === 'false') params.set('linked', filters.linked);
      // strictQuery since 2026-09-25: an unknown param or value is a 400 that
      // RESOLVES as {ok:false}. null = "could not load", never an empty list.
      const resp = await window.API.get(`/api/admin/invoices?${params}`);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'The invoice list request was refused');
      return resp.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load invoices', e);
      return null;
    }
  },

  // Business accounts, for the invoice editor's portal-link picker and the
  // Business page's account list.
  //
  // `standalone_invoices.business_account_id` is a FK to business_accounts(id),
  // and that id is the ONE value that puts an invoice on a customer's /business
  // portal.
  //
  // ── THE 404 IS OVER, AND THE FIX THAT WAITED FOR IT WAS ITSELF BROKEN ─────
  //
  // `GET /api/admin/business/accounts` returned 404 from the day this function
  // was written until the backend shipped it with migration 165. This function
  // was written ready for that day — and it would not have worked, because it
  // asked for `?limit=200` and the endpoint caps `limit` at 100.
  //
  // Over-limit is a **400 VALIDATION_FAILED**, not a silent clamp (measured
  // 2026-09-06). js/api.js returns a 400 VALIDATION_FAILED as an ENVELOPE
  // rather than throwing, so `resp.data` was undefined, `rows` was not an
  // array, and this returned the device-local rows — the exact same value it
  // returned during the 404 years. No toast, no warning, no symptom: the
  // picker went on listing only accounts created in THIS browser while the
  // real list sat one working request away. See ERR-221.
  //
  // It also filtered the server rows for `status === 'approved'`, a value this
  // endpoint never returns — its vocabulary is active|suspended|closed, and
  // `?status=approved` is itself a 400. That filter would have dropped every
  // real row even after the limit was fixed. Two independent bugs, both of
  // which look exactly like "the endpoint isn't live yet".
  //
  // The lesson worth keeping: code written against an endpoint that does not
  // exist yet is UNTESTED code wearing a comment that says it is ready.
  //
  // THE PATH WAS WRONG UNTIL 2026-08-09 (ERR-152). This asked for
  // `/api/admin/business-accounts`, in a namespace the backend does not use —
  // every admin business route lives under the `/api/admin/business/` prefix.
  // (Written out rather than glob-punctuated on purpose: a literal slash-star in
  // a line comment opens a block comment as far as the test suite's source
  // stripper is concerned, and silently swallows the next 2.7kB of real code.)
  // The old comment
  // promised it would "light up the moment the endpoint ships"; it would not
  // have, ever, and nothing would have said so, because a guessed URL and a
  // correct-but-unshipped one produce the identical fail-soft null.
  //
  // `null` = "we don't know", which is NOT the same as `[]` = "there are no
  // business accounts", and the caller renders them differently.
  //
  // ── DEVICE ROWS ARE A FALLBACK NOW, NOT A MERGE ───────────────────────────
  //
  // They used to be concatenated onto a good server answer. That made sense
  // while the server could not answer at all; it does not now, because a
  // locally-recorded account that has since been CLOSED on the backend would
  // keep appearing in the picker forever, and two lists that can disagree is
  // worse than one list that can be briefly incomplete. So: a successful read
  // is the answer. Device rows are used only when we could not ask, and stay
  // tagged `_source: 'device'` so the caller can label them honestly.
  //
  // @returns {Promise<Array|null>} accounts, or null when unavailable
  async listBusinessAccounts() {
    const local = BusinessAccountRegistry.all().accounts
      .filter((a) => a.status !== 'closed')
      .map((a) => ({
        id: a.business_account_id,
        user_id: a.user_id,
        company_name: a.company_name,
        contact_email: a.contact_email,
        status: a.status,
        _source: 'device',
      }));
    try {
      const page = await this.listBusinessAccountsPage({ page: 1, limit: BUSINESS_ACCOUNT_PAGE_MAX });
      if (!page || !Array.isArray(page.accounts)) return local.length ? local : null;

      const rows = page.accounts.slice();
      // Page until the table is exhausted. The picker's whole job is "find the
      // account for this customer", and only a complete read can answer that
      // with a no — a first page that happens not to contain them is not an
      // answer (the ERR-151 shape, applied to pagination instead of filters).
      const totalPages = Number(page.pagination?.total_pages);
      if (Number.isFinite(totalPages) && totalPages > 1) {
        for (let p = 2; p <= Math.min(totalPages, BUSINESS_ACCOUNT_MAX_PAGES); p++) {
          const next = await this.listBusinessAccountsPage({ page: p, limit: BUSINESS_ACCOUNT_PAGE_MAX });
          if (!next || !Array.isArray(next.accounts)) break;
          rows.push(...next.accounts);
        }
      }
      // Closed accounts cannot receive an invoice, so they are not offered.
      // Suspended ones ARE — an invoice raised during a suspension is still
      // theirs, and hiding the account would look like the account was deleted.
      return rows.filter((r) => r && r.status !== 'closed');
    } catch (e) {
      adminApiWarn('Business accounts unavailable (portal linking is disabled)', e);
      return local.length ? local : null;
    }
  },

  /**
   * One page of `GET /api/admin/business/accounts` (backend migration 165).
   *
   * `limit` is capped at 100 and over-limit is a hard 400, so the cap is
   * enforced here rather than trusted to the caller — see the ERR-221 note
   * above for what happened the last time it was not.
   *
   * `status` must be one of active|suspended|closed. `approved` — the value
   * `/api/business/status` answers on the storefront — is a 400 here. Two
   * endpoints, two vocabularies; ACCOUNT_STATUSES in utils/contract-pricing.js
   * is the one that applies to this route.
   *
   * @returns {Promise<{accounts:Array, pagination:object|null}|null>} null = we could not ask
   */
  async listBusinessAccountsPage({ search, status, page = 1, limit = BUSINESS_ACCOUNT_PAGE_MAX } = {}) {
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(Math.min(Number(limit) || BUSINESS_ACCOUNT_PAGE_MAX, BUSINESS_ACCOUNT_PAGE_MAX)));
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      const resp = await window.API.get(`/api/admin/business/accounts?${params}`);
      const accounts = resp?.data?.accounts;
      if (!Array.isArray(accounts)) return null;
      return { accounts, pagination: resp?.data?.pagination ?? resp?.meta ?? null };
    } catch (e) {
      adminApiWarn('Business accounts', e);
      return null;
    }
  },

  /**
   * One business account (§4.2). 404s on an unknown id rather than answering
   * an empty object, so `null` here means "we could not read it" and an
   * explicit not-found is reported by the caller as a missing account.
   */
  async getBusinessAccount(id) {
    try {
      const resp = await window.API.get(`/api/admin/business/accounts/${encodeURIComponent(id)}`);
      if (resp && resp.ok === false) return null;
      return resp?.data?.account ?? null;
    } catch (e) {
      adminApiWarn('Business account', e);
      return null;
    }
  },

  // ─────────────────────────────────────────────────────────────────────────
  // BUSINESS ACCOUNTS — in-person upgrade (super_admin)
  // Contract: readfirst/business-one-click-upgrade-FE-handoff-aug2026.md
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Upgrade an existing customer to a Business account, in one call.
   *
   * THE RETURNED `id` IS UNRECOVERABLE. There is no GET for business accounts
   * and the 409 body carries no id, so this response is the only place it ever
   * appears. Callers MUST hand it to BusinessAccountRegistry.record() before
   * doing anything else, or PATCH becomes unreachable for that account forever.
   *
   * Throws with `.code` (CONFLICT | NOT_FOUND | VALIDATION_FAILED | …) and
   * `.details[]` — feed it to describeCreateError().
   *
   * @returns {Promise<{id:string, application_id:string}>}
   */
  async createBusinessAccount(payload) {
    const resp = await window.API.post('/api/admin/business/accounts', payload);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Could not upgrade this customer');
    return resp?.data ?? null;
  },

  /**
   * Manage an existing business account: credit_limit, net30_approved, status
   * (active | suspended | closed). Suspending/closing takes effect immediately.
   */
  async updateBusinessAccount(businessAccountId, patch) {
    const resp = await window.API.patch(
      `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}`,
      patch,
    );
    if (resp && resp.ok === false) throw invoiceError(resp, 'Could not update that business account');
    return resp?.data?.account ?? resp?.data ?? null;
  },

  // ─────────────────────────────────────────────────────────────────────────
  // CONTRACT PRICING — one account's own price for one product (super_admin)
  // Contract: readfirst/business-account-contract-pricing-FE-handoff-sep2026.md
  //
  // These responses carry `cost_price` and `net_margin_percent`. That matches
  // the existing policy on GET /admin/products, and it is one more reason the
  // surface is owner-gated in the UI as well as on the server.
  //
  // Reads fail soft to null (= "we could not ask"), writes throw. PUT and
  // DELETE are both inside the CORS allow-list — verified 2026-09-06,
  // `Access-Control-Allow-Methods: GET,POST,PUT,DELETE,OPTIONS`. PATCH is
  // still absent from that list, which is the BF-021 wall; nothing here uses
  // it, so nothing here inherits it.
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * This account's live contract prices (§4.3).
   *
   * Each row embeds `last_change`, so the table's "was → now" column costs no
   * second call per row — do not add one.
   */
  async listContractPrices(businessAccountId, { search, page = 1, limit = 25 } = {}) {
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(limit));
      if (search) params.set('search', search);
      const resp = await window.API.get(
        `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}/custom-prices?${params}`);
      if (!resp || resp.ok === false || !Array.isArray(resp?.data?.items)) return null;
      return {
        account: resp.data.account ?? null,
        items: resp.data.items,
        pagination: resp?.data?.pagination ?? resp?.meta ?? null,
      };
    } catch (e) {
      adminApiWarn('Contract prices', e);
      return null;
    }
  },

  /**
   * Catalogue search scoped to one account (§4.4). Active products only.
   *
   * Every hit carries `break_even_price` and `floor_price`, which is what lets
   * the price box warn WHILE THE OPERATOR TYPES with no round trip. Writes are
   * limited to 20/min; a validation round trip per keystroke would eat that
   * budget for no reason. Keep the guard rails local.
   */
  async searchAccountProducts(businessAccountId, { q, onlyPriced = false, page = 1, limit = 20 } = {}) {
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (onlyPriced) params.set('only_priced', 'true');
      params.set('page', String(page));
      params.set('limit', String(limit));
      const resp = await window.API.get(
        `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}/product-search?${params}`);
      if (!resp || resp.ok === false || !Array.isArray(resp?.data?.items)) return null;
      return { items: resp.data.items, pagination: resp?.data?.pagination ?? resp?.meta ?? null };
    } catch (e) {
      adminApiWarn('Product search', e);
      return null;
    }
  },

  /**
   * Set or update this account's price for one product (§4.5). Idempotent.
   *
   * `custom_price` is GST-INCLUSIVE — the same basis as the storefront price
   * and as `products.retail_price`. Sending an ex-GST figure here silently
   * undercharges by 15%, and nothing downstream would notice.
   *
   * THROWS on a below-cost refusal with `.code = 'PRICE_BELOW_COST'` and
   * `.evaluation` attached, so the caller can confirm and re-send the identical
   * body with `acknowledge_below_cost: true`. The refused request changes
   * nothing — the stored price is untouched.
   */
  async setContractPrice(businessAccountId, productId, body) {
    const resp = await window.API.put(
      `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}/custom-prices/${encodeURIComponent(productId)}`,
      body,
    );
    if (resp && resp.ok === false) throw contractPriceError(resp, 'Could not save that price');
    return resp?.data ?? null;
  },

  /**
   * Withdraw this account's price for one product (§4.7). The account
   * immediately reverts to list plus the ordinary volume ladder.
   *
   * 404 when the account has no price for that product, which makes a
   * double-click safe AND honest — it reports rather than pretending to
   * succeed. Callers read that through `isAlreadyRemoved()`.
   *
   * The optional `{notes}` body rides through `API.delete`'s options, which
   * request() spreads straight into fetch. Verified end-to-end by
   * `npm run probe:contract-pricing -- --live-write`; if the server ever
   * refuses a DELETE body, that probe fails rather than this silently dropping
   * the operator's reason for ending a contract.
   */
  async removeContractPrice(businessAccountId, productId, { notes } = {}) {
    const path = `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}/custom-prices/${encodeURIComponent(productId)}`;
    const options = {};
    const trimmed = String(notes ?? '').trim();
    if (trimmed) options.body = JSON.stringify({ notes: trimmed });
    const resp = await window.API.delete(path, options);
    if (resp && resp.ok === false) throw contractPriceError(resp, 'Could not remove that price');
    return resp?.data ?? null;
  },

  /**
   * The audit trail (§4.6), account-wide or narrowed to one product.
   *
   * Rows carry SNAPSHOT `sku` and `name` taken at the time of the change, and
   * no foreign key to `products` — so a later SKU rename, or deleting the
   * product entirely, cannot rewrite history. Render the row's own `sku`.
   */
  async listContractPriceHistory(businessAccountId, { productId, page = 1, limit = 50 } = {}) {
    try {
      const params = new URLSearchParams();
      if (productId) params.set('product_id', productId);
      params.set('page', String(page));
      params.set('limit', String(limit));
      const resp = await window.API.get(
        `/api/admin/business/accounts/${encodeURIComponent(businessAccountId)}/price-history?${params}`);
      if (!resp || resp.ok === false || !Array.isArray(resp?.data?.items)) return null;
      return { items: resp.data.items, pagination: resp?.data?.pagination ?? resp?.meta ?? null };
    } catch (e) {
      adminApiWarn('Price history', e);
      return null;
    }
  },

  /**
   * The business applications queue.
   *
   * ONLY `status` IS A REAL FILTER. The endpoint accepts `user_id=` and
   * `search=` and silently ignores both — verified 2026-08-09, a bogus user_id
   * returns the entire table. Sending either would hand the caller every row
   * while it believed it had one customer's. Match on user_id client-side with
   * matchApplications() instead; never widen this parameter list (ERR-151).
   *
   * Two live routes serve this with different envelopes — `/business/applications`
   * reports `data.pagination` (default limit 20), `/business-applications`
   * reports a top-level `meta` with `total_pages` (default limit 50). js/api.js
   * copies `meta` onto `data.pagination`, so read the normalised one and keep
   * `total` even when it is absent, because a missing total means "we cannot
   * tell if this page is the whole table".
   *
   * `limit` IS CAPPED AT 100 — 101 is a 400, not a silent clamp (verified
   * 2026-08-09). So this PAGES until it has the whole table, because the
   * question every caller actually asks is "does THIS customer have an
   * application", and only a complete read can answer no. Stopping at one page
   * would quietly turn every answer into "unknown" the day the queue passes 100.
   *
   * It stops at BUSINESS_APPLICATION_MAX_PAGES and returns what it has; the
   * shortfall is then visible as `applications.length < pagination.total`, which
   * matchApplications() reads as an incomplete read. Truncation is never
   * silent — see the page's "Showing the first N of M" note.
   *
   * @returns {Promise<{applications:Array, pagination:object|null}|null>} null when unreadable
   */
  async listBusinessApplications({ status = null, limit = 100 } = {}) {
    const perPage = Math.min(Math.max(1, Number(limit) || 100), BUSINESS_APPLICATION_PAGE_MAX);
    try {
      const collected = [];
      let pagination = null;
      for (let page = 1; page <= BUSINESS_APPLICATION_MAX_PAGES; page++) {
        const params = new URLSearchParams();
        params.set('page', page);
        params.set('limit', perPage);
        if (status) params.set('status', status);
        const resp = await window.API.get(`/api/admin/business/applications?${params}`);
        if (!resp || resp.ok === false) return page === 1 ? null : { applications: collected, pagination };
        const rows = resp?.data?.applications ?? (Array.isArray(resp?.data) ? resp.data : null);
        if (!Array.isArray(rows)) return page === 1 ? null : { applications: collected, pagination };
        pagination = resp?.data?.pagination ?? resp?.meta ?? pagination;
        collected.push(...rows);
        // An EMPTY page ends pagination — a short page does not necessarily
        // (ERR-134). Also stop once the reported total is covered.
        const total = pagination && Number(pagination.total);
        if (!rows.length) break;
        if (Number.isFinite(total) && collected.length >= total) break;
      }
      return { applications: collected, pagination };
    } catch (e) {
      adminApiWarn('Business applications unavailable', e);
      return null;
    }
  },

  async getInvoice(invoiceId) {
    try {
      const resp = await window.API.get(`/api/admin/invoices/${encodeURIComponent(invoiceId)}`);
      return resp?.data?.invoice ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load invoice', e);
      return null;
    }
  },

  // Suggested next invoice number for a new draft (auto-filled but editable).
  // Uses max(existing invoice_number) + 1 so deleting the most recent invoice
  // frees its number for reuse (owner preference — the backend's /next-number
  // counter is monotonic and does NOT roll back on delete). Falls back to that
  // peek endpoint only if the list can't be read. Read-soft: null => left blank.
  async nextInvoiceNumber() {
    try {
      const data = await this.listInvoices({ sort: 'invoice_number', order: 'desc' }, 1, 50);
      const rows = data?.invoices ?? data?.items ?? (Array.isArray(data) ? data : []);
      if (rows.length) {
        const max = rows.reduce((m, r) => Math.max(m, Number(r?.invoice_number) || 0), 0);
        if (max > 0) return max + 1;
      }
      // No invoices yet — let the backend supply the series start below.
    } catch (e) { adminApiWarn('Next invoice number (max+1) failed', e); }
    try {
      const resp = await window.API.get('/api/admin/invoices/next-number');
      const n = resp?.data?.next ?? resp?.data?.invoice_number ?? resp?.data;
      if (n != null && Number.isFinite(Number(n))) return Number(n);
    } catch (e) { adminApiWarn('Next invoice number lookup failed', e); }
    return null;
  },

  /**
   * Price an in-progress invoice: courier options + the per-line volume ladder.
   *
   * READ-ONLY. `POST /api/admin/invoices/quote` writes nothing, so this is safe
   * to call on every debounced edit; the budget is 60/min per operator, roomier
   * than the 30/min invoice reads.
   *
   * Returns a DISCRIMINATED result rather than the house `null`-on-failure,
   * because the caller has to tell three outcomes apart and say which one it is:
   * a real answer, "we hit the rate limit — keep the last quote", and "the rates
   * are unreadable — type the freight yourself". Collapsing them to null would
   * paint an empty dropdown, which reads as "there are no shipping options"
   * (the absence-as-zero shape this codebase keeps being bitten by).
   *
   * NB there is no abort path: API.request() builds its own AbortController and
   * overwrites any signal a caller passes in `fetchOptions`, so a stale in-flight
   * quote is discarded by the caller's sequence guard instead.
   *
   * @param {object} body {line_items:[{product_code,description,quantity,unit_cost_excl_gst?}], delivery?}
   * @returns {Promise<{ok:true,data:object}|{ok:false,code:string,retryAfter?:number}>}
   */
  async quoteInvoice(body) {
    try {
      const resp = await window.API.post('/api/admin/invoices/quote', body);
      if (resp && resp.ok === false) {
        // 429 / 401 / 403 / 404 / 5xx come back as envelopes, not throws.
        return { ok: false, code: resp.code || 'ERROR', retryAfter: resp.retry_after ?? null };
      }
      const data = resp?.data ?? null;
      if (!data) return { ok: false, code: 'EMPTY' };
      return { ok: true, data };
    } catch (e) {
      // A plain 400 throws. It is still not worth a toast — the operator is very
      // likely mid-typing a code — so warn to the debug log and let the caller
      // keep whatever it last had.
      adminApiWarn('Invoice quote unavailable', e);
      return { ok: false, code: e?.code || 'ERROR' };
    }
  },

  // Backend assigns the next invoice_number in series and returns the
  // authoritative subtotal/gst/total on the saved record.
  async createInvoice(payload) {
    const resp = await window.API.post('/api/admin/invoices', payload);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Create invoice failed');
    return withInvoiceWarnings(resp);
  },

  async updateInvoice(invoiceId, payload) {
    const resp = await window.API.put(`/api/admin/invoices/${encodeURIComponent(invoiceId)}`, payload);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Update invoice failed');
    return withInvoiceWarnings(resp);
  },

  async voidInvoice(invoiceId) {
    const resp = await window.API.post(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/void`, {});
    if (resp && resp.ok === false) throw invoiceError(resp, 'Void invoice failed');
    // A void whose sales-record cancel failed still answers 200, WITH
    // data.warnings (SALES_RECORD_NOT_CANCELLED) — the same shape create/update use.
    return withInvoiceWarnings(resp);
  },

  // Flip an invoice's internal status from the list toggle, without re-sending
  // the whole invoice body (that's updateInvoice's job).
  //
  // ERR-131: this used to POST /api/admin/invoices/:id/paid — a route that was
  // specced but NEVER built, so every flip 404'd and the slider silently sprang
  // back. The real route is PATCH /:id/status.
  //
  // Returns the full re-serialised invoice, and the caller must re-render from
  // ITS status rather than from the optimistic checkbox state.
  async setInvoiceStatus(invoiceId, status) {
    if (!INVOICE_STATUSES.includes(status)) {
      // Fail here rather than let the backend 400 — the only way to reach this
      // is a coding mistake, and 'void' in particular has a different route.
      const err = new Error(`Invalid invoice status "${status}" — use voidInvoice() to void an invoice.`);
      err.code = 'VALIDATION_FAILED';
      throw err;
    }
    const resp = await window.API.patch(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/status`, { status });
    if (resp && resp.ok === false) throw invoiceError(resp, 'Update invoice status failed');
    return resp?.data?.invoice ?? resp?.data ?? null;
  },

  // Per-invoice send log — every time the PDF was emailed, newest first.
  //
  // Read-soft like every other read, BUT the null it returns on failure is
  // load-bearing: `null` means "we could not find out", `{count:0, emails:[]}`
  // means "the backend says it has never been sent". Collapsing those two would
  // print "never emailed" over a read error, which is how an operator double-
  // sends an invoice (ERR-063/068/073 family).
  async listInvoiceEmails(invoiceId) {
    try {
      const resp = await window.API.get(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/emails`);
      const d = resp?.data;
      if (!d) return null;
      return {
        count: Number(d.count) || 0,
        emails: Array.isArray(d.emails) ? d.emails : [],
      };
    } catch (e) {
      adminApiWarn('Load invoice send history', e);
      return null;
    }
  },

  // Hard-delete (permanent removal) — for operator cleanup of test/erroneous
  // invoices. Normal lifecycle is void (kept for records). Backend route
  // DELETE /api/admin/invoices/:id is LIVE (probed 401, not 404, 2026-07-31), so a
  // 404 from here means the invoice is gone — not that the route is unbuilt (ERR-138).
  async deleteInvoice(invoiceId) {
    const resp = await window.API.delete(`/api/admin/invoices/${encodeURIComponent(invoiceId)}`);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Delete invoice failed');
    return resp?.data ?? null;
  },

  // Email the invoice PDF to the customer. Optional message = { to, subject, body }
  // from the composer; when omitted (empty {}) the backend uses its default template
  // and the invoice's stored customer email (backward compatible).
  async emailInvoice(invoiceId, message) {
    const resp = await window.API.post(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/email`, message || {});
    if (resp && resp.ok === false) throw invoiceError(resp, 'Email invoice failed');
    return resp?.data ?? null;
  },

  // Upload the frontend-rendered PDF so the backend stores it and serves/emails THAT
  // exact file (single source of truth = the frontend layout). pdfBase64 is the raw
  // base64 (no data: prefix). Backend endpoint is pending — a 404 is expected until
  // it ships, and the caller swallows the error so saves never break.
  async uploadInvoicePdf(invoiceId, pdfBase64, filename) {
    const resp = await window.API.post(`/api/admin/invoices/${encodeURIComponent(invoiceId)}/pdf`, { pdf_base64: pdfBase64, filename });
    if (resp && resp.ok === false) throw invoiceError(resp, 'Upload invoice PDF failed');
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — Quick Orders (phone / walk-in order register)
  // =========================================================================
  // Deliberately separate from website Orders. Reads fail soft (return null so
  // the page degrades to an empty list); writes throw so the editor can surface
  // the backend message. All routes 404 until the backend ships them — contract
  // in readfirst/quick-orders-backend-jul2026.md.
  async listQuickOrders(filters = {}, page = 1, limit = 20) {
    try {
      const params = new URLSearchParams();
      params.set('page', page);
      params.set('limit', limit);
      if (filters.search) params.set('search', filters.search);
      if (filters.sort) params.set('sort', filters.sort);
      if (filters.order) params.set('order', filters.order);
      const resp = await window.API.get(`/api/admin/quick-orders?${params}`);
      return resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load quick orders', e);
      return null;
    }
  },

  async getQuickOrder(quickOrderId) {
    try {
      const resp = await window.API.get(`/api/admin/quick-orders/${encodeURIComponent(quickOrderId)}`);
      return resp?.data?.quick_order ?? resp?.data ?? null;
    } catch (e) {
      adminApiWarn('Failed to load quick order', e);
      return null;
    }
  },

  // A quick order materialises a REAL order, and its line codes are validated
  // against products.sku at the write boundary (ERR-071). So its writes must speak
  // the same envelope as the invoice writes above: invoiceError() attaches err.code
  // + err.details, which is what lets the page pin a 400 VALIDATION_FAILED's
  // unresolved lines inline (and kills the [object Object] risk when resp.error is
  // an object rather than a string).
  async createQuickOrder(payload) {
    const resp = await window.API.post('/api/admin/quick-orders', payload);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Create quick order failed');
    return resp?.data?.quick_order ?? resp?.data ?? null;
  },

  async updateQuickOrder(quickOrderId, payload) {
    const resp = await window.API.put(`/api/admin/quick-orders/${encodeURIComponent(quickOrderId)}`, payload);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Update quick order failed');
    return resp?.data?.quick_order ?? resp?.data ?? null;
  },

  // ── Quick-order OUTCOME — the commercial result, including the quotes we lost ──
  //
  // data-tracking-capture-fe-handoff-aug2026 §2.2. Deliberately separate from
  // `status` (open|invoiced|cancelled), which drives set_quick_order_status() and
  // the invoice bridge: outcome is a commercial annotation and must not be able to
  // disturb that flow. So this NEVER routes through updateQuickOrder().
  //
  // BF-021 IS CLOSED — this call reaches the server (verified 2026-09-16).
  //
  // It used to be unreachable from a browser. From 2026-07-30 the API answered a
  // PATCH preflight with `Access-Control-Allow-Methods: GET,POST,PUT,DELETE,
  // OPTIONS` — no PATCH — so Chrome killed the request before it was sent and
  // fetch() rejected with a bare TypeError. Six weeks, invisible to every curl
  // and every server-side test, because a method missing from that list is one
  // the BROWSER refuses to send. That was BF-021, the same one-line backend
  // change ERR-131 and ERR-188 waited on.
  //
  // The backend shipped it 2026-09-10. Re-measured on the wire 2026-09-16:
  //
  //   OPTIONS /api/admin/quick-orders/:id/outcome  (Request-Method: PATCH)
  //     → GET,POST,PUT,PATCH,DELETE,OPTIONS
  //   …and asking for BOGUSVERB returns the SAME list unchanged, so this is a
  //     real static allow-list and not a preflight echoing what it is asked
  //     (ERR-223: a preflight 204s whatever you ask ⇒ curl cannot adjudicate it).
  //
  // `probe:data-capture` §1 now asserts PATCH is present as a HARD check, in the
  // opposite direction to the one it used to make. The route itself was always
  // live and correct (measured 2026-08-31: an invalid enum answers
  // `400 "outcome" must be one of [won, lost, pending, null]`, a valid one
  // answers `404 Quick order not found` — so it validates and looks up).
  //
  // ⚠️ `quick_orders` IS STILL EMPTY IN PRODUCTION, so this path has never been
  // exercised against a real row. Working transport is not the same as proven
  // behaviour — a skip is not a pass.
  //
  // AND THERE IS NO FALLBACK VERB. Every permitted alternative was probed:
  //   POST /:id/outcome                → 404 Endpoint not found
  //   PUT  /:id/outcome                → 404 Endpoint not found
  //   PUT  /:id  {outcome}             → 400 "A status is required for a
  //                                      status-only update"  (it is a status
  //                                      route; it does not carry outcome)
  //   PUT  /:id  {status, outcome}     → reaches the row lookup, i.e. `outcome`
  //                                      is neither validated nor rejected —
  //                                      which is the ERR-151 decoy signature.
  //                                      A write we cannot prove landed is worse
  //                                      than one that visibly did not.
  //   X-HTTP-Method-Override           → not on Access-Control-Allow-Headers.
  //
  // So the invoice pattern's PATCH→PUT fallback (setStatusWithFallback) has
  // nothing to fall back TO here, and inventing one would write the operator's
  // "lost to a competitor at $38.90" into a void while showing a success toast.
  // So the page attempts PATCH and nothing else — and the `transportBlocked`
  // branch below KEEPS ITS JOB while losing its diagnosis. A bare TypeError now
  // means a genuine network failure rather than a refused preflight, and the one
  // thing an operator needs to know about either is that NOTHING WAS WRITTEN.
  // It must never say "not available yet": that sentence is what made ERR-131
  // invisible for a month, over a route that was answering 401 the whole time.
  QUICK_ORDER_OUTCOMES: Object.freeze(['won', 'lost', 'pending']),
  QUICK_ORDER_REASONS_LOST: Object.freeze([
    'price', 'availability', 'delivery_time', 'competitor',
    'no_response', 'changed_requirements', 'other',
  ]),

  /**
   * PATCH /api/admin/quick-orders/:id/outcome
   *
   * @param {string} quickOrderId  UUID (the route validates `id` as a GUID).
   * @param {object} patch  Any of outcome / reason_lost / discount_offered /
   *   competitor_price / final_negotiated_price. An omitted field keeps its
   *   value; an explicit `null` clears one — so `null` is meaningful here and
   *   must NOT be stripped as if it were absent.
   * @returns {Promise<object|null>} the updated record.
   * @throws  err.code / err.details on a coded rejection; err.transportBlocked
   *   is true when the browser never got to ask (BF-021).
   */
  async setQuickOrderOutcome(quickOrderId, patch) {
    const body = patch && typeof patch === 'object' ? patch : {};

    // Validate client-side the way setInvoiceStatus does, so a typo is caught
    // here rather than becoming an opaque 400 — and so the two enums have
    // exactly one definition on the frontend.
    if ('outcome' in body && body.outcome !== null
        && this.QUICK_ORDER_OUTCOMES.indexOf(body.outcome) === -1) {
      throw new Error(`Unsupported outcome: ${body.outcome}`);
    }
    if ('reason_lost' in body && body.reason_lost !== null
        && this.QUICK_ORDER_REASONS_LOST.indexOf(body.reason_lost) === -1) {
      throw new Error(`Unsupported reason_lost: ${body.reason_lost}`);
    }
    // The backend 400s on a reason_lost that is not accompanied by outcome
    // 'lost'. Refusing it here keeps the rule in one sentence on the screen
    // instead of a round-trip later.
    if (body.reason_lost != null && body.outcome !== 'lost') {
      throw new Error('reason_lost is only valid when the outcome is "lost"');
    }

    let resp;
    try {
      resp = await window.API.patch(
        `/api/admin/quick-orders/${encodeURIComponent(quickOrderId)}/outcome`,
        body,
      );
    } catch (e) {
      // A THROWN error here is a bare transport failure — no status, no code,
      // because the browser refused to send it (BF-021) or the network dropped.
      // Distinguished from a coded rejection, which comes back as an envelope.
      const err = new Error('Could not reach the quick-order outcome endpoint');
      err.transportBlocked = true;
      err.cause = e;
      throw err;
    }
    if (resp && resp.ok === false) {
      // The server answered. Never retry a coded rejection through another
      // route — that is trying to talk it out of an answer it already gave.
      throw invoiceError(resp, 'Update quick order outcome failed');
    }
    return resp?.data?.quick_order ?? resp?.data ?? null;
  },

  async deleteQuickOrder(quickOrderId) {
    const resp = await window.API.delete(`/api/admin/quick-orders/${encodeURIComponent(quickOrderId)}`);
    if (resp && resp.ok === false) throw invoiceError(resp, 'Delete quick order failed');
    return resp?.data ?? null;
  },

  // Backend-rendered PDF — returns a Blob object URL (mirrors
  // getInvoicePreviewUrl). The page falls back to client-side jsPDF when this
  // endpoint can't be reached. GET /:id/pdf answers 401 (probed 2026-07-31), so it
  // IS live — treat a 404 here as "this invoice has no stored PDF", not as an
  // unbuilt route (ERR-138).
  async downloadInvoicePdf(invoiceId) {
    const token = window.Auth?.session?.access_token;
    if (!token) throw new Error('Not authenticated');
    const resp = await fetch(`${Config.API_URL}/api/admin/invoices/${encodeURIComponent(invoiceId)}/pdf`, {
      credentials: 'omit',
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!resp.ok) throw Object.assign(new Error(`Invoice PDF fetch failed: ${resp.status}`), { status: resp.status });
    const blob = await resp.blob();
    return URL.createObjectURL(blob);
  },

  // =========================================================================
  // Admin — Shipping rates CRUD
  // =========================================================================
  async getShippingRates() {
    const resp = await window.API.get('/api/admin/shipping/rates');
    return resp?.data ?? null;
  },
  async createShippingRate(payload) {
    const resp = await window.API.post('/api/admin/shipping/rates', payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Create failed');
    return resp?.data ?? null;
  },
  async updateShippingRate(id, payload) {
    const resp = await window.API.put(`/api/admin/shipping/rates/${id}`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update failed');
    return resp?.data ?? null;
  },
  async deleteShippingRate(id) {
    const resp = await window.API.delete(`/api/admin/shipping/rates/${id}`);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Delete failed');
    return true;
  },

  // =========================================================================
  // Admin — Limited-unit sale of our own stock (pages/china-stock.js, ERR-427)
  // =========================================================================
  async previewSalePools(payload) {
    const resp = await window.API.post('/api/admin/sale-pools/preview', payload);
    if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'Preview failed');
    return resp.data ?? null;
  },
  /** Adds units: sending the same rows twice doubles them. */
  async applySalePools(rows) {
    const resp = await window.API.post('/api/admin/sale-pools/apply', { confirm: true, rows });
    if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'Save failed');
    return resp.data ?? null;
  },
  async getSalePools() {
    const resp = await window.API.get('/api/admin/sale-pools?include_ended=true');
    if (!resp || resp.ok === false || !Array.isArray(resp.data?.pools)) throw errorFromEnvelope(resp, 'Load failed');
    return resp.data;
  },
  /** Sets the price and the count (it does not add). Refused when the count moved. */
  async correctSalePool(productId, { sale_price, remaining, expected_remaining }) {
    const resp = await window.API.post(`/api/admin/sale-pools/${encodeURIComponent(productId)}`, { sale_price, remaining, expected_remaining });
    if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'Save failed');
    return resp.data ?? null;
  },
  async endSalePool(productId) {
    const resp = await window.API.delete(`/api/admin/sale-pools/${encodeURIComponent(productId)}`);
    if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'End sale failed');
    return resp.data ?? null;
  },

  // =========================================================================
  // Admin — Promotions CRUD (coupon codes)
  // =========================================================================
  async getPromotions(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const resp = await window.API.get(`/api/admin/promotions${qs ? '?' + qs : ''}`);
    return resp?.data ?? null;
  },
  async createPromotion(payload) {
    const resp = await window.API.post('/api/admin/promotions', payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Create failed');
    return resp?.data ?? null;
  },
  async updatePromotion(id, payload) {
    const resp = await window.API.put(`/api/admin/promotions/${id}`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update failed');
    return resp?.data ?? null;
  },
  async deletePromotion(id) {
    const resp = await window.API.delete(`/api/admin/promotions/${id}`);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Delete failed');
    return true;
  },

  // =========================================================================
  // Admin — Coupons CRUD (/api/admin/coupons)
  // =========================================================================
  async getCoupons(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const resp = await window.API.get(`/api/admin/coupons${qs ? '?' + qs : ''}`);
    return resp?.data ?? null;
  },
  async createCoupon(payload) {
    const resp = await window.API.post('/api/admin/coupons', payload);
    if (resp && resp.ok === false) {
      const err = new Error(resp.error?.message || resp.error || 'Create failed');
      err.code = resp.error?.code;
      err.details = resp.error?.details;
      throw err;
    }
    return resp?.data ?? null;
  },
  async updateCoupon(id, payload) {
    const resp = await window.API.put(`/api/admin/coupons/${id}`, payload);
    if (resp && resp.ok === false) {
      const err = new Error(resp.error?.message || resp.error || 'Update failed');
      err.code = resp.error?.code;
      err.details = resp.error?.details;
      throw err;
    }
    return resp?.data ?? null;
  },
  async deleteCoupon(id, permanent = false) {
    const qs = permanent ? '?permanent=true' : '';
    const resp = await window.API.delete(`/api/admin/coupons/${id}${qs}`);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Delete failed');
    return true;
  },
  async getCouponLogs(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const resp = await window.API.get(`/api/admin/coupons/logs${qs ? '?' + qs : ''}`);
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — Abuse detection
  // =========================================================================
  async getAbuseFlags(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const resp = await window.API.get(`/api/admin/abuse/flags${qs ? '?' + qs : ''}`);
    return resp?.data ?? null;
  },
  async resolveAbuseFlag(id, notes = '') {
    const resp = await window.API.put(`/api/admin/abuse/flags/${id}/resolve`, { notes });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Resolve failed');
    return resp?.data ?? null;
  },
  async getCouponSignals(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const resp = await window.API.get(`/api/admin/abuse/coupon-signals${qs ? '?' + qs : ''}`);
    return resp?.data ?? null;
  },
  async getBlockedDomains() {
    const resp = await window.API.get('/api/admin/abuse/blocked-domains');
    return resp?.data ?? null;
  },
  async addBlockedDomain(domain, reason = '') {
    const resp = await window.API.post('/api/admin/abuse/blocked-domains', { domain, reason });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Block failed');
    return resp?.data ?? null;
  },
  async removeBlockedDomain(id) {
    const resp = await window.API.delete(`/api/admin/abuse/blocked-domains/${id}`);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Unblock failed');
    return true;
  },

  // =========================================================================
  // Admin — Customer segments + campaign email
  // =========================================================================
  async getSegments() {
    const resp = await window.API.get('/api/admin/segments');
    return resp?.data ?? null;
  },
  async createSegment(payload) {
    const resp = await window.API.post('/api/admin/segments', payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Create failed');
    return resp?.data ?? null;
  },
  async updateSegment(segmentId, payload) {
    const resp = await window.API.put(`/api/admin/segments/${segmentId}`, payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update failed');
    return resp?.data ?? null;
  },
  async assignSegmentUsers(segmentId, userIds) {
    const resp = await window.API.post(`/api/admin/segments/${segmentId}/users`, { user_ids: userIds });
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Assign failed');
    return resp?.data ?? null;
  },
  async sendAnnouncement(payload) {
    const resp = await window.API.post('/api/admin/email/send-announcement', payload);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Send failed');
    return resp?.data ?? null;
  },
  // GET the progress_url the 202 returned, or build it from { email_type, subject }.
  async getAnnouncementProgress(progressUrlOrParams) {
    const base = '/api/admin/email/send-announcement/progress';
    const u = typeof progressUrlOrParams === 'string' ? progressUrlOrParams
      : `${base}?${new URLSearchParams({ email_type: progressUrlOrParams?.email_type || '', subject: progressUrlOrParams?.subject || '' })}`;
    // Only ever our own progress route: the URL came from a server response.
    if (!u.startsWith(base)) throw new Error('Bad progress URL');
    const resp = await window.API.get(u);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not read send progress');
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — Recovery & data-integrity
  // =========================================================================
  async getRecoveryHealth() {
    const resp = await window.API.get('/api/admin/recovery/health-check');
    return resp?.data ?? null;
  },
  async runDataIntegrityAudit() {
    const resp = await window.API.get('/api/admin/recovery/data-integrity-audit');
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Audit failed');
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — Price Monitor
  // =========================================================================
  priceMonitor: {
    async getScrapeStatus() {
      try {
        const resp = await window.API.get('/api/admin/price-monitor/scrape-status');
        return resp?.data ?? null;
      } catch (e) {
        adminApiWarn('Load scrape status', e);
        return null;
      }
    },
    async getProducts({ page = 1, limit = 25, search, brand, source, sort, margin_alert, out_of_stock_cheapest } = {}) {
      try {
        const p = new URLSearchParams();
        p.set('page', page);
        p.set('limit', Math.min(Number(limit) || 25, 200));
        if (search) p.set('search', search);
        if (brand) p.set('brand', brand);
        if (source) p.set('source', source);
        if (sort) p.set('sort', sort);
        if (margin_alert) p.set('margin_alert', 'true');
        if (out_of_stock_cheapest) p.set('out_of_stock_cheapest', 'true');
        const resp = await window.API.get(`/api/admin/price-monitor/products?${p}`);
        return resp ?? null;
      } catch (e) {
        adminApiWarn('Load price monitor products', e);
        return null;
      }
    },
    async bulkAction({ action, product_ids, undercut_amount }) {
      const payload = { action, product_ids };
      if (undercut_amount != null) payload.undercut_amount = undercut_amount;
      const resp = await window.API.post('/api/admin/price-monitor/bulk-action', payload);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Bulk action failed');
      return resp?.data ?? null;
    },
    async updatePrice(sku, target_price) {
      const resp = await window.API.post('/api/admin/price-monitor/update-price', { sku, target_price });
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Update failed');
      return resp?.data ?? null;
    },
    async generateExport() {
      const resp = await window.API.post('/api/admin/price-monitor/exports/generate', {});
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Generate failed');
      return resp?.data ?? null;
    },
    async listExports() {
      try {
        const resp = await window.API.get('/api/admin/price-monitor/exports');
        return resp?.data ?? [];
      } catch (e) {
        adminApiWarn('List exports', e);
        return [];
      }
    },
    async downloadExport(filename) {
      const token = window.Auth?.session?.access_token;
      const url = `${Config.API_URL}/api/admin/price-monitor/export/${encodeURIComponent(filename)}`;
      const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!resp.ok) throw new Error(`Download failed: ${resp.status}`);
      const blob = await resp.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  },

  // =========================================================================
  // Admin — Supplier price comparison  (pages/supplier-prices.js, ERR-190)
  //
  // Every read here pulls EVERY page rather than one, and that is deliberate.
  //
  // Measured against production 2026-08-31: `supplier=`, `stale=`,
  // `exclude_stale=`, `fresh_only=` on /compare and `reason=` on /unmatched are
  // all DECOYS — accepted, ignored, full result set returned (the ERR-151
  // family). So the two filters this feature is FOR — "is the cheapest price
  // current?" and "show me only the ~26 rows that need a decision" — cannot be
  // asked of the server. Filtering one server page client-side instead would
  // render an empty tab (both `ambiguous` rows sit past the first page of 50),
  // which is a filter that silently finds nothing.
  //
  // The volume makes it cheap: 172 rows for coverage=multi (1 request at
  // limit=200), 610 for `all` (4), 345 for unmatched (2). `limit` is capped at
  // 200 server-side — 201 is a hard 400.
  //
  // A page that fails sets `complete: false` and the caller MUST render that.
  // A short list that looks like a whole list is how a total silently shrinks.
  // =========================================================================
  supplierOffers: {
    /** Server-side max. 201 is a 400, so this is a contract, not a preference. */
    PAGE_LIMIT: 200,
    /** Guard against an endless loop if `has_next` were ever wrong. 4 pages covers `all`. */
    MAX_PAGES: 12,

    _query(params = {}, allowed = []) {
      const p = new URLSearchParams();
      for (const key of allowed) {
        const v = params[key];
        if (v === undefined || v === null || v === '') continue;
        p.set(key, String(v));
      }
      return p;
    },

    /**
     * Every comparison row for these filters, plus the feed-level supplier list.
     *
     * @returns {{rows:Array, suppliers:Array, meta:Object|null, pagesFetched:number,
     *            complete:boolean, expected:number|null}}
     *   `complete:false` means at least one page did not come back. `rows` is then
     *   a PARTIAL set and every total derived from it is a floor, not a figure.
     */
    async compareAll(params = {}, { isStale } = {}) {
      const base = this._query(params, [
        'coverage', 'brand', 'product_type', 'search', 'min_saving', 'sort', 'include_inactive',
      ]);
      const rows = [];
      let suppliers = [];
      let meta = null;
      let expected = null;
      let pagesFetched = 0;
      let complete = true;

      for (let page = 1; page <= this.MAX_PAGES; page++) {
        // Between-pages bail-out. See the header note: a caller's AbortSignal is
        // DROPPED by API.request(), so a `signal` option here would be an off
        // switch. Stopping before the NEXT request is what we can actually do.
        if (typeof isStale === 'function' && isStale()) { complete = false; break; }
        const q = new URLSearchParams(base);
        q.set('page', String(page));
        q.set('limit', String(this.PAGE_LIMIT));
        let resp;
        try {
          resp = await window.API.get(`/api/admin/supplier-offers/compare?${q}`);
        } catch (e) {
          adminApiWarn('Load supplier comparison', e);
          complete = false;
          break;
        }
        if (!resp || resp.ok === false || !resp.data) {
          // A refusal and an outage are both "no answer" here; either way the set
          // we hold is short, and saying so is the whole job.
          adminApiWarn('Load supplier comparison', new Error(
            (resp && (resp.error?.message || resp.error)) || 'no response'));
          complete = false;
          break;
        }
        pagesFetched++;
        const batch = Array.isArray(resp.data.comparisons) ? resp.data.comparisons : [];
        rows.push(...batch);
        // The feed-freshness list is identical on every page and — measured — is
        // still populated when `comparisons` is empty, so the header strip
        // survives a filter that matches nothing.
        if (Array.isArray(resp.data.suppliers) && resp.data.suppliers.length) {
          suppliers = resp.data.suppliers;
        }
        if (resp.meta) meta = resp.meta;
        const pg = resp.meta && resp.meta.pagination;
        if (pg && Number.isFinite(Number(pg.total))) expected = Number(pg.total);
        if (!pg || !pg.has_next) break;
        if (page === this.MAX_PAGES) complete = false; // ran out of pages before the server did
      }

      // The server's own total is the check on our walk. If it says 172 and we
      // hold 40, `complete` must not stay true just because no request threw.
      if (complete && expected !== null && rows.length !== expected) complete = false;

      return { rows, suppliers, meta, pagesFetched, complete, expected };
    },

    /**
     * Every unmatched supplier line for these filters.
     *
     * `meta.by_reason` IS server-computed and — measured — does respect
     * `supplier=` and `search=`, so it is trustworthy as a count. What it cannot
     * do is return only those rows; that partition happens client-side, over the
     * whole set this returns.
     */
    async unmatchedAll(params = {}, { isStale } = {}) {
      const base = this._query(params, ['supplier', 'search']);
      const rows = [];
      let meta = null;
      let expected = null;
      let pagesFetched = 0;
      let complete = true;

      for (let page = 1; page <= this.MAX_PAGES; page++) {
        if (typeof isStale === 'function' && isStale()) { complete = false; break; }
        const q = new URLSearchParams(base);
        q.set('page', String(page));
        q.set('limit', String(this.PAGE_LIMIT));
        let resp;
        try {
          resp = await window.API.get(`/api/admin/supplier-offers/unmatched?${q}`);
        } catch (e) {
          adminApiWarn('Load unmatched supplier lines', e);
          complete = false;
          break;
        }
        if (!resp || resp.ok === false || !resp.data) {
          adminApiWarn('Load unmatched supplier lines', new Error(
            (resp && (resp.error?.message || resp.error)) || 'no response'));
          complete = false;
          break;
        }
        pagesFetched++;
        const batch = Array.isArray(resp.data.unmatched) ? resp.data.unmatched : [];
        rows.push(...batch);
        if (resp.meta) meta = resp.meta;
        const pg = resp.meta && resp.meta.pagination;
        if (pg && Number.isFinite(Number(pg.total))) expected = Number(pg.total);
        if (!pg || !pg.has_next) break;
        if (page === this.MAX_PAGES) complete = false;
      }

      if (complete && expected !== null && rows.length !== expected) complete = false;

      return { rows, meta, pagesFetched, complete, expected };
    },

    /**
     * Pin a supplier line to a product. Applies immediately and is re-applied on
     * every future import, so this is a durable write, not a view preference.
     *
     * Build the body with `mapPayload()` from utils/supplier-offers.js — it
     * refuses the both-ids case locally that the server refuses with a 400.
     */
    async map(payload) {
      const resp = await window.API.post('/api/admin/supplier-offers/map', payload);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not map that supplier line');
      return resp?.data ?? null;
    },

    /**
     * Remove a pin and let automatic matching decide again. The id comes from
     * map()'s response or, since 2026-09-21, from mappings() below (ERR-286).
     */
    async unmap(id) {
      const resp = await window.API.delete(`/api/admin/supplier-offers/map/${encodeURIComponent(id)}`);
      if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Could not undo that mapping');
      return resp?.data ?? null;
    },

    /**
     * Every manual pin, paginated (backend Ask 4, live 2026-09-21). strictQuery:
     * only page / limit / supplier / search are sent — an unknown param is a 400.
     * Throws on failure: an empty list and a failed read must not look alike.
     */
    async mappings({ page = 1, limit = 50, supplier = '', search = '' } = {}) {
      const q = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (supplier) q.set('supplier', supplier);
      if (search) q.set('search', search);
      const resp = await window.API.get(`/api/admin/supplier-offers/mappings?${q}`);
      if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'Could not load the mappings');
      return { rows: resp.data?.mappings || [], meta: resp.meta || resp.data?.pagination || null };
    },

    /**
     * The feed-file slots (GET /api/admin/feed-files). Cron-gated until the
     * 2026-09-21 deploy, which opened listing, the `product-list` upload and the
     * price-list import to super_admin (Ask 5). Genuine/compatible catalogue
     * importers stay CRON_SECRET-gated server-side — they rename and reprice
     * storefront products; this pipeline writes supplier_offers only.
     */
    async feedFiles() {
      const resp = await window.API.get('/api/admin/feed-files');
      if (!resp || resp.ok === false) throw errorFromEnvelope(resp, 'Could not list the feed files');
      return resp.data?.files || [];
    },

    /**
     * Step 1: store a new supplier price list in the `product-list` slot.
     * Contract (supplier-price-comparison handoff §8): multipart field `file`,
     * ≤ 20 MB, .xlsx/.ods/.csv/.txt. Raw fetch, because API.post() JSON-encodes.
     * An upload changes NOTHING on the page until importPriceList() runs.
     */
    async uploadPriceList(file) {
      const token = window.Auth?.session?.access_token;
      if (!token) throw new Error('Not signed in');
      const form = new FormData();
      form.append('file', file);
      const resp = await fetch(`${Config.API_URL}/api/admin/feed-files/product-list`, {
        method: 'POST', credentials: 'omit', headers: { Authorization: `Bearer ${token}` }, body: form,
      });
      let json = null;
      try { json = await resp.json(); } catch (_) { /* non-JSON */ }
      if (!resp.ok || (json && json.ok === false)) {
        const err = new Error(json?.error?.message || `Upload failed (HTTP ${resp.status})`);
        err.status = resp.status;
        err.code = json?.error?.code || null;
        throw err;
      }
      return json?.data ?? null;
    },

    /**
     * Step 2: parse the stored file and match every line (handoff §8). NO body
     * and no Content-Type — sending one is a 400. Can take a minute; returns
     * `{ offers_matched, offers_total, duration_ms }`. 409 = already running,
     * 404 = no file in storage — both carried on `err.status`.
     */
    async importPriceList() {
      const token = window.Auth?.session?.access_token;
      if (!token) throw new Error('Not signed in');
      const resp = await fetch(`${Config.API_URL}/api/admin/import/supplier-price-list`, {
        method: 'POST', credentials: 'omit', headers: { Authorization: `Bearer ${token}` },
      });
      let json = null;
      try { json = await resp.json(); } catch (_) { /* non-JSON */ }
      if (!resp.ok || (json && json.ok === false)) {
        const err = new Error(json?.error?.message || `Import failed (HTTP ${resp.status})`);
        err.status = resp.status;
        err.code = json?.error?.code || null;
        throw err;
      }
      return json?.data ?? null;
    },
  },

  // ---- Financial Health Analytics ----
  async getAdminAnalyticsOverview(timeRange = 30) {
    try {
      const resp = await window.API.get(`/api/admin/analytics/overview?timeRange=${timeRange}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/overview', e); return null; }
  },
  /**
   * P&L by NZ calendar month. `range` = { from, to } as plain NZ `YYYY-MM-DD`.
   * Since the 2026-11-25 deploy the backend IGNORES `?days=` (measured 2026-11-26:
   * days=120 came back as a 365-day window), so the window MUST be sent as
   * start_date/end_date. A timestamp would be read as its NZ day (…T23:59:59Z on the
   * 31st = the 1st of the next month). Months with no sales come back zero-filled.
   */
  async getAdminAnalyticsPnL(range) {
    const q = new URLSearchParams();
    if (range?.from) q.set('start_date', range.from);
    if (range?.to) q.set('end_date', range.to);
    try {
      const resp = await window.API.get(`/api/admin/analytics/pnl?${q}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/pnl', e); return null; }
  },
  async getAdminAnalyticsCashflow(months = 12) {
    try {
      const resp = await window.API.get(`/api/admin/analytics/cashflow?months=${months}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/cashflow', e); return null; }
  },
  async getAdminAnalyticsBurnRunway() {
    try {
      const resp = await window.API.get('/api/admin/analytics/burn-runway');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/burn-runway', e); return null; }
  },
  async getAdminAnalyticsForecasts() {
    try {
      const resp = await window.API.get('/api/admin/analytics/forecasts');
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/forecasts', e); return null; }
  },
  async getAdminAnalyticsForecastHistory(days = 90, horizon = 30) {
    try {
      const d = Math.min(365, Math.max(1, Number(days) || 90));
      const h = [30, 60, 90].includes(Number(horizon)) ? Number(horizon) : 30;
      const resp = await window.API.get(`/api/admin/analytics/forecast-history?days=${d}&horizon=${h}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/forecast-history', e); return null; }
  },
  // (getAdminAnalyticsDailyRevenue — `daily-revenue?days=N`, max 365 — was deleted 2026-11-26:
  // its last caller moved to getRevenueSeries, which takes a date range and has no day cap.)
  async getAdminAnalyticsExpenses(limit = 50) {
    try {
      const resp = await window.API.get(`/api/admin/analytics/expenses?limit=${limit}`);
      return resp?.data ?? null;
    } catch (e) { adminApiWarn('analytics/expenses', e); return null; }
  },
  async addAdminAnalyticsExpense(expense) {
    const resp = await window.API.post('/api/admin/analytics/expenses', expense);
    if (resp && resp.ok === false) throw errorFromEnvelope(resp, 'Save failed');
    return resp?.data ?? null;
  },

  // =========================================================================
  // Admin — Expense Management (Jul 2026). Dedicated Finance → Expenses page.
  //
  // The CRUD/status surface at /api/admin/expenses/… is LIVE (backend shipped
  // Jul 2026: full CRUD + pay/unpay/skip/pause/resume/end + occurrences +
  // summary; owner-only; 30/min reads, 10/min writes).
  //
  // Conventions:
  //   - reads FAIL-SOFT (return null; the page renders an empty/error state and
  //     never crashes). `list`/`create` keep a transparent fallback to the legacy
  //     /api/admin/analytics/expenses endpoint purely as a safety net — if the new
  //     routes ever 404 again, listing and one-off create keep working.
  //   - writes THROW an Error carrying `.code` (+ `.details` for VALIDATION_FAILED,
  //     which the editor maps to inline per-field errors). Never a fake success.
  //   - No browser storage is ever used as a persistence layer for expense records.
  //     (Expense *presets* — a UI convenience, not a financial record — live in the
  //     admin_ui_prefs Supabase table via getUiPrefs/setUiPref.)
  // =========================================================================
  expenses: {
    _q(params = {}) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null || v === '') continue;
        p.set(k, String(v));
      }
      const s = p.toString();
      return s ? `?${s}` : '';
    },
    _notFound(resp) {
      return resp && resp.ok === false && (resp.code === 'NOT_FOUND' || resp.error?.code === 'NOT_FOUND');
    },
    _writeCheck(resp, fallback) {
      if (resp && resp.ok === false) throw invoiceError(resp, fallback);
      return resp?.data ?? null;
    },
    _normalizeList(data) {
      if (!data) return { items: [], pagination: null, summary: null };
      const items = Array.isArray(data) ? data
        : (Array.isArray(data.items) ? data.items
        : (Array.isArray(data.expenses) ? data.expenses : []));
      return { items, pagination: data.pagination || null, summary: data.summary || null };
    },

    // ---- Reads (fail-soft → null) ----
    async list(params = {}, signal = null) {
      try {
        const opts = signal ? { signal } : {};
        const resp = await window.API.get(`/api/admin/expenses${this._q(params)}`, opts);
        if (this._notFound(resp)) {
          // Legacy endpoint: flat list + total; no server filters/paging.
          const legacy = await window.API.get(`/api/admin/analytics/expenses?limit=${params.limit || 500}`, opts);
          if (!legacy || legacy.ok === false) return { items: [], pagination: null, summary: null, _legacy: true };
          return { ...this._normalizeList(legacy.data), _legacy: true };
        }
        if (!resp || resp.ok === false) return null;
        return this._normalizeList(resp.data);
      } catch (e) { adminApiWarn('expenses/list', e); return null; }
    },
    async occurrences({ from, to } = {}) {
      try {
        const resp = await window.API.get(`/api/admin/expenses/occurrences${this._q({ from, to })}`);
        if (this._notFound(resp) || !resp || resp.ok === false) return null; // page projects client-side
        const d = resp.data;
        return Array.isArray(d) ? d : (Array.isArray(d?.occurrences) ? d.occurrences : []);
      } catch (e) { adminApiWarn('expenses/occurrences', e); return null; }
    },
    async get(id) {
      try {
        const resp = await window.API.get(`/api/admin/expenses/${encodeURIComponent(id)}`);
        if (this._notFound(resp) || !resp || resp.ok === false) return null;
        return resp.data?.expense ?? resp.data ?? null;
      } catch (e) { adminApiWarn('expenses/get', e); return null; }
    },
    async summary({ from, to } = {}) {
      try {
        const resp = await window.API.get(`/api/admin/expenses/summary${this._q({ from, to })}`);
        if (this._notFound(resp) || !resp || resp.ok === false) return null; // page derives client-side
        return resp.data ?? null;
      } catch (e) { adminApiWarn('expenses/summary', e); return null; }
    },
    // Owner only. { category|null, gst_claimable|null } from the newest expense with this payee.
    // A convenience: ANY failure is null (no prefill), never an error the owner sees.
    async payeeDefaults(payee) {
      try {
        const resp = await window.API.get(`/api/admin/expenses/payee-defaults${this._q({ payee })}`);
        if (!resp || resp.ok === false || !resp.data) return null;
        return { category: resp.data.category ?? null, gst_claimable: resp.data.gst_claimable ?? null };
      } catch (e) { adminApiWarn('expenses/payee-defaults', e); return null; }
    },
    async categories() {
      try {
        const resp = await window.API.get('/api/admin/expense-categories');
        if (this._notFound(resp) || !resp || resp.ok === false) return null; // page uses local registry
        const d = resp.data;
        return Array.isArray(d) ? d : (Array.isArray(d?.categories) ? d.categories : null);
      } catch (e) { adminApiWarn('expenses/categories', e); return null; }
    },

    // ---- Writes (throw with .code; NOT_FOUND ⇒ retry the LEGACY route) ----
    // NB /api/admin/expenses answers 401 (probed 2026-07-31), so the modern route
    // is live and these legacy retries should no longer fire. Kept as a net, not
    // as evidence the endpoint is unbuilt (ERR-138).
    async create(payload) {
      const resp = await window.API.post('/api/admin/expenses', payload);
      if (this._notFound(resp)) {
        // Fall back to the legacy create so one-off + basic recurring save today.
        const legacy = await window.API.post('/api/admin/analytics/expenses', payload);
        if (legacy && legacy.ok === false) throw invoiceError(legacy, 'Could not save expense');
        return legacy?.data ?? null;
      }
      return this._writeCheck(resp, 'Could not save expense');
    },
    async update(id, payload) {
      const resp = await window.API.put(`/api/admin/expenses/${encodeURIComponent(id)}`, payload);
      return this._writeCheck(resp, 'Could not update expense');
    },
    async remove(id) {
      const resp = await window.API.delete(`/api/admin/expenses/${encodeURIComponent(id)}`);
      return this._writeCheck(resp, 'Could not delete expense');
    },
    // `occurrence_date` is ALWAYS sent for a recurring series (the exact date the UI
    // displayed). Without it the backend has to guess which occurrence you meant —
    // "the current due one" — which can disagree with what the operator clicked.
    async pay(id, { paid_date, amount, occurrence_date } = {}) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/pay`, { paid_date, amount, occurrence_date });
      return this._writeCheck(resp, 'Could not mark expense paid');
    },
    async unpay(id, { occurrence_date } = {}) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/unpay`, { occurrence_date });
      return this._writeCheck(resp, 'Could not mark expense unpaid');
    },
    async skipOccurrence(id, occurrence_date) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/skip`, { occurrence_date });
      return this._writeCheck(resp, 'Could not skip occurrence');
    },
    async pause(id) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/pause`, {});
      return this._writeCheck(resp, 'Could not pause series');
    },
    async resume(id) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/resume`, {});
      return this._writeCheck(resp, 'Could not resume series');
    },
    async end(id, { end_date } = {}) {
      const resp = await window.API.post(`/api/admin/expenses/${encodeURIComponent(id)}/end`, { end_date });
      return this._writeCheck(resp, 'Could not end series');
    },
  },

  // =========================================================================
  // Admin — Google Ads negative-keyword suggestions (FE master checklist
  // item 18, owner 7 Oct 2026, ERR-313). super_admin only. Automated jobs
  // FILE suggestions; nothing reaches Google Ads until the owner approves one.
  //
  // `API.request()` RESOLVES 409 NOT_PENDING and a JSON 502 ADS_WRITE_FAILED
  // as {ok:false, error:<string>, code}; `invoiceError()` turns either shape
  // into an Error carrying `.code` and the backend's own message.
  // =========================================================================
  ads: {
    // Throws: an empty queue and a failed read must not look the same.
    async listNegativeSuggestions(status = 'pending') {
      const qs = new URLSearchParams({ status });
      const resp = await window.API.get(`/api/admin/ads/negative-suggestions?${qs}`);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not load negative keyword suggestions');
      const rows = resp.data?.suggestions;
      if (!Array.isArray(rows)) throw new Error('The server answered without a suggestions list');
      return rows;
    },

    // THE ONLY CALL THAT WRITES A NEGATIVE KEYWORD TO GOOGLE ADS.
    async approveNegativeSuggestion(id) {
      const resp = await window.API.post(`/api/admin/ads/negative-suggestions/${encodeURIComponent(id)}/approve`, {});
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Approval failed');
      return resp.data ?? null;
    },

    // Writes nothing to Google Ads; marks the suggestion rejected.
    async rejectNegativeSuggestion(id) {
      const resp = await window.API.post(`/api/admin/ads/negative-suggestions/${encodeURIComponent(id)}/reject`, {});
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Rejection failed');
      return resp.data ?? null;
    },
  },

  // =========================================================================
  // Admin — Control Center (May 2026 spec, src/routes/adminControlCenter.js)
  // 11 endpoints: super_admin only. See readfirst/control-center-may2026.md.
  //
  // Convention:
  //   - Read methods swallow errors and return null (toast on failure) so
  //     dashboards stay rendered even if one tile is down.
  //   - Write methods throw with a structured error so the caller can map
  //     413 / 422 / 429 to inline UX (see ccErrorToast helper below).
  // =========================================================================
  controlCenter: {
    async healthSummary(signal = null) {
      try {
        const resp = await window.API.get('/api/admin/health/summary', { signal });
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load health summary', e); return null; }
    },

    // ── Tier multipliers: simulate → propose → approve (migration 187) ──────
    // Contract: backend-docs/inbox/tier-multiplier-approval-backend-contract-sep2026.md
    // Pure request shaping lives in utils/tierProposal.js. ERR-281.
    //
    // `API.request()` RESOLVES most refusals — 409, VALIDATION_FAILED, 429,
    // 403, 404, JSON 5xx — as {ok:false, error:<string>, code} with the code at
    // the TOP level, and THROWS other 4xx with `.code`. The previous wrappers
    // read `resp.error?.code` (a property of a string) so every code was
    // undefined and every mapped error branch in the panel was dead.
    // `invoiceError()` handles both shapes; every write below goes through it.

    // POST /api/admin/pricing/bulk (ERR-352/363). One body, dry_run true for
    // the preview and false for the apply; `confirm:true` is sent ONLY with an
    // apply (the server refuses an apply without it, CONFIRM_REQUIRED). Throws
    // on refusal so the modal shows the server's field messages.
    async pricingBulk(body, dryRun) {
      const payload = dryRun ? { ...body, dry_run: true } : { ...body, dry_run: false, confirm: true };
      const resp = await window.API.post('/api/admin/pricing/bulk', payload);
      if (!resp || resp.ok === false) throw invoiceError(resp, dryRun ? 'Preview refused' : 'Bulk price change refused');
      return resp.data ?? null;
    },

    // ── Margin rules by filter (ERR-363; backend response 2026-10-17 §4) ────
    // GET → { rules: [...], count }, newest first. Throws: "no rules" and
    // "could not read the rules" must not look the same.
    async listPricingRules() {
      const resp = await window.API.get('/api/admin/pricing/rules');
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not load the margin rules');
      const d = resp.data || {};
      return Array.isArray(d.rules) ? d.rules : [];
    },

    // POST without confirm = PREVIEW (writes nothing): { applied:false, rule,
    // affected, unchanged, locked, blocked_by_*, sample, packs }. With
    // confirm = SAVE + background reprice: { applied:true, …, job_id }.
    async savePricingRule(body, confirm) {
      const resp = await window.API.post('/api/admin/pricing/rules', confirm ? { ...body, confirm: true } : body);
      if (!resp || resp.ok === false) throw invoiceError(resp, confirm ? 'The rule was not saved' : 'Rule preview refused');
      return resp.data ?? null;
    },

    // PATCH = send only the changed fields; same preview/confirm split as POST.
    async patchPricingRule(ruleId, patch, confirm) {
      const resp = await window.API.patch(`/api/admin/pricing/rules/${encodeURIComponent(ruleId)}`, confirm ? { ...patch, confirm: true } : patch);
      if (!resp || resp.ok === false) throw invoiceError(resp, confirm ? 'The rule was not changed' : 'Rule preview refused');
      return resp.data ?? null;
    },

    // DELETE: the rule's rows fall back to the next rule or the ladder.
    async deletePricingRule(ruleId) {
      const resp = await window.API.delete(`/api/admin/pricing/rules/${encodeURIComponent(ruleId)}`);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'The rule was not deleted');
      return resp.data ?? null;
    },

    // Read-only on the server; throws so the panel can show WHY a preview is
    // missing instead of keeping the last one on screen as if it were current.
    async simulatePricing(payload) {
      const resp = await window.API.post('/api/admin/pricing/simulate', payload);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Simulation failed');
      return resp.data ?? null;
    },

    // Returns data or null (with a toast) — the panel treats null as "could
    // not load the live ladder" and refuses to edit a guessed one.
    async getTierMultipliers() {
      try {
        const resp = await window.API.get('/api/admin/pricing/tier-multipliers');
        if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not load tier multipliers');
        return resp.data ?? null;
      } catch (e) { adminApiWarn('Load tier multipliers', e); return null; }
    },

    // PUT = PROPOSE. 202 {applied:false, status:'pending_approval', proposal,
    // impact, proposed_effective, live_overrides}. Never a save.
    async proposeTierMultipliers(body) {
      const resp = await window.API.put('/api/admin/pricing/tier-multipliers', body);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not file the proposal');
      return resp.data ?? null;
    },

    async proposeGlobalOffset(offset, notes) {
      const body = { offset };
      if (notes) body.notes = notes;
      const resp = await window.API.put('/api/admin/pricing/global-offset', body);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not file the offset proposal');
      return resp.data ?? null;
    },

    // Audit trail, newest first. Throws: an empty history and a failed read
    // must not look the same.
    async listTierProposals({ status, limit = 20 } = {}) {
      const qs = new URLSearchParams();
      if (status) qs.set('status', status);
      qs.set('limit', String(Math.min(Math.max(Number(limit) || 20, 1), 100)));
      const resp = await window.API.get(`/api/admin/pricing/tier-multipliers/proposals?${qs}`);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not load proposals');
      return Array.isArray(resp.data) ? resp.data : [];
    },

    // Review read: for a pending proposal the impact is re-measured NOW and
    // `stale` says whether approve will be refused.
    async getTierProposal(id) {
      const resp = await window.API.get(`/api/admin/pricing/tier-multipliers/proposals/${encodeURIComponent(id)}`);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not load the proposal');
      return resp.data ?? null;
    },

    // THE ONLY CALL THAT CHANGES LIVE PRICES. `confirm:true` is sent here and
    // nowhere else, so no other code path can approve by accident.
    async approveTierProposal(id, notes) {
      const body = { confirm: true };
      if (notes) body.notes = notes;
      const resp = await window.API.post(`/api/admin/pricing/tier-multipliers/proposals/${encodeURIComponent(id)}/approve`, body);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Approval failed');
      return resp.data ?? null;
    },

    async rejectTierProposal(id, notes) {
      const body = { confirm: true };
      if (notes) body.notes = notes;
      const resp = await window.API.post(`/api/admin/pricing/tier-multipliers/proposals/${encodeURIComponent(id)}/reject`, body);
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Rejection failed');
      return resp.data ?? null;
    },

    // Retry for `enqueue_failed` / a failed job: the ladder IS live but the
    // reprice did not run. POST /reprice-jobs {proposal_id?} → 202
    // {job_id, status} queues the SAME full-catalogue background job approval
    // queues, attached to the proposal when its id is passed (BF-068 answer,
    // 2026-09-25). NOT POST /pricing/reprice: that route is synchronous, stops
    // at 2,000 rows (`capped: true`) and returns no job id — `{}` there would
    // have repriced about the first 2,000 products with nothing to poll.
    async retryReprice(proposalId) {
      const resp = await window.API.post('/api/admin/pricing/reprice-jobs', proposalId ? { proposal_id: proposalId } : {});
      if (!resp || resp.ok === false) throw invoiceError(resp, 'Could not start the reprice');
      const d = resp.data || {};
      return { ...d, job_id: d.job_id || null };
    },

    // Poll read. Three states, never two:
    //   job row          → status known
    //   { missing:true } → 404, the id does not exist — stop polling, say so
    //   null             → transient failure — try again next tick
    // The old wrapper folded 404 into null and polled a dead id for minutes.
    async getRepriceJob(jobId) {
      try {
        const resp = await window.API.get(`/api/admin/pricing/reprice-jobs/${encodeURIComponent(jobId)}`);
        if (resp && resp.ok === false) {
          if (resp.code === 'NOT_FOUND') return { missing: true, id: jobId };
          return null;
        }
        return resp?.data ?? null;
      } catch (e) {
        if (e && (e.code === 'NOT_FOUND' || e.status === 404)) return { missing: true, id: jobId };
        DebugLog.warn('[AdminAPI] reprice job read failed:', e && e.message);
        return null;
      }
    },

    async getPackHealth(skuOrId) {
      try {
        const resp = await window.API.get(`/api/admin/packs/${encodeURIComponent(skuOrId)}/health`);
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load pack health', e); return null; }
    },

    async getPackHealthList({ source, filter = 'both', page = 1, limit = 50 } = {}) {
      try {
        const p = new URLSearchParams();
        if (source) p.set('source', source);
        if (filter) p.set('filter', filter);
        p.set('page', String(page));
        p.set('limit', String(Math.min(Number(limit) || 50, 200)));
        const resp = await window.API.get(`/api/admin/packs/health/list?${p}`);
        return resp ?? null; // keep envelope so caller sees meta
      } catch (e) { adminApiWarn('Load pack health list', e); return null; }
    },

    async bulkPackAction({ pack_ids, action, dry_run = true, reason }) {
      const resp = await window.API.post('/api/admin/packs/bulk-action', {
        pack_ids, action, dry_run, ...(reason ? { reason } : {}),
      });
      if (resp && resp.ok === false) {
        const err = new Error(resp.error?.message || resp.error || 'Bulk action failed');
        err.code = resp.error?.code; err.details = resp.error?.details;
        throw err;
      }
      return resp?.data ?? null;
    },

    async getOrphans() {
      try {
        const resp = await window.API.get('/api/admin/compat/orphans');
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load compat orphans', e); return null; }
    },

    async getSlugHealth() {
      try {
        const resp = await window.API.get('/api/admin/seo/slug-health');
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load slug health', e); return null; }
    },

    async previewSlugRename({ product_id, new_slug }) {
      const resp = await window.API.post('/api/admin/seo/slug-rename-preview', { product_id, new_slug });
      // Preview can return ok:false with a *reason* — that's not an error,
      // it's the spec's way of reporting conflicts. Return the body verbatim
      // so the SlugRenameSheet can branch on resp.reason.
      return resp ?? null;
    },

    async commitSlugRename({ product_id, new_slug, reason }) {
      const resp = await window.API.post('/api/admin/seo/slug-rename', {
        product_id, new_slug, confirm: true, ...(reason ? { reason } : {}),
      });
      if (resp && resp.ok === false) {
        const err = new Error(resp.error?.message || resp.error || resp.reason || 'Rename failed');
        err.code = resp.error?.code || resp.reason; err.details = resp.error?.details;
        throw err;
      }
      return resp?.data ?? resp ?? null;
    },

    async getPrerenderHealth() {
      try {
        const resp = await window.API.get('/api/admin/infra/prerender-health');
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load prerender health', e); return null; }
    },

    async getImagePipeline() {
      try {
        const resp = await window.API.get('/api/admin/infra/image-pipeline');
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load image pipeline health', e); return null; }
    },

    // ---- Link audit (broken-links crawler) ----
    // Backend crawler (readfirst/link-audit-backend-handoff-jul2026.md) is
    // pending; every route below fails soft (returns null / surfaces the
    // message) so the Links tab renders a clean empty state until it ships.
    async getLinkAuditSummary() {
      try {
        const resp = await window.API.get('/api/admin/link-audit/summary');
        return resp?.data ?? null;
      } catch (e) { adminApiWarn('Load link-audit summary', e); return null; }
    },

    async getLinkAudit({ bucket, type, page = 1, limit = 50, search } = {}) {
      try {
        const p = new URLSearchParams();
        if (bucket) p.set('bucket', bucket);
        if (type) p.set('type', type);
        if (search) p.set('search', search);
        p.set('page', String(page));
        p.set('limit', String(Math.min(Number(limit) || 50, 200)));
        const resp = await window.API.get(`/api/admin/link-audit/list?${p}`);
        return resp ?? null; // keep envelope so caller sees pagination meta
      } catch (e) { adminApiWarn('Load link-audit list', e); return null; }
    },

    async recheckLink(id) {
      const resp = await window.API.post(`/api/admin/link-audit/${encodeURIComponent(id)}/recheck`, {});
      if (resp && resp.ok === false) {
        const err = new Error(resp.error?.message || resp.error || 'Re-check failed');
        err.code = resp.error?.code; throw err;
      }
      return resp?.data ?? null;
    },

    async dismissLink(id, { reason } = {}) {
      const resp = await window.API.post(`/api/admin/link-audit/${encodeURIComponent(id)}/dismiss`, {
        ...(reason ? { reason } : {}),
      });
      if (resp && resp.ok === false) {
        const err = new Error(resp.error?.message || resp.error || 'Dismiss failed');
        err.code = resp.error?.code; throw err;
      }
      return resp?.data ?? null;
    },

    async triggerLinkScan() {
      const resp = await window.API.post('/api/admin/link-audit/scan', {});
      if (resp && resp.ok === false) {
        const err = new Error(resp.error?.message || resp.error || 'Scan failed');
        err.code = resp.error?.code; throw err;
      }
      return resp?.data ?? null;
    },
  },
};

// ---- Supabase REST table helper (PostgREST) ----
async function supabaseREST(method, path, body = null, signal = null) {
  const token = window.Auth?.session?.access_token;
  if (!token) throw new Error('Unauthorized');
  const url = `${Config.SUPABASE_URL}/rest/v1/${path}`;
  const resp = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'apikey': Config.SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${token}`,
      'Prefer': 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ message: resp.statusText }));
    throw new Error(err.message || `REST ${method} ${path}: ${resp.status}`);
  }
  const text = await resp.text();
  return text ? JSON.parse(text) : [];
}

const PlannerAPI = {
  async getTasks(fromDate, toDate, optsOrSignal = null) {
    // Backwards compatible: 3rd arg may be an AbortSignal or an options bag.
    const opts = (optsOrSignal && typeof optsOrSignal === 'object' && !('aborted' in optsOrSignal))
      ? optsOrSignal
      : { signal: optsOrSignal };
    const { owner = null, includeCompleted = true, signal = null } = opts;
    try {
      const parts = [`due_date=gte.${encodeURIComponent(fromDate)}`, `due_date=lte.${encodeURIComponent(toDate)}`];
      if (owner) parts.push(`owner=eq.${encodeURIComponent(owner)}`);
      if (!includeCompleted) parts.push('completed=eq.false');
      const q = `planner_tasks?${parts.join('&')}&order=due_date.asc,priority.asc`;
      return await supabaseREST('GET', q, null, signal) || [];
    } catch (e) {
      if (e.name === 'AbortError') return [];
      adminApiWarn('Failed to load planner tasks', e);
      return [];
    }
  },

  async createTask(data) {
    try {
      const rows = await supabaseREST('POST', 'planner_tasks', data);
      return Array.isArray(rows) ? rows[0] : rows;
    } catch (e) { adminApiWarn('Failed to create task', e); return null; }
  },

  async updateTask(id, data) {
    try {
      data.updated_at = new Date().toISOString();
      const rows = await supabaseREST('PATCH', `planner_tasks?id=eq.${encodeURIComponent(id)}`, data);
      return Array.isArray(rows) ? rows[0] : rows;
    } catch (e) { adminApiWarn('Failed to update task', e); return null; }
  },

  async toggleComplete(id, currentlyCompleted) {
    return this.updateTask(id, {
      completed: !currentlyCompleted,
      completed_at: !currentlyCompleted ? new Date().toISOString() : null,
    });
  },

  async deleteTask(id) {
    try {
      await supabaseREST('DELETE', `planner_tasks?id=eq.${encodeURIComponent(id)}`);
      return true;
    } catch (e) { adminApiWarn('Failed to delete task', e); return false; }
  },
};

const PlannerNotesAPI = {
  async list(signal = null) {
    try {
      const q = 'planner_notes?order=pinned.desc,updated_at.desc';
      return await supabaseREST('GET', q, null, signal) || [];
    } catch (e) {
      if (e.name === 'AbortError') return [];
      adminApiWarn('Failed to load planner notes', e);
      return [];
    }
  },

  async create(data) {
    try {
      const rows = await supabaseREST('POST', 'planner_notes', data);
      return Array.isArray(rows) ? rows[0] : rows;
    } catch (e) { adminApiWarn('Failed to create note', e); return null; }
  },

  async update(id, data) {
    try {
      data.updated_at = new Date().toISOString();
      const rows = await supabaseREST('PATCH', `planner_notes?id=eq.${encodeURIComponent(id)}`, data);
      return Array.isArray(rows) ? rows[0] : rows;
    } catch (e) { adminApiWarn('Failed to update note', e); return null; }
  },

  async togglePin(id, currentlyPinned) {
    return this.update(id, { pinned: !currentlyPinned });
  },

  async remove(id) {
    try {
      await supabaseREST('DELETE', `planner_notes?id=eq.${encodeURIComponent(id)}`);
      return true;
    } catch (e) { adminApiWarn('Failed to delete note', e); return false; }
  },
};

export {
  AdminAPI, PlannerAPI, PlannerNotesAPI,
  // Pure analytics-shape helpers — exported for unit tests (see
  // tests/admin-analytics-wiring.test.js).
  analyticsQuery, normalizeKpiSummary, normalizeDashboardSummary, adaptCustomerSummary,
  // ONE owner for the "your formatting did not save" sentence, so the drawer
  // and the full-page editor cannot drift (ERR-244).
  describeRichTextRepair, RICH_TEXT_PRODUCT_COLUMNS, RIBBON_PRODUCT_COLS,
  // Why an analytics panel is blank, by name (ERR-247). A page that draws an
  // empty axis without consulting these is back to calling a refusal a quiet week.
  analyticsHealthSnapshot, describeAnalyticsFailure,
};
