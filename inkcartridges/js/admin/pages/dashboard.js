/**
 * Today (route `dashboard`) — what needs the owner now first: the to-do queue, 8 KPI tiles, the
 * Performance overview, recent orders (2026-12-21). The chart rows live on Insights → Trends.
 * Staff get their own Today (orders to ship, tracking requests, reviews, recent orders) from
 * staff-visible endpoints only, with no money on it.
 *
 * Money comes from ONE backend call, GET /api/admin/analytics/dashboard-summary (backend reply
 * 2026-11-25 §6), on the owner's definitions: invoices on their issue date, processed refunds off
 * on the refund date, expenses by bill date paid or not, GST payments to IRD not an expense.
 * utils/money-truth.js shapes those figures into tiles and their "How it's calculated" inputs; it
 * adjusts NOTHING. The graph rows still come pre-bucketed from the dashboard bundle, whose series
 * share the same definition (§2). The frontend never aggregates, buckets or derives profit — the
 * margins (a ratio of two backend figures) are its only arithmetic.
 *
 * The money is whole-business (dashboard-summary takes no brand/supplier filter), so this page
 * shows only the period and bar-width filters, and sends every endpoint the date range alone.
 *
 * "Dashboard (new)" (pages/dashboard-new.js) was merged into this page and deleted (owner
 * 2026-11-26): its money boxes became the KPI strip's data, its to-do items joined "Action
 * needed", and the 120-request "sales missing a cost" scan became `actions.missing_cost`.
 */
import { AdminAuth, FilterState, AdminAPI, esc } from '../app.js';
import { Charts } from '../components/charts.js';
import { Drawer } from '../components/drawer.js';
import {
  formatPrice, MISSING, timeAgo, firstArray, resolveGranularity,
  rangeLabel, rowMarginPct, normalizeWorstMargin, drawPerformanceOverview, buildOverviewBuckets,
  bundleToGraphs, fillPassThroughProfit,
  rowN, fmtPct, planProfitLine,
  renderRecentOrdersCard, wireOrderRowClicks,
  setEffectiveGranularity,
} from '../utils/dash-charts.js';
import {
  LOW_MARGIN_PCT, ZERO_SEARCH_MIN,
  computeTrackingAlert, computeZeroSearchAlert, computeLowMarginAlert, computeMissingInfoAlert, alertCard, wireAlertToggles,
} from '../utils/dash-alerts.js';
import {
  adsSyncHtml, dashboardMoney, unpaidBillsInRange, unpaidBillsLine, moneyTodos, missingCostItems, refundRatePct,
} from '../utils/money-truth.js';
// Robustly parse the traffic time-series (array | {data|series|points}) into
// [{ date, sessions, pageviews }] for the Performance overview overlay.
import { normalizeSeries } from '../utils/traffic-analytics.js';
import { GST_INCL, GST_EXCL, GST_BASE } from '../utils/gst-basis.js';

let _container = null;
// Race-guard for loadDashboard — see the same pattern in pages/website-traffic.js.
// Filter changes call loadDashboard() concurrently; without this, a slow earlier
// load can paint stale data on top of a newer load that already finished.
let _loadSeq = 0;
let _hasRenderedSuccessfully = false; // first-load spinner vs re-load dim
// The grain the bundle ACTUALLY served at — may be coarser than the user's pick if
// the backend rejected the finer one (getDashboardBundle escalates). Drives fmtBucket
// so the x-axis labels match the bars, even when escalation happened.

// Last successful render payload, keyed by the active filter signature. Survives SPA
// navigation (NOT cleared in destroy) so returning to the dashboard paints instantly,
// then revalidates in the background (stale-while-revalidate). In-memory Map, but the
// most-recent view is also written through to localStorage (see below) so a FULL PAGE
// REFRESH — which starts with an empty Map — paints the last-known dashboard instantly
// instead of a spinner, then revalidates just the same.
const _payloadCache = new Map();
const _PAYLOAD_CACHE_MAX = 12;
let _storageHydrated = false;   // seed the Map from localStorage exactly once per module life

// Persisted cold-load cache. Mirrors the account-keyed, fail-soft localStorage pattern used
// by AdminAPI's ui-prefs / code-universe caches (js/admin/api.js). Single entry — the last
// view rendered — which is enough because a refresh keeps the same URL/filters, so the
// last-rendered key always matches the cold-load lookup, and it bounds storage size (a
// payload can carry up to 1000 expense rows + 18 chart series).
// A list is only "loaded" when the whole of it arrived — a partial page must not read as an
// all-clear to-do, so anything short of its own total is treated as not loaded.
function wholeList(resp, keys) {
  if (!resp) return null;
  const rows = firstArray(resp, keys);
  const total = Number(resp.pagination?.total ?? resp.total ?? rows.length);
  return Number.isFinite(total) && rows.length >= total ? rows : null;
}

