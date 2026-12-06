/**
 * Admin SPA — Entry point, router, shell
 */
const APP_VERSION = '2026.12.01-margin-floor-due';

// STATIC IMPORTS CARRY NO `?v=` TOKEN — do not add one (ERR-124).
//
// A module's identity in the browser IS its URL. `./api.js` and
// `./api.js?v=anything` are two different modules: both get fetched, both get
// evaluated, and their exports are distinct objects. That is exactly what was
// happening here — app.js imported `./api.js?v=dash-async-scan-jul2026` while
// pages/planner.js imported the bare `../api.js`, so AdminAPI existed twice.
// Same split had `components/table.js` loaded twice (27 bare importers vs one
// tokened) and `rich-text-editor.js` twice.
//
// The token bought nothing anyway: vercel.json serves `/js/(.*)` with
// `Cache-Control: public, max-age=0, must-revalidate`, so the browser
// revalidates every module on every load and picks up changes without any
// query string. Cache-busting for the lazily-loaded page modules is handled
// separately and deliberately by APP_VERSION on the dynamic import below —
// that mechanism is systematic and stays.
//
// Pinned by tests/asset-cache-tokens.test.js §4.
import { AdminAuth } from './auth.js';
import './mfa.js'; // window.AdminMfa — API._fetchWithAuth's MFA step-up (handoff 30 Nov §4)
import { FilterState } from './filters.js';
import { AdminAPI } from './api.js';
// The Analytics hub's tab list, shared with pages/analytics.js so the sidebar's
// sub-links and the page's own tab bar can never disagree. See that file's header.
import { ANALYTICS_TABS } from './utils/analytics-tabs.js';
import { CATEGORY_OPTIONS } from './utils/best-sellers.js';

const esc = (s) => Security.escapeHtml(String(s));

// ---- Icons (inline SVG paths, 24x24 viewBox) ----
const I = {
  dashboard: '<path d="M4 5a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v2a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10-2a1 1 0 011-1h4a1 1 0 011 1v6a1 1 0 01-1 1h-4a1 1 0 01-1-1v-6z"/>',
  orders: '<path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"/>',
  customers: '<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87m-4-12a4 4 0 010 7.75"/>',
  products: '<path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12"/>',
  suppliers: '<path d="M1 3h15v13H1zM16 8h4l3 3v5h-7V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  refunds: '<path d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"/>',
  fulfillment: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  analytics: '<path d="M18 20V10M12 20V4M6 20v-6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/>',
  lab: '<path d="M9 3v7.2L4.8 18.4A2 2 0 006.5 21h11a2 2 0 001.7-2.6L15 10.2V3"/><path d="M7 3h10M9 14h6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
  menu: '<path d="M3 12h18M3 6h18M3 18h18"/>',
  sun: '<circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>',
  moon: '<path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/>',
  logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>',
  finance: '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>',
  download: '<path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
  mail: '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6m3 0V4a1 1 0 011-1h4a1 1 0 011 1v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>',
  'lock-open': '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 019.9-1"/>',
  invoice: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="12" y2="9"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>',
};

function icon(name, w = 18, h = 18) {
  return `<svg viewBox="0 0 24 24" width="${w}" height="${h}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${I[name] || ''}</svg>`;
}

