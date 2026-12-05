// The api subdomain (Cloudflare in front of Render Singapore). Until 29 Nov this
// called ink-backend-sg.onrender.com directly; the backend now logs — and will
// refuse — calls that skip Cloudflare, and ~20 bot-prerender requests a minute
// were ours (backend note 29 Nov §5 item 7, ERR-409). Prerender secret + client
// IP headers ride through Cloudflare unchanged (ERR-400).
const BACKEND = 'https://api.inkcartridges.co.nz';

// Bot prerender budget (ERR-296). The backend's first response on a cold printer
// page measured 3.6s (turnaround doc #4); 8s leaves headroom for that and still
// answers well inside the edge's 25s limit to begin a response. Past it the
// crawler gets 503 + Retry-After instead of the SPA shell.
const PRERENDER_TIMEOUT_MS = 8000;
const PRERENDER_RETRY_AFTER_S = 120;
// ERR-365 — the slug-hop lookup runs IN PARALLEL with the prerender, so it adds
// no wait unless it is the slower of the two; past this it is skipped.
const SLUG_HOP_TIMEOUT_MS = 2500;

// `adsbot-google` and `storebot-google` are intentionally listed even though
// `googlebot` is already present — the AdsBot ("AdsBot-Google", "AdsBot-Google-
// Mobile") and StoreBot ("Storebot-Google") user-agents do NOT contain the
// substring "googlebot", so without explicit tokens they would fall through to
// the SPA. marketing-audit-may-2026.md §4 states the prerender layer is meant
// to serve "Googlebot/Storebot/AdsBot"; these tokens make that true. It also
// keeps client-side JSON-LD removal (§4) safe: every Google crawler that reads
// structured data now receives the backend-prerendered HTML (one Product
// schema), never the SPA.
//
// AI-search bots (May 2026 — see readfirst/ai-search-readiness-may2026.md):
// ChatGPT/Perplexity/Claude/Google-AI-Overviews/Gemini agents identify with
// their own UA strings (GPTBot, ChatGPT-User, OAI-SearchBot, PerplexityBot,
// Perplexity-User, ClaudeBot, anthropic-ai, Claude-Web, Google-Extended,
// Applebot-Extended, meta-externalagent, Amazonbot). The backend's robots.txt
// + botPrerender now explicitly *allow* these UAs and route them to the
// rich prerender HTML (with dateModified + visible FAQ + page-updated). The
// Vercel middleware is the first hop on the customer domain, so those UAs
// must be in BOT_PATTERN here too — otherwise the request falls through to
// the SPA shell (no FAQ, no dateModified, no citation signal) and the
// backend changes are cosmetic. CCBot + Bytespider are deliberately NOT
// listed: the backend robots.txt blocks them (low-value scrapers); FE
// matches by simply not routing them to the prerender either.
const BOT_PATTERN = /googlebot|adsbot-google|storebot-google|google-inspectiontool|bingbot|slurp|duckduckbot|baiduspider|yandexbot|facebookexternalhit|facebot|twitterbot|linkedinbot|whatsapp|telegrambot|applebot|pinterest|semrushbot|ahrefsbot|mj12bot|dotbot|rogerbot|embedly|quora link preview|showyoubot|outbrain|chrome-lighthouse|google-structured-data-testing-tool|gptbot|chatgpt-user|oai-searchbot|perplexitybot|perplexity-user|claudebot|claude-searchbot|claude-user|anthropic-ai|claude-web|google-extended|applebot-extended|meta-externalagent|amazonbot/i;