// BUMP DASH_CACHE_SCHEMA whenever the `payload` object shape (in loadDashboard) changes, so
// a stale-shape blob from a previous deploy is ignored rather than fed to render().
const DASH_CACHE_SCHEMA = 7; // 7: Today page — no custStats / topProducts / funnel; 6: payload.profitFills (ERR-404); 2: added payload.sTraffic (Performance overview traffic overlay); 3: topProducts is getBestSellers()' object, not a row array; 4: its rows are server-grouped (BF-089) and a failure is { error }; 5: money from dashboard-summary (payload.dsum), no kpi-summary / missing-cost scan
function _dashCacheKey() {
  const uid = (typeof Auth !== 'undefined' && Auth.user && Auth.user.id) ? Auth.user.id : 'anon';
  return `admin_dash_cache:${uid}`;
}
function _readPersistedPayload(cacheKey) {
  try {
    const raw = localStorage.getItem(_dashCacheKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== DASH_CACHE_SCHEMA) {
      try { localStorage.removeItem(_dashCacheKey()); } catch (_) { /* non-fatal */ }
      return null;
    }
    // Only reuse it for the exact same filter signature we're loading.
    return parsed.key === cacheKey ? (parsed.payload || null) : null;
  } catch (_) {
    return null;   // private mode / malformed / disabled storage
  }
}
function _writePersistedPayload(cacheKey, payload) {
  try {
    localStorage.setItem(_dashCacheKey(), JSON.stringify({ v: DASH_CACHE_SCHEMA, key: cacheKey, payload }));
  } catch (_) {
    /* quota / private mode — cold-load just falls back to the spinner next time */
  }
}
function _clearPersistedPayload() {
  try { localStorage.removeItem(_dashCacheKey()); } catch (_) { /* non-fatal */ }
}


// ---------- small helpers ----------

function deltaBadge(current, previous, { invert = false } = {}) {
  if (current == null || previous == null) return '';
  if (previous === 0) {
    if (current === 0) return '';
    return `<span class="admin-kpi__delta admin-kpi__delta--up">↑ new</span>`;
  }
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  const isUp = pct > 0, isDown = pct < 0;
  let cls = 'flat';
  if (isUp) cls = invert ? 'down' : 'up';
  else if (isDown) cls = invert ? 'up' : 'down';
  const arrow = isUp ? '↑' : isDown ? '↓' : '→';
  return `<span class="admin-kpi__delta admin-kpi__delta--${cls}">${arrow} ${Math.abs(pct).toFixed(1)}%</span>`;
}

function missingValue(tooltip = 'Data unavailable') {
  return `<span class="admin-kpi__value admin-kpi__value--missing" data-tooltip="${esc(tooltip)}">${MISSING}</span>`;
}






// Only the Performance overview is drawn here; the chart rows live on Insights → Trends.
function drawAllCharts(d) {
  try {
    drawPerformanceOverview(d);
  } catch (e) {
    if (window.DebugLog) DebugLog.warn('[Dashboard] chart draw error:', e?.message);
  }
}

// ---------- data loading ----------

function dashboardSkeleton() {
  return `
    <div class="admin-page-header admin-page-header--dash"><h1>Today</h1></div>
    <div class="admin-loader" role="status" aria-label="Loading dashboard">
      <span class="admin-sr-only">Loading dashboard…</span>
      <div class="admin-loading__spinner" aria-hidden="true"></div>
    </div>
  `;
}


// Fallback when the bundle endpoint itself fails: fetch each chart's standalone
// endpoint in parallel (the router now allows 60 req/min, so the fan-out is safe).
async function loadDashboard() {
  if (!_container) return;
  const mySeq = ++_loadSeq;
  FilterState.setBusy(true);
  try {
    await runDashboardLoad(mySeq);
  } finally {
    // Only the newest load clears the spinner. A superseded load finishing late must not
    // signal "done" while the fetch the user is actually waiting on is still in flight.
    if (mySeq === _loadSeq) FilterState.setBusy(false);
  }
}