// ---- Navigation config ----
// Sidebar is grouped into business-workflow sections (July 2026 IA overhaul —
// see ADMIN_CENTRE_AUDIT.md). Sections read the way an ecommerce operation is
// run — Sales, Catalog, Analytics, Data Operations, Finance, Marketing — rather
// than the order the codebase was built. A section with no item this role may see renders
// nothing at all, header included (see renderSidebar), so all-owner groups don't
// leave orphaned labels for staff.
//
// Sep 2026: every section is now a COLLAPSIBLE GROUP and analytics has its own
// (ADMIN_CENTRE_AUDIT.md §8 item 9 — the deferred fix for the 27-item wall).
// `hubTabs` marks an item whose hub tabs render as indented sub-links beneath it;
// the value names the manifest, never the tabs themselves.
//
// SECTION ORDER IS A DELIBERATE CHOICE, not incidental — three suites assert it by
// source-text index (see the Analytics block below). Reordering a section means
// re-pointing those bounds in the same commit; it is never a cosmetic edit.
//
// KEEP THIS ARRAY FLAT — one level of object literal per entry, no nested arrays or
// objects. tests/admin-ia-overhaul-jul2026.test.js §3 audits owner gating by parsing
// `{ key: '…' … }` with a regex that stops at the first `}`; a nested `children: [...]`
// would make every item after it invisible to that audit and silently reopen the
// direct-hash hole the July pass closed.
//
// IMPORTANT: every `key` here is a route hash. The July 2026 overhaul only
// REGROUPED and RELABELLED items — no key was renamed — so all deep links,
// hub `?tab=` state, ROUTE_REDIRECTS, keyboard nav and the command palette keep
// working untouched. Do not rename a key without also adding a ROUTE_REDIRECTS
// alias for the old one.
const NAV_ITEMS = [
  { section: 'Overview' },
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard' },

  { section: 'Sales' },
  { key: 'orders', label: 'Orders', icon: 'orders' },
  { key: 'quick-order', label: 'Quick Order', icon: 'orders', ownerOnly: true },
  { key: 'invoices', label: 'Invoices', icon: 'invoice', ownerOnly: true },
  { key: 'customers', label: 'Customers', icon: 'customers' },
  // B2B. Owner-only because every write here is super_admin server-side
  // (POST/PATCH /api/admin/business/accounts) — a plain admin would see 403s.
  { key: 'business', label: 'Business', icon: 'customers', ownerOnly: true },
  // Kept top-level (not folded into an Orders tab) so its pending-count badge
  // stays visible as a fulfilment queue.
  { key: 'tracking-requests', label: 'Tracking Requests', icon: 'fulfillment', badge: true },

  { section: 'Catalog' },
  { key: 'products', label: 'Products', icon: 'products' },
  // Every price in one place: the grid, bulk exact/clear-manual, and the margin
  // rules (cc2-pricing.js, moved here from Site Health → Pricing). Owner-only:
  // it shows supplier cost and every write behind it is super_admin. ERR-336.
  { key: 'pricing', label: 'Pricing', icon: 'finance', ownerOnly: true },
  { key: 'ribbon-brands', label: 'Ribbon Brands', icon: 'products' },
  { key: 'product-codes', label: 'Product Codes', icon: 'products', ownerOnly: true },
  // What we PAY, next to what competitors CHARGE. Owner-only because it renders
  // supplier cost on every row, and the endpoints behind it are super_admin. Stays in
  // Catalog (unlike Price Monitor): its day job is mapping supplier lines to products.
  { key: 'supplier-prices', label: 'Supplier Prices', icon: 'suppliers', ownerOnly: true },

  // Everything you READ rather than write. Before Sep 2026 these four were spread
  // across three sections — the hub under "Finance", Demand Ranking / Catalogue
  // Engagement / Price Monitor under "Catalog" — so there was no one place to go
  // and look at how the business is doing.
  //
  // The Sep 2026 pass that created this section put it ABOVE Sales, reasoning that
  // reporting is what the owner opens first. It isn't: the owner works the Orders
  // queue daily and reads analytics periodically, so Sales now sits above Analytics
  // at their request. This is the CURRENT order and it is deliberate — do not
  // "restore" the Analytics-first layout because an old comment or commit implies it.
  // Oct 2026: the owner asked for Catalog ABOVE Analytics too (they maintain products
  // far more often than they read reports), so Analytics now sits below Catalog.
  // The upper bound of this section is `Data Operations`, and three suites hard-code that:
  // tests/admin-analytics-section-sep2026.test.js §1/§2, demand-ranking-jul2026.test.js
  // and catalog-engagement-sep2026.test.js. Move this block and they must move with it.
  { section: 'Analytics' },
  // Route key stays `analytics` (deep links, ?tab= state and the margin /
  // financial-health / website-traffic redirects all resolve through it). The LABEL
  // changed from "Finance" in Sep 2026: under an ANALYTICS header, "Finance" misnames
  // a hub whose seven tabs include Traffic and Acquisition. `hubTabs` gives it the
  // indented sub-links.
  { key: 'analytics', label: 'Performance', icon: 'finance', ownerOnly: true, hubTabs: 'analytics' },
  { key: 'demand-ranking', label: 'Demand Ranking', icon: 'analytics', ownerOnly: true },
  // Catalogue Engagement sits with Demand Ranking: both answer "which products
  // deserve attention", one from interest signals and one from measured views.
  { key: 'catalog-engagement', label: 'Catalogue Engagement', icon: 'analytics', ownerOnly: true },
  // Price Monitor reports competitor prices and margin gaps. It can also WRITE prices,
  // which is why it sat under Catalog until Sep 2026 — but the owner reads it far more
  // often than they reprice from it, and it belongs beside the margin analysis it feeds.
  { key: 'price-monitor', label: 'Price Monitor', icon: 'finance', ownerOnly: true },

  { section: 'Data Operations' },
  { key: 'sync-report', label: 'Feed Sync', icon: 'products', ownerOnly: true },
  { key: 'pending-changes', label: 'Pending Changes', icon: 'orders', ownerOnly: true },
  { key: 'genuine-image-audit', label: 'Image Audit', icon: 'image', ownerOnly: true },
  // Renamed from "Control Center" (July 2026) — the label was vague; its tabs are
  // health / pricing / packs / integrity / SEO / links / infra. The ROUTE key stays
  // `control-center` so `#control-center?tab=…` deep links and cc2-topbar keep working.
  { key: 'control-center', label: 'Site Health', icon: 'lab', ownerOnly: true },

  // Expenses is a ledger you WRITE, which is why it stayed here when the analytics
  // hub moved out in Sep 2026 — its Overview tab reports, but its other two tabs are
  // data entry. A one-item section, like Overview and Content.
  { section: 'Finance' },
  { key: 'expenses', label: 'Expenses', icon: 'invoice', ownerOnly: true },

  { section: 'Marketing' },
  { key: 'promotions', label: 'Promotions', icon: 'finance', ownerOnly: true },
  { key: 'segments', label: 'Segments', icon: 'mail', ownerOnly: true },
  // Google Ads negative-keyword suggestions: nothing reaches Ads until the owner approves (item 18, ERR-313).
  { key: 'ads-negatives', label: 'Negative Keywords', icon: 'search', ownerOnly: true },

  // Content — editing the words on the public information pages. This is a GUI over a
  // git commit (pages/page-copy.js writes html/*.html and opens a PR), NOT a CMS: the
  // retired legal-content CMS injected copy at render time, which made served HTML and
  // rendered DOM disagree = cloaking (ERR-065 → ERR-069). ROUTE_REDIRECTS['legal-content']
  // below deliberately still points at 'settings', not here — it is an equality assertion
  // in tests/legal-cms-retired-jul2026.test.js §3.
  { section: 'Content' },
  { key: 'page-copy', label: 'Page Copy', icon: 'invoice', ownerOnly: true },

  { section: 'System' },
  { key: 'abuse', label: 'Abuse', icon: 'lock', ownerOnly: true },
  { key: 'recovery', label: 'Recovery', icon: 'refunds', ownerOnly: true },
  { key: 'planner', label: 'Planner', icon: 'calendar' },
  { key: 'settings', label: 'Settings', icon: 'settings', ownerOnly: true },
];