// Canonical category slugs + backend alias map (IA reorg, Jul 2026). Must
// stay in sync with the backend's CATEGORY_TAXONOMY / redirect rules and with
// js/utils.js canonicalizeCategory(). Note the deliberate divergence from the
// client helper: the edge STRIPS `consumable` (exact backend mirror for
// document requests) while the client maps consumable→drums for SPA-internal
// state — legacy bookmarks lose the catch-all category on load, exactly like
// they do on the backend host.
// `receipt` (POS paper rolls) and its aliases joined 2026-10-23 (ERR-368,
// backend receipt-rolls handoff): until then every /shop?category=receipt —
// the nav's own link — was 301'd to bare /shop. `photo_paper` is the paper
// category's product_type, so it aliases to `paper` instead of being stripped.
const CATEGORY_CANONICAL = new Set(['ink', 'toner', 'ribbon', 'drums', 'label', 'paper', 'receipt']);
const CATEGORY_ALIASES = {
  ribbons: 'ribbon', 'ink-cartridges': 'ink', photo_paper: 'paper',
  'receipt-rolls': 'receipt', 'receipt-roll': 'receipt', receipt_roll: 'receipt',
};

/**
 * Paths that exist as files in the deployed tree but are not part of the website
 * (ERR-229).
 *
 * `vercel.json` sets `outputDirectory: "."` with the Vercel Root Directory at
 * `inkcartridges/`, so EVERY file in that tree is downloadable. That is not
 * theoretical — until Sep 2026 all five of our .sql files were live at
 * https://www.inkcartridges.co.nz/sql/*.sql (HTTP 200, application/x-sql),
 * publishing our RLS policies, our table shapes, and a written recipe for
 * minting an `authenticated` JWT from the anon key.
 *
 * The .sql files and the dev-only scripts have been MOVED to the repo root,
 * which is outside the deploy entirely — that is the real fix, and it is proven
 * by repo-root scripts/ returning 404 while inkcartridges/scripts/ returned 200.
 * This denylist is the second layer, for the four files that genuinely cannot
 * move: `scripts/stamp-versions.js` is the buildCommand, `serve.json` is read by
 * `npx serve inkcartridges`, and `vercel.json` / `middleware.js` are Vercel's own
 * config. `/sql/` is kept here deliberately even though the directory is gone —
 * a second layer that only covers what the first layer already fixed is not a
 * second layer.
 *
 * A `.vercelignore` cannot do this job: it filters the upload BEFORE the build,
 * so excluding `scripts/` would break `node scripts/stamp-versions.js`. Nor can
 * vercel.json — `rewrites` are evaluated after the filesystem check and never
 * fire on a file that exists, and `redirects` emit 307/308, a soft-404 that
 * still confirms the path. Middleware runs ahead of static serving (this file
 * already matches '/' and returns backend HTML instead of index.html), so it is
 * the only layer that can return a real 404.
 */
const NON_WEB_PATH = /^\/(?:sql|scripts)\/|^\/(?:serve\.json|vercel\.json|middleware\.js)$/;