async function runDashboardLoad(mySeq) {
  const signal = FilterState.getAbortSignal();
  const isOwner = AdminAuth.isOwner();
  // Range + bar width only: those are the only filters this page shows (see init).
  const { from: keyFrom, to: keyTo } = FilterState.getDateRange();
  const cacheKey = `${keyFrom}|${keyTo}|${FilterState.get('granularity') || ''}`;

  // On the very first load of this module life (i.e. a full page refresh — the in-memory
  // Map is empty), seed it from localStorage so the warm-cache branch below fires and we
  // paint the last-known dashboard instantly instead of a spinner. Once-only: later filter
  // changes rely on the in-memory Map, which is fresher than storage.
  if (isOwner && !_storageHydrated) {
    _storageHydrated = true;
    if (!_payloadCache.has(cacheKey)) {
      const persisted = _readPersistedPayload(cacheKey);
      if (persisted) _payloadCache.set(cacheKey, persisted);
    }
  }

  // Stale-while-revalidate: warm cache (in-memory OR seeded from storage) paints instantly
  // in full colour while revalidating; cold first load with nothing cached → spinner;
  // filter-change reload → keep the page on screen. All paths share the _loadSeq race guard
  // so a stale fetch can't paint over a newer one.
  const cached = isOwner ? _payloadCache.get(cacheKey) : null;
  if (cached) {
    // Guard the repaint: a stale-shape payload that slipped past the version gate must not
    // white-screen the page. On throw, drop the bad blob and fall back to the spinner.
    try {
      render(cached);
      _hasRenderedSuccessfully = true;
      _container.classList.add('admin-page--reloading');
    } catch (err) {
      window.DebugLog?.warn?.('[Dashboard] cached repaint failed — clearing persisted cache', err?.message || err);
      _payloadCache.delete(cacheKey);
      _clearPersistedPayload();
      if (!_hasRenderedSuccessfully) _container.innerHTML = dashboardSkeleton();
    }
  } else if (!_hasRenderedSuccessfully) {
    _container.innerHTML = dashboardSkeleton();
  } else {
    _container.classList.add('admin-page--reloading');
  }

  if (!isOwner) {
    // Staff "Today": only methods the staff pages already call (STAFF_API). Never an
    // owner/super_admin endpoint — a 403 there opens the MFA step-up dialog.
    const staff = await Promise.allSettled([
      AdminAPI.getOrders({ statuses: ['paid', 'processing'] }, 1, 50, signal),   // orders to ship (pages/orders.js)
      AdminAPI.getTrackingRequests({ status: 'pending' }, signal),            // pages/tracking-requests.js
      AdminAPI.getOrders({}, 1, 8, signal),                                    // recent orders
      AdminAPI.getReviews({ status: 'pending' }, 1, 20),                      // pages/reviews.js (Customers → Reviews)
    ]);
    if (mySeq !== _loadSeq || !_container) return;
    const sv = (i) => staff[i]?.status === 'fulfilled' ? staff[i].value : null;
    _container.classList.remove('admin-page--reloading');
    render({ isOwner: false, toShip: sv(0), trackingReq: sv(1), recentOrders: sv(2), reviews: sv(3) });
    return;
  }

  const { from, to } = FilterState.getDateRange();
  const range = { from, to };
  // Money is whole-business, so every call gets the date range alone — a brand/status left in
  // the URL from another page must not silently filter the graphs under whole-business tiles.
  const rangeParams = new URLSearchParams({ from, to });
  // The bundle needs a real grain; the 'all' bar width is FE-only (cumulative plot).
  const g = resolveGranularity();
  const dsumGrain = ['day', 'week', 'month'].includes(g) ? g : 'month';
  // 12 requests (+ a rare getOrder per pass-through candidate), none of them per-order scans.
  const promises = [
    AdminAPI.getDashboardBundle(rangeParams, g, signal),     // 0  overview series + zero-search / brand-margin to-dos
    AdminAPI.getDashboardSummary(range, dsumGrain, signal),  // 1  money tiles + action lists (§6)
    AdminAPI.getRefundAnalytics(rangeParams, signal),        // 2  refund count for the Refund Rate tile
    // 3  invoice cost-over-price to-do + ERR-404 pass-through fill. (The Out of Stock tile uses
    // dashboard-summary's shopper view, 813 — backend reply 2026-11-26 §3.)
    AdminAPI.listInvoices({}, 1, 100),
    AdminAPI.getOrders({ from, to }, 1, 8, signal),          // 4  recent orders table
    AdminAPI.getTrackingRequests({ status: 'pending' }, signal), // 5  customer tracking requests
    // 6, 7  Low-margin to-do (< LOW_MARGIN_PCT net). NOT dashboard-summary's `under_margin_floor`:
    // that is "under its pricing rule's floor" (80% on compatibles ⇒ 4,125 products), a different
    // question. The endpoint needs a concrete source, so fetch both.
    AdminAPI.getUnderMarginProducts('genuine', 1, 60, 'under-margin', 'net_margin', 'asc', signal),
    AdminAPI.getUnderMarginProducts('compatible', 1, 60, 'under-margin', 'net_margin', 'asc', signal),
    AdminAPI.expenses.list({ limit: 1000 }, signal),          // 8  expense rows: unpaid-bills line, to-dos, chart fallback
    AdminAPI.getTrafficTimeseries(from, to, signal),         // 9  Performance overview traffic overlay
    AdminAPI.getRefunds({}, 1, 100),                         // 10 pending refunds to-do
    AdminAPI.getProductDiagnostics(),                        // 11 products missing information
  ];

  const results = await Promise.allSettled(promises);
  const val = (i) => results[i]?.status === 'fulfilled' ? results[i].value : null;

  // Race guard — bail if a newer loadDashboard() started or the page was destroyed.
  if (mySeq !== _loadSeq || !_container) return;

  // Graphs come solely from the resilient bundle (per-chart isolation server-side; a failed
  // sub-chart → null key → that one tile's empty state). No per-chart fan-out on a miss: that
  // is what trips the limiter, and api.js already retries the bundle on transient failures.
  const bundle = val(0);
  const graphs = bundleToGraphs(bundle);
  const dsum = val(1);
  // ERR-404 stop-gap (owner 2026-11-29): a product-less invoice (pass-through freight) makes $0
  // profit. Only an EMPTY shadow order qualifies, so measure each candidate (rare: INV-3275 today).
  // Stops running by itself once the backend counts the invoice's cost (outbox 11-26 §7).
  const invoiceRows = wholeList(val(3), ['invoices', 'data', 'items']);
  const candidates = (dsum?.current?.cogs_unknown_orders || [])
    .filter(o => String(o?.order_number || '').startsWith('INV-') && !(o.skus && o.skus.length));
  const emptyOrderIds = new Set();
  for (const o of candidates) {
    const ord = await AdminAPI.getOrder(o.order_id, signal);
    if (Array.isArray(ord?.items) && ord.items.length === 0) emptyOrderIds.add(o.order_id);
  }
  if (mySeq !== _loadSeq || !_container) return;
  const passThrough = fillPassThroughProfit({
    sGrossProfit: graphs.sGrossProfit, sNetProfit: graphs.sNetProfit, dsum, invoiceRows, emptyOrderIds,
    grain: (bundle && bundle._granularity) || g,
  });
  graphs.sGrossProfit = passThrough.sGrossProfit;
  graphs.sNetProfit = passThrough.sNetProfit;
  _container.classList.remove('admin-page--reloading');

  const UM_LIMIT = 60;
  const umResponses = [val(6), val(7)];
  const worstMargin = normalizeWorstMargin(umResponses);
  // The low-margin count is truncated (show "N+") when a source returned a full page whose
  // every row is still under the alert threshold — i.e. there are more below it than we fetched.
  const worstMarginTruncated = umResponses.some(r => {
    const rows = firstArray(r, ['data', 'rows', 'products', 'items']);
    if (rows.length < UM_LIMIT) return false;
    const pcts = rows.map(rowMarginPct).filter(p => p != null);
    return pcts.length > 0 && Math.max(...pcts) < LOW_MARGIN_PCT;
  });

  // Whole list or nothing: the to-dos scan these rows, so a list cut short by the 1000 limit
  // must read "could not load", never "None found" (the unpaid-bills line also proves its total).
  const expResp = val(8);
  const expTotal = Number(expResp?.pagination?.total);
  const expenseRows = Array.isArray(expResp?.items) && !expResp?._legacy
    && (!Number.isFinite(expTotal) || expResp.items.length >= expTotal) ? expResp.items : null;
  const needsTracking = dsum?.actions?.needs_tracking;

  const payload = {
    isOwner: true,
    // The grain the bundle ACTUALLY served at (getDashboardBundle may have escalated past
    // a backend bucket-cap rejection). Carried in the payload so a cache repaint labels its
    // x-axis to match its own bars.
    _effectiveGranularity: (bundle && bundle._granularity) || g,
    _loadedAt: new Date().toISOString(),   // drives the "Updated …" stamp in the header
    range,
    dsum,
    bundleMeta: bundle && bundle._meta ? bundle._meta : null,   // ads_spend_through / warnings ride here
    // The Performance overview's drift guard compares the net-profit series with the backend's
    // own total; dashboard-summary's `current` is that total (same field names as kpi-summary).
    kpis: dsum ? { current: dsum.current, previous: dsum.previous } : null,
    refunds: val(2),
    recentOrders: val(4),
    trackingReq: val(5),
    // Orders still needing a tracking number (dashboard-summary: paid/processing, not invoice or
    // test, no tracking number). The rows don't repeat the empty field, so it is restated here
    // for the shared tracking card. null = the list was unavailable — said so, never "all clear".
    trackingOrders: needsTracking && needsTracking.count != null
      ? { orders: needsTracking.rows.map(r => ({ ...r, tracking_number: null })), total: needsTracking.count }
      : null,
    worstMarginSkus: worstMargin, worstMarginTruncated,
    // Raw expense rows (backend `category`). null = the list failed: the unpaid-bills line and
    // the expense to-dos then say "could not load", and the chart drops its expense lines.
    expenseRows,
    refundRows: wholeList(val(10), ['refunds', 'data', 'items']),
    invoiceRows,
    productDiag: val(11),   // null = failed; the card says so (computeMissingInfoAlert)
    profitFills: passThrough.fills,   // ERR-404: named on the Performance card
    // Daily traffic rows for the Performance overview overlay; [] when the fetch failed or the
    // range has no data → both traffic lines omit and the card notes it (never a misleading zero).
    sTraffic: normalizeSeries(val(9)),
    ...graphs,
  };

  render(payload);
  _hasRenderedSuccessfully = true;
  _payloadCache.set(cacheKey, payload);
  if (_payloadCache.size > _PAYLOAD_CACHE_MAX) {
    _payloadCache.delete(_payloadCache.keys().next().value);
  }
  // Write through to localStorage so the next full page refresh paints this view instantly.
  _writePersistedPayload(cacheKey, payload);
}