// ---- Owner-only route gating (single source of truth) ----
// Previously two lists governed owner access — the `ownerOnly` flags above AND a
// separate hardcoded array inside navigate(). They drifted: the array covered only
// 8 of the owner pages, so the other 8 (promotions, analytics, price-monitor,
// genuine-image-audit, pending-changes, segments, abuse, recovery) were hidden from
// the sidebar yet still LOADED via a direct hash. Deriving the gate from NAV_ITEMS
// closes that hole and guarantees the two can never diverge again.
const NAV_BY_KEY = new Map(NAV_ITEMS.filter(i => i.key).map(i => [i.key, i]));
// Owner surfaces reachable by direct hash but not shown in the sidebar (they render
// as tabs inside an owner hub and also self-gate in-page; listing them here gives a
// direct #hash the same central "Access Restricted" stub instead of a bare load).
const EXTRA_OWNER_ROUTES = new Set(['contacts', 'cc-profit', 'cc-market-intel']);
function isOwnerOnlyRoute(pageName) {
  const item = NAV_BY_KEY.get(pageName);
  return !!(item && item.ownerOnly) || EXTRA_OWNER_ROUTES.has(pageName);
}

// Legacy route redirects — old pages now merged into parent pages / hubs.
const ROUTE_REDIRECTS = {
  // "Dashboard (new)" was merged into the Dashboard (owner 2026-11-26) — keep the bookmark.
  'dashboard-new': 'dashboard',
  'refunds': 'orders',
  'ribbons': 'products', // retired May 2026 — preserved so old bookmarks land on Products
  'reviews': 'customers',
  // These two land on their own TAB, not just the hub. They pointed at a bare
  // `analytics` until Sep 2026 — so #margin, a bookmark whose whole meaning is "take me
  // to Margins", dropped you on Revenue. It could not have been fixed before: arriving
  // at `analytics?tab=margins` from another page worked, but from inside the hub the
  // router ignored the change entirely (ERR-208). `website-traffic` below has always
  // carried its tab; these now match it.
  'margin': 'analytics?tab=margins',
  'financial-health': 'analytics?tab=health',
  'coupons': 'promotions',
  // June 2026 IA overhaul — folded surfaces keep working from old bookmarks,
  // landing on the exact tab (hubs read ?tab= from the hash).
  'website-traffic': 'analytics?tab=traffic',   // the hub's "Traffic" tab
  'image-audit': 'genuine-image-audit',         // legacy image audit retired
  'contact-emails': 'settings?tab=notifications', // now a Settings hub tab
  'shipping-rates': 'settings?tab=shipping',
  // Legal Content CMS retired 2026-07-14 (ERR-069) — module and Settings tab both
  // deleted. Kept as a redirect (not removed) so an old bookmark lands on the
  // Settings hub instead of "Error Loading Page"; it points at the hub itself
  // rather than ?tab=legal, because that tab no longer exists.
  'legal-content': 'settings',
  'site-lock': 'settings?tab=site-lock',
};

// ---- Route allow-list (security audit, Dec 2026) ----
// The route IS the import path (`./pages/${name}.js` in loadPage), but the owner gate
// looks the name up exactly — so `#./expenses` or `#x/../pricing` missed the gate and
// still imported the owner page. A route is a bare lowercase slug naming a sidebar page,
// a direct-hash owner surface or a legacy redirect (the three lists above, no fourth);
// anything else gets the Page Not Found stub. The backend is the real gate.
function isKnownRoute(name) {
  return /^[a-z0-9-]+$/.test(name)
    && (NAV_BY_KEY.has(name) || EXTRA_OWNER_ROUTES.has(name)
      || Object.prototype.hasOwnProperty.call(ROUTE_REDIRECTS, name));
}

// ---- Page module cache ----
const _pages = {};
async function loadPage(name) {
  if (_pages[name]) return _pages[name];
  try {
    const mod = await import(`./pages/${name}.js?v=${APP_VERSION}`);
    _pages[name] = mod.default;
    return mod.default;
  } catch (e) {
    DebugLog.error(`[Router] Failed to load page: ${name}`, e);
    return null;
  }
}

// ---- App State ----
let _currentPage = null;
let _currentPageName = null;
// Monotonic navigation token. Bumped on every navigate() so a page whose
// async init() resolves/rejects LATE (e.g. its fetch finishes after the user
// already moved on) can detect it's been superseded and avoid clobbering the
// page that now owns the shared #main-content. Fixes the "go to Tracking then
// back to Orders → Error Loading Page" race.
let _navToken = 0;

// ---- Shell Rendering ----
// ---- Sidebar group state ----
// Sep 2026: sidebar sections are collapsible (ADMIN_CENTRE_AUDIT.md §8 item 9).
// We persist ONLY the ids the operator explicitly collapsed, never the expanded ones —
// so a section added in a later release defaults to open instead of inheriting a stale
// preference that was recorded before it existed.
const NAV_GROUPS_KEY = 'admin_nav_groups';

function readCollapsedGroups() {
  try {
    const arr = JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : []);
  } catch {
    return new Set(); // private mode / corrupted value — every group open is the safe default
  }
}

function writeCollapsedGroups(set) {
  try { localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify([...set])); } catch { /* non-fatal */ }
}

const groupId = (section) =>
  String(section).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The indented sub-links under a hub item. `hubTabs` names a manifest, never the tabs:
// the Analytics rows come from the same ANALYTICS_TABS that pages/analytics.js renders
// its own bar from, so the sidebar cannot list a tab the page doesn't have (or miss one
// it does). Sub-links carry BOTH data-nav (the route) and data-nav-tab (the ?tab= value)
// — setActiveNav needs the pair to tell "Traffic" from "Performance".
function hubTabsFor(item) {
  return item.hubTabs === 'analytics' ? ANALYTICS_TABS : [];
}

function hubTabRowsHtml(item) {
  return hubTabsFor(item).map(t => `
        <a href="#${esc(item.key)}?tab=${esc(t.id)}" class="admin-nav-item admin-nav-item--sub"
           data-nav="${esc(item.key)}" data-nav-tab="${esc(t.id)}" data-tooltip="${esc(t.label)}">
          <span class="admin-nav-label">${esc(t.label)}</span>
        </a>`).join('');
}