export default async function middleware(request) {
  const url = new URL(request.url);
  const path = url.pathname;

  // Deny non-web files FIRST — before the admin gate, the category normaliser
  // and the bot prerender. Nothing below can be reached from these paths (the
  // matcher entries are disjoint), and putting the check anywhere else would
  // make that a matter of reading 200 lines carefully rather than one.
  if (NON_WEB_PATH.test(path)) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  // Gate admin routes — redirect to login if no auth cookie
  if (path === '/admin' || path.startsWith('/admin/')) {
    const cookie = request.headers.get('cookie') || '';
    if (!/__ink_auth=1/.test(cookie)) {
      const loginUrl = new URL('/account/login', request.url);
      loginUrl.searchParams.set('redirect', path + url.search);
      return Response.redirect(loginUrl.toString(), 302);
    }
  }

  // /shop ?category 301 normalization — ALL user agents, before the bot gate
  // (IA reorg, Jul 2026). Mirrors the backend's redirect rules exactly:
  // canonical slugs pass through, ribbons→ribbon / ink-cartridges→ink are
  // aliased, everything else (consumable, cartridge, unknowns) is stripped.
  // vercel.json redirects cannot strip a single query param (untouched params
  // pass through, which would loop), so the edge middleware is the only FE
  // layer that can express this. Loop-safe: redirects only when the
  // normalized value differs from the raw one, and the target always carries
  // a canonical-or-absent category.
  if (path === '/shop' && url.searchParams.has('category')) {
    const raw = url.searchParams.get('category');
    let next;
    if (CATEGORY_CANONICAL.has(raw)) next = raw;
    else if (CATEGORY_ALIASES[raw]) next = CATEGORY_ALIASES[raw];
    else next = null;
    if (next !== raw) {
      url.searchParams.delete('category'); // also collapses duplicated params
      // A bare receipt alias goes straight to the roll landing, the category's
      // canonical since the backend set its landingPath (reply 2026-10-25 §3):
      // one hop, not alias -> /shop?category=receipt -> /receipt-rolls.
      if (next === 'receipt' && [...url.searchParams.keys()].length === 0) {
        url.pathname = '/receipt-rolls';
        return Response.redirect(url.toString(), 301);
      }
      if (next) url.searchParams.set('category', next);
      return Response.redirect(url.toString(), 301);
    }
  }

  const ua = request.headers.get('user-agent') || '';
  if (!BOT_PATTERN.test(ua)) return;

  let prerenderPath = null;
  let slugHopFor = null;

  // / → home
  if (path === '/' || path === '') {
    prerenderPath = '/api/prerender/home';
  }
  // /products/:slug/:sku → product
  else if (path.startsWith('/products/')) {
    const segments = path.split('/').filter(Boolean);
    const sku = segments[segments.length - 1];
    if (sku) prerenderPath = `/api/prerender/product/${encodeURIComponent(sku)}`;
    if (segments.length === 3 && sku) slugHopFor = { path, sku };
  }
  // /product/:slug → legacy product (redirects to by-slug prerender)
  else if (path.startsWith('/product/')) {
    const segments = path.split('/').filter(Boolean);
    const slug = segments[1];
    if (slug) prerenderPath = `/api/prerender/product-by-slug/${encodeURIComponent(slug)}`;
  }
  // /html/product?sku=X → product (direct hits from scanners/crawlers)
  else if (path === '/html/product' || path === '/html/product/') {
    const sku = url.searchParams.get('sku');
    if (sku) prerenderPath = `/api/prerender/product/${encodeURIComponent(sku)}`;
  }
  // /p/:sku → product (clean SKU-only fallback)
  else if (path.startsWith('/p/')) {
    const sku = path.slice(3).replace(/\/+$/, '');
    if (sku) prerenderPath = `/api/prerender/product/${encodeURIComponent(sku)}`;
  }
  // /ribbons → category/ribbons
  else if (path === '/ribbons') {
    prerenderPath = '/api/prerender/category/ribbons';
  }
  // /ink-cartridges → category/ink, /toner-cartridges → category/toner.
  //
  // Spec (brand-canonical audit, May 2026): the backend's CollectionPage
  // schema for `/api/schema/collection?category=ink` returns
  // `collectionPage.url = /ink-cartridges` (not the old /ink 404 path), and
  // the SPA is now mounted at /ink-cartridges and /toner-cartridges as
  // rewrites (vercel.json) so the rendered URL matches the schema. Bots get
  // the dedicated category prerender from the backend here.
  else if (path === '/ink-cartridges' || path === '/ink-cartridges/') {
    prerenderPath = '/api/prerender/category/ink';
  }
  else if (path === '/toner-cartridges' || path === '/toner-cartridges/') {
    prerenderPath = '/api/prerender/category/toner';
  }
  // /receipt-rolls → category/receipt (ERR-368). Same shape as the two arms
  // above: the SPA is mounted here by a vercel.json rewrite.
  else if (path === '/receipt-rolls' || path === '/receipt-rolls/') {
    prerenderPath = '/api/prerender/category/receipt';
  }
  // /shop?brand=<slug>&printer_slug=<slug> → printer prerender (canonical).
  //
  // Spec (brand-canonical audit, May 2026 — backend handoff): the canonical
  // printer-hub URL ALWAYS carries both `brand` AND `printer_slug`. The
  // backend's prerender endpoint requires both — `/shop?printer_slug=<slug>`
  // alone is no longer a canonical shape (sitemap and internal links never
  // emit it). Gating here on both params keeps the prerender/canonical
  // contract intact: a bot hitting a legacy bare-printer_slug URL falls
  // through to the SPA shell while the backend's slug_redirects layer
  // canonicalises subsequent crawls to the branded form.
  //
  // /shop?brand=<slug> → brand prerender (May 2026 AI-search readiness).
  // /brand/<slug> 301-redirects here (see vercel.json) so this branch is the
  // canonical entry point for brand-hub bots. The backend's brand prerender
  // emits CollectionPage with dateModified + a visible <section class="faq">
  // whose Q/A text is string-identical to the FAQPage JSON-LD acceptedAnswer
  // (cloaking-safe) + a <p class="page-updated"><time> footer. AI engines
  // (ChatGPT/Perplexity/Claude/Gemini/Google-AI-Overviews) cite freshness +
  // FAQ structure heavily; without this branch, AI bots hitting the brand
  // hub get the SPA shell and the backend signals never reach them.
  //
  // Precedence: printer_slug + brand wins. The printer hub is the narrower,
  // more useful intent — a bot landing on /shop?brand=brother&printer_slug=…
  // should get the printer-scoped prerender (compatible cartridges for that
  // model), not the broader brand catalog. `?printer=<slug>` is still
  // accepted as a back-compat alias for printer_slug, but only when paired
  // with brand.
  //
  // Pinned by tests/compat-wrong-family-jul2026.test.js (§6, middleware gates):
  // bare printer_slug must NOT trigger printer prerender.
  //
  // That citation used to name tests/printer-url-canonical-may2026.test.js,
  // which has never existed in this repo — so this gate sat unpinned while
  // claiming otherwise. Found during the wrong-family audit (ERR-135).
  //
  // The printer prerender endpoint is `/api/prerender/printer/:brand/:slug`
  // (the slug-only form 404s — see seo-meta-rewrite-may2026.md). A 404 here
  // makes the fetch below bail (`!response.ok`) and the bot falls through to
  // the SPA shell, so the printer hub's SEO copy never reaches crawlers.
  else if (path === '/shop') {
    const brandSlug = url.searchParams.get('brand');
    const printerSlug = url.searchParams.get('printer_slug') || url.searchParams.get('printer');
    if (brandSlug && printerSlug) {
      prerenderPath = `/api/prerender/printer/${encodeURIComponent(brandSlug)}/${encodeURIComponent(printerSlug)}`;
    } else if (brandSlug && url.searchParams.get('category') === 'receipt'
      && !['code', 'q', 'search'].some((key) => url.searchParams.get(key))) {
      // ERR-368 — /shop?brand=okin&category=receipt is the SAME listing as the
      // bare category (the SPA ignores the brand there), and the backend has no
      // Okin brand page: /api/prerender/brand/okin?category=receipt is a 404.
      // Mirrored in js/seo-meta.js prerenderPathForLocation.
      prerenderPath = '/api/prerender/category/receipt';
    } else if (brandSlug) {
      // Forward the two params the backend's brand prerender actually consumes
      // (ERR-270). Until 2026-09-20 this arm built the path from the brand alone,
      // so `/shop?brand=brother&code=LC73` was served the GENERIC brand hub and
      // every chip/code page was invisible to crawlers — the backend has shipped
      // the code-specific page since Sep 2026 and nothing was asking for it.
      //
      // An ALLOWLIST, not `url.search`. Measured 2026-09-20 against the live
      // backend: `?code=<unknown>`, `?code=<script>`, `?category=<unknown>` and
      // tracking params are all ignored and collapse the canonical back to
      // `/shop?brand=<slug>`, so forwarding everything would be *safe* — but each
      // distinct URL is its own `s-maxage=3600` edge entry AND its own backend
      // fetch, so utm_*/gclid/fbclid would fragment the cache and multiply origin
      // load for content that is byte-identical. Two params in, no fragmentation.
      //
      // `category` is canonical-or-absent by the time we reach here: the 301
      // normaliser above runs for ALL user agents, ahead of the bot gate, so
      // consumable/ribbons/unknowns are already stripped or aliased.
      //
      // js/seo-meta.js prerenderPathForLocation MIRRORS this arm and must keep
      // mirroring it — SeoMeta.reconcile() overwrites <title>/<meta description>
      // on the SPA render, which is what Google's render pass executes. A mirror
      // that drops what the edge forwards hands the crawler the code-specific
      // title and then overwrites it with the generic one.
      // Pinned by tests/chip-prerender-sep2026.test.js.
      const forwarded = new URLSearchParams();
      for (const key of ['code', 'category']) {
        const value = url.searchParams.get(key);
        if (value) forwarded.set(key, value);
      }
      const forwardedQs = [...forwarded].length ? `?${forwarded}` : '';
      prerenderPath = `/api/prerender/brand/${encodeURIComponent(brandSlug)}${forwardedQs}`;
    } else {
      // /shop?category=<canonical slug> with no other filter → category
      // prerender (IA reorg, Jul 2026). Drums/Label/Paper deliberately have
      // no dedicated landing route (they live at /shop?category=<slug>), and
      // the backend ships prerenders for all six canonical slugs — without
      // this arm, bots following the nav's Drums/Label/Paper links get the
      // bare SPA shell. "Sole filter" gate: any narrowing param means the
      // category prerender would misrepresent the page. The excluded-param
      // list must stay byte-identical to seo-meta.js prerenderPathForLocation
      // (SPA/bot parity) — pinned by tests/ia-reorg-jul2026.test.js.
      const cat = url.searchParams.get('category');
      const soleFilter = cat && CATEGORY_CANONICAL.has(cat)
        && !url.searchParams.get('code') && !url.searchParams.get('q')
        && !url.searchParams.get('search') && !url.searchParams.get('type')
        && !url.searchParams.get('source') && !url.searchParams.get('printer_model');
      if (soleFilter) prerenderPath = `/api/prerender/category/${cat}`;
      // Truly bare /shop (no query at all) → the backend's shop prerender.
      // Until Sep 2026 this fell through to the SPA shell, and Google indexed
      // api.inkcartridges.co.nz/api/prerender/shop in its place (conversion
      // handoff 2026-09-23 §6.2). "Bare" means zero params, the same rule
      // js/seo-meta.js uses for its 'shop-landing' surface and mirrors in
      // prerenderPathForLocation — any param narrows the page, and a prerender
      // of the whole shop would misdescribe it.
      else if ([...url.searchParams.keys()].length === 0) prerenderPath = '/api/prerender/shop';
    }
  }

  if (!prerenderPath) return;

  // Started before the prerender and awaited after it: see slugHop().
  const hopPromise = slugHopFor ? slugHop(slugHopFor, url) : null;
  // Built OUTSIDE the try: a throw in here must never turn into a 503 for every bot.
  const proxyHeaders = prerenderProxyHeaders(request);
  // ERR-400 — says, on every bot answer, whether the crawler's IP was forwarded
  // ('forwarded') or the backend saw only our egress IP ('shared': env var unset
  // or no client IP). Never the IP, never the secret.
  const clientMode = proxyHeaders['X-Prerender-Secret'] ? 'forwarded' : 'shared';

  try {
    // `redirect: 'manual'` — the backend 301s legacy-grammar SKUs
    // (G-BRO-LC531BK-INK-BK → GLC531BK), deactivated products and renamed
    // printers. A default fetch FOLLOWS that 301 and we served the target's
    // body as a 200 at the OLD url, so Google kept every duplicate: 1,744 PDP
    // URLs with impressions sat outside the sitemap, 752 of them legacy
    // grammar (conversion handoff 2026-09-23 §6.1). Measured 2026-09-27:
    // Googlebot on www/products/x/G-BRO-LC531BK-INK-BK got 200 while
    // /api/prerender/product/G-BRO-LC531BK-INK-BK answered 301.
    const response = await fetch(`${BACKEND}${prerenderPath}`, {
      headers: {
        'User-Agent': ua,
        'Accept': 'text/html',
        // ERR-400 — the backend's 30/min limit keys on the crawler, not on our
        // few Vercel egress IPs. Empty object when the env var is unset.
        ...proxyHeaders,
      },
      redirect: 'manual',
      // A slow prerender used to hold the crawler until the edge gave up, and
      // then it got the SPA shell (ERR-296). See prerenderUnavailable().
      signal: AbortSignal.timeout(PRERENDER_TIMEOUT_MS),
    });

    // ERR-365 — an old pack slug (the 826 renamed 2026-10-15) gets a hard 301
    // to its new address instead of a 200 whose canonical points there.
    const hop = hopPromise ? await hopPromise : null;
    if (hop) return hop;

    // Pass a backend redirect through as OUR 301 so the crawler moves to the
    // canonical URL. The backend answers with an absolute www location; a
    // relative one is resolved against the requested URL, never the backend
    // host (that would send the crawler to the API origin). A 3xx without a
    // Location falls through to the SPA, like any other non-200.
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return;
      const target = new URL(location, url);
      return new Response(null, {
        status: 301,
        headers: {
          'Location': target.toString(),
          'Cache-Control': 'public, s-maxage=3600, max-age=3600',
          'X-Prerender-Redirect': 'true',
        },
      });
    }

    // A backend 5xx is an outage, not an answer: tell the crawler to come back
    // (ERR-296). EXCEPT 429 (ERR-400): the prerender limit is a temporary
    // refusal, not a missing page. Serving the shell with a 200 there is a Soft
    // 404 — measured 2026-11-26 by the backend: requests 31–40 of a Googlebot
    // burst got the shell.
    // A 404 on a PRODUCT or PRINTER prerender is an answer — no such entity (the
    // backend answers its own errors with 500). Falling through served the
    // indexable SPA shell with a 200: a Soft 404 that Search Console fails. The
    // crawler gets a real 404 + noindex instead. Other 4xx, and a 404 on a
    // brand/category/shop/home prerender, still fall through to the SPA shell.
    if (response.status >= 500 || response.status === 429) return prerenderUnavailable(clientMode);
    if (response.status === 404 && isEntityPrerender(prerenderPath)) return notFoundResponse(clientMode);
    if (!response.ok) return;

    // Headers are BUILT, never copied from upstream. The backend's prerender
    // sends `x-robots-tag: noarchive` today and its API host is noindex; a
    // future "copy upstream headers" refactor would carry that onto www and
    // could deindex the site. The explicit delete keeps that true even if
    // someone does seed this object from `response.headers`
    // (conversion handoff 2026-09-23 §6.3).
    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      // s-maxage caps how long the CDN serves a single response without
      // revalidating; stale-while-revalidate lets the next request after
      // expiry serve stale immediately while a fresh fetch happens in the
      // background. Without SWR, post-backend-deploy catalog changes
      // (e.g. May 2026 pack-resolver fix that surfaced ~232 more packs)
      // can stay invisible to crawlers for a full hour. With SWR=86400,
      // the first crawler hit after s-maxage expiry triggers a refresh
      // without blocking, so subsequent hits see the new HTML almost
      // immediately. Pinned by tests/dense-pack-rollout-may2026.test.js.
      'Cache-Control': 'public, s-maxage=3600, max-age=3600, stale-while-revalidate=86400',
      'X-Prerendered': 'true',
      'X-Prerender-Client': clientMode,
    });
    headers.delete('x-robots-tag');

    return new Response(response.body, { status: 200, headers });
  } catch {
    // Timeout (AbortSignal.timeout → TimeoutError) or a network failure.
    return prerenderUnavailable(clientMode);
  }
}