// ---------- render ----------

function render(d) {
  if (!_container) return;
  // Latch the grain this payload was served at so fmtBucket labels the axis to match its
  // bars — works for both fresh loads and cache repaints (the value rides on the payload).
  setEffectiveGranularity(d._effectiveGranularity || resolveGranularity());
  Charts.destroyAll();

  if (!d.isOwner) {
    _container.innerHTML = `
      <div class="admin-page-header admin-page-header--dash"><h1>Today</h1></div>
      ${renderStaffToday(d)}
    `;
    wireOrderRowClicks(_container);
    wireAlertToggles(_container);
    return;
  }

  // Today, top to bottom: what needs the owner now, the 8 KPI tiles, the overview, recent orders.
  _container.innerHTML = `
    <div class="admin-page-header admin-page-header--dash">
      <h1>Today</h1>
      <span class="admin-dash__updated">Updated ${esc(timeAgo(d._loadedAt))}</span>
    </div>
    ${adsSyncHtml(d.dsum, d.bundleMeta)}
    <div id="${ALERTS_MOUNT_ID}">${renderAlertsSection(d)}</div>
    ${renderKpiStrip(d)}
    ${renderOverviewSection(d)}
    ${rowN('Recent orders', 'success', [renderRecentOrdersCard(d.recentOrders).replace('admin-dash__cell--6', 'admin-dash__cell--12')])}
  `;

  drawAllCharts(d);
  wireHow(_container, d);
  wireOrderRowClicks(_container);
  wireAlertToggles(_container);
}


// Full-width real-numbers performance overview (replaces the old normalized "All metrics"
// chart). Just a tall canvas — drawPerformanceOverview fills it; no toolbar/legend wiring.
function renderOverviewSection(d) {
  // Name the series the chart ACTUALLY plots, from the same planner the chart's legend uses.
  // These were computed independently before, so the subtitle could read "gross profit"
  // while the legend said "Net profit" on the very same card.
  const { order, byBucket } = buildOverviewBuckets(d);
  const profitWord = planProfitLine(order, byBucket).label.toLowerCase();
  return `
    <section class="admin-dash-row">
      <div class="admin-dash-row__label admin-dash-row__label--cyan">Performance <small>${esc(rangeLabel())}</small></div>
      <div class="admin-dash">
        <div class="admin-dash__cell--12 admin-card">
          <div class="admin-card__title"><span>Performance overview <small>revenue · ${esc(profitWord)} · costs · orders — real values, not normalized</small></span></div>
          <div class="admin-chart-box admin-chart-box--xtall"><canvas id="dash-c-overview"></canvas></div>
          <div id="dash-overview-notes"></div>
        </div>
      </div>
    </section>
  `;
}

// ---------- action alerts ----------

const ALERTS_MOUNT_ID = 'dash-alerts-mount';