function navRowHtml(item) {
  if (item.divider) return '<div class="admin-nav-divider"></div>';
  const navHref = item.href || `#${item.key}`;
  const badgeHtml = item.badge
    ? ` <span class="admin-nav-badge" id="nav-badge-${esc(item.key)}" style="display:none"></span>`
    : '';
  return `
        <a href="${esc(navHref)}" class="admin-nav-item" data-nav="${esc(item.key)}" data-tooltip="${esc(item.label)}">
          ${icon(item.icon)}
          <span class="admin-nav-label">${esc(item.label)}${badgeHtml}</span>
        </a>${hubTabRowsHtml(item)}`;
}

function renderSidebar() {
  const sidebar = document.getElementById('sidebar');
  const isOwner = AdminAuth.isOwner();

  let html = `
    <div class="admin-sidebar__brand-row">
      <a class="admin-sidebar__brand" href="#dashboard">
        <div class="admin-sidebar__logo">${icon('products', 18, 18)}</div>
        <div>
          <div class="admin-sidebar__title">InkCartridges</div>
          <div class="admin-sidebar__subtitle">Admin Panel</div>
        </div>
      </a>
      <button class="admin-sidebar__back-btn" id="back-to-site" aria-label="Back to site" data-tooltip="Back to site">
        ${icon('logout', 16, 16)}
      </button>
    </div>
    <nav class="admin-sidebar__nav" id="admin-nav">
  `;

  // Bucket the flat NAV_ITEMS into sections FIRST. The July 2026 rule — a section whose
  // every item is hidden from this role must render nothing at all, header included —
  // used to be a "pending label" string emitted just before the first visible child.
  // That worked when the header and the items were unrelated siblings; a real group
  // wrapper has to be opened before its children, so the decision has to be made up
  // front. Same rule, decided earlier.
  const groups = [];
  let current = { section: null, items: [] };
  groups.push(current);
  for (const item of NAV_ITEMS) {
    if (item.section) {
      current = { section: item.section, items: [] };
      groups.push(current);
      continue;
    }
    if (item.ownerOnly && !isOwner) continue;
    current.items.push(item);
  }

  const collapsed = readCollapsedGroups();
  for (const g of groups) {
    if (!g.items.length) continue;
    const rows = g.items.map(navRowHtml).join('');
    if (!g.section) { html += rows; continue; }   // items before the first section header
    const gid = groupId(g.section);
    const isCollapsed = collapsed.has(gid);
    // The label keeps the .admin-nav-section__label class so the existing theme colours
    // and the 60px-rail "hide every label" rule keep applying to it unchanged.
    html += `
      <div class="admin-nav-group${isCollapsed ? ' is-collapsed' : ''}" data-group="${esc(gid)}">
        <button type="button" class="admin-nav-group__toggle admin-nav-section__label"
                data-nav-group-toggle="${esc(gid)}"
                aria-expanded="${isCollapsed ? 'false' : 'true'}" aria-controls="navgrp-${esc(gid)}">
          <span class="admin-nav-group__text">${esc(g.section)}</span>
          <span class="admin-nav-group__chevron">${icon('chevronDown', 12, 12)}</span>
        </button>
        <div class="admin-nav-group__items" id="navgrp-${esc(gid)}">${rows}
        </div>
      </div>
    `;
  }

  html += `
    </nav>
    <div class="admin-sidebar__footer">
      <div class="admin-user-card" id="user-card">
        <div class="admin-avatar">${esc(AdminAuth.getInitials())}</div>
        <div class="admin-user-card__info">
          <div class="admin-user-card__name">${esc(AdminAuth.getDisplayName())}</div>
          <div class="admin-user-card__role">${esc(AdminAuth.getRoleLabel())}</div>
        </div>
      </div>
    </div>
  `;

  sidebar.innerHTML = html;

  // Collapse button lives outside sidebar to avoid overflow clipping
  const collapseBtn = document.createElement('button');
  collapseBtn.className = 'admin-sidebar__collapse-btn';
  collapseBtn.id = 'sidebar-collapse-btn';
  collapseBtn.setAttribute('aria-label', 'Collapse sidebar');
  collapseBtn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;
  document.getElementById('app-shell').appendChild(collapseBtn);
  collapseBtn.addEventListener('click', toggleCollapse);

  // Collapse/expand a sidebar group. One delegated listener on the nav — the rows inside
  // are anchors and must keep their normal navigation, so we only act on the toggle.
  document.getElementById('admin-nav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-nav-group-toggle]');
    if (!btn) return;
    const group = btn.closest('.admin-nav-group');
    if (!group) return;
    const nowCollapsed = group.classList.toggle('is-collapsed');
    btn.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
    const set = readCollapsedGroups();
    if (nowCollapsed) set.add(btn.dataset.navGroupToggle);
    else set.delete(btn.dataset.navGroupToggle);
    writeCollapsedGroups(set);
  });

  // Back to site - via explicit sidebar button and user card click
  const goToSite = () => { window.location.href = '/'; };
  document.getElementById('back-to-site')?.addEventListener('click', goToSite);
  document.getElementById('user-card')?.addEventListener('click', goToSite);

  // Mobile sidebar toggle - floating button, only visible on small screens via CSS
  const mobileMenu = document.getElementById('mobile-menu-toggle');
  if (mobileMenu) {
    mobileMenu.hidden = false;
    mobileMenu.addEventListener('click', toggleSidebar);
  }
  document.getElementById('sidebar-backdrop')?.addEventListener('click', toggleSidebar);
}

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  sidebar.classList.toggle('open');
  backdrop.classList.toggle('open');
}