/**
 * ERR-365 — does this /products/<slug>/<SKU> address have a newer one?
 * (backend response 2026-10-17, "Pack names" ask 2.) The backend's
 * `GET /products/<slug>/<SKU>` answers 301 to the new address when a
 * `slug_redirects` hop exists — 826 pack renames, and every older hop.
 *
 * GUARDED, because that endpoint does not only answer hops. Measured
 * 2026-10-18: the CURRENT slug of CLC3313KCMY 301s to `/shop?search=…`, the
 * opposite of the "passes through when none does" the response describes. So
 * a 301 is followed ONLY when it lands on `/products/<another slug>/<SAME SKU>`.
 * A search page, another SKU, a non-redirect, an error or a timeout ⇒ null, and
 * the prerender answers exactly as before. Bots only: shoppers already get the
 * right page (the PDP resolves by SKU) and never pay for this lookup.
 *
 * @returns {Promise<Response|null>}
 */
async function slugHop({ path, sku }, requestUrl) {
  try {
    const res = await fetch(`${BACKEND}${path}`, {
      headers: { 'Accept': 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(SLUG_HOP_TIMEOUT_MS),
    });
    if (res.status !== 301 && res.status !== 308) return null;
    const location = res.headers.get('location');
    if (!location) return null;
    const target = new URL(location, requestUrl);
    const seg = target.pathname.split('/').filter(Boolean);
    if (seg.length !== 3 || seg[0] !== 'products' || seg[2] !== sku) return null;
    if (target.pathname === path) return null;
    if (target.hostname !== requestUrl.hostname && target.hostname !== 'www.inkcartridges.co.nz') return null;
    return new Response(null, {
      status: 301,
      headers: {
        'Location': target.toString(),
        'Cache-Control': 'public, s-maxage=3600, max-age=3600',
        'X-Slug-Redirect': 'true',
      },
    });
  } catch {
    return null;
  }
}

/** A prerender path that names ONE product or printer (a 404 there means "no such page"). */
function isEntityPrerender(prerenderPath) {
  return prerenderPath.startsWith('/api/prerender/product/')
    || prerenderPath.startsWith('/api/prerender/product-by-slug/')
    || prerenderPath.startsWith('/api/prerender/printer/');
}

/** Real 404 for a crawler on a product/printer that does not exist. Static body, nothing echoed. */
function notFoundResponse(clientMode) {
  const body = '<!doctype html><html lang="en-NZ"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="robots" content="noindex">'
    + '<title>Page not found | InkCartridges.co.nz</title></head><body>'
    + '<h1>Page not found</h1><p>We could not find the page you were looking for.</p>'
    + '<p><a href="/">Home</a> | <a href="/shop">Shop</a></p></body></html>';
  return new Response(body, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Robots-Tag': 'noindex',
      'X-Prerender-Not-Found': 'true',
      'X-Prerender-Client': clientMode,
    },
  });
}