// A to-do whose list did not load. Neutral count, and it says it is not a zero.
const failCard = (title, why, span) => alertCard(title, '—', `${why} — this is not a zero. Reload to retry.`, [], 'warning', '', span);

// A to-do entry: [count, html]. count null = its list failed (failCard, always shown); a count
// of 0 is hidden — the queue lists only what needs someone now.
const todo = (count, html) => [count, html];
const shownTodos = (entries) => entries.filter(([n]) => n !== 0).map(([, html]) => html);
const ALL_CLEAR = '<p class="fh-pnl-note">Nothing needs you right now.</p>';

function renderAlertsSection(d) {
  const span = 3;
  // The orders list is the core of this card; without it the count would silently cover only
  // customer requests, so the card says it could not load (even if the requests did).
  const tracking = d.trackingOrders == null ? null : computeTrackingAlert(d.trackingReq, d.trackingOrders);
  const zero = d.searchZero == null ? null : computeZeroSearchAlert(d.searchZero);
  const missingInfo = computeMissingInfoAlert(d.productDiag);
  const lowMargin = d.worstMarginSkus == null && d.marginBrand == null
    ? null : computeLowMarginAlert(d.worstMarginSkus, d.marginBrand, d.worstMarginTruncated);
  const lowUnit = lowMargin?.grain === 'brand' ? 'brands' : 'SKUs';
  // dashboard-summary's own list of sales with no cost of goods (replaces the old ~120-GET scan).
  // Order links go through the ONE order-number vocabulary (ERR-198).
  const orderRefFor = (n) => window.OrderNumber.forDisplay(n) || n;
  const missing = missingCostItems(d.dsum?.actions?.missing_cost, orderRefFor);
  const todos = moneyTodos({ range: d.range, expenses: d.expenseRows, refunds: d.refundRows, invoices: d.invoiceRows, orderRef: orderRefFor });
  const list = (rows, title, why, sev, failWhy) => rows == null
    ? todo(null, failCard(title, failWhy, span))
    : todo(rows.length, alertCard(title, rows.length, why, rows, sev, 'None found', span));

  const cards = [
    tracking == null
      ? todo(null, failCard('Orders needing tracking', 'the list of orders awaiting tracking could not load', span))
      : todo(tracking.count, alertCard('Orders needing tracking', tracking.count,
        'paid/processing orders with no tracking number, plus customer tracking requests', tracking.items, 'danger', 'All caught up', span)),
    missing == null
      ? todo(null, failCard('Sales missing a cost', 'the backend could not list sales with no cost of goods', span))
      : todo(missing.count, alertCard('Sales missing a cost', `${missing.count}`,
        'these sales have no cost of goods recorded, so profit for any range containing them is AT MOST the figure shown — add the cost',
        missing.items, 'danger', 'Every sale has a cost', span)),
    lowMargin == null
      ? todo(null, failCard('Low-margin products', 'the margin lists could not load', span))
      : todo(lowMargin.count, alertCard('Low-margin products', `${lowMargin.count}${lowMargin.capped ? '+' : ''}`,
        `${lowUnit} under ${LOW_MARGIN_PCT}% net margin — reprice or drop`, lowMargin.items, 'warning', 'None under threshold', span)),
    zero == null
      ? todo(null, failCard('Zero-result searches', 'the search report could not load', span))
      : todo(zero.count, alertCard('Zero-result searches', zero.count,
        `searches with ≥${ZERO_SEARCH_MIN} hits returning nothing — add products/synonyms`, zero.items, 'warning', 'No high-volume misses', span)),
    missingInfo.error
      ? todo(null, failCard('Products missing information', missingInfo.error, 12))
      : todo(missingInfo.count, alertCard('Products missing information', `${missingInfo.count}${missingInfo.truncated ? '+' : ''}`,
        'live products with no cost, price, image or weight, and hidden new products waiting for a price — fill them in before they go on sale',
        missingInfo.items, 'warning', 'Every product is complete', 12)),
    // Money housekeeping, read from lists the page already has. Each list that failed says so.
    list(todos.taxAsExpense, 'Tax payment filed as an expense',
      'it is subtracted from net profit until it is moved to “GST / tax payment to IRD”', 'danger', 'the expense list could not load'),
    list(todos.duplicates, 'Possible duplicate expenses',
      'same payee, similar amount, within 5 days — check before it doubles a cost', 'warning', 'the expense list could not load'),
    list(todos.pendingRefunds, 'Refunds still pending',
      'not taken off revenue until processed', 'warning', 'the refunds list could not load'),
    list(todos.invoiceCostOverPrice, 'Invoices costing more than their price',
      'our cost is above the invoice price, both excl. GST', 'danger', 'the invoice list could not load'),
  ];
  const shown = shownTodos(cards);
  return shown.length ? rowN('To do', 'danger', shown) : rowN('To do', 'success', [ALL_CLEAR]);
}

// ---------- staff Today ----------

// Every AdminAPI method the staff branch may call — each one is already called by a page staff
// can open (pages/orders.js, pages/tracking-requests.js, pages/reviews.js via Customers → Reviews).
// tests/dashboard-today-dec2026.test.js holds the staff branch to this list.
const STAFF_API = ['getOrders', 'getTrackingRequests', 'getReviews'];

const listTotal = (resp, rows) => {
  const n = Number(resp?.pagination?.total ?? resp?.meta?.total ?? resp?.total);
  return Number.isFinite(n) ? n : rows.length;
};

// alertCard with a link to its page in the title bar.
const linked = (html, href, text) => html.replace('</span></div>', `</span><a href="#${href}" class="admin-mini-card__sub">${esc(text)} →</a></div>`);