function toggleCollapse() {
  const sidebar = document.getElementById('sidebar');
  const shell = document.getElementById('app-shell');
  const isNowCollapsed = sidebar.classList.toggle('admin-sidebar--collapsed');
  shell.style.setProperty('--sidebar-w', isNowCollapsed ? '60px' : '240px');
  localStorage.setItem('admin_sidebar_collapsed', isNowCollapsed ? '1' : '');
}

// ---- Router ----
function getRouteFromHash() {
  const hash = window.location.hash.replace('#', '').split('?')[0];
  return hash || 'dashboard';
}

/**
 * The part of the address BELOW the route — today just `?tab=`, which is how every hub
 * (#analytics, #control-center, #settings, #orders, …) records which panel is showing.
 * getRouteFromHash() throws this away on purpose; the router needs both halves.
 */
function getRouteDetailFromHash() {
  const hash = window.location.hash.replace('#', '');
  const q = hash.indexOf('?');
  if (q < 0) return {};
  const tab = new URLSearchParams(hash.slice(q + 1)).get('tab');
  return tab ? { tab } : {};
}

/**
 * Paint the sidebar for `route` (+ `tab`, when the page has told us which one is showing).
 *
 * A hub route matches TWO kinds of row: the parent item (data-nav only) and its indented
 * sub-links (data-nav + data-nav-tab). Exactly one of them should read as "you are here":
 * the sub-link when we know the tab, the parent otherwise. The parent of an active
 * sub-link keeps a quieter `is-current-hub` marker so the trail doesn't lose its middle
 * step.
 */
function setActiveNav(route, tab) {
  const rows = document.querySelectorAll('.admin-nav-item');
  let subMatch = null;
  if (tab) {
    for (const el of rows) {
      if (el.dataset.nav === route && el.dataset.navTab === tab) { subMatch = el; break; }
    }
  }
  rows.forEach(el => {
    const isRoute = el.dataset.nav === route;
    const isSub = !!el.dataset.navTab;
    el.classList.toggle('active', subMatch ? el === subMatch : (isRoute && !isSub));
    el.classList.toggle('is-current-hub', !!subMatch && isRoute && !isSub);
  });
  expandGroupFor(subMatch || document.querySelector('.admin-nav-item.active'));
}

/**
 * Open the group holding the active row. Deliberately NOT persisted: showing you where
 * you are should not silently rewrite a section you chose to keep shut — the stored set
 * records explicit toggles only.
 */
function expandGroupFor(el) {
  const group = el?.closest?.('.admin-nav-group');
  if (!group || !group.classList.contains('is-collapsed')) return;
  group.classList.remove('is-collapsed');
  group.querySelector('[data-nav-group-toggle]')?.setAttribute('aria-expanded', 'true');
}