/**
 * A bot whose prerender failed gets 503 + Retry-After, never the SPA shell
 * (ERR-296, backend turnaround doc 2026-09-28 #4).
 *
 * The shell is the worst thing to hand a crawler: it carries the generic shop
 * title and, until the SPA runs, a `/shop` canonical. Search Console flagged
 * ~68% of printer URLs "Soft 404" — thousands of identical shells, each
 * canonicalised to /shop. A 503 is the documented "temporarily unavailable,
 * keep the old copy" signal: Google retries and does not drop or merge the URL.
 *
 * `no-store` so the edge never caches an outage, and `noindex` in case any
 * consumer indexes an error body. Humans never reach here — the bot gate
 * returns before any prerender fetch.
 */
function prerenderUnavailable(clientMode) {
  return new Response('Temporarily unavailable. Please retry shortly.', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': String(PRERENDER_RETRY_AFTER_S),
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'X-Prerender-Unavailable': 'true',
      'X-Prerender-Client': clientMode,
    },
  });
}

/*
 * ERR-400 — per-crawler prerender limit (backend handoff fe-handoff-seo-nov26-2026 §P0).
 *
 * The backend allows 30 prerenders per minute per IP. Every bot page is fetched
 * from a few Vercel egress IPs, so Googlebot, Bingbot and every AI crawler shared
 * ONE bucket. The backend now keys the limit on `X-Prerender-Client-IP`, but only
 * when `X-Prerender-Secret` equals its own PRERENDER_PROXY_SECRET (≥ 32 chars).
 * Missing/wrong secret or a bad IP ⇒ the backend ignores both headers (today's
 * behaviour), so every partial roll-out state is safe.
 *
 * www is behind Cloudflare, so Vercel's `x-real-ip` is a Cloudflare edge. The
 * crawler is in `cf-connecting-ip` — trusted ONLY when the connection really came
 * from Cloudflare; anyone can send that header straight to Vercel, and a scraper
 * rotating a fake one per request would never hit the limit.
 *
 * Ranges checked against https://www.cloudflare.com/ips-v4 and /ips-v6 on
 * 2026-11-26 (identical to the handoff). Re-check them if Cloudflare announces new ones.
 * These headers go to BACKEND only — never to slugHop() or any other host.
 */