function staffCard(resp, keys, title, why, href, toItem, failWhy) {
  if (resp == null) return todo(null, linked(failCard(title, failWhy, 4), href, 'Open'));
  const rows = firstArray(resp, keys);
  const n = listTotal(resp, rows);
  return todo(n, linked(alertCard(title, n, why, rows.map(toItem), 'warning', 'None', 4), href, 'Open'));
}

// No money anywhere on the staff page: counts, order numbers, status and age only.
function staffRecentOrders(resp) {
  const head = `<div class="admin-card__title"><span>Recent orders <small>latest</small></span><a href="#orders" class="admin-mini-card__sub">View all →</a></div>`;
  if (resp == null) return `<div class="admin-dash__cell--12 admin-card">${head}<div class="admin-dash-inline-empty">Could not load recent orders — reload to retry.</div></div>`;
  const orders = firstArray(resp, ['orders', 'data', 'items']).slice(0, 8);
  if (!orders.length) return `<div class="admin-dash__cell--12 admin-card">${head}<div class="admin-dash-inline-empty">No recent orders</div></div>`;
  const rows = orders.map((o) => {
    const num = o.order_number || o.id || '';
    const status = (o.status || 'pending').toLowerCase();
    return `<tr data-order-id="${esc(String(o.id || num))}" data-order-number="${esc(window.OrderNumber.forDisplay(o.order_number))}">
        <td class="cell-mono cell-ordernum">${esc(window.OrderNumber.forDisplay(num) || num)}</td>
        <td class="cell-truncate">${esc(o.customer_name || o.customer_email || o.email || 'Guest')}</td>
        <td><span class="admin-badge admin-badge--${esc(status)}">${esc(status)}</span></td>
        <td class="cell-muted cell-mono">${esc(timeAgo(o.created_at || o.createdAt))}</td>
      </tr>`;
  }).join('');
  return `<div class="admin-dash__cell--12 admin-card">${head}
    <table class="admin-dash-table"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>When</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderStaffToday(d) {
  const ref = (n) => `#${window.OrderNumber.forDisplay(n) || n}`;
  const cards = [
    staffCard(d.toShip, ['orders', 'data', 'items'], 'Orders to ship', 'paid or processing — pack and ship these', 'orders',
      (o) => ({ label: ref(o.order_number || o.id), href: `orders?focus=${encodeURIComponent(window.OrderNumber.forDisplay(o.order_number) || o.id)}` }),
      'the orders list could not load'),
    staffCard(d.trackingReq, ['requests', 'data', 'items'], 'Tracking requests', 'customers asking where their order is', 'tracking-requests',
      (r) => ({ label: ref(r.order_number || r.order?.order_number || r.id), href: 'tracking-requests' }),
      'the tracking requests could not load'),
    staffCard(d.reviews, ['reviews', 'items', 'data'], 'Reviews to approve', 'customer reviews waiting for a yes or no', 'customers?tab=reviews',
      (r) => ({ label: `${r.rating != null ? `${r.rating}★ ` : ''}${r.product_name || r.title || 'Review'}`, href: 'customers?tab=reviews' }),
      'the reviews list could not load'),
  ];
  const shown = shownTodos(cards);
  return (shown.length ? rowN('To do', 'danger', shown) : rowN('To do', 'success', [ALL_CLEAR]))
    + rowN('Recent orders', 'success', [staffRecentOrders(d.recentOrders)]);
}

// ---------- KPI band ----------

function deltaFor(t, noDelta) {
  if (noDelta || t.prev === undefined) return '';
  return deltaBadge(t.raw, t.prev, t.deltaOpts || {});
}

function renderKpiTile(t, extraClass = '', noDelta = false) {
  const alertCls = t.alert ? ' admin-kpi--alert' : '';
  const tipAttr = t.tooltip ? ` data-tooltip="${esc(t.tooltip)}"` : '';
  // A money tile opens "How it's calculated"; it is a button so the keyboard reaches it.
  const tag = t.how ? 'button' : 'div';
  const howAttr = t.how ? ` type="button" data-how="${esc(t.how)}" aria-label="${esc(`${t.label}: how it's calculated`)}"` : '';
  let h = `<${tag} class="admin-kpi admin-kpi--compact${t.how ? ' admin-kpi--how' : ''}${alertCls}${extraClass}"${howAttr}>`;
  h += `<div class="admin-kpi__label"${tipAttr}>${esc(t.label)}${t.atMost ? ' <span class="admin-kpi__flag">at most</span>' : ''}</div>`;
  // GST basis under the label. Absent = basis not documented — never assume "no line" means "no GST".
  if (t.gst) h += `<div class="admin-kpi__basis">${esc(t.gst)}</div>`;
  if (t.value != null) {
    h += `<div class="admin-kpi__value">${esc(t.value)}</div>`;
    if (t.sub) h += `<div class="admin-kpi__sub">${esc(t.sub)}</div>`;
    h += deltaFor(t, noDelta);
  } else {
    h += missingValue(t.missingWhy || t.tooltip || 'Data unavailable');
    if (t.sub) h += `<div class="admin-kpi__sub">${esc(t.sub)}</div>`;
  }
  h += `</${tag}>`;
  return h;
}

const money = (v) => (v == null ? null : formatPrice(v));