async function navigate(pageName) {
  // Only a known route reaches the redirect map, the owner gate's verdict and the import.
  const knownRoute = isKnownRoute(pageName);
  // Handle legacy route redirects
  if (knownRoute && ROUTE_REDIRECTS[pageName]) {
    pageName = ROUTE_REDIRECTS[pageName];
    window.location.hash = pageName;
    return;
  }

  // Claim this navigation. Any await below that resolves after a newer
  // navigate() must bail rather than touch the shared content area.
  const myToken = ++_navToken;

  // Destroy current page
  if (_currentPage && _currentPage.destroy) {
    _currentPage.destroy();
  }

  // Update nav active state. The tab (if any) is refined a moment later by the page's
  // own admin:tab-change announcement — a bare #analytics resolves to a default tab that
  // only the hub knows.
  setActiveNav(pageName, getRouteDetailFromHash().tab);

  // Close mobile sidebar
  document.getElementById('sidebar')?.classList.remove('open');
  document.getElementById('sidebar-backdrop')?.classList.remove('open');

  // Show loading in content
  const content = document.getElementById('main-content');
  content.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;min-height:40vh">
      <div class="admin-loading__spinner"></div>
    </div>
  `;

  // Owner-only page check — gate derived from NAV_ITEMS (see isOwnerOnlyRoute),
  // so every owner page is covered, not a hand-maintained subset.
  if (isOwnerOnlyRoute(pageName) && !AdminAuth.isOwner()) {
    if (myToken !== _navToken) return; // superseded — don't stomp the newer page's state
    content.innerHTML = `
      <div class="admin-stub">
        <div class="admin-stub__title">Access Restricted</div>
        <div class="admin-stub__text">This page is available to account owners only.</div>
      </div>
    `;
    _currentPage = null;
    _currentPageName = null;
    return;
  }

  // Load page module
  const page = knownRoute ? await loadPage(pageName) : null;
  if (myToken !== _navToken) return; // superseded during dynamic import
  if (!page) {
    content.innerHTML = `
      <div class="admin-stub">
        <div class="admin-stub__title">Page Not Found</div>
        <div class="admin-stub__text">The page "${esc(pageName)}" could not be loaded.</div>
      </div>
    `;
    _currentPage = null;
    _currentPageName = null;
    return;
  }

  // Update title
  document.title = `${page.title || pageName} | Admin | InkCartridges.co.nz`;

  // Reset filter bar visibility — page init() will hide it if not needed
  FilterState.showBar(true);

  // Init page
  content.innerHTML = '';
  _currentPage = page;
  _currentPageName = pageName;

  try {
    await page.init(content);
  } catch (e) {
    // If a newer navigation already took over, this is a stale failure from a
    // page we've moved on from — log it but don't overwrite the current page.
    if (myToken !== _navToken) {
      DebugLog.error(`[Router] Stale page init error (${pageName}, superseded):`, e);
      return;
    }
    DebugLog.error(`[Router] Page init error (${pageName}):`, e);
    content.innerHTML = `
      <div class="admin-stub">
        <div class="admin-stub__title">Error Loading Page</div>
        <div class="admin-stub__text">${esc(e.message)}</div>
      </div>
    `;
  }
}


// ---- Command Palette ----
let _cmdPaletteOpen = false;

function openCommandPalette() {
  if (_cmdPaletteOpen) return;
  _cmdPaletteOpen = true;

  const isOwner = AdminAuth.isOwner();
  const pages = NAV_ITEMS.filter(item => !item.divider && !item.section && (!item.ownerOnly || isOwner));
  const commands = pages.map(item => ({ key: item.key, label: item.label, icon: item.icon, type: 'page' }));

  // Hub tabs are real destinations with their own addresses, so they are searchable too —
  // "traffic" and "acquisition" are things the owner looks for by name, not by remembering
  // which hub they were filed under. Same manifest as the sidebar; gated with its parent.
  for (const item of pages) {
    if (!item.hubTabs) continue;
    for (const t of hubTabsFor(item)) {
      commands.push({
        key: item.key,
        hash: `${item.key}?tab=${t.id}`,
        label: `${item.label} \u203a ${t.label}`,
        icon: item.icon,
        type: 'page',
      });
    }
  }

  commands.push(
    { key: '_theme', label: 'Toggle Theme (Light/Dark)', icon: 'sun', type: 'action' },
  );

  const overlay = document.createElement('div');
  overlay.className = 'cmd-palette-overlay';
  overlay.innerHTML = `
    <div class="cmd-palette">
      <div class="cmd-palette__input-wrap">
        ${icon('search', 18, 18)}
        <input class="cmd-palette__input" placeholder="Search pages, actions\u2026" autocomplete="off" autofocus>
      </div>
      <div class="cmd-palette__results"></div>
      <div class="cmd-palette__footer">
        <span><kbd>\u2191\u2193</kbd> Navigate</span>
        <span><kbd>Enter</kbd> Select</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const input = overlay.querySelector('.cmd-palette__input');
  const results = overlay.querySelector('.cmd-palette__results');
  let activeIdx = 0;
  let filtered = [...commands];

  function renderResults() {
    results.innerHTML = filtered.map((cmd, i) =>
      `<div class="cmd-palette__item${i === activeIdx ? ' active' : ''}" data-idx="${i}">
        ${icon(cmd.icon, 16, 16)}
        <span class="cmd-palette__item-label">${esc(cmd.label)}</span>
        ${cmd.type === 'page' ? `<span class="cmd-palette__item-hint">#${esc(cmd.hash || cmd.key)}</span>` : ''}
      </div>`
    ).join('') || '<div style="padding:16px;text-align:center;color:var(--text-muted);font-size:13px">No results</div>';
  }

  function execCommand(cmd) {
    closeCommandPalette();
    if (cmd.type === 'page') {
      window.location.hash = cmd.hash || cmd.key;
    } else if (cmd.key === '_theme') {
      const root = document.querySelector('.admin');
      const current = root.getAttribute('data-theme');
      root.setAttribute('data-theme', current === 'light' ? 'dark' : 'light');
    }
  }

  function closeCommandPalette() {
    overlay.remove();
    _cmdPaletteOpen = false;
  }

  renderResults();
  input.focus();

  input.addEventListener('input', () => {
    const q = input.value.toLowerCase().trim();
    filtered = q ? commands.filter(c => c.label.toLowerCase().includes(q)) : [...commands];
    activeIdx = 0;
    renderResults();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = Math.min(activeIdx + 1, filtered.length - 1); renderResults(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = Math.max(activeIdx - 1, 0); renderResults(); }
    else if (e.key === 'Enter' && filtered[activeIdx]) { e.preventDefault(); execCommand(filtered[activeIdx]); }
    else if (e.key === 'Escape') { e.preventDefault(); closeCommandPalette(); }
  });

  results.addEventListener('click', (e) => {
    const item = e.target.closest('.cmd-palette__item');
    if (item) {
      const idx = parseInt(item.dataset.idx, 10);
      if (filtered[idx]) execCommand(filtered[idx]);
    }
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeCommandPalette();
  });
}

// ---- Shortcuts Help ----
let _shortcutsOpen = false;

function showShortcutsHelp() {
  if (_shortcutsOpen) return;
  _shortcutsOpen = true;

  const overlay = document.createElement('div');
  overlay.className = 'shortcuts-overlay';
  overlay.innerHTML = `
    <div class="shortcuts-panel">
      <h3>Keyboard Shortcuts</h3>
      <dl>
        <dt>Ctrl+K</dt><dd>Command Palette</dd>
        <dt>/</dt><dd>Focus Search</dd>
        <dt>Esc</dt><dd>Close / Clear Search</dd>
        <dt>g d</dt><dd>Go to Dashboard</dd>
        <dt>g p</dt><dd>Go to Products</dd>
        <dt>g o</dt><dd>Go to Orders</dd>
        <dt>g a</dt><dd>Go to Performance (Analytics)</dd>
        <dt>g c</dt><dd>Go to Customers</dd>
        <dt>j / k</dt><dd>Navigate table rows</dd>
        <dt>Enter</dt><dd>Open focused row</dd>
        <dt>x</dt><dd>Toggle row selection</dd>
        <dt>?</dt><dd>Show this help</dd>
      </dl>
    </div>
  `;
  document.body.appendChild(overlay);

  function close() { overlay.remove(); _shortcutsOpen = false; }
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function handler(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', handler); }
  });
}

// ---- Global Keyboard Shortcuts ----
function initKeyboardShortcuts() {
  let gPending = false;
  let gTimer = null;

  document.addEventListener('keydown', (e) => {
    const inInput = e.target.closest('input, textarea, select, [contenteditable]');

    // Cmd/Ctrl+K — Command Palette
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      openCommandPalette();
      return;
    }

    if (inInput) return;

    // ? — Shortcuts help
    if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      showShortcutsHelp();
      return;
    }

    // g + key — Go to page
    if (e.key === 'g' && !e.ctrlKey && !e.metaKey && !gPending) {
      gPending = true;
      clearTimeout(gTimer);
      gTimer = setTimeout(() => { gPending = false; }, 500);
      return;
    }

    if (gPending) {
      gPending = false;
      clearTimeout(gTimer);
      const goMap = { d: 'dashboard', p: 'products', o: 'orders', a: 'analytics', c: 'customers', s: 'settings' };
      const target = goMap[e.key];
      if (target) { e.preventDefault(); window.location.hash = target; }
      return;
    }
  });
}

// ---- Boot ----
async function boot() {
  const loading = document.getElementById('app-loading');
  const shell = document.getElementById('app-shell');

  try {
    // Auth check
    await AdminAuth.init();

    // Render shell
    renderSidebar();

    // Restore sidebar collapse state
    if (localStorage.getItem('admin_sidebar_collapsed') === '1') {
      document.getElementById('sidebar').classList.add('admin-sidebar--collapsed');
      document.getElementById('app-shell').style.setProperty('--sidebar-w', '60px');
    }

    // Global keyboard shortcuts
    initKeyboardShortcuts();

    // Init filters
    const filterBar = document.getElementById('filter-bar');
    FilterState.init(filterBar);

    // Load filter options + the store's earliest-data date, in parallel (one round-trip
    // of latency). The earliest date anchors the 'all' period at real data, so it must be
    // set before the initial navigate() → dashboard's first load (which defaults to 'all').
    const [brands, suppliers, dataStart] = await Promise.all([
      AdminAPI.getBrands(),
      AdminAPI.getSuppliers(),
      AdminAPI.getEarliestOrderDate(),
    ]);
    if (brands && Array.isArray(brands)) {
      FilterState.setOptions('brands', brands.map(b => typeof b === 'string' ? b : b.name || b.brand || String(b)));
    }
    if (suppliers && Array.isArray(suppliers)) {
      FilterState.setOptions('suppliers', suppliers.map(s => typeof s === 'string' ? s : s.name || String(s)));
    }
    if (dataStart) FilterState.setDataStartDate(dataStart);
    // Fixed codes, not data: category_filter matches products.category (BF-090).
    FilterState.setOptions('categories', CATEGORY_OPTIONS);

    // Wire filter changes to current page
    FilterState.subscribe(() => {
      if (_currentPage && _currentPage.onFilterChange) {
        _currentPage.onFilterChange(FilterState);
      }
    });

    // Show shell
    loading.classList.add('fade-out');
    setTimeout(() => loading.remove(), 300);
    shell.hidden = false;

    // Populate the pending tracking-requests badge (non-blocking).
    refreshTrackingRequestsBadge();

    // Hash change listener. Must be attached BEFORE the initial navigate(): the shell is
    // already visible, so a nav link clicked while the first page is still awaiting its
    // init() fires a hashchange that would otherwise land with no listener and be dropped.
    // The hash then already matches the target, so re-clicking fires nothing and the router
    // stays wedged on the old page. navigate()'s _navToken guard covers the re-entry.
    window.addEventListener('hashchange', () => {
      const newRoute = getRouteFromHash();
      if (newRoute !== _currentPageName) {
        navigate(newRoute);
        return;
      }
      // Same page, different address: a sidebar sub-link into the hub we are already on.
      // Until Sep 2026 this branch did not exist, so the click was silent — the hash
      // changed, this listener compared route-without-query, saw no change and returned,
      // and the hub only ever read ?tab= in its init() (ERR-208). Any hub can opt in by
      // exporting onRouteChange; there is no registry to keep in step.
      const detail = getRouteDetailFromHash();
      setActiveNav(newRoute, detail.tab);
      _currentPage?.onRouteChange?.(detail);
    });

    // A tab switched from INSIDE a page. Hubs persist the tab with history.replaceState
    // (no back-button clutter), which fires no hashchange, so the announcement is the only
    // way the sidebar hears about it. It is a DOM event rather than a call because app.js
    // is evaluated as two module instances (see the __ADMIN_BOOTED__ guard below) and the
    // page modules import the one that does NOT own this sidebar.
    window.addEventListener('admin:tab-change', (e) => {
      const { route, tab } = e.detail || {};
      if (route && route === _currentPageName) setActiveNav(route, tab);
    });

    // Initial route
    const route = getRouteFromHash();
    await navigate(route);

    // Reconcile: if the hash moved on while the initial navigate() was in flight, catch up.
    const settled = getRouteFromHash();
    if (settled !== _currentPageName) await navigate(settled);

  } catch (e) {
    DebugLog.error('[Admin] Boot failed:', e);
    // AdminAuth.init() has already navigated away for 'refused' (the server said
    // no) and 'signed-out' (the session is gone). 'unreachable' deliberately
    // does NOT navigate — we have no answer, so we owe the operator the reason
    // on the page they are still looking at rather than a silent bounce to
    // /account that reads as "you have lost your admin rights" (ERR-188).
    if (e && e.reason === 'unreachable') renderBackendUnavailable(e);
    if (e && e.reason === 'mfa') renderMfaNeeded(e);
  }
}

/** Boot verify got MFA_REQUIRED / MFA_ENROLLMENT_REQUIRED and the prompt was cancelled. */
function renderMfaNeeded(err) {
  const loading = document.getElementById('app-loading');
  if (!loading) return;
  const msg = (err && err.access && err.access.message) || 'Two-step verification is required for this account.';
  loading.classList.remove('fade-out');
  loading.innerHTML = `
    <div class="admin-stub">
      <div class="admin-stub__title">Verify it’s you</div>
      <div class="admin-stub__text" style="margin-bottom:16px">${esc(msg)} Your admin access is unchanged.</div>
      <button class="admin-btn admin-btn--primary" id="admin-retry-boot" type="button">Enter code</button>
    </div>
  `;
  const retry = document.getElementById('admin-retry-boot');
  if (retry) retry.addEventListener('click', () => window.location.reload());
}

/**
 * The admin equivalent of a 502 page, rendered in place of the boot spinner.
 *
 * Deliberately NOT a redirect. The whole defect this fixes is that an outage
 * and a revoked role produced identical, wordless behaviour; this screen exists
 * to say which one happened. It reuses the .admin-stub block already used by
 * the owner-only gate, inside #app-loading (position:fixed, centred) because
 * the shell has not been rendered — the sidebar needs a role we never got.
 */
function renderBackendUnavailable(err) {
  const loading = document.getElementById('app-loading');
  if (!loading) return;

  const access = (err && err.access) || {};
  const status = access.status ? `HTTP ${access.status}` : 'no response';

  // The request id correlates this failure with the backend's own logs. Shown
  // only when the response carried one — a blank line labelled 'Request ID'
  // would be worse than no line at all.
  const rid = access.requestId
    ? `<div class="admin-stub__text" style="margin-bottom:0;font-size:12px;opacity:.75">Request ID <code>${esc(access.requestId)}</code></div>`
    : '';

  loading.classList.remove('fade-out');
  loading.innerHTML = `
    <div class="admin-stub">
      <div class="admin-stub__title">Admin Centre unavailable</div>
      <div class="admin-stub__text">
        Couldn't reach the backend to verify your access (${esc(status)}) after 3 attempts.
        This is a server outage, <strong>not</strong> a problem with your account —
        your admin role is unchanged and nothing needs to be re-granted.
      </div>
      <div class="admin-stub__text" style="margin-bottom:16px">
        The rest of the site is affected too: search, the cart and checkout all
        use the same API. Check the service status, then try again.
      </div>
      <button class="admin-btn admin-btn--primary" id="admin-retry-boot" type="button">Try again</button>
      ${rid}
    </div>
  `;

  const retry = document.getElementById('admin-retry-boot');
  if (retry) {
    retry.addEventListener('click', () => {
      retry.disabled = true;
      retry.textContent = 'Retrying…';
      // A full reload rather than re-calling boot(): boot() aborted at its first
      // await, so nothing is half-rendered, and a reload also re-runs the edge
      // and session checks that a bare retry would skip.
      window.location.reload();
    });
  }
}

// Start when module loads (deferred by type="module").
// Guard against double-boot: app.js can be evaluated under two distinct ES-module URLs
// (the versioned entry <script> vs the bare `../app.js` imports in page modules). Each
// URL is its own module instance and would run boot() again — registering a second
// FilterState subscriber, so every dashboard load fires all analytics endpoints twice
// and trips the backend rate limiter (429s). The shared-global flag collapses it to one.
if (!window.__ADMIN_BOOTED__) {
  window.__ADMIN_BOOTED__ = true;
  boot();
}

// ---- Export dropdown helper ----
function exportDropdown(id, label = 'Export') {
  return `
    <div class="admin-export-dropdown" id="${id}" style="position:relative;display:inline-block">
      <button class="admin-btn admin-btn--ghost" data-export-toggle>
        ${icon('download', 14, 14)} ${esc(label)}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-left:4px"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
      <div class="admin-export-menu" style="display:none;position:absolute;right:0;top:100%;margin-top:4px;background:var(--bg-card, #fff);border:1px solid var(--color-border-light, #e2e8f0);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12);z-index:50;min-width:160px;overflow:hidden">
        <button class="admin-export-option" data-format="csv" style="display:flex;align-items:center;gap:8px;width:100%;padding:10px 14px;border:none;background:none;cursor:pointer;font-size:13px;color:var(--text-primary, #1e293b);text-align:left;transition:background .15s">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          CSV (.csv)
        </button>
        <button class="admin-export-option" data-format="excel" style="display:flex;align-items:center;gap:8px;width:100%;padding:10px 14px;border:none;background:none;cursor:pointer;font-size:13px;color:var(--text-primary, #1e293b);text-align:left;transition:background .15s">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#217346" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M8 13h2l2 4 2-4h2"/></svg>
          Excel (.xlsx)
        </button>
        <button class="admin-export-option" data-format="pdf" style="display:flex;align-items:center;gap:8px;width:100%;padding:10px 14px;border:none;background:none;cursor:pointer;font-size:13px;color:var(--text-primary, #1e293b);text-align:left;transition:background .15s">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e53e3e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15v-2h2a2 2 0 100-4H9v6"/></svg>
          PDF (.pdf)
        </button>
      </div>
    </div>
  `;
}

function bindExportDropdown(container, id, exportFn) {
  const wrapper = container.querySelector(`#${id}`);
  if (!wrapper) return;
  const toggle = wrapper.querySelector('[data-export-toggle]');
  const menu = wrapper.querySelector('.admin-export-menu');

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = menu.style.display !== 'none';
    menu.style.display = open ? 'none' : 'block';
  });

  wrapper.querySelectorAll('[data-format]').forEach(btn => {
    btn.addEventListener('mouseenter', () => { btn.style.background = 'var(--bg-hover, #f1f5f9)'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'none'; });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.style.display = 'none';
      exportFn(btn.dataset.format);
    });
  });

  // Close on outside click
  const closeMenu = (e) => {
    if (!wrapper.contains(e.target)) menu.style.display = 'none';
  };
  document.addEventListener('click', closeMenu);
  return () => document.removeEventListener('click', closeMenu);
}

// Export for page modules
// Refresh the "Tracking Requests" sidebar badge with the pending count.
// Fail-silent: a missing endpoint or network blip just leaves the badge blank.
async function refreshTrackingRequestsBadge() {
  try {
    const el = document.getElementById('nav-badge-tracking-requests');
    if (!el) return;
    const count = await AdminAPI.getPendingTrackingRequestCount();
    if (count && count > 0) {
      el.textContent = count > 99 ? '99+' : String(count);
      el.style.display = '';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  } catch (_) { /* non-fatal */ }
}

export { AdminAuth, FilterState, AdminAPI, icon, esc, exportDropdown, bindExportDropdown, refreshTrackingRequestsBadge };