const CF_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];
const CF_V6 = [/^2400:cb00:/i, /^2606:4700:/i, /^2803:f800:/i, /^2405:b500:/i, /^2405:8100:/i, /^2a06:98c[0-7]:/i, /^2c0f:f248:/i];

const v4int = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
function inV4(ip, cidr) {
  const [base, bits] = cidr.split('/');
  const size = 2 ** (32 - Number(bits));
  return Math.floor(v4int(ip) / size) === Math.floor(v4int(base) / size);
}
function fromCloudflare(ip) {
  if (!ip) return false;
  return ip.includes(':') ? CF_V6.some((re) => re.test(ip)) : CF_V4.some((c) => inV4(ip, c));
}

/** The crawler's IP: cf-connecting-ip only when Cloudflare itself connected to us, else the connecting IP. */
function crawlerIp(request) {
  const edge = (request.headers.get('x-real-ip') || '').trim();
  const viaCf = (request.headers.get('cf-connecting-ip') || '').trim();
  return fromCloudflare(edge) && viaCf ? viaCf : edge;
}

/** `{}` when the env var is unset or there is no client IP. `globalThis.process?.` — never a ReferenceError at the edge. */
function prerenderProxyHeaders(request) {
  const secret = globalThis.process?.env?.PRERENDER_PROXY_SECRET;
  const ip = crawlerIp(request);
  return secret && ip ? { 'X-Prerender-Secret': secret, 'X-Prerender-Client-IP': ip } : {};
}

export const config = {
  matcher: [
    '/',
    '/admin/:path*',
    '/admin',
    '/products/:path*',
    '/product/:path*',
    '/p/:path*',
    '/html/product',
    '/ribbons',
    '/ink-cartridges',
    '/toner-cartridges',
    '/receipt-rolls',
    '/shop',
    // Non-web files that live in the deployed tree — see NON_WEB_PATH (ERR-229).
    // Disjoint from every entry above, so no request can reach both the denylist
    // and a prerender branch.
    '/sql/:path*',
    '/scripts/:path*',
    '/serve.json',
    '/vercel.json',
    '/middleware.js',
  ],
};