function renderKpiStrip(d) {
  const m = dashboardMoney(d.dsum);
  const f = m.figures;
  const noDelta = FilterState.get('period') === 'all';   // all-time → deltas are meaningless
  // What a shopper sees as out of stock — active, stock 0, packs included (dashboard-summary
  // `actions.out_of_stock`, backend reply 2026-11-26 §3). null = that list was unavailable.
  const oosCount = d.dsum?.actions?.out_of_stock?.count ?? null;
  // Processed refunds in range (refunds-series, dated on refunded_at) ÷ the orders the money
  // counts. Since 2026-11-26 (backend §2) kpi-summary's `refund_rate` uses this same definition
  // (October 0.0, 26 Oct–25 Nov 1.9 — measured equal); this page reads it from the two lists it
  // already has rather than paying for a kpi-summary call.
  const refundPct = f ? refundRatePct(d.refunds, f.orders.value) : null;
  const unpaid = f ? unpaidBillsInRange(d.expenseRows, d.range, d.dsum.current.operating_expenses) : null;
  const why = (fig) => fig?.note || 'Not available for this range.';
  const tiles = f ? [
    { label: 'Revenue', how: 'revenueInclGst', value: money(f.revenueInclGst.value), raw: f.revenueInclGst.value, prev: f.revenueInclGst.prev,
      gst: GST_INCL, missingWhy: why(f.revenueInclGst),
      sub: f.revenueInclGst.refunds ? `after ${formatPrice(f.revenueInclGst.refunds)} refunds` : '',
      tooltip: 'Sales incl. GST, minus refunds processed in the range (on the refund date). Invoices count on their issue date, paid or not. Click for how it’s calculated.' },
    { label: 'Gross Profit', how: 'grossProfit', value: money(f.grossProfit.value), raw: f.grossProfit.value, prev: f.grossProfit.prev,
      stackNext: true, gst: GST_EXCL, atMost: f.grossProfit.atMost, missingWhy: why(f.grossProfit),
      alert: f.grossProfit.atMost,
      tooltip: `Revenue after refunds − cost of goods, both excl. GST. A refund takes the whole ex-GST amount off; goods are not restocked.${f.grossProfit.note ? ` ${f.grossProfit.note}` : ''}` },
    { label: 'Gross Margin', value: fmtPct(f.grossMargin.value), raw: f.grossMargin.value, prev: f.grossMargin.prev,
      alert: f.grossMargin.value != null && f.grossMargin.value < 0, gst: GST_BASE,
      tooltip: 'Gross profit ÷ revenue, both ex GST. Profit quality, not size.' },
    { label: 'Net Profit', how: 'netProfit', value: money(f.netProfit.value), raw: f.netProfit.value, prev: f.netProfit.prev,
      stackNext: true, gst: GST_EXCL, atMost: f.netProfit.atMost, missingWhy: why(f.netProfit),
      alert: (f.netProfit.value != null && f.netProfit.value < 0) || f.netProfit.atMost,
      // Net profit ALREADY includes every bill dated in the range, paid or not (accrual). The
      // second line only says how much of that is still unpaid — it never subtracts again.
      sub: unpaidBillsLine(unpaid),
      tooltip: `Gross profit − Stripe fees − supplier freight − operating expenses, all ex-GST. Expenses count on their bill date, paid or not; a GST payment to IRD is not an expense. Invoiced sales carry no card fee. KNOWN DIFFERENCE: the backend divides Stripe’s 2.65% + $0.30 by 1.15, an order’s own modal deducts it as-is, so a modal take-home reads about $0.47 per card order lower (ERR-255).${f.netProfit.note ? ` ${f.netProfit.note}` : ''}` },
    { label: 'Net Margin', value: fmtPct(f.netMargin.value), raw: f.netMargin.value, prev: f.netMargin.prev,
      alert: f.netMargin.value != null && f.netMargin.value < 0, gst: GST_BASE,
      tooltip: 'Net profit ÷ revenue, both ex GST. What you actually keep.' },
    { label: 'Orders', how: 'orders', value: f.orders.value != null ? String(f.orders.value) : null, raw: f.orders.value, prev: f.orders.prev,
      tooltip: f.orders.note },
    { label: 'Avg Order Value', how: 'aov', value: money(f.aov.value), raw: f.aov.value, prev: f.aov.prev, gst: GST_INCL,
      tooltip: f.aov.note },
    { label: 'Refund Rate', value: refundPct != null ? `${refundPct.toFixed(1)}%` : null,
      alert: refundPct != null && refundPct > 3,
      tooltip: 'Refunds processed in the range (on the refund date) ÷ orders. A count, not a value. Flagged above 3%.' },
    { label: 'Owed to us', how: 'owed', value: money(f.owed.value), raw: f.owed.value, prev: undefined, gst: GST_INCL, stackNext: true,
      alert: f.owed.value != null && f.owed.value > 0, tooltip: f.owed.note },
    { label: 'Overdue invoices', value: money(f.overdue.value), raw: f.overdue.value, prev: undefined, gst: GST_INCL,
      sub: f.overdue.value != null ? `${f.overdue.count} overdue` : null,
      alert: f.overdue.value != null && f.overdue.count > 0, missingWhy: f.overdue.note, tooltip: f.overdue.note },
    { label: 'Out of Stock', value: oosCount != null ? String(oosCount) : null, prev: undefined,
      alert: oosCount > 0, missingWhy: 'The out-of-stock list could not load — this is not a zero.',
      tooltip: 'Products a shopper sees as out of stock right now (active, stock 0), including packs whose parts are out. The supplier-feed view (genuine feed stock ≤ 0) is on Margins → Out of stock.' },
  ] : [];

  if (!f) {
    return `<div class="admin-kpi-grid admin-kpi-grid--8"></div>
      <p class="fh-pnl-note admin-dash-note--alert">${esc(m.warnings[0])}</p>`;
  }
  // 8 cells: each profit tile (stackNext) shares one cell with its margin, Owed with Overdue.
  let html = '<div class="admin-kpi-grid admin-kpi-grid--8">';
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const next = tiles[i + 1];
    if (t.stackNext && next) {
      html += '<div class="admin-kpi-stack">'
            + renderKpiTile(t, ' admin-kpi--half', noDelta)
            + renderKpiTile(next, ' admin-kpi--half', noDelta)
            + '</div>';
      i += 1;
      continue;
    }
    html += renderKpiTile(t, '', noDelta);
  }
  html += '</div>';
  // Fail-soft must be LOUD: an un-costed sale, failed freight or a backend figure that does
  // not add up is written under the strip, not only in a tooltip.
  for (const w of m.warnings) html += `<p class="fh-pnl-note admin-dash-note--alert">${esc(w)}</p>`;
  return html;
}

// ---------- How it's calculated ----------

const HOW = {
  revenueInclGst: { label: 'Revenue', formula: 'Sales incl. GST (shipping charged included) − refunds and chargebacks processed in this period. Web orders count on the day they were placed; invoices on their issue date, paid or not. Cancelled and test orders are left out.' },
  grossProfit: { label: 'Gross Profit', formula: 'Revenue ex GST (after refunds) − cost of goods ex GST. An invoice counts its revenue and cost on its issue date. A refund takes the whole ex-GST amount off; the goods are not restocked.' },
  netProfit: { label: 'Net Profit', formula: 'Gross profit − Stripe card fees − supplier freight − operating expenses, all ex GST. Expenses count on their bill date, paid or not. A GST payment to IRD is not an expense.' },
  orders: { label: 'Orders', formula: 'Web orders placed in the period, plus invoices issued in it. A refunded order still counts; cancelled and test orders do not.' },
  aov: { label: 'Avg Order Value', formula: 'Revenue incl. GST (after refunds) ÷ orders — the backend’s figure.' },
  owed: { label: 'Owed to us', formula: 'Unpaid invoices issued on or before the last day of the period, incl. GST.' },
};

function inputsTable(inputs) {
  if (!inputs.length) return '';
  const rows = inputs.map((i) => `
    <tr>
      <td>${esc(i.label)}</td>
      <td class="cell-mono dash-how-amt">${esc(formatPrice(i.amount))}</td>
      <td class="dash-how-src">${esc(i.source)}</td>
    </tr>`).join('');
  return `<table class="admin-dash-table dash-how-table"><thead><tr><th>Input</th><th>Amount</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function openHow(d, key) {
  const m = dashboardMoney(d.dsum);
  const fig = m.figures?.[key];
  const meta = HOW[key];
  if (!meta) return;
  const parts = [`<p class="dash-how-formula">${esc(meta.formula)}</p>`];
  if (!fig || fig.value == null) {
    parts.push(`<p class="fh-pnl-note admin-dash-note--alert">${esc(fig?.note || m.warnings[0] || 'Not available for this range.')}</p>`);
  } else {
    parts.push(inputsTable(fig.inputs || []));
    parts.push(`<p class="dash-how-total">= <strong>${esc(key === 'orders' ? String(fig.value) : formatPrice(fig.value))}</strong>${fig.basis ? ` <small>${esc(fig.basis)}</small>` : ''}</p>`);
    if (fig.note) parts.push(`<p class="fh-pnl-note${fig.atMost ? ' admin-dash-note--alert' : ''}">${esc(fig.note)}</p>`);
    const ratio = key === 'grossProfit' ? m.figures.grossMargin : key === 'netProfit' ? m.figures.netMargin : null;
    if (ratio?.value != null) parts.push(`<p>Margin: ${esc(fmtPct(ratio.value))} of revenue ex GST.</p>`);
  }
  const r = d.range ? `${d.range.from} – ${d.range.to}` : '';
  parts.push(`<p class="fh-pnl-note">Source: the backend’s dashboard summary for ${esc(r)} (NZ days). This screen adjusts nothing; “calculated” rows are GST arithmetic only.</p>`);
  const dr = Drawer.open({
    title: `${meta.label} — how it’s calculated`,
    body: `<div class="dash-how-body">${parts.join('')}</div>`,
    footer: '<button class="admin-btn admin-btn--ghost" data-x="close">Close</button>',
  });
  dr?.footer?.querySelector('[data-x="close"]')?.addEventListener('click', () => Drawer.close());
}

function wireHow(root, d) {
  root.querySelectorAll('[data-how]').forEach((btn) => btn.addEventListener('click', () => openHow(d, btn.dataset.how)));
}


// ---------- page lifecycle ----------

export default {
  title: 'Today',

  async init(container) {
    _container = container;
    // Dashboard-local defaults (range = all) applied only when the URL omits them,
    // and the bar-width control shown for this page only.
    FilterState.setDefaults({ period: 'all', granularity: 'all' });
    // Money is whole-business (dashboard-summary takes no brand/supplier/status filter), so
    // only the period and bar-width controls are shown — a filter that changed nothing above
    // it would be a lie.
    // Staff Today ignores the date range, so staff get no filter bar (opt-in, ERR-422).
    if (AdminAuth.isOwner()) {
      FilterState.setVisibleFilters(['period']);
      FilterState.setGranularityVisible(true);
    }
    await loadDashboard();
  },

  destroy() {
    Charts.destroyAll();
    FilterState.setGranularityVisible(false);   // hide bar-width control on other pages
    FilterState.setVisibleFilters(null);        // other pages show their own filters again
    // _loadSeq++ below makes any in-flight load decline to clear the spinner, so clear it
    // here — otherwise navigating away mid-load strands one in the next page's filter bar.
    FilterState.setBusy(false);
    _container = null;
    _hasRenderedSuccessfully = false;
    _loadSeq++;                                  // any in-flight load now stale-checks and bails
  },

  async onFilterChange() {
    if (_container) await loadDashboard();
  },
};
