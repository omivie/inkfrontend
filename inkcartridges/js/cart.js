/**
 * CART.JS
 * =======
 * Shopping cart functionality for InkCartridges.co.nz
 *
 * HYBRID ARCHITECTURE (server + localStorage):
 * - Authenticated users: Server-first cart storage (linked via user ID)
 * - Guest users: Server + localStorage (localStorage for cross-origin cookie fallback)
 * - On sign-in: Guest cart merges into user cart via /api/cart/merge
 * - localStorage provides fallback for local development (cross-origin cookie issues)
 *
 * PRICING RULE: Frontend never computes prices. All totals come from backend.
 * Client-side math is used ONLY as a fallback when server summary is unavailable.
 */

'use strict';

/**
 * Split the aggregate `summary.discount` into its named components.
 *
 * `summary.discount` is the TOTAL of every discount the backend applied.
 * Loyalty (`loyalty_discount_amount`) and the B2B business-account discount
 * (`b2b_discount.discount_amount`) are sub-components of it that get their own
 * summary rows, so each must be netted out of the generic "You Save" line or
 * the shopper sees the same dollars counted twice.
 *
 * The B2B block is computed PER LINE from the volume ladder and WITH the loss
 * floor, so `discount_amount` is the sum of each line's floored savings and can
 * be far less than any headline percentage of the subtotal. That is expected and
 * it is authoritative — never recompute it. See business.js.
 *
 * TWO PAYLOAD SHAPES, both handled (verified live 2026-07-20, re-verified
 * unchanged under volume pricing 2026-07-31, re-verified again 2026-08-12
 * after the alias removal below).
 * The handoff documented the metadata as an OBJECT in `summary`. The live
 * API actually sends:
 *     summary.volume_discount  ->  2.76                    (a NUMBER, the amount)
 *     response.volume_discount ->  { company_name, effective_percent,
 *                                    discount_amount, floored_line_count,
 *                                    source: 'volume' }     (the OBJECT)
 * Reading only the documented shape rendered NOTHING, because `typeof 2.76`
 * is not 'object'. So both are accepted: whichever carries the object becomes
 * the metadata, whichever carries a number becomes the amount. If the backend
 * later moves the object into `summary`, this keeps working unchanged.
 *
 * THE `b2b_discount` ALIAS IS GONE (ERR-158). It was the transitional spelling
 * of this same block and was read here as a fallback so the backend could drop
 * it without a coordinated frontend deploy. They dropped it on 2026-08-10;
 * confirmed absent from both the top level and `summary` on a live guest cart
 * on 2026-08-12, so the fallback reads are removed rather than left to rot.
 * `_parseServerCart` still WATCHES for it and complains loudly if it ever comes
 * back alone — see the note there. Note that order-totals.js deliberately keeps
 * its own alias read: that file normalises ORDERS, a different payload, and
 * historical order rows were never in scope for this removal.
 *
 * `pricing_tier` and `discount_percent` are GONE from that block as of v2 —
 * the ceiling now varies per line, so there is no single cart-wide rate.
 *
 * Also verified live: `summary.discount` INCLUDES the B2B amount (a cart with
 * only a B2B discount reported discount === b2b_discount === 4.88), so the B2B
 * row must be netted out of "You Save" exactly like loyalty.
 *
 * ── THE ASSUMPTION THIS FUNCTION USED TO HIDE (ERR-169) ─────────────────────
 *
 * Everything above rests on `summary.discount` INCLUDING the volume and loyalty
 * amounts. That was verified live and is recorded above — but it was only ever
 * an assumption, and the code was written so that breaking it was invisible.
 *
 * The rows the shopper SEES come from the components (`b2b`, `loyalty`). The
 * total the shopper PAYS is computed elsewhere as `subtotal − aggregate`. If the
 * aggregate ever stops containing a component, those two disagree — the volume
 * row still says −$4.80 while the total deducts nothing — and the old
 * `Math.max(0, aggregate − loyalty − b2b)` clamped the contradiction to a tidy
 * zero on the way past. A displayed discount that is not in the total, with no
 * error on any channel. That is the absence-read-as-healthy-zero shape of
 * ERR-063/068, and the clamp was the silencer.
 *
 * So the clamp stays (a negative "You Save" row would be worse), but the amount
 * it swallowed is now RETURNED as `shortfall`. Partial-ness belongs in the
 * return value, not in a comment. Callers must surface it; they must NOT
 * silently correct the total, because the backend owns the money and the
 * customer sees its figures verbatim.
 *
 * Pure: no DOM, no I/O. Shared by cart.js, checkout-page.js, payment-page.js
 * and order-confirmation-page.js so the four summaries cannot drift apart.
 *
 * @param {object|null} summary  the API cart `summary` object
 * @param {number} [total]       aggregate discount; defaults to summary.discount
 * @param {object|number|null} [b2bBlock]  the response-level `volume_discount`
 * @returns {{loyalty:number, b2b:number, sale:number, other:number, total:number,
 *            b2bMeta:(object|null), shortfall:number}}
 *          `shortfall` > 0 means the named rows sum to MORE than the aggregate
 *          being deducted — i.e. we are about to show a discount we are not
 *          taking off. 0 when sound.
 */
function computeDiscountBreakdown(summary, total, b2bBlock) {
    const s = summary && typeof summary === 'object' ? summary : {};

    const num = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const isObj = (v) => !!v && typeof v === 'object';

    const aggregate = Number.isFinite(Number(total)) ? Math.max(0, Number(total)) : num(s.discount);
    const loyalty = num(s.loyalty_discount_amount);

    // Metadata: whichever source carries the object. `volume_discount` is the
    // only spelling as of 2026-08-10 — the `b2b_discount` alias was read here
    // as a fallback until then and is now gone on both sides (ERR-158).
    const b2bMeta = isObj(b2bBlock)
        ? b2bBlock
        : (isObj(s.volume_discount) ? s.volume_discount : null);
    // Amount: prefer the object's own figure, else whichever source is numeric.
    const b2b = num(b2bMeta && b2bMeta.discount_amount)
        || num(s.volume_discount) || num(b2bBlock);

    // The components we are about to DISPLAY, against the aggregate that will
    // actually be DEDUCTED. A negative residual is not a rounding artefact — it
    // means one of the named rows is not inside the aggregate at all.
    // Half a cent of tolerance keeps float noise out of it.
    // The limited sale (backend migration 262, ERR-427): `sale_discount` is what
    // the units sold at a sale price save against the normal price. The backend
    // puts it INSIDE `discount`, so it comes out of the residual here; left in,
    // checkout would read it as a coupon, and drop it when there is no coupon.
    const sale = num(s.sale_discount);
    const residual = aggregate - loyalty - b2b - sale;

    // ── THE CONTRACT SPLIT IS A BREAKDOWN OF `b2b`, NOT AN ADDITION TO IT ──
    //
    // Since migration 165 an account can have its own negotiated price for a
    // product. Mechanically that saving rides the EXISTING volume-discount line
    // — it is inside `volume_discount.discount_amount`, and therefore already
    // inside `summary.discount` and `summary.total`.
    //
    // So `contract` and `volumeOnly` below are the two halves of `b2b`, and
    // `contract + volumeOnly === b2b`. Adding either to `b2b` would double-count
    // a discount the customer receives once — the shopper would be shown a
    // saving the total does not reflect, which is precisely the shape the
    // `shortfall` guard exists to catch (ERR-169). There is no new arithmetic
    // here and there must never be.
    const contract = num(b2bMeta && b2bMeta.contract_discount_amount);
    const volumeOnly = num(b2bMeta && b2bMeta.volume_discount_amount);
    // Absent means "this backend does not report the split", which is NOT
    // "zero lines were contract-priced". The label reads null as "don't claim".
    const rawLineCount = b2bMeta && b2bMeta.contract_line_count;
    const contractLineCount = rawLineCount == null || !Number.isFinite(Number(rawLineCount))
        ? null : Number(rawLineCount);

    return {
        loyalty,
        b2b,
        sale,
        other: Math.max(0, residual),
        total: aggregate,
        b2bMeta,
        contract,
        volumeOnly,
        contractLineCount,
        shortfall: residual < -0.005 ? Math.abs(residual) : 0
    };
}
if (typeof window !== 'undefined') window.computeDiscountBreakdown = computeDiscountBreakdown;

/**
 * Label for a volume-discount summary row, e.g. "Volume discount — Acme Print Co".
 *
 * v1 named the pricing TIER here ("Business account (Gold tier)"). Volume
 * pricing retired tiers entirely — the live discount block carries
 * `company_name` and no tier at all — and there is deliberately no replacement
 * percentage in this label: the block's `effective_percent` is the realised rate
 * across the WHOLE cart (0.7% on a live cart whose one qualifying line was
 * discounted 5%), so putting it beside the name would read as the customer's
 * discount rate and be wrong on every mixed cart.
 *
 * WHY THE FALLBACK IS NOT "Business account" (ERR-149)
 * ----------------------------------------------------
 * It used to be. That was safe only while the backend applied this discount to
 * business carts exclusively, and this row is NOT gated on anything — every
 * renderer prints it whenever the server reports an amount > 0 (cart.js,
 * checkout-page.js, payment-page.js, order-totals.js). The moment volume pricing
 * reaches retail carts, a guest with three of one item is told they have a
 * "Business account". An absent `company_name` means "the server did not name a
 * company", which is not evidence of anything about the shopper.
 *
 * The company name is still appended when there IS one, so a business customer
 * still sees which account the discount landed against.
 *
 * @param {object|null} b2bMeta  the cart response's volume/b2b discount block
 * @returns {string}
 */
function businessDiscountLabel(b2bMeta) {
    const company = b2bMeta && typeof b2bMeta.company_name === 'string' ? b2bMeta.company_name.trim() : '';

    // CONTRACT PRICING (migration 165). The backend sets `source` to 'contract'
    // when the whole saving is negotiated and 'volume+contract' when it is
    // mixed. Naming it matters commercially: a customer who agreed a rate wants
    // to see that rate honoured by name, and "Volume discount" beside a price
    // they negotiated reads as the wrong discount having been applied.
    //
    // The ERR-149 rule still holds underneath: with no `company_name` we say
    // what KIND of pricing it is, never who we think the shopper is. An absent
    // company name is the server not naming one, which is evidence of nothing.
    const source = b2bMeta && typeof b2bMeta.source === 'string' ? b2bMeta.source : '';
    if (source === 'contract') {
        return company ? `Contract pricing — ${company}` : 'Contract pricing';
    }
    if (source === 'volume+contract') {
        return company ? `Volume & contract pricing — ${company}` : 'Volume & contract pricing';
    }
    return company ? `Volume discount — ${company}` : 'Volume discount';
}
if (typeof window !== 'undefined') window.businessDiscountLabel = businessDiscountLabel;

/**
 * DURABLE CART REMOVALS (ERR-136)
 * ===============================
 * "Remove an item, refresh immediately, the item is back."
 *
 * Correctness here needs THREE independent mechanisms. Each covers a hole the
 * other two cannot, so none of them is redundant — do not "simplify" one away:
 *
 *   1. JOURNAL (localStorage `inkcartridges_cart_pending_ops`)
 *      Owns DURABILITY. The intent to remove is written down BEFORE the request
 *      leaves, so it survives an unload, a tab crash, or being offline. This is
 *      the only mechanism that covers a pre-dispatch abort: API.request() awaits
 *      getToken() (and may sit inside Auth.refreshSession()) before fetch is
 *      called, so `keepalive` has nothing to protect yet.
 *
 *   2. FILTER (`isPendingRemoved`, a pure predicate over the journal)
 *      Owns CORRECTNESS OF EVERY PAINT while an intent is unconfirmed. Between
 *      the journal write and the server's confirmation, localStorage and the
 *      server BOTH still contain the row; every read path subtracts the journal
 *      so no paint and no re-push can resurrect it.
 *
 *   3. EPOCH GUARD (`Cart._mutationEpoch`, in memory)
 *      Owns ORDERING. A `GET /api/cart` issued before a mutation landed must
 *      never be adopted after it. Without this the fix is FLAKY rather than
 *      fixed: replay confirms, drops the journal entry, and then an in-flight
 *      earlier GET resolves still carrying the item — the journal is now empty
 *      so the filter correctly no longer matches, and `this.items =
 *      parsed.items` puts it straight back and re-saves it.
 *
 * `keepalive: true` on the DELETE is a fourth, purely latency-side measure: it
 * means the common case usually needs no replay at all. It is not load-bearing.
 *
 * All decision logic below is PURE (no DOM, no I/O, no clock) so it can be
 * executed directly by tests instead of pattern-matched as source text.
 */
const PENDING_OPS_KEY = 'inkcartridges_cart_pending_ops';
const PENDING_OP_VERSION = 1;
/** Real attempts — the server answered, or the network failed while online. */
const MAX_PENDING_OP_ATTEMPTS = 5;
/** Deferrals (offline / 401 / 429) are not verdicts; the age cap is the real bound. */
const MAX_PENDING_OP_DEFERRALS = 50;
const PENDING_OP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_OPS = 20;

/**
 * Build a pending-removal record.
 *
 * `idx` is stored so a rejected removal can be re-inserted exactly where it was
 * WITHOUT a whole-array snapshot. A snapshot taken before the local filter is a
 * time bomb: rolling back remove-A after remove-B succeeded resurrects B.
 *
 * @param {object} item  the cart line being removed
 * @param {object} ctx   { idx, authenticated, uid, sid, now }
 * @returns {object} record
 */
function makePendingRemoval(item, ctx) {
    const c = ctx || {};
    const it = item || {};
    const qty = Number(it.quantity);
    const idx = Number(c.idx);
    const now = Number(c.now);
    return {
        v: PENDING_OP_VERSION,
        // Reserved so a future 'setQty'/'clear' record can never be misread as a
        // removal by an older build that only understands this shape.
        op: 'remove',
        id: it.id != null ? String(it.id) : null,
        key: (typeof it.key === 'string' && it.key) ? it.key : null,
        sku: typeof it.sku === 'string' ? it.sku : '',
        name: typeof it.name === 'string' ? it.name : '',
        qty: Number.isFinite(qty) && qty > 0 ? qty : 1,
        idx: Number.isInteger(idx) && idx >= 0 ? idx : 0,
        auth: !!c.authenticated,
        uid: (c.authenticated && c.uid) ? String(c.uid) : null,
        sid: (!c.authenticated && c.sid) ? String(c.sid) : null,
        at: Number.isFinite(now) && now > 0 ? now : 0,
        attempts: 0,
        deferrals: 0,
        lastAt: 0
    };
}

/**
 * Parse + validate + age-sweep the journal. Never throws.
 *
 * Anything unrecognised is DROPPED rather than guessed at, and the age sweep runs
 * here so an expired intent can never be replayed even once.
 *
 * @param {string|object|null} raw  the raw localStorage value
 * @param {number} now              Date.now() (0 disables the age sweep)
 * @returns {{records: object[], dropped: {rec: object|null, reason: string}[]}}
 */
function readPendingOps(raw, now) {
    const dropped = [];
    let parsed = null;

    if (typeof raw === 'string' && raw) {
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            // Corrupt journal: drop the whole thing. Never throw on a paint path.
            return { records: [], dropped: [{ rec: null, reason: 'corrupt' }] };
        }
    } else if (raw && typeof raw === 'object') {
        parsed = raw;
    }
    if (!parsed) return { records: [], dropped };

    const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed.ops) ? parsed.ops : null);
    if (!list) return { records: [], dropped: [{ rec: null, reason: 'corrupt' }] };

    const nowMs = Number.isFinite(Number(now)) ? Number(now) : 0;
    const records = [];

    for (let i = 0; i < list.length; i++) {
        const rec = list[i];
        if (!rec || typeof rec !== 'object') { dropped.push({ rec: rec || null, reason: 'malformed' }); continue; }
        if (rec.v !== PENDING_OP_VERSION) { dropped.push({ rec, reason: 'version' }); continue; }
        if (rec.op !== 'remove') { dropped.push({ rec, reason: 'unsupported_op' }); continue; }
        if (typeof rec.id !== 'string' || !rec.id) { dropped.push({ rec, reason: 'malformed' }); continue; }

        const at = Number(rec.at);
        if (!Number.isFinite(at) || at <= 0) { dropped.push({ rec, reason: 'malformed' }); continue; }
        if (nowMs > 0 && (nowMs - at) > PENDING_OP_MAX_AGE_MS) { dropped.push({ rec, reason: 'expired' }); continue; }

        const attempts = Number(rec.attempts);
        const deferrals = Number(rec.deferrals);
        if (Number.isFinite(attempts) && attempts >= MAX_PENDING_OP_ATTEMPTS) { dropped.push({ rec, reason: 'attempts_exhausted' }); continue; }
        if (Number.isFinite(deferrals) && deferrals >= MAX_PENDING_OP_DEFERRALS) { dropped.push({ rec, reason: 'deferrals_exhausted' }); continue; }

        records.push({
            v: PENDING_OP_VERSION,
            op: 'remove',
            id: rec.id,
            key: (typeof rec.key === 'string' && rec.key) ? rec.key : null,
            sku: typeof rec.sku === 'string' ? rec.sku : '',
            name: typeof rec.name === 'string' ? rec.name : '',
            qty: Number.isFinite(Number(rec.qty)) && Number(rec.qty) > 0 ? Number(rec.qty) : 1,
            idx: Number.isInteger(Number(rec.idx)) && Number(rec.idx) >= 0 ? Number(rec.idx) : 0,
            auth: !!rec.auth,
            uid: (typeof rec.uid === 'string' && rec.uid) ? rec.uid : null,
            sid: (typeof rec.sid === 'string' && rec.sid) ? rec.sid : null,
            at: at,
            attempts: Number.isFinite(attempts) && attempts > 0 ? attempts : 0,
            deferrals: Number.isFinite(deferrals) && deferrals > 0 ? deferrals : 0,
            lastAt: Number.isFinite(Number(rec.lastAt)) ? Number(rec.lastAt) : 0
        });
    }

    // A pathological loop must not eat the storage quota. Oldest go first.
    if (records.length > MAX_PENDING_OPS) {
        records.sort(function (a, b) { return a.at - b.at; });
        while (records.length > MAX_PENDING_OPS) {
            dropped.push({ rec: records.shift(), reason: 'overflow' });
        }
    }

    return { records, dropped };
}

/**
 * Is this cart line covered by an unconfirmed removal?
 *
 * Matching is KEY-FIRST. When both the record and the row name a specific line,
 * the composite key is authoritative and there is NO id fallback — otherwise
 * removing a `cross-sell:X` row would also hide the `core:X` row of the same
 * product. When either side has no key the product id is the best available
 * evidence, and filtering is the safer failure (it matches the shopper's intent).
 *
 * @param {object} item      a cart line
 * @param {object[]} records journal records
 * @returns {boolean}
 */
function isPendingRemoved(item, records) {
    if (!item || !Array.isArray(records) || records.length === 0) return false;
    const itemKey = (typeof item.key === 'string' && item.key) ? item.key : null;
    const itemId = item.id != null ? String(item.id) : null;

    for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (!rec) continue;
        if (rec.key && itemKey) {
            if (rec.key === itemKey) return true;
            continue;
        }
        if (itemId && rec.id === itemId) return true;
    }
    return false;
}

/**
 * Decide, per record, whether this browser may replay it right now.
 *
 * A removal belongs to ONE cart. Replaying it against a different cart would
 * delete a line somebody deliberately added, so a record that cannot be matched
 * to the current identity is never replayed.
 *
 * For a guest, `X-Guest-Session` from localStorage is the ONLY handle on the
 * cart: request() sends `credentials: 'omit'` whenever there is no token, so the
 * backend's httpOnly guest cookie never rides along. Once the sid is gone that
 * cart is unreachable from this browser forever — the intent is unsatisfiable
 * AND harmless, so it is dropped quietly rather than surfaced.
 *
 * @param {object[]} records
 * @param {object} ctx  { authenticated, uid, sid, retarget }
 * @returns {{replay: object[], drop: {rec,reason}[], defer: {rec,reason}[]}}
 */
function planPendingReplay(records, ctx) {
    const c = ctx || {};
    const replay = [];
    const drop = [];
    const defer = [];
    const list = Array.isArray(records) ? records : [];
    const uid = c.uid != null ? String(c.uid) : null;
    const sid = c.sid != null ? String(c.sid) : null;

    for (let i = 0; i < list.length; i++) {
        const rec = list[i];
        if (!rec) continue;

        if (rec.auth) {
            // Authored while signed in. Still deliverable after a sign-out/sign-in
            // round trip, so being signed out DEFERS rather than drops — which is
            // why the SIGNED_OUT handler must not purge the journal.
            if (!c.authenticated) { defer.push({ rec, reason: 'signed_out' }); continue; }
            if (rec.uid && uid && rec.uid !== uid) { drop.push({ rec, reason: 'other_user' }); continue; }
            if (rec.uid && !uid) { defer.push({ rec, reason: 'identity_unknown' }); continue; }
            replay.push(rec);
            continue;
        }

        // Authored as a guest.
        if (c.authenticated) {
            // The guest cart is about to be (or has just been) merged into the user
            // cart, carrying the un-deleted row with it. Only replay once the merge
            // has happened, and then as an authenticated delete.
            if (c.retarget) replay.push(rec);
            else defer.push({ rec, reason: 'awaiting_merge' });
            continue;
        }
        if (!sid || !rec.sid || rec.sid !== sid) { drop.push({ rec, reason: 'guest_session_gone' }); continue; }
        replay.push(rec);
    }

    return { replay, drop, defer };
}

/**
 * Classify one DELETE outcome. Shared by the fresh path and the replay path so
 * the two cannot drift apart.
 *
 * `removed` is read with NO coercion: `null` means "not reported" (HTTP 204, or a
 * backend predating the field), never 0. Reading an unknown count as zero is the
 * ERR-122 failure mode.
 *
 * A FRESH `removed: 0` is deliberately NOT terminal. It means the row was not
 * there — but that could be "already gone" OR "the request resolved against a
 * different cart" (guest sid rotated, session expired to anonymous), and the
 * count alone cannot tell those apart. So it demands verification against a
 * fresh GET. A REPLAYED `removed: 0` is the correct idempotent outcome.
 *
 * @param {object|null} response  the {ok,data} envelope, or null
 * @param {Error|null} error      a thrown transport error, if any
 * @param {object} opts           { replay: boolean, online: boolean }
 * @returns {'confirmed'|'confirmed_unverified'|'absent'|'retry'|'defer'|'reject'}
 */
function classifyRemovalOutcome(response, error, opts) {
    const o = opts || {};
    const isReplay = !!o.replay;
    const online = o.online !== false;

    const verdictFor = function (code, status) {
        if (code === 'NOT_FOUND' || status === 404) return 'absent';
        if (code === 'UNAUTHORIZED' || code === 'EMAIL_NOT_VERIFIED' || status === 401) return 'defer';
        if (code === 'FORBIDDEN' || status === 403) return 'reject';
        if (code === 'RATE_LIMITED' || status === 429) return 'defer';
        if (!online) return 'defer';
        if (Number.isFinite(status) && status >= 500) return 'retry';
        return null;
    };

    if (error) {
        const v = verdictFor(
            error.code ? String(error.code) : '',
            Number(error.status)
        );
        // A TypeError/timeout/abort while online is transient — the replay owns it.
        return v || (online ? 'retry' : 'defer');
    }

    if (!response) return online ? 'retry' : 'defer';

    if (response.ok === false) {
        const v = verdictFor(
            response.code ? String(response.code) : '',
            Number(response.status)
        );
        // Anything else the server rejected outright will not start working.
        return v || 'reject';
    }

    const data = response.data;
    const removed = (data && typeof data.removed === 'number') ? data.removed : null;
    if (removed === null) return 'confirmed_unverified';
    if (removed >= 1) return 'confirmed';
    return isReplay ? 'absent' : 'confirmed_unverified';
}

if (typeof window !== 'undefined') {
    window.makePendingRemoval = makePendingRemoval;
    window.readPendingOps = readPendingOps;
    window.isPendingRemoved = isPendingRemoved;
    window.planPendingReplay = planPendingReplay;
    window.classifyRemovalOutcome = classifyRemovalOutcome;
}

/**
 * Why we do not have server pricing right now (ERR-169).
 *
 * `serverSummary === null` used to be the whole story, and it was told at eight
 * different sites meaning two completely different things: four genuine failures
 * and four deliberate invalidations while a mutation is confirmed. Downstream
 * they were indistinguishable, so nothing could tell "we could not price this
 * cart" apart from "we are about to re-price it", and the UI showed neither.
 *
 * DebugLog is a no-op outside localhost, so in production the failures were
 * silent on every channel. A shopper in that state is shown local math — which
 * has no volume discount in it, because the ladder lives on the server response —
 * and so sees prices that checkout will beat.
 *
 * DEGRADED reasons are the ones that warrant telling the shopper. PENDING is
 * not a failure and must never raise the notice, or every normal quantity change
 * flashes a warning.
 */
const PRICING = {
    OK: 'ok',
    FETCH_FAILED: 'fetch-failed',
    SERVER_EMPTY: 'server-empty',
    STALE_BUDGET: 'stale-budget',
    NO_API: 'no-api',
    LOCAL_ONLY: 'local-only',
    PENDING: 'pending',
    // The three below close the mirror-image hole (ERR-210). `API.request()`
    // RETURNS `{ ok: false }` rather than throwing for 401/403/429 and for a
    // 5xx that parsed as JSON (api.js), so the three cart GETs — which all read
    // `if (response.ok && response.data)` with no `else` — used to fall straight
    // through those and leave `pricingState` at whatever it already was. That is
    // LOCAL_ONLY on a first load and PENDING after a mutation, and neither is
    // degraded: local prices on screen and the notice HIDDEN. Same gate as the
    // false positives, pointing the other way.
    SERVER_ERROR: 'server-error',
    SESSION_EXPIRED: 'session-expired',
    RATE_LIMITED: 'rate-limited',
};
const PRICING_DEGRADED = new Set([
    PRICING.FETCH_FAILED, PRICING.SERVER_EMPTY, PRICING.STALE_BUDGET, PRICING.NO_API,
    PRICING.SERVER_ERROR, PRICING.SESSION_EXPIRED, PRICING.RATE_LIMITED,
]);
if (typeof window !== 'undefined') window.PRICING = PRICING;

const Cart = {
    // Storage key for guest cart data
    STORAGE_KEY: 'inkcartridges_cart',

    // Cart data
    items: [],

    // Server-provided summary (subtotal, shipping, discount, total)
    // This is the source of truth for all pricing display when available.
    serverSummary: null,

    // WHY serverSummary is null, when it is. One of the PRICING.* reasons above.
    // Never read this to decide a price — only to decide what to SAY about one.
    pricingState: PRICING.LOCAL_ONLY,

    // Bounded one-shot re-fetch after a failed cart GET, mirroring the
    // _staleRefetches budget. Reset on every successful adoption.
    _pricingRefetches: 0,

    // Has this page EVER held a server summary? (ERR-210)
    //
    // "We could not price this cart at all" and "we priced it, then a later
    // refresh failed" look identical from `serverSummary === null`, and they
    // need opposite words. In the second case the figures on screen are the
    // server's own last-confirmed ones — `discountAmount` survives
    // _losePricing() — so telling the shopper they "may not include volume
    // discounts" contradicts the savings row printed directly beneath it.
    _everPriced: false,

    // Bounded auto-revalidation after a degraded episode (ERR-210). The old
    // copy told the shopper to refresh by hand; the commonest real cause is a
    // Render cold start that outlived REQUEST_TIMEOUT_MS and is healthy again
    // seconds later. Attempts reset on every successful adoption.
    _revalidateAttempts: 0,
    _revalidateTimer: null,
    _pricingRevalidating: false,

    // Conversion signals from the cart response (mobile-ux-audit-jul2026 §6):
    // { trust_signals, delivery_estimate, free_shipping_unlock, cart_saved_until }.
    // Server-only — never persisted to localStorage, so guest carts restored
    // offline simply render no signals. Populated when the cart response parses.
    serverCartMeta: null,

    // Applied coupon (server-validated)
    appliedCoupon: null,

    // Discount amount from server
    discountAmount: 0,

    // Loyalty points state for this cart (null for guests / when loyalty service is down).
    // Full shape from the backend: { points_balance, points_applied, applied_value_dollars,
    // max_redeemable_points, min_redemption_points, redemption_rate, redeemable_now,
    // message, stale_notice } plus, since 2026-10-17 (ERR-362): full_cover_points
    // (points that make the order exactly $0, shipping included), max_partial_points
    // (most that still leaves $0.50 for a card) and shipping_estimated.
    loyalty: null,

    // Loading state - starts true, set to false after server data is loaded
    loading: true,

    // Cart validity state
    // 'valid' | 'invalid_price' | 'unknown'
    validationState: 'unknown',
    validationErrors: [],

    // Whether user is authenticated
    isAuthenticated: false,

    // Debounce timer for quantity updates
    _quantityDebounceTimers: {},

    // Per-item in-flight API call guard
    _quantityInFlight: {},

    // Queued quantity values while an API call is in-flight
    _quantityQueued: {},

    // Debounced-but-not-yet-dispatched quantity values, keyed by item, so an
    // unload can flush them instead of losing them (ERR-136).
    _quantityPending: {},

    // Guard against concurrent mergeGuestCartAndLoad calls
    _mergeInProgress: false,

    // Set of item IDs/keys currently being removed (in-flight delete API calls).
    // Covers THIS page only — it dies with the JS context, which is exactly why
    // the durable journal below exists (ERR-136).
    _removingItems: new Set(),

    // ── Durable removals (ERR-136) ──────────────────────────────────────────
    // localStorage key for the pending-op journal. Declared ONCE at module scope;
    // this is a reference, not a second literal.
    PENDING_OPS_KEY: PENDING_OPS_KEY,

    // Single quantity cap. Previously 99 in updateQuantity and 100 in the six
    // other places, so a programmatic set-to-100 silently became 99.
    MAX_QUANTITY: 100,

    /**
     * The most this LINE can hold (FE master checklist item 17, 6 Oct): its
     * stock, capped at MAX_QUANTITY. The server has always refused a quantity
     * above stock (400, now `STOCK_INSUFFICIENT`); before this the cart let +
     * walk to 13 on a line with 8 and then snapped back. Unknown stock (a local
     * line the server has not described yet) keeps MAX_QUANTITY — never a
     * guessed number. Stock 0 caps at 1, so + stays disabled.
     */
    maxQuantityFor: function(item) {
        const stock = item && item.stock_quantity != null ? Number(item.stock_quantity) : NaN;
        if (!Number.isFinite(stock) || stock < 0) return this.MAX_QUANTITY;
        return Math.max(1, Math.min(this.MAX_QUANTITY, Math.floor(stock)));
    },

    /** The line for a cart key or id, or undefined. */
    _lineFor: function(itemId) {
        return this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
    },

    /**
     * "Only N in stock" — shown when a click or a typed value reaches the
     * line's stock cap, and when the server refuses a quantity for stock.
     * Only for a line whose stock is KNOWN and is what binds (a line capped by
     * MAX_QUANTITY says nothing about stock).
     */
    _toastStockCap: function(available) {
        const n = Math.floor(Number(available));
        if (!Number.isFinite(n) || n < 0 || typeof showToast !== 'function') return;
        showToast(n === 0
            ? 'This item is out of stock.'
            : 'Only ' + n + ' in stock \u2014 that is the most you can order.', 'info');
    },

    /**
     * PURE. The stock figure in a server refusal, or null when it is not a
     * stock refusal. Two shapes: the resolved envelope `{ ok:false,
     * code:'STOCK_INSUFFICIENT', details:{ available } }` (api.js passes the
     * code through), and the thrown Error that older backends produced with
     * `BAD_REQUEST` + `details.available` (it used to toast "Network error").
     */
    stockRefusal: function(resOrErr) {
        if (!resOrErr || typeof resOrErr !== 'object') return null;
        const details = resOrErr.details;
        const available = details && typeof details === 'object' && !Array.isArray(details)
            ? Number(details.available) : NaN;
        if (resOrErr.code === 'STOCK_INSUFFICIENT' || (resOrErr instanceof Error && Number.isFinite(available))) {
            return Number.isFinite(available) && available >= 0 ? Math.floor(available) : null;
        }
        return null;
    },

    /**
     * A quantity change the backend's limiter turned away (429 /
     * `RATE_LIMITED`, either the resolved envelope or the thrown Error from
     * _fetchWithAuth). Measured 6 Oct: a burst of changes earned a 429 and the
     * cart toasted "Network error" — no network error had happened. Same
     * honesty rule as the stock refusal above.
     */
    _isRateLimited: function(resOrErr) {
        return !!resOrErr && typeof resOrErr === 'object'
            && (resOrErr.code === 'RATE_LIMITED' || resOrErr.status === 429);
    },
    RATE_LIMITED_QTY_TEXT: 'Too many changes at once. Please wait a moment and try again.',

    /**
     * After a stock refusal: remember the stock the server named on the line
     * (so every cap uses it straight away) and say so — never "Network error",
     * never "Failed to update". The caller still reloads the cart.
     */
    _applyStockRefusal: function(itemId, available) {
        const line = this._lineFor(itemId);
        if (line) line.stock_quantity = available;
        this._toastStockCap(available);
    },

    // Backoff for automatic pricing revalidation (ERR-210). Length IS the attempt
    // budget — three tries per degraded episode, then the notice is earned.
    // Sized around a Render cold start: the first two land inside a typical warm
    // -up, the third gives a slow one a last chance before we tell the shopper.
    PRICING_REVALIDATE_DELAYS: [2000, 6000, 15000],

    // In-memory mirror of the journal, refreshed on every read. Used as the paint
    // filter. NEVER treat this as the source of truth across an await — two tabs
    // share the key, so every add/drop is a read-modify-write against storage.
    _pendingOps: [],

    // False once a journal write has failed (quota, Safari private mode). The
    // removal still proceeds — the shopper asked for it — but a later failure
    // takes the loud path immediately instead of trusting a replay that can
    // never happen.
    _pendingOpsDurable: true,

    // Bumped on every local mutation and every server confirmation. A GET
    // captured at epoch N must not be adopted at epoch != N.
    _mutationEpoch: 0,

    // Shared in-flight promise so the init + auth-change + pageshow burst
    // collapses into one replay pass.
    _replayInFlight: null,

    // Bounded re-fetch budget for stale snapshots, reset on a clean adoption.
    _staleRefetches: 0,

    // Idempotence latch for _bindDurabilityListeners().
    _durabilityListenersBound: false,

    /**
     * Compute composite key for cart item identity.
     * Uses source prefix + best available identifier (sku > slug > id).
     * Ensures stable identity across cart items.
     */
    cartItemKey: function(item) {
        const src = item.source || 'core';
        const identifier = item.sku || item.slug || item.id;
        return src + ':' + identifier;
    },

    /**
     * Is this stored cart/favourites/checkout row a PROVEN compatible product?
     *
     * Delegates to the one brand-source vocabulary (BrandSource, utils.js,
     * ERR-157). Kept as a named method because several surfaces and three test
     * files call `Cart._isCompatible(item)` by name, and because the boolean
     * collapse belongs here rather than at each call site:
     *
     *   UNKNOWN COLLAPSES TO FALSE, AND THAT IS ONLY SAFE FOR SOME QUESTIONS.
     *
     * This answers "may we paint the colour tile?", where false is the safe
     * direction — an unproven row gets the neutral placeholder instead of a
     * coloured gradient that would imply third-party (genuine-no-colour-tile,
     * ERR-143). It is NOT the right helper for "which badge?": there, false
     * used to mean "print GENUINE", which asserted a manufacturer claim we had
     * no evidence for. Badges call BrandSource.badgeHTML, which renders
     * nothing when the source is unknown.
     *
     * There is deliberately no name-based fallback any more. The old
     * `/^compatible\b/i` on the stored name was dead weight AND wrong: the May
     * 2026 rename moved the word out of first position, so it returned false
     * for every compatible cartridge in the catalogue and the binary badge
     * then printed GENUINE on them. The backend now projects `source` onto
     * every cart line, so a server reload re-proves the answer; a legacy
     * localStorage row simply reads as unknown until that first reload.
     */
    _isCompatible: function(item) {
        return BrandSource.isCompatible(item);
    },

    /**
     * Get color style for a product color (delegates to shared ProductColors in utils.js)
     */
    getColorStyle: function(colorName) {
        return ProductColors.getStyle(colorName, 'background-color: #e0e0e0;');
    },

    /**
     * Detect color from product name (delegates to shared ProductColors in utils.js)
     */
    detectColorFromName: function(name) {
        return ProductColors.detectFromName(name);
    },

    /**
     * Get image HTML for a cart item.
     *
     * Genuine-no-color-tile invariant: the color-block fallback only renders
     * for compatible items. Genuine items (e.g. genuine KCMY packs that ship
     * with image_url=NULL until the composite-image generator catches up)
     * fall through to the neutral placeholder SVG — never a colored tile.
     */
    getItemImageHTML: function(item) {
        const isCompatibleItem = this._isCompatible(item);
        // Color style is only allowed to surface as a tile for compatible
        // items. For genuine items we still need a *fallback* style for the
        // image-error case (so a broken constituent thumbnail doesn't show a
        // grey rectangle), but it's only painted on broken-image, not on
        // missing-image — that's why we never paint it on the no-image path
        // for genuine items below.
        const rawColorStyle = ProductColors.getProductStyle(item, 'background-color: #e0e0e0;');
        const colorStyle = isCompatibleItem ? rawColorStyle : null;
        const escapedName = Security.escapeHtml((typeof ProductName !== 'undefined') ? ProductName.clean(item) : item.name);
        // Prefer the backend-optimized thumbnail (mobile-ux-audit-jul2026 §6);
        // fall back to the resolved `image` field for older rows.
        const imageUrl = item.image_thumbnail_url
            || (typeof storageUrl === 'function' ? storageUrl(item.image) : item.image);
        // Stale-swatch fallback — drop the per-SKU color-swatch placeholder
        // when the canonical color would no longer match (admin color edit
        // outran the static image upload). Render the color block instead.
        // See utils.js ProductColors.isPlaceholderSwatchImage.
        const swatchStale = ProductColors.isPlaceholderSwatchImage(item.image) && colorStyle;

        if (imageUrl && imageUrl !== '/assets/images/placeholder-product.svg' && !swatchStale) {
            if (colorStyle) {
                return `<img src="${Security.escapeAttr(imageUrl)}" alt="${escapedName}" width="70" height="70" loading="lazy" decoding="async" data-fallback="color-block">
                        <div class="cart-item__color-block" style="${colorStyle}; width: 100%; height: 100%; border-radius: 4px; display: none;"></div>`;
            } else {
                // ERR-301: a genuine image that fails falls back to the GENUINE tile.
                const fallbackTile = typeof BrandSource !== 'undefined' ? BrandSource.tile(item, { cls: 'genuine-tile--sm', hidden: true }) : '';
                return `<img src="${Security.escapeAttr(imageUrl)}" alt="${escapedName}" width="70" height="70" loading="lazy" decoding="async" data-fallback="placeholder">${fallbackTile}`;
            }
        }

        if (colorStyle) {
            return `<div class="cart-item__color-block" style="${colorStyle}; width: 100%; height: 100%; border-radius: 4px;"></div>`;
        }

        // ERR-301: a genuine line with no photo shows the GENUINE brand tile.
        const tile = typeof BrandSource !== 'undefined' ? BrandSource.tile(item, { cls: 'genuine-tile--sm' }) : '';
        return tile || `<img src="/assets/images/placeholder-product.svg" alt="${escapedName}" width="70" height="70" loading="lazy" decoding="async">`;
    },

    /**
     * Bind image error fallback handlers — delegates to Products if available,
     * otherwise falls back to inline implementation for pages without products.js.
     */
    bindImageFallbacks(container) {
        if (typeof Products !== 'undefined' && Products.bindImageFallbacks) {
            Products.bindImageFallbacks(container);
            return;
        }
        container.querySelectorAll('img[data-fallback]').forEach(img => {
            img.addEventListener('error', function() {
                if (this.dataset.fallback === 'color-block') {
                    this.style.display = 'none';
                    const sibling = this.nextElementSibling;
                    if (sibling) sibling.style.display = 'flex';
                } else if (this.dataset.fallback === 'placeholder') {
                    this.removeAttribute('data-fallback');
                    if (typeof BrandSource !== 'undefined' && BrandSource.revealTile(this)) return;
                    this.src = '/assets/images/placeholder-product.svg';
                }
            }, { once: true });
        });
    },

    // ═══════════════════════════════════════════════════════════════════════
    // DURABLE REMOVALS — journal, filter, epoch guard (ERR-136)
    // See the module header for why all three are required.
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * Which cart do we currently hold the keys to?
     * @returns {{authenticated: boolean, uid: string|null, sid: string|null}}
     */
    _cartIdentity() {
        const authenticated = typeof Auth !== 'undefined' && Auth.isAuthenticated();
        let uid = null;
        if (authenticated && typeof Auth !== 'undefined' && typeof Auth.getUser === 'function') {
            const user = Auth.getUser();
            if (user && user.id) uid = String(user.id);
        }
        let sid = null;
        if (typeof API !== 'undefined' && typeof API.getGuestSessionId === 'function') {
            sid = API.getGuestSessionId() || null;
        }
        return { authenticated, uid, sid };
    },

    /**
     * Read the journal from storage into `_pendingOps`. Synchronous and cheap —
     * one read plus validation, no network — so it is safe on the first-paint path.
     * @returns {object[]} the live records
     */
    _hydratePendingOps() {
        let raw = null;
        try {
            raw = localStorage.getItem(PENDING_OPS_KEY);
        } catch (e) {
            DebugLog.warn('Cart: pending-op journal unreadable:', e);
            this._pendingOps = [];
            return this._pendingOps;
        }
        const { records, dropped } = readPendingOps(raw, Date.now());
        this._pendingOps = records;
        if (dropped.length > 0) {
            // Anything swept here is an intent we can no longer honour. It is logged
            // rather than toasted because a sweep on load has no actionable UI, and
            // the reconciling GET that follows will show the truth either way.
            DebugLog.warn('Cart: dropped ' + dropped.length + ' pending cart op(s): ' +
                dropped.map(function (d) { return d.reason; }).join(', '));
            this._persistPendingOps(records);
        }
        return this._pendingOps;
    },

    /**
     * Write records to storage and refresh the in-memory mirror.
     * @returns {boolean} whether the write is durable
     */
    _persistPendingOps(records) {
        const list = Array.isArray(records) ? records : [];
        this._pendingOps = list;
        try {
            if (list.length === 0) {
                localStorage.removeItem(PENDING_OPS_KEY);
            } else {
                localStorage.setItem(PENDING_OPS_KEY, JSON.stringify({ v: PENDING_OP_VERSION, ops: list }));
            }
            return true;
        } catch (e) {
            // Quota exhausted or storage unavailable. The removal still proceeds, but
            // nothing can replay it, so mark it non-durable and let the caller take
            // the loud path on any failure rather than promising a replay.
            DebugLog.warn('Cart: pending-op journal not writable — removals are not durable this session:', e);
            this._pendingOpsDurable = false;
            return false;
        }
    },

    /**
     * Read-modify-write the journal. Always re-reads storage first so a sibling
     * tab's concurrent add/drop is not clobbered.
     * @param {function(object[]): object[]} mutate
     * @returns {boolean} durability of the write
     */
    _mutatePendingOps(mutate) {
        this._hydratePendingOps();
        const next = mutate(this._pendingOps.slice());
        return this._persistPendingOps(Array.isArray(next) ? next : []);
    },

    /**
     * Journal an intent to remove one line. Called BEFORE the local mutation and
     * BEFORE the request, so a crash in between fails toward "we will replay".
     * @returns {object|null} the stored record
     */
    _journalRemoval(item, idx) {
        const id = this._cartIdentity();
        const record = makePendingRemoval(item, {
            idx: idx,
            authenticated: id.authenticated,
            uid: id.uid,
            sid: id.sid,
            now: Date.now()
        });
        if (!record.id) return null;
        this._mutatePendingOps(function (ops) {
            // Supersede any earlier intent for the same line.
            const kept = ops.filter(function (rec) {
                if (record.key && rec.key) return rec.key !== record.key;
                return rec.id !== record.id;
            });
            kept.push(record);
            return kept;
        });
        return record;
    },

    /**
     * Drop journal entries matching a line — used on confirmation, and by addItem /
     * quantity changes to cancel a superseded removal (otherwise "remove → re-add →
     * refresh" replays a DELETE against the freshly re-added row).
     */
    _dropPendingOpsFor(idOrKey) {
        if (!idOrKey) return;
        const needle = String(idOrKey);
        this._mutatePendingOps(function (ops) {
            return ops.filter(function (rec) {
                return rec.id !== needle && rec.key !== needle;
            });
        });
    },

    /** Replace one record in place (attempt/deferral bookkeeping). */
    _updatePendingOp(record, changes) {
        if (!record) return;
        this._mutatePendingOps(function (ops) {
            return ops.map(function (rec) {
                const same = record.key && rec.key ? rec.key === record.key : rec.id === record.id;
                return same ? Object.assign({}, rec, changes) : rec;
            });
        });
    },

    /**
     * Discard the whole journal. Called when the cart it referred to no longer
     * exists (confirmed clear, completed order) — a stale intent must never fire
     * against a fresh cart.
     */
    purgePendingOps(reason) {
        if (this._pendingOps.length > 0) {
            DebugLog.log('Cart: purging ' + this._pendingOps.length + ' pending cart op(s) — ' + (reason || 'unspecified'));
        }
        this._persistPendingOps([]);
    },

    /** Is this line covered by an unconfirmed removal, or an in-flight one? */
    _isPendingRemoved(item) {
        if (!item) return false;
        if (isPendingRemoved(item, this._pendingOps)) return true;
        if (this._removingItems.size > 0) {
            if (item.id != null && this._removingItems.has(item.id)) return true;
            if (item.key && this._removingItems.has(item.key)) return true;
        }
        return false;
    },

    /**
     * The ONE filter every cart-item list passes through — whether it came from the
     * server, from localStorage, or is about to be pushed back to the server.
     * Adding a new reader without this call is how the bug comes back.
     */
    _filterPendingRemovals(items) {
        if (!Array.isArray(items) || items.length === 0) return Array.isArray(items) ? items : [];
        const self = this;
        return items.filter(function (item) { return !self._isPendingRemoved(item); });
    },

    /**
     * The server says the cart is empty and we still hold lines it has not
     * accounted for. ONE OWNER for a rule that had three different spellings.
     *
     * WHY THIS IS A NAMED PREDICATE (ERR-259). The rule was implemented three
     * times in three shapes — `syncWithServer`'s explicit guard, and
     * `loadCart`'s two `if (items.length > 0)` branches — while the fourth read
     * path, `loadFromServer`, had none at all. That asymmetry survived because
     * it was invisible to a search: grepping for the guard finds the spelling
     * that logs "Server returned empty cart" and misses the two written as a
     * positive `length > 0` test, so three guarded sites read as one and the
     * unguarded one read as the norm. (I made exactly that mistake while
     * writing this up, and reported "the guard is on one of three sites" to the
     * backend. It is on four of five.) A rule with ONE NAME cannot hide from
     * the next person who looks for it.
     *
     * PENDING REMOVALS ARE SUBTRACTED FROM THE LOCAL SIDE, and that is what
     * makes this safe rather than merely protective: a removal already
     * journaled or in flight is filtered out, so "we still hold lines" is FALSE
     * for a cart the shopper has just emptied, and the empty server answer is
     * adopted exactly as it should be. Without that filter this would resurrect
     * a line the shopper deliberately removed — a worse bug than the one it
     * fixes, and a silent one.
     *
     * Callers MUST pass `parsedItems` with pending removals already subtracted,
     * for the mirror-image reason: "the server had items and every one of them
     * is a pending removal" is a LEGITIMATELY empty cart, not a suspicious one.
     *
     * @param {Array} parsedItems - the server's items, pending removals already subtracted.
     * @returns {boolean}
     */
    _serverEmptyButWeHoldLines(parsedItems, summary) {
        if (!(Array.isArray(parsedItems)
            && parsedItems.length === 0
            && this._filterPendingRemovals(this.items).length > 0)) return false;
        // ERR-286: the server now SAYS why a list is empty. `items` is filtered
        // to active products, so rows the server still holds whose products
        // were all deactivated come back as `items: []` — and that is a real,
        // explainable empty, not a lost session. Adopt it (the caller's
        // _announceDroppedInactive tells the shopper). Only a positive count
        // counts: an ABSENT field is the pre-deploy shape and keeps the guard,
        // and `rows_on_file: 0` beside local lines is the ERR-259 case itself —
        // a server that has lost the lines, which the guard exists for.
        const dropped = summary && Number(summary.rows_dropped_inactive);
        if (Number.isFinite(dropped) && dropped > 0) return false;
        return true;
    },

    /**
     * Tell the shopper, once per page, that lines were dropped because their
     * products are no longer sold (ERR-286). Without this, adopting the
     * server's list makes lines vanish with no word — "my cart emptied itself"
     * again, just for a better reason.
     */
    _announceDroppedInactive(summary) {
        const n = summary && Number(summary.rows_dropped_inactive);
        if (!Number.isFinite(n) || n <= 0 || this._announcedDroppedInactive === n) return;
        this._announcedDroppedInactive = n;
        if (typeof showToast === 'function') {
            showToast(`${n} item${n === 1 ? ' in your cart is' : 's in your cart are'} no longer available and ${n === 1 ? 'was' : 'were'} removed.`, 'info');
        }
    },

    /**
     * Capture the mutation epoch before an `await API.getCart()`.
     * @returns {number}
     */
    _beginSnapshot() {
        return this._mutationEpoch;
    },

    /**
     * Did anything change while that GET was in flight? If so the response is a
     * view of the past and adopting it would resurrect what just changed.
     */
    _snapshotStale(epoch) {
        return this._mutationEpoch !== epoch;
    },

    /**
     * Finish any removals this browser promised but never confirmed.
     *
     * Collapses concurrent callers (init, auth change, pageshow, online) into one
     * pass via a shared in-flight promise.
     *
     * @param {object} [opts] { retarget: boolean, reason: string }
     * @returns {Promise<{attempted:number, confirmed:number, absent:number,
     *                    deferred:number, dropped:number,
     *                    failed:{id,sku,name,reason}[]}>}
     */
    async replayPendingOps(opts) {
        if (this._replayInFlight) return this._replayInFlight;
        const self = this;
        this._replayInFlight = this._runPendingReplay(opts || {})
            .catch(function (e) {
                DebugLog.error('Cart: pending-op replay failed:', e);
                return { attempted: 0, confirmed: 0, absent: 0, deferred: 0, dropped: 0, failed: [] };
            })
            .then(function (result) {
                self._replayInFlight = null;
                return result;
            });
        return this._replayInFlight;
    },

    /**
     * Bind the unload flush and the replay re-kicks. Idempotent.
     */
    _bindDurabilityListeners() {
        if (this._durabilityListenersBound) return;
        this._durabilityListenersBound = true;
        if (typeof window === 'undefined') return;

        const flush = () => { this._flushPendingQuantityUpdates(); };

        // pagehide, never beforeunload: beforeunload would prompt the shopper on a
        // routine cart action, and Chrome ignores it without a prior gesture anyway.
        window.addEventListener('pagehide', flush);
        // iOS Safari is unreliable on pagehide.
        //
        // The visible half is ERR-210: coming back to a tab is the cheapest
        // moment to re-read a cart whose pricing we lost, and a shopper who
        // tabbed away during a Render cold start comes back to a warm backend.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') { flush(); return; }
            if (this.isPricingDegraded()) {
                this.revalidatePricing({ reason: 'tab-visible' }).catch(() => {});
            }
        });

        // Back-button into a bfcached /cart runs no DOMContentLoaded and no init(),
        // so without this the page would look authoritative while the server
        // disagrees. Mirrors the ribbons-page.js precedent.
        window.addEventListener('pageshow', (event) => {
            if (!event.persisted) return;
            this._hydratePendingOps();
            this.replayPendingOps({ reason: 'bfcache-restore' })
                .then((r) => { this._renderRemovalNotice(r); })
                .catch(() => {});
            if (this.isPricingDegraded()) {
                this.revalidatePricing({ reason: 'bfcache-restore' }).catch(() => {});
            }
        });

        // Coming back online makes every deferred removal deliverable — and is the
        // single most likely moment for a lost cart price to come back (ERR-210).
        // These listeners existed and replayed removals ONLY; pricing sat there
        // telling the shopper to refresh by hand.
        window.addEventListener('online', () => {
            this.replayPendingOps({ reason: 'online' })
                .then((r) => { this._renderRemovalNotice(r); })
                .catch(() => {});
            if (this.isPricingDegraded()) {
                // A fresh episode: being offline is why it failed, so the spent
                // budget was spent on a fault that no longer exists.
                this._revalidateAttempts = 0;
                this._pricingRefetches = 0;
                this.revalidatePricing({ reason: 'online' }).catch(() => {});
            }
        });
    },

    async _runPendingReplay(opts) {
        // Partial-ness lives in the RETURN VALUE, not just a log line.
        const summary = { attempted: 0, confirmed: 0, absent: 0, deferred: 0, dropped: 0, failed: [] };
        if (typeof API === 'undefined') return summary;

        this._hydratePendingOps();
        if (this._pendingOps.length === 0) return summary;

        const identity = this._cartIdentity();
        const plan = planPendingReplay(this._pendingOps, {
            authenticated: identity.authenticated,
            uid: identity.uid,
            sid: identity.sid,
            retarget: !!opts.retarget
        });

        // Unsatisfiable intents are removed so they cannot be retried forever.
        for (let i = 0; i < plan.drop.length; i++) {
            const d = plan.drop[i];
            summary.dropped++;
            DebugLog.warn('Cart: dropping pending removal (' + d.reason + ') for ' + (d.rec.sku || d.rec.id));
            this._dropPendingOpsFor(d.rec.key || d.rec.id);
        }
        summary.deferred += plan.defer.length;

        let anyResolved = false;
        // Rows we dropped WITHOUT proof they are gone (204, or a fresh-style 0).
        // Verified against a real GET below rather than assumed.
        const unverified = [];

        // SEQUENTIAL, not parallel. The backend limiter is 60 req/min per IP, so
        // firing N deletes at once is how one 429 becomes N deferrals.
        for (let i = 0; i < plan.replay.length; i++) {
            const rec = plan.replay[i];
            summary.attempted++;
            const online = typeof navigator === 'undefined' || navigator.onLine !== false;

            let response = null;
            let error = null;
            try {
                response = await API.removeFromCart(rec.id, { keepalive: true });
            } catch (e) {
                error = e;
            }

            const state = classifyRemovalOutcome(response, error, { replay: true, online: online });

            if (state === 'confirmed' || state === 'absent' || state === 'confirmed_unverified') {
                if (state === 'confirmed') summary.confirmed++;
                else if (state === 'absent') summary.absent++;
                else { summary.confirmed++; unverified.push(rec); }
                anyResolved = true;
                this._mutationEpoch++;
                this._dropPendingOpsFor(rec.key || rec.id);
                continue;
            }

            // A retargeted guest intent that did NOT resolve must be re-stamped as an
            // authenticated one. Left as-authored it would read as guest on the next
            // load, find the sid gone (the merge cleared it) and be dropped — silently
            // losing a removal we had already decided to honour.
            const reaim = (opts.retarget && !rec.auth && identity.authenticated)
                ? { auth: true, uid: identity.uid, sid: null }
                : {};

            if (state === 'defer') {
                // Offline / 401 / 429 — not a verdict. Never burns the attempt budget.
                summary.deferred++;
                this._updatePendingOp(rec, Object.assign({ deferrals: rec.deferrals + 1, lastAt: Date.now() }, reaim));
                continue;
            }

            if (state === 'retry') {
                const attempts = rec.attempts + 1;
                if (attempts >= MAX_PENDING_OP_ATTEMPTS) {
                    summary.failed.push({ id: rec.id, sku: rec.sku, name: rec.name, reason: 'attempts_exhausted' });
                    this._dropPendingOpsFor(rec.key || rec.id);
                } else {
                    this._updatePendingOp(rec, Object.assign({ attempts: attempts, lastAt: Date.now() }, reaim));
                }
                continue;
            }

            // 'reject' — the server refused and will keep refusing.
            summary.failed.push({ id: rec.id, sku: rec.sku, name: rec.name, reason: 'rejected' });
            this._dropPendingOpsFor(rec.key || rec.id);
        }

        if (anyResolved || summary.failed.length > 0) {
            this._mutationEpoch++;
            await this.loadFromServer();
            this.saveToLocalStorage();

            // Contradiction check: we dropped these without proof. If the server still
            // lists them, the removal did NOT happen and saying nothing would be a lie.
            for (let i = 0; i < unverified.length; i++) {
                const rec = unverified[i];
                const stillThere = this.items.some(function (item) {
                    return isPendingRemoved(item, [rec]);
                });
                if (stillThere) {
                    summary.confirmed = Math.max(0, summary.confirmed - 1);
                    summary.failed.push({ id: rec.id, sku: rec.sku, name: rec.name, reason: 'still_present' });
                }
            }
            this.updateUI();
        }

        return summary;
    },

    /**
     * Render the durable disclosure for a failed removal.
     *
     * A toast auto-dismisses; a durable failure needs a durable statement, so the
     * inline notice is the primary channel and the toast is the attention-getter.
     * Shown ONLY after an attempt has actually failed — never while merely in
     * flight, or every normal removal flashes a warning for 300ms.
     */
    _renderRemovalNotice(result) {
        const el = document.getElementById('cart-removal-notice');
        if (!el) return;

        const failed = (result && Array.isArray(result.failed)) ? result.failed : [];
        if (failed.length === 0) {
            el.hidden = true;
            el.textContent = '';
            return;
        }

        const names = failed.map(function (f) { return f.name || f.sku || 'An item'; });
        const label = names.length === 1
            ? Security.escapeHtml(names[0])
            : Security.escapeHtml(names.length + ' items');
        el.innerHTML = '<strong>We couldn\'t remove ' + label + '.</strong> ' +
            'It\'s still in your cart — your cart below has been refreshed from our server. Please try again.';
        el.hidden = false;

        if (typeof showToast === 'function') {
            showToast('We couldn\'t remove ' + names[0] + ' — it\'s still in your cart. Please try again.', 'warning', 6000);
        }
    },

    /**
     * Render the durable disclosure for pricing we could not confirm (ERR-169),
     * in the words the actual fault deserves (ERR-210).
     *
     * TWO different faults land here, and they need different words:
     *
     *   1. DEGRADED — we have no server summary. Split again by whether this page
     *      has EVER held one (`_everPriced`), because the two states look
     *      identical from `serverSummary === null` and read as opposite things:
     *        a. never priced: every figure on screen is local arithmetic over
     *           cached prices, with no volume discount in it, because the ladder
     *           only exists on the server response. Prices checkout will beat.
     *        b. priced, then lost it: the figures ARE the server's own last
     *           confirmed ones — `discountAmount` survives _losePricing() — so
     *           telling this shopper their prices "may not include volume
     *           discounts" contradicts the savings row printed right below. The
     *           real risk here is staleness: subtotal recomputes from
     *           `item.price * qty` while the discount stays frozen at the
     *           quantity it was confirmed for.
     *   2. SHORTFALL — we DO have a summary, but the discount rows we are about to
     *      display sum to more than the aggregate the total deducts. A discount is
     *      on screen that is not in the price. This is the ERR-169 symptom.
     *
     * In every case we state the problem and leave the numbers alone. The backend
     * owns the money; the customer sees its figures verbatim and a mismatch is
     * disclosed, never silently recomputed (see order-totals.js's `footing`). In
     * particular the stale savings row STAYS on screen: hiding it would be
     * absence-as-zero, the ERR-063/068/149 shape.
     *
     * Never shown while a re-price is on its way — PRICING.PENDING and
     * _isRepriceInFlight() both hold it back, or every quantity change and every
     * cold-start blip flashes a durable warning. That is a DEFERRAL, not a
     * suppression: _losePricing schedules a bounded revalidation, and when that
     * budget is spent this paints. `cart-layout--syncing` is the in-flight signal.
     *
     * @param {number} [shortfall] from computeDiscountBreakdown(); 0/absent = sound
     */
    _renderPricingNotice(shortfall) {
        const el = document.getElementById('cart-pricing-notice');
        if (!el) return;

        const gap = Number(shortfall);
        const hasShortfall = Number.isFinite(gap) && gap > 0;
        const degraded = this.isPricingDegraded()
            && this.items.length > 0
            && !this._isRepriceInFlight();

        if (!degraded && !hasShortfall) {
            el.hidden = true;
            el.textContent = '';
            return;
        }

        // Item 33 (ERR-369): a cart showing "couldn't confirm today's prices" is
        // a catalogue read in its error state — name the failing request.
        if (degraded && typeof ClientBeacon !== 'undefined') ClientBeacon.error('cart-pricing');

        // A shortfall is the more specific and more alarming of the three — it
        // means a number on this page is wrong right now — so it wins the copy.
        if (hasShortfall) {
            el.innerHTML = '<strong>These totals don\'t add up.</strong> '
                + 'A discount of ' + Security.escapeHtml(formatPrice(gap)) + ' is shown below but isn\'t '
                + 'coming off the total. Please refresh before checking out — and if it persists, '
                + 'contact us rather than paying this amount.';
        } else if (this.pricingState === PRICING.SESSION_EXPIRED) {
            // Never the pricing sentence: nothing is wrong with the prices, and
            // "refresh to try again" would send them round the same loop.
            el.innerHTML = '<strong>Your sign-in has expired.</strong> '
                + '<a href="/account/login?redirect=/cart">Sign in again</a> to see your account\'s '
                + 'prices and saved cart. Your items are safe here in the meantime.';
        } else if (this._everPriced) {
            el.innerHTML = '<strong>These are your last confirmed prices.</strong> '
                + 'We couldn\'t reach our pricing service just now, and we\'re retrying. If you\'ve '
                + 'changed a quantity since, the savings shown may be out of date — your total is '
                + 'recalculated at checkout either way.';
        } else {
            el.innerHTML = '<strong>We couldn\'t confirm today\'s prices.</strong> '
                + 'You\'re seeing your last saved prices, which may not include volume discounts. '
                + 'Your total will be recalculated at checkout. Refresh to try again.';
        }
        el.hidden = false;
    },

    /**
     * Initialize cart - SERVER FIRST
     * Waits for Auth to initialize before loading cart
     */
    async init() {
        this.bindEvents();
        this.bindCheckoutButton();

        // Wait for Auth to initialize before checking authentication
        if (typeof Auth !== 'undefined') {
            // Wait for Auth.init() to complete if it hasn't yet
            if (!Auth.initialized) {
                await this.waitForAuth();
            }

            // Pre-set auth flag so session-restore SIGNED_IN events are correctly guarded
            this.isAuthenticated = Auth.isAuthenticated();

            // Listen for auth state changes
            Auth.onAuthStateChange(async (event, session) => {
                if (event === 'SIGNED_IN') {
                    // Skip merge if already authenticated (session restore, not a real sign-in)
                    if (this.isAuthenticated || this._mergeInProgress) {
                        // Still worth a replay: a removal deferred while signed out (or
                        // during an expired session) just became deliverable.
                        this.replayPendingOps({ reason: 'session-restore' })
                            .then((r) => { this._renderRemovalNotice(r); })
                            .catch(() => {});
                        return;
                    }
                    // User just logged in - merge guest cart to server and load server cart
                    await this.mergeGuestCartAndLoad();
                } else if (event === 'TOKEN_REFRESHED') {
                    // Just update auth flag, don't re-merge
                    this.isAuthenticated = true;
                    // A 401-deferred removal is now deliverable.
                    this.replayPendingOps({ reason: 'token-refresh' })
                        .then((r) => { this._renderRemovalNotice(r); })
                        .catch(() => {});
                } else if (event === 'SIGNED_OUT') {
                    // User logged out - clear cart state and localStorage cache
                    this.items = [];
                    this.appliedCoupon = null;
                    this.discountAmount = 0;
                    this._losePricing(PRICING.LOCAL_ONLY);
                    this.isAuthenticated = false;
                    this.validationState = 'unknown';
                    this.validationErrors = [];
                    this._mutationEpoch++;
                    localStorage.removeItem(this.STORAGE_KEY);
                    // The pending-op journal is deliberately NOT purged. An
                    // authenticated removal that never confirmed is still sitting in
                    // that user's SERVER cart; purging here would resurrect it the next
                    // time they sign in. planPendingReplay() defers those records while
                    // signed out rather than dropping them (ERR-136).
                    this.updateUI();
                }
            });
        }

        this._bindDurabilityListeners();

        await this.loadCart();

        // Load business settings (non-blocking) — re-render cart page with server threshold
        if (typeof Config !== 'undefined' && Config.loadSettings) {
            Config.loadSettings().then(() => {
                if (document.querySelector('.cart-page')) this.renderCartPage();
            }).catch(() => {});
        }
    },

    /**
     * Wait for Auth to be initialized (max 3 seconds)
     */
    async waitForAuth() {
        const maxWait = 3000;
        const checkInterval = 50;
        let waited = 0;

        while (!Auth.initialized && waited < maxWait) {
            await new Promise(resolve => setTimeout(resolve, checkInterval));
            waited += checkInterval;
        }

        if (!Auth.initialized) {
            DebugLog.warn('Auth initialization timed out, proceeding with guest mode');
        }
    },

    /**
     * Parse server cart response into local items + summary
     */
    _parseServerCart: function(responseData) {
        const self = this;
        const items = (responseData.items || []).filter(item => item.product != null).map(item => {
            const parsed = {
                id: item.product.id,
                name: item.product.name,
                // ERR-359 — the backend's descriptive title; ProductName.clean shows it.
                display_name: item.product.display_name || null,
                price: item.product.retail_price,
                image: typeof storageUrl === 'function' ? storageUrl(item.product.image_url) : (item.product.image_url || ''),
                // Backend-optimized thumbnail preferred for the line image
                // (mobile-ux-audit-jul2026 §6); falls back to `image` above.
                image_thumbnail_url: item.product.image_thumbnail_url || null,
                sku: item.product.sku,
                brand: item.product.brand?.name || '',
                color: item.product.color || '',
                color_hex: item.product.color_hex || null,
                quantity: item.quantity,
                // The cart's SUBSYSTEM namespace, not a brand source. It is
                // half of the composite key (see cartItemKey), so it is pinned
                // to 'core' here and the server's brand source must NEVER be
                // allowed to land in this slot — `source: item.source` would
                // read like a harmless fix and would silently re-key every
                // server-loaded line from "core:SKU" to "compatible:SKU",
                // orphaning the pending-op journal and the localStorage rows.
                source: 'core',
                // The brand source (genuine|compatible), kept under its own
                // name for exactly that reason. Feeds BrandSource, which feeds
                // the badge and the colour-tile gate (ERR-157, ERR-143).
                //
                // The backend sends TWO consistent copies as of Aug 2026 —
                // `product.source` and the line-level sibling `items[].source`
                // — and invited us to read whichever suits. We read both, in
                // that order, so neither copy going away can dark the badge on
                // its own. Verified live 2026-08-12 on a guest cart: both
                // present, both agreeing, on a genuine line and a compatible one.
                //
                // Until that deploy this resolved to null on every server
                // reload, and the binary badge beneath it printed GENUINE on
                // compatible cartridges. That is the whole reason ERR-157
                // exists — see the BrandSource header in utils.js.
                product_source: item.product.source || item.source || null,
                // Per-line value-pack upsell (mobile-ux-audit-jul2026 §3c/§6):
                // present on single-colour lines that have a cheaper KCMY/CMY
                // pack; absent otherwise. Render-only — never used for pricing.
                pack_suggestion_for_line: item.pack_suggestion_for_line || null,
                // The line's PUBLIC volume ladder, straight off the cart payload
                // (BF-032). This map is a whitelist — every field not named here
                // is discarded — so omitting these two made decorateVolumeNudges
                // ingest `undefined` for every line and no nudge ever rendered
                // (ERR-150). `retail_price` is carried under its own name as well
                // as `price` because the ladder is compared against retail, and a
                // renamed field is exactly what hid the bug.
                retail_price: item.product.retail_price,
                quantity_breaks: Array.isArray(item.quantity_breaks) ? item.quantity_breaks : null,
                // CONTRACT PRICING (migration 165). Same whitelist trap, one
                // field further along: this map DISCARDS everything it does not
                // name, which is how the ladder went missing in ERR-150.
                //
                // `contract_price` is this account's own negotiated price, or
                // null. `price_source` says which of the three actually applied
                // — 'contract' | 'volume' | 'list' — and is the only honest way
                // to label a line, because a contract price does NOT always win:
                // the account is charged min(contract, ladder, list), so a deep
                // enough quantity rung beats it and the line is then a volume
                // line despite the contract existing.
                contract_price: item.contract_price != null ? item.contract_price : null,
                price_source: item.price_source || null,
                // Fleet pricing flag (same whitelist trap as price_source).
                fleet_price_applied: item.fleet_price_applied === true,
                // PER-LINE VOLUME FIGURES (backend 2026-09-21, ERR-286). Same
                // whitelist trap as the ladder above. The server prices the line
                // for the quantity it HOLDS, so the quantity is stamped beside
                // the figures: lineTotalFigures() uses them only while the line
                // still shows that quantity, never across an optimistic change.
                // `line_total` keeps its pre-discount meaning server-side; the
                // after-discount figure is its own field.
                volume_figures: (item.line_total_after_discount != null && Number.isFinite(Number(item.line_total_after_discount)))
                    ? {
                        quantity: item.quantity,
                        line_total: Number(item.line_total),
                        line_total_after_discount: Number(item.line_total_after_discount),
                        unit_price: item.volume_unit_price != null ? Number(item.volume_unit_price) : null,
                        line_savings: item.volume_line_savings != null ? Number(item.volume_line_savings) : 0,
                        // Limited sale split (ERR-427), stamped with the same
                        // quantity: N units at the sale price, the rest at unit_price.
                        sale_units: Number(item.sale_units) > 0 ? Number(item.sale_units) : 0,
                        sale_unit_price: Number(item.sale_unit_price) > 0 ? Number(item.sale_unit_price) : null,
                        next_break: Object.prototype.hasOwnProperty.call(item, 'volume_next_break') ? item.volume_next_break : undefined
                    }
                    : null,
                // How many units the shopper was shown at the sale price. POST
                // /api/orders refuses (SALE_POOL_CHANGED) when fewer are left,
                // so nobody pays the normal price for a unit shown on sale.
                sale_units: Number(item.sale_units) > 0 ? Number(item.sale_units) : 0,
                // Item 17: the line's stock, so every quantity cap can use it
                // (maxQuantityFor). Absent ⇒ null = unknown, never 0.
                // `available_quantity` = supplier stock + our own units, so it
                // comes first; stock_quantity alone would block our last units.
                stock_quantity: (function () {
                    const n = item.available_quantity != null ? item.available_quantity : item.product.stock_quantity;
                    return n != null && Number.isFinite(Number(n)) ? Number(n) : null;
                })()
            };
            parsed.key = self.cartItemKey(parsed);
            // printer_slug is a CLIENT-SIDE annotation — the server cart has no
            // column for it — so it has to be re-attached here or it dies on the
            // first loadFromServer(), which addItem() calls on itself. The map
            // above is a documented whitelist (see the quantity_breaks note and
            // ERR-150); this is the same trap one field along.
            if (typeof PrinterContext !== 'undefined') {
                const printerSlug = PrinterContext.slugFor(parsed.key);
                if (printerSlug) parsed.printer_slug = printerSlug;
            }
            return parsed;
        });

        // Store server summary if provided
        const summary = responseData.summary
            ? { ...responseData.summary }
            : null;
        // Normalise the volume-discount block at the boundary. The live API puts
        // the metadata OBJECT at the response top level and leaves
        // `summary.volume_discount` as a bare NUMBER (the amount). Folding the
        // object into the summary here means every adoption of a parsed summary
        // (they all go through _adoptServerSummary now) carries the company name
        // and floored_line_count for free, instead of threading a new field
        // through all of them. The bare number is kept when no object is sent.
        // See computeDiscountBreakdown() above. (ERR-110)
        //
        // `volume_discount` is the only name now. The `b2b_discount` alias was
        // read here and written back into the summary as a second key until
        // 2026-08-10, when the backend dropped it; confirmed absent from a live
        // guest cart on 2026-08-12 (ERR-158).
        //
        // The fold itself stays and is load-bearing: cart.js's
        // _renderDiscountRows and checkout-page.js's calculateDiscount call
        // computeDiscountBreakdown with NO second source, so they see this
        // metadata only because it was folded in here. Dropping the fold would
        // take the company label and the floored-lines note off those two
        // surfaces while payment-page — which reads the top level directly —
        // kept working. A very quiet split-brain.
        const volumeBlock = (responseData.volume_discount && typeof responseData.volume_discount === 'object')
            ? responseData.volume_discount
            : null;

        // WATCHDOG, not a fallback (ERR-158).
        //
        // Deleting a fallback outright converts a backend rollback into a
        // silently darked discount row — the shopper is charged the discounted
        // total and shown no line explaining it. That is the ERR-063/068/073/
        // 149/150 shape and it is the reason the alias was kept as long as it
        // was. So: the alias is no longer a normal read, but if it ever comes
        // back ALONE we say so at error level AND still honour it, because a
        // rendered discount the customer can see beats a correct-looking cart
        // that lost a row.
        const orphanAlias = (!volumeBlock && responseData.b2b_discount && typeof responseData.b2b_discount === 'object')
            ? responseData.b2b_discount
            : null;
        if (orphanAlias) {
            DebugLog.error(
                '[Cart] Cart response carries the retired `b2b_discount` alias with NO `volume_discount`. ' +
                'The backend dropped this alias on 2026-08-10 (ERR-158) — this looks like a rollback. ' +
                'Honouring the alias so the discount row still renders, but the field contract has regressed.'
            );
        }
        const effectiveVolumeBlock = volumeBlock || orphanAlias;
        if (summary && effectiveVolumeBlock) {
            summary.volume_discount = effectiveVolumeBlock;
        }

        // The WHOLE coupon object, not just its code and amount. The backend now
        // clamps a coupon against the volume-pricing loss floor and explains it
        // with `limited_by_volume_pricing` + `message` — fields that were being
        // discarded here, which is the difference between "your code saved less
        // than it says" and silence. Stashed as a side effect for the same reason
        // as serverCartMeta below: the ~5 `this.items = parsed.items` call sites
        // would otherwise each need a new line.
        self.serverCoupon = (responseData.coupon && typeof responseData.coupon === 'object')
            ? responseData.coupon
            : null;
        const couponCode = responseData.coupon?.code || null;
        const discountAmount = responseData.coupon?.discount_amount || summary?.discount || 0;

        // Notify user if backend auto-removed orphaned items (deleted products)
        const removedItems = responseData.removed_items || [];
        if (removedItems.length > 0 && typeof showToast === 'function') {
            const count = removedItems.length;
            showToast(`${count} item${count > 1 ? 's were' : ' was'} removed from your cart (no longer available)`, 'info');
        }

        // Loyalty points block (null for guests or if loyalty service is down)
        const loyalty = responseData.loyalty || null;

        // Conversion signals (mobile-ux-audit-jul2026 §4h/§6). All additive and
        // best-effort — any may be absent. Stored as a side effect so the many
        // `this.items = parsed.items` call sites don't each need updating; the
        // cart response is always the authoritative current cart when parsed.
        self.serverCartMeta = {
            trust_signals: responseData.trust_signals || null,
            delivery_estimate: responseData.delivery_estimate || null,
            free_shipping_unlock: responseData.free_shipping_unlock || null,
            cart_saved_until: responseData.cart_saved_until || null
        };

        // Margin offers: top-level array, often empty; rendered under the matching line.
        self.marginOffers = Array.isArray(responseData.margin_offers) ? responseData.margin_offers : [];

        return { items, summary, couponCode, discountAmount, loyalty, coupon: self.serverCoupon, meta: self.serverCartMeta };
    },

    /**
     * Margin offers: `[{ for_sku, quantity, offer }]`, `offer` shaped like one
     * `compatible_alternatives[]` row on the product page (same fields and the
     * same legally reviewed wording: name, price, page yield, capacity; no
     * savings or comparison text). One row under the matching cart line.
     */
    renderMarginOffers: function(container) {
        const self = this;
        container.querySelectorAll('.cart-margin-offer').forEach(function(el) { el.remove(); });
        (Array.isArray(self.marginOffers) ? self.marginOffers : []).forEach(function(mo) {
            const a = mo && mo.offer;
            if (!a || typeof a.sku !== 'string' || !a.sku || typeof a.id !== 'string' || !a.id
                || !Number.isFinite(Number(a.retail_price)) || Number(a.retail_price) <= 0) return;
            const lines = container.querySelectorAll('.cart-item');
            let line = null;
            lines.forEach(function(el) { if (!line && el.getAttribute('data-sku') === mo.for_sku) line = el; });
            if (!line) return;
            const name = (typeof ProductName !== 'undefined' ? ProductName.clean(a) : a.name) || a.sku;
            const py = typeof a.page_yield === 'number' ? String(a.page_yield) : (typeof a.page_yield === 'string' ? a.page_yield.trim() : '');
            const yieldText = /^\d[\d,]*$/.test(py) ? py + ' pages' : (/^up to \d[\d,]*$/i.test(py) ? py.charAt(0).toUpperCase() + py.slice(1) + ' pages' : '');
            const tier = a.same_capacity === false && typeof a.yield_tier === 'string' ? a.yield_tier.trim().toUpperCase() : '';
            const facts = [yieldText, tier ? (tier === 'STD' ? 'Standard' : tier) + ' capacity' : ''].filter(Boolean)
                .map(function(t) { return '<span class="compat-alt__fact">' + Security.escapeHtml(t) + '</span>'; }).join('');
            const qty = Math.max(1, Math.floor(Number(mo.quantity)) || 1);
            const action = a.in_stock === false
                ? '<span class="compat-alt__oos">Out of stock</span>'
                : '<button type="button" class="btn btn--secondary compat-alt__add" data-margin-offer-add data-id="' + Security.escapeAttr(a.id) + '" data-sku="' + Security.escapeAttr(a.sku) + '" data-slug="' + Security.escapeAttr(a.slug || '') + '" data-name="' + Security.escapeAttr(name) + '" data-price="' + Security.escapeAttr(String(Number(a.retail_price))) + '" data-quantity="' + qty + '" aria-label="Add ' + Security.escapeAttr(name) + ' to cart">Add to cart</button>';
            const row = document.createElement('div');
            row.className = 'cart-margin-offer compat-alt__item';
            // Caption: the product page's own heading for this block, word for word.
            row.innerHTML = '<span class="compat-alt__copy"><span class="compat-alt__facts">Our compatible version</span><span class="compat-alt__name">' + Security.escapeHtml(name) + '</span>'
                + '<span class="compat-alt__price">' + Security.escapeHtml(formatPrice(Number(a.retail_price))) + '</span>'
                + (facts ? '<span class="compat-alt__facts">' + facts + '</span>' : '') + '</span>'
                + '<span class="compat-alt__actions">' + action + '</span>';
            line.insertAdjacentElement('afterend', row);
        });
        if (container.dataset.marginOfferBound !== '1') {
            container.dataset.marginOfferBound = '1';
            container.addEventListener('click', function(e) {
                const btn = e.target.closest && e.target.closest('[data-margin-offer-add]');
                if (!btn || btn.disabled) return;
                btn.disabled = true;
                btn.textContent = 'Adding\u2026';
                Promise.resolve(self.addItem({
                    id: btn.dataset.id,
                    name: btn.dataset.name || btn.dataset.sku,
                    price: Number(btn.dataset.price) || 0,
                    sku: btn.dataset.sku,
                    image: '',
                    quantity: Number(btn.dataset.quantity) || 1,
                    product_source: 'compatible',
                    slug: btn.dataset.slug || ''
                })).then(function(result) {
                    if (result && result.ok === false) { btn.disabled = false; btn.textContent = 'Add to cart'; }
                }).catch(function() { btn.disabled = false; btn.textContent = 'Add to cart'; });
            });
        }
    },

    /**
     * Load cart from server (both guest and authenticated users)
     * Guest carts use httpOnly cookie, authenticated carts use user ID
     */
    async loadCart() {
        this.loading = true;
        this.isAuthenticated = typeof Auth !== 'undefined' && Auth.isAuthenticated();

        // Read the pending-op journal BEFORE the first paint. Synchronous — one
        // storage read plus validation, no network — so this adds no latency and
        // introduces no await ahead of the first render (ERR-121, ERR-136).
        this._hydratePendingOps();

        // Load from localStorage first for instant display (fallback data)
        this.loadFromLocalStorage();
        // Counted AFTER the journal filter: a cart the journal has already emptied
        // must not make the skeleton wait on a server round trip.
        const localItemCount = this.items.length;
        this._localStorageHadItems = localItemCount > 0;

        // Show localStorage items immediately for visual feedback
        this.updateUI();

        // Finish any removal this browser promised but never confirmed. NOT awaited —
        // it must not sit between the first paint and the fan-out below. Correctness
        // does not depend on it landing first; the filter above already hides the
        // affected rows, and the epoch guard stops a stale GET adopting them.
        this.replayPendingOps({ reason: 'load' })
            .then((result) => { this._renderRemovalNotice(result); })
            .catch(() => { /* replayPendingOps already logs */ });

        if (typeof API !== 'undefined') {
            try {
                if (this.isAuthenticated) {
                    await this.syncWithServer();
                } else if (this._noServerCartToRead(localItemCount)) {
                    // A first-time visitor: no login, no guest session, nothing in
                    // this browser. There is no cart the server could answer with —
                    // the server MINTS the session on the first add (ERR-269) — so
                    // GET /api/cart could only say "empty", from the origin, on
                    // every first page view (backend handoff 2026-09-28 §6). Same
                    // end state as the "both sides empty" branch below.
                    this._losePricing(PRICING.LOCAL_ONLY);
                } else {
                    // Guest users: Server-first with localStorage fallback
                    const epoch = this._beginSnapshot();
                    try {
                        const response = await API.getCart();
                        if (this._snapshotStale(epoch)) {
                            await this._handleStaleSnapshot('loadCart(guest)');
                        } else if (response.ok && response.data) {
                            const parsed = this._parseServerCart(response.data);
                            parsed.items = this._filterPendingRemovals(parsed.items);

                            // If server has items, use them (with fresh prices)
                            if (parsed.items.length > 0) {
                                this.items = parsed.items;
                                this._adoptServerSummary(parsed.summary);
                                this.appliedCoupon = parsed.couponCode;
                                this.discountAmount = parsed.discountAmount;
                                this.loyalty = parsed.loyalty;
                                this.saveToLocalStorage();
                                this.updateUI();
                            } else if (localItemCount > 0) {
                                // Server empty but localStorage has items - keep localStorage
                                // The server knows nothing about these items, so it cannot price
                                // them — and the volume ladder lives on its response. Degraded.
                                this._losePricing(PRICING.SERVER_EMPTY);
                                this.updateUI();
                                // Sync localStorage items to server in background
                                const localItems = this.getGuestCartItems();
                                for (const item of localItems) {
                                    try {
                                        await API.addToCart(item.id, item.quantity);
                                    } catch (e) {
                                        DebugLog.error('Failed to sync item to server:', e);
                                    }
                                }
                                // After syncing, reload from server to get fresh prices
                                const refreshEpoch = this._beginSnapshot();
                                try {
                                    const refreshResponse = await API.getCart();
                                    if (this._snapshotStale(refreshEpoch)) {
                                        await this._handleStaleSnapshot('loadCart(guest refresh)');
                                    } else if (refreshResponse.ok && refreshResponse.data) {
                                        const refreshed = this._parseServerCart(refreshResponse.data);
                                        refreshed.items = this._filterPendingRemovals(refreshed.items);
                                        if (refreshed.items.length > 0) {
                                            this.items = refreshed.items;
                                            this._adoptServerSummary(refreshed.summary);
                                            this.loyalty = refreshed.loyalty;
                                            this.saveToLocalStorage();
                                            this.updateUI();
                                        }
                                    }
                                } catch (e) {
                                    DebugLog.warn('Failed to refresh after sync:', e);
                                }
                            } else {
                                // Both sides empty — nothing to price and nothing to warn about.
                                this._losePricing(PRICING.LOCAL_ONLY);
                                this.updateUI();
                            }
                        } else {
                            // ERR-210: the missing `else`. See loadFromServer's twin.
                            await this._adoptCartReadFailure(response, 'loadCart(guest)');
                            this.updateUI();
                        }
                    } catch (error) {
                        DebugLog.warn('Could not load guest cart from server:', error.message);
                        // Keep localStorage data, but mark that we have no server totals
                        this._losePricing(PRICING.FETCH_FAILED);
                        await this._retryPricingOnce('loadCart(guest)');
                    }
                }
            } finally {
                // IMPORTANT: Only set loading to false AFTER all server operations complete
                this.loading = false;
                this.updateUI();
            }
        } else {
            this._losePricing(PRICING.NO_API);
            this.loading = false;
            this.updateUI();
        }
    },

    /**
     * True when a signed-out browser has nothing the server could hold: no
     * guest session id, no local lines, no pending removal to confirm. Local
     * lines WITHOUT a session (a first add that failed or was rate-limited)
     * are the opposite case — they still need the read-then-re-push path.
     */
    _noServerCartToRead(localItemCount) {
        if (localItemCount > 0) return false;
        if (Array.isArray(this._pendingOps) && this._pendingOps.length > 0) return false;
        const sid = typeof API !== 'undefined' && typeof API.getGuestSessionId === 'function'
            ? API.getGuestSessionId() : null;
        return !sid;
    },

    /**
     * Get guest cart items from localStorage (without clearing)
     */
    getGuestCartItems() {
        try {
            const stored = localStorage.getItem(this.STORAGE_KEY);
            const items = stored ? JSON.parse(stored) : [];
            // Filtered because this feeds the guest re-push loop in loadCart(). An
            // unfiltered mirror can re-addToCart a row the shopper just removed,
            // resurrecting it INTO the server — the same symptom with no race at all.
            return this._filterPendingRemovals(items);
        } catch (e) {
            return [];
        }
    },

    /**
     * Sync cart with server (background operation for authenticated users)
     */
    async syncWithServer() {
        const epoch = this._beginSnapshot();
        try {
            const response = await API.getCart();
            if (this._snapshotStale(epoch)) {
                return this._handleStaleSnapshot('syncWithServer');
            }
            if (response.ok && response.data) {
                const parsed = this._parseServerCart(response.data);

                // Subtract unconfirmed removals BEFORE the empty-cart guard below.
                // "The server had items but every one of them is a pending removal" is a
                // LEGITIMATELY empty cart, not a suspicious one — filtering after the
                // guard would take the fallback branch and resurrect the local copy.
                parsed.items = this._filterPendingRemovals(parsed.items);

                // Guard: don't clear local items if server unexpectedly returns empty.
                // The predicate is shared with loadFromServer (ERR-259); only the
                // continuation below belongs to this call site.
                this._announceDroppedInactive(parsed.summary);
                if (this._serverEmptyButWeHoldLines(parsed.items, parsed.summary)) {
                    DebugLog.warn('Server returned empty cart — keeping local items as fallback');
                    this._losePricing(PRICING.SERVER_EMPTY);
                    this.updateUI();
                    return;
                }

                // Merge back any local core items the server doesn't know about yet
                // (e.g. add-to-cart API call was in-flight during navigation).
                // Superseded by the epoch guard above; kept as defence in depth.
                const serverIds = new Set(parsed.items.map(i => i.id));
                const localOnly = this._filterPendingRemovals(this.items).filter(i => {
                    return i.source === 'core' && !serverIds.has(i.id);
                });
                this.items = parsed.items;
                if (localOnly.length > 0) {
                    for (const item of localOnly) {
                        if (typeof API !== 'undefined') {
                            try {
                                await API.addToCart(item.id, item.quantity);
                            } catch (e) {
                                DebugLog.error('Failed to sync local item:', item.id, e);
                            }
                        }
                    }
                    // Reload to get accurate server state after adding items
                    await this.loadFromServer();
                    this.saveToLocalStorage();
                }
                this._adoptServerSummary(parsed.summary);
                this.appliedCoupon = parsed.couponCode;
                this.discountAmount = parsed.discountAmount;
                this.loyalty = parsed.loyalty;

                this.saveToLocalStorage();

                this.updateUI();
            } else {
                // ERR-210: the missing `else`. See loadFromServer's twin.
                await this._adoptCartReadFailure(response, 'syncWithServer');
                this.updateUI();
            }
        } catch (error) {
            DebugLog.warn('Could not sync cart with server:', error.message);
            this._losePricing(PRICING.FETCH_FAILED);
            // Keep using localStorage data — but try once more before settling for it.
            await this._retryPricingOnce('syncWithServer');
        }
    },

    /**
     * Save cart to localStorage as a cache for ALL users.
     * Server remains source of truth for authenticated users,
     * but localStorage acts as a fallback for slow/failed server calls.
     */
    saveToLocalStorage() {
        try {
            localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.items));
        } catch (e) {
            DebugLog.error('Failed to save cart:', e);
        }
    },

    /**
     * Load cart from server (authenticated users)
     */
    async loadFromServer() {
        const epoch = this._beginSnapshot();
        try {
            const response = await API.getCart();
            if (this._snapshotStale(epoch)) {
                // Something mutated while this GET was in flight, so the body we just
                // received is a view of the past. Adopting it would resurrect whatever
                // changed (ERR-136).
                return this._handleStaleSnapshot('loadFromServer');
            }
            if (response.ok && response.data) {
                const parsed = this._parseServerCart(response.data);

                // Subtract unconfirmed removals — in-flight this page AND journaled
                // across reloads. BEFORE the empty-cart guard, for the reason
                // given on the predicate.
                parsed.items = this._filterPendingRemovals(parsed.items);

                /* THE GUARD syncWithServer HAS HAD ALL ALONG, AND THIS PATH NEVER DID
                 * (ERR-259).
                 *
                 * Without it this function adopted an empty server cart
                 * UNCONDITIONALLY: `this.items = []` AND
                 * `_adoptServerSummary({ subtotal: 0 })`, which sets pricingState to
                 * OK and _everPriced to true. So the cart emptied itself and
                 * reported the result as HEALTHY — no notice, no degraded state,
                 * nothing in any channel a shopper or a test could read.
                 *
                 * WHAT MADE IT SHOPPER-VISIBLE IS A LOOP, NOT A SINGLE READ, and the
                 * loop runs through the recovery machinery rather than around it:
                 *
                 *   1. a guest add that does not get a 2xx (a 429, a cold start)
                 *      leaves the line in localStorage only;
                 *   2. `loadCart()`'s guest branch handles that CORRECTLY — server
                 *      empty, local non-empty, so it drops to SERVER_EMPTY and keeps
                 *      the line;
                 *   3. SERVER_EMPTY is in PRICING_DEGRADED, which is precisely what
                 *      arms the bounded auto-revalidation added for ERR-210;
                 *   4. that fires, calls this function, and this function threw the
                 *      guard's work away and marked the result ok.
                 *
                 * ***The recovery path undid the guard the load path had correctly
                 * applied, and called the result healthy.*** Which is why the guarded
                 * sites all looked right and the symptom happened anyway.
                 *
                 * Measured on production 2026-09-13 at the checkout's delivery step:
                 * `items=0, subtotal=0, hasServerPricing()=true, pricingState='ok'`
                 * with the line still in localStorage — and the shopper had just been
                 * toasted "Item saved locally. It will sync when connection is
                 * restored." Re-measured 2026-09-16 with the add returning 201:
                 * `lines=1, subtotal=5.99`, which is the positive control.
                 *
                 * This cannot loop: the revalidation budget is three attempts per
                 * episode (PRICING_REVALIDATE_DELAYS) and only _adoptServerSummary
                 * resets it, which this branch deliberately does not reach.
                 */
                this._announceDroppedInactive(parsed.summary);
                if (this._serverEmptyButWeHoldLines(parsed.items, parsed.summary)) {
                    DebugLog.warn('Server returned empty cart in loadFromServer — keeping local items as fallback');
                    this._losePricing(PRICING.SERVER_EMPTY);
                    this.updateUI();
                    return;
                }

                this.items = parsed.items;
                this._adoptServerSummary(parsed.summary);
                this.appliedCoupon = parsed.couponCode;
                this.discountAmount = parsed.discountAmount;
                this.loyalty = parsed.loyalty;
                // _adoptServerSummary already resets this; kept as the local
                // statement of the same fact for anyone reading this arm alone.
                this._staleRefetches = 0;
            } else {
                // ERR-210: this arm did not exist. A 401/403/429, or a 5xx whose
                // body parsed, resolves rather than throwing, so the whole block
                // was skipped and pricingState kept whatever it already held —
                // LOCAL_ONLY or PENDING, neither of them degraded. Local prices
                // on screen, notice hidden, nothing logged in production.
                await this._adoptCartReadFailure(response, 'loadFromServer');
            }
        } catch (error) {
            DebugLog.error('Failed to load cart from server:', error);
            this._losePricing(PRICING.FETCH_FAILED);
            // Keep existing items on failure (don't clear)
            await this._retryPricingOnce('loadFromServer');
        }
    },

    /**
     * A server snapshot arrived after the state it described had already changed.
     *
     * Re-fetch once (bounded), otherwise keep local state and drop `serverSummary`
     * so the UI is honest about having no server pricing — `isUsingEstimatedPrices()`
     * already surfaces that.
     */
    async _handleStaleSnapshot(where) {
        DebugLog.warn('Cart: discarded a stale server cart snapshot in ' + where);
        if (this._staleRefetches < 2) {
            this._staleRefetches++;
            return this.loadFromServer();
        }
        // A discarded snapshot is NOT a pricing failure: the server answered, we
        // threw the answer away because our own cart moved underneath it. So if a
        // mutation is still settling, another read is already guaranteed and the
        // honest state is PENDING — which raises no notice. Calling this a failure
        // is how five fast + clicks produced "we couldn't confirm today's prices"
        // against a perfectly healthy backend. (ERR-210)
        if (this._mutationRepriceComing()) {
            DebugLog.warn('Cart: stale-snapshot budget spent in ' + where
                + ', but a mutation is still going to re-read — deferring to it');
            this._losePricing(PRICING.PENDING);
            return;
        }
        DebugLog.warn('Cart: stale-snapshot refetch budget exhausted — keeping local items without server totals');
        this._losePricing(PRICING.STALE_BUDGET);
    },

    /**
     * One bounded re-fetch after a cart GET failed (ERR-169).
     *
     * `API._fetchWithAuth` already retries the transport (429 ladder, transient
     * 5xx, network blips), so by the time we land in a catch the request has
     * genuinely given up. But the common real-world cause is a Render cold start
     * that outlived the timeout, and a single retry a moment later usually wins —
     * the difference between a shopper seeing their volume discount and not.
     *
     * Bounded to ONE attempt, mirroring the _staleRefetches idiom. The counter is
     * incremented BEFORE the call, so loadFromServer's own catch re-entering here
     * terminates instead of recursing. Reset on every successful adoption, so a
     * later unrelated failure still gets its own retry.
     *
     * Returns whether pricing was recovered — the caller may want to know, and a
     * bare `await` that silently either worked or didn't is the habit this whole
     * change exists to break.
     */
    async _retryPricingOnce(where) {
        if (this._pricingRefetches >= 1) return false;
        if (typeof API === 'undefined') return false;
        this._pricingRefetches++;
        DebugLog.warn('Cart: retrying the cart fetch once after a failure in ' + where);
        try {
            await this.loadFromServer();
        } catch (e) {
            DebugLog.error('Cart: pricing retry threw:', e);
        }
        const recovered = !!this.hasServerPricing();
        if (recovered) {
            DebugLog.log('Cart: pricing recovered on retry after ' + where);
            this.updateUI();
        }
        return recovered;
    },

    /**
     * Load cart from localStorage (guest users only)
     */
    loadFromLocalStorage() {
        try {
            const stored = localStorage.getItem(this.STORAGE_KEY);
            const items = stored ? JSON.parse(stored) : [];
            // First paint. The mirror still contains anything whose DELETE was
            // interrupted, so it is filtered here — this is what stops the removed
            // item flashing back before the server reconcile lands. Synchronous:
            // no await is introduced ahead of the first render (ERR-121).
            this.items = this._filterPendingRemovals(items);
            this._losePricing(PRICING.LOCAL_ONLY); // localStorage has no server totals
        } catch (e) {
            DebugLog.error('Failed to load guest cart:', e);
            this.items = [];
            this._losePricing(PRICING.LOCAL_ONLY);
        }
    },


    /**
     * Merge guest cart into server cart when user logs in
     * Uses /api/cart/merge endpoint for server-side guest carts (httpOnly cookie)
     * Also handles legacy localStorage items for backward compatibility
     */
    async mergeGuestCartAndLoad() {
        if (this._mergeInProgress) return;
        this._mergeInProgress = true;

        try {
            this.isAuthenticated = true;

            // Read and clear legacy localStorage items BEFORE any server calls
            let legacyItems = [];
            try {
                const stored = localStorage.getItem(this.STORAGE_KEY);
                if (stored) {
                    legacyItems = JSON.parse(stored);
                    localStorage.removeItem(this.STORAGE_KEY);
                }
            } catch (e) {
                DebugLog.error('Failed to parse legacy cart:', e);
            }
            // If the crash landed between the journal write and saveToLocalStorage,
            // this snapshot still holds the removed row and the migration loop below
            // would re-add it to the user cart (ERR-136).
            legacyItems = this._filterPendingRemovals(legacyItems);

            // Step 1: Merge guest cookie cart into user cart FIRST
            if (typeof API !== 'undefined') {
                try {
                    const mergeResult = await API.mergeCart();
                    if (mergeResult.ok) {
                        if (mergeResult.data?.merged_count > 0 || mergeResult.data?.added_count > 0) {
                            if (typeof showToast === 'function') {
                                showToast(`${mergeResult.data.total_items} items in your cart`, 'success');
                            }
                        }
                    }
                } catch (e) {
                    DebugLog.error('Cart merge failed:', e);
                }
            }

            // Step 1b: the merge just copied the guest cart — INCLUDING any row whose
            // DELETE was aborted — into the user cart. Without this, "guest removes →
            // signs in" brings the item back permanently. Awaited on purpose: this is a
            // post-sign-in flow, not the first-paint path, and the ordering (replay
            // strictly after the merge, strictly before the reconciling GET below) is
            // load-bearing. `retarget` re-aims guest-authored intents at the now
            // authenticated cart.
            this._mutationEpoch++;
            await this.replayPendingOps({ reason: 'post-merge', retarget: true });

            // Step 2: Load server cart to see what's already there
            await this.loadFromServer();
            const serverKeys = new Set(this.items.map(i => i.key || this.cartItemKey(i)));

            // Step 3: Only add localStorage items NOT already on server
            if (legacyItems.length > 0 && typeof API !== 'undefined') {
                for (const item of legacyItems) {
                    const k = item.key || this.cartItemKey(item);
                    if (!serverKeys.has(k)) {
                        try {
                            await API.addToCart(item.id, item.quantity);
                        } catch (e) {
                            DebugLog.error('Failed to migrate legacy item:', item.id, e);
                        }
                    }
                }
                // Reload to get accurate totals after adding new items
                await this.loadFromServer();
            }

            this.saveToLocalStorage();
            this.updateUI();
        } finally {
            this._mergeInProgress = false;
        }
    },

    /**
     * Validate cart with server before checkout.
     * Checks stock availability and price consistency.
     * Returns { valid: boolean, errors: array, priceChanges: array }
     */
    /**
     * "3 × $5.00 sale price, 1 × $10.00" from the server's own split (ERR-427),
     * or '' when the line has no sale units or a quantity change is in flight.
     */
    saleNote: function(item) {
        const f = this.lineTotalFigures(item);
        if (!f || !(f.sale_units > 0) || !(f.sale_unit_price > 0)) return '';
        const rest = f.quantity - f.sale_units;
        const normal = Number.isFinite(f.unit_price) && f.unit_price > 0 ? f.unit_price : Number(item.price);
        return f.sale_units + ' × ' + formatPrice(f.sale_unit_price) + ' sale price' +
            (rest > 0 ? ', ' + rest + ' × ' + formatPrice(normal) : '');
    },

    /** { product_id: units } the cart shows at a sale price right now (ERR-427). */
    expectedSaleUnits: function() {
        const map = {};
        (this.items || []).forEach((item) => {
            const n = Math.min(Number(item.sale_units) || 0, item.quantity);
            if (n > 0) map[item.id] = n;
        });
        return map;
    },

    async validateCart(acknowledgePriceChanges) {
        if (typeof API === 'undefined') {
            return { valid: false, errors: ['Unable to validate cart. Please try again.'], priceChanges: [] };
        }

        // NO Turnstile here (ERR-305, ad-clicks handoff §8.1). /api/cart/validate
        // does not check a token (cartLimiter + fastOptionalAuth only — backend,
        // 2026-10-05); POST /api/orders is the one call that does, and the
        // payment page mints that token itself. Waiting for a challenge here
        // held "Proceed to Checkout" for 8.0s on a laptop and 9.4s on an iPhone
        // (ERR-296 capped it at 1.5s; the backend still measured 3.0s to load
        // /checkout). The cart's job at the click is the stock/price check only.
        // Acknowledging changes the server's snapshot: a cached verdict that
        // listed those price changes no longer describes it (item 9).
        if (acknowledgePriceChanges) this._prevalidated = null;
        try {
            const response = await API.validateCart(null, acknowledgePriceChanges, this.expectedSaleUnits());
            if (response.ok) {
                const data = response.data || {};
                const errors = [];
                const priceChanges = [];
                let saleChanged = false;

                // Parse issues array from backend response
                // Backend returns: { cart_item_id, sku, issue, name?, available?, old_price?, new_price? }
                if (data.issues && data.issues.length > 0) {
                    data.issues.forEach(issue => {
                        const label = issue.name || issue.sku || 'Item';
                        if (issue.issue === 'Price has changed') {
                            priceChanges.push({
                                name: label,
                                sku: issue.sku,
                                oldPrice: issue.old_price,
                                newPrice: issue.new_price
                            });
                        } else if (issue.code === 'SALE_POOL_CHANGED') {
                            saleChanged = true;
                        } else if (issue.issue === 'Product is no longer available') {
                            errors.push(`"${label}" is no longer available`);
                        } else {
                            errors.push(`${label}: ${issue.issue || 'unavailable'}`);
                        }
                    });
                }

                // Check for price changes in valid_items
                if (data.valid_items && data.valid_items.length > 0) {
                    data.valid_items.forEach(item => {
                        if (item.price_changed) {
                            priceChanges.push({
                                name: item.name || 'Item',
                                sku: item.sku,
                                oldPrice: item.old_price,
                                newPrice: item.unit_price
                            });
                        }
                    });
                }

                const valid = errors.length === 0 && priceChanges.length === 0 && !saleChanged && data.is_valid !== false;
                this.validationState = valid ? 'valid' : 'invalid_price';
                this.validationErrors = errors;

                return saleChanged ? { valid, errors, priceChanges, saleChanged } : { valid, errors, priceChanges };
            } else if (typeof AdminOnlyRefusal !== 'undefined' && AdminOnlyRefusal.is(response)) {
                // A REFUSAL IS NOT AN OUTAGE, AND IT MUST NOT BE THROWN (ERR-246).
                //
                // Everything else on this branch is infrastructure — auth,
                // Turnstile, a 5xx — and is rethrown deliberately so the caller's
                // catch can let the shopper through, because checkout re-validates
                // before charging and a flaky validate call must not strand them.
                //
                // ADMIN_ONLY_PRODUCT and MIXED_TEST_CART are the opposite kind of
                // answer: the server understood perfectly and said no, and it will
                // say no again at POST /api/orders. Rethrowing them here would
                // walk the shopper to a checkout that cannot complete and fail
                // them after they have typed a card in. `blocked` is returned
                // rather than thrown so bindCheckoutButton can stop, which is the
                // one thing the catch arm is built never to do.
                this.validationState = 'blocked';
                this.validationErrors = [AdminOnlyRefusal.text(response)];
                return {
                    valid: false,
                    blocked: true,
                    errors: this.validationErrors.slice(),
                    priceChanges: []
                };
            } else {
                // Non-ok API response = infrastructure error (auth, Turnstile, server failure).
                // Stock/availability errors always come via data.issues in an ok: true response.
                // Re-throw so the checkout handler's catch block allows proceeding.
                throw new Error(API.extractErrorMessage(response, 'Cart validation failed'));
            }
        } catch (error) {
            DebugLog.error('Cart validation error:', error);
            // Re-throw server/network errors so the checkout handler's catch
            // can allow proceeding — checkout page will re-validate before charging
            throw error;
        }
    },

    /**
     * Bind checkout button with pre-checkout validation
     * Intercepts the checkout anchor click to validate cart first
     * SECURITY: Blocks checkout if server pricing is unavailable
     */
    /**
     * The longest a "Proceed to Checkout" click waits for /api/cart/validate
     * before navigating anyway (ERR-305, §8.1: "reaches /checkout in under 1
     * second"). validate answers in ~0.35s; past the cap the shopper goes on
     * and the server re-checks every price and stock level at POST /api/orders.
     */
    CHECKOUT_VALIDATE_CAP_MS: 700,

    /**
     * Race validateCart() against CHECKOUT_VALIDATE_CAP_MS. Resolves to the
     * validation result, or to { timedOut: true } when the cap wins. A
     * validation that THROWS still rejects, so the caller's catch keeps its
     * "infrastructure failure ⇒ proceed" meaning.
     */
    _validateWithinCap: function() {
        // A verdict the cart already fetched for exactly this cart (item 9,
        // ERR-307) answers at once; one still on its way is awaited instead
        // of asking twice. Neither ⇒ ask now.
        const ready = typeof this._freshPrevalidation === 'function' ? this._freshPrevalidation() : null;
        if (ready) return Promise.resolve(ready);
        const pv = this._prevalidated;
        const inflight = pv && pv.inflight && pv.epoch === this._mutationEpoch ? pv.promise : null;
        let timer;
        const cap = new Promise((resolve) => {
            timer = setTimeout(() => resolve({ timedOut: true }), this.CHECKOUT_VALIDATE_CAP_MS);
        });
        return Promise.race([inflight || this.validateCart(), cap]).finally(() => clearTimeout(timer));
    },

    /**
     * Pre-validate the settled cart while the shopper reads it (FE master
     * checklist item 9, ERR-307: "Proceed to Checkout reaches /checkout in
     * under 1 s"; the backend measured 1.29 s, and the click still spent
     * ~0.6 s waiting for POST /api/cart/validate on 6 Oct). Read-only for the
     * server — no `acknowledge` — and at most ONE per settled cart: the
     * verdict is keyed by `_mutationEpoch`, so any change makes it unusable
     * and the next settle asks again. The click uses a verdict up to
     * PREVALIDATE_MAX_AGE_MS old; POST /api/orders re-checks everything.
     */
    PREVALIDATE_MAX_AGE_MS: 60000,
    _maybePrevalidate: function() {
        if (this.pricingState !== PRICING.OK || !Array.isArray(this.items) || this.items.length === 0) return;
        if (typeof document === 'undefined' || !document.getElementById('checkout-btn')) return;
        const epoch = this._mutationEpoch;
        const pv = this._prevalidated;
        if (pv && pv.epoch === epoch && (pv.inflight || Date.now() - pv.at < this.PREVALIDATE_MAX_AGE_MS)) return;
        const entry = { epoch: epoch, inflight: true, at: 0, result: null, promise: null };
        entry.promise = this.validateCart().then(
            (r) => { entry.result = r; return r; },
            (e) => { entry.result = null; throw e; }
        ).finally(() => { entry.inflight = false; entry.at = Date.now(); });
        entry.promise.catch(() => { /* the click asks again */ });
        this._prevalidated = entry;
    },

    /** The pre-validation verdict, if it describes THIS cart and is fresh; else null. */
    _freshPrevalidation: function() {
        const pv = this._prevalidated;
        if (!pv || pv.inflight || !pv.result || pv.epoch !== this._mutationEpoch) return null;
        if (Date.now() - pv.at > this.PREVALIDATE_MAX_AGE_MS) return null;
        return pv.result;
    },

    /** Immediate feedback on the clicked checkout control (a dead-looking button was §8.1's complaint). */
    _setCheckoutBusy: function(link, busy) {
        if (!link) return;
        if (busy) {
            if (!link.dataset.idleLabel) link.dataset.idleLabel = link.textContent.trim();
            link.setAttribute('aria-busy', 'true');
            link.classList.add('is-busy');
            link.textContent = 'Opening checkout\u2026';
        } else {
            link.removeAttribute('aria-busy');
            link.classList.remove('is-busy');
            if (link.dataset.idleLabel) link.textContent = link.dataset.idleLabel;
        }
    },

    bindCheckoutButton: function() {
        const self = this;
        // Back from /checkout into a bfcached /cart: the page is restored as we
        // left it, mid-"Opening checkout…". Put the buttons back.
        window.addEventListener('pageshow', () => {
            document.querySelectorAll('#checkout-btn[aria-busy], .cart-summary__checkout-btn[aria-busy]')
                .forEach((el) => self._setCheckoutBusy(el, false));
        });
        document.addEventListener('click', async (e) => {
            const checkoutLink = e.target.closest('#checkout-btn, .cart-summary__checkout-btn');
            if (!checkoutLink) return;

            e.preventDefault();

            // A non-empty cart means either local items exist OR server pricing exists
            // (serverSummary is cleared on remove/clear, so it's a reliable signal).
            const cartHasItems = self.items.length > 0 || self.hasServerPricing();
            if (!cartHasItems) {
                if (typeof showToast === 'function') {
                    showToast('Your cart is empty', 'error');
                }
                return;
            }

            // A second click while the first is in flight does nothing.
            if (checkoutLink.getAttribute('aria-busy') === 'true') return;
            self._setCheckoutBusy(checkoutLink, true);

            // Validate cart for stock issues and price changes.
            // Stock warnings are advisory (never block navigation — checkout re-validates).
            // Price changes require explicit acknowledgment before proceeding.
            try {
                // `timedOut` (validate slower than the cap) carries no verdict:
                // nothing below fires and the shopper goes on, because POST
                // /api/orders re-checks every price, stock level and refusal.
                const result = await self._validateWithinCap();

                // The server refused this cart outright (ERR-246). Not advisory,
                // not retryable, and the only outcome of this handler that must
                // NOT navigate: POST /api/orders enforces the same rule, so
                // /checkout is a dead end with a card form on it.
                if (result.blocked) {
                    self._setCheckoutBusy(checkoutLink, false);
                    if (typeof showToast === 'function') {
                        showToast(result.errors[0] || 'This cart can\u2019t be checked out.', 'error', 7000);
                    }
                    return;
                }

                // Fewer sale units are left than the cart shows (ERR-427). Stay
                // here with the new prices on screen: POST /api/orders refuses
                // the old ones, and /checkout is the wrong place to learn that.
                if (result.saleChanged) {
                    self._prevalidated = null;
                    await self.loadFromServer();
                    self.updateUI(); // loadFromServer adopts, it does not repaint
                    self._setCheckoutBusy(checkoutLink, false);
                    if (typeof showToast === 'function') {
                        showToast('Fewer sale items are left than your cart showed. Your cart now shows the new prices.', 'warning', 7000);
                    }
                    return;
                }

                // Show stock/availability warnings as toasts (advisory only)
                if (result.errors && result.errors.length > 0) {
                    if (typeof showToast === 'function') {
                        result.errors.forEach(function(err, i) {
                            setTimeout(function() { showToast(err, 'warning', 6000); }, i * 500);
                        });
                    }
                }

                // Price changes require user acknowledgment before checkout
                if (result.priceChanges && result.priceChanges.length > 0) {
                    self._setCheckoutBusy(checkoutLink, false);
                    const accepted = await self.showPriceChangeModal(result.priceChanges);
                    if (!accepted) return; // User declined — stay on cart
                    self._setCheckoutBusy(checkoutLink, true);
                    // Acknowledge price changes so backend updates snapshots
                    try {
                        await self.validateCart(true);
                    } catch (_ackErr) {
                        // Acknowledgment failed — proceed anyway, checkout will re-validate
                    }
                }
            } catch (_) {
                // Validation failed (network/auth/5xx) — proceed anyway.
            }

            window.location.href = '/checkout';
        });
    },

    /**
     * Show a modal listing price changes and ask the user to accept or decline.
     * Returns a Promise that resolves true (accept) or false (decline).
     */
    showPriceChangeModal(priceChanges) {
        return new Promise((resolve) => {
            const existing = document.getElementById('price-change-modal');
            if (existing) existing.remove();

            // esc() provided by utils.js
            const fmt = typeof formatPrice === 'function' ? formatPrice : (v) => `$${Number(v).toFixed(2)}`;

            const rows = priceChanges.map(pc =>
                `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #eee">` +
                    `<span style="font-weight:500">${esc(pc.name)}</span>` +
                    `<span>` +
                        (pc.oldPrice != null ? `<span style="text-decoration:line-through;color:#999;margin-right:8px">${esc(fmt(pc.oldPrice))}</span>` : '') +
                        `<span style="color:#e53e3e;font-weight:600">${esc(fmt(pc.newPrice))}</span>` +
                    `</span>` +
                `</div>`
            ).join('');

            const overlay = document.createElement('div');
            overlay.id = 'price-change-modal';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5)';
            overlay.innerHTML =
                `<div style="background:#fff;border-radius:12px;padding:28px 24px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.18)">` +
                    `<h3 style="margin:0 0 6px;font-size:18px">Prices Have Changed</h3>` +
                    `<p style="margin:0 0 16px;color:#666;font-size:14px">The following items have updated prices since you added them to your cart:</p>` +
                    `<div style="margin-bottom:20px">${rows}</div>` +
                    `<div style="display:flex;gap:12px;justify-content:flex-end">` +
                        `<button type="button" id="price-change-decline" class="btn btn--secondary">Return to Cart</button>` +
                        `<button type="button" id="price-change-accept" class="btn btn--primary">Accept &amp; Continue</button>` +
                    `</div>` +
                `</div>`;

            document.body.appendChild(overlay);

            const cleanup = (accepted) => {
                overlay.remove();
                resolve(accepted);
            };

            document.getElementById('price-change-accept').addEventListener('click', () => cleanup(true));
            document.getElementById('price-change-decline').addEventListener('click', () => cleanup(false));
            overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
        });
    },

    /**
     * Bind cart-related events
     */
    bindEvents: function() {
        document.addEventListener('click', async (e) => {
            // Contact-us CTA on OOS cards (contact-button-may2026.md). The
            // crosssell modal nests buttons inside an outer <a>, so a real
            // anchor would be auto-closed by the HTML5 parser. The button
            // navigates and stops the bubble that would open the PDP.
            const contactBtn = e.target.closest('[data-action="contact"]');
            if (contactBtn) {
                e.preventDefault();
                e.stopPropagation();
                window.location.href = '/contact';
                return;
            }

            // Add to cart button.
            //
            // closest(), not matches() (ERR-218): the CTA can now contain child
            // markup, and matches() only ever fired when the click landed on the
            // button element itself. .product-card__cart-btn joins the list too —
            // the /shop and /ribbons cards wear that class and were outside the
            // one handler in this file that looks global. They bind their own
            // listeners which stopPropagation, so this stays their safety net
            // rather than a second add.
            const addBtn = e.target.closest(
                '.product-card__add-btn, .product-card__cart-btn, .add-to-cart-btn'
            );
            if (addBtn && addBtn.dataset.action !== 'contact') {
                e.preventDefault();
                const btn = addBtn;
                const productData = {
                    id: btn.dataset.productId,
                    sku: btn.dataset.productSku,
                    name: btn.dataset.productName,
                    price: parseFloat(btn.dataset.productPrice) || 0,
                    image: btn.dataset.productImage || '',
                    // Subsystem namespace (core / cross-sell / …)
                    source: btn.dataset.productSubsystem || 'core',
                    // Brand source (genuine / compatible / remanufactured) for the
                    // COMPATIBLE/GENUINE badge — not used in the composite key.
                    product_source: btn.dataset.productSource || null,
                    // ERR-218 — this delegate hard-coded a single unit too.
                    quantity: (typeof QtyStepper !== 'undefined') ? QtyStepper.read(btn) : 1
                };

                if (productData.id) {
                    await this.addItem(productData);

                    const originalText = btn.textContent;
                    if (typeof QtyStepper !== 'undefined') QtyStepper.busy(btn, true);
                    btn.textContent = 'Added!';
                    btn.classList.add('btn--success');
                    setTimeout(() => {
                        btn.classList.remove('btn--success');
                        if (typeof QtyStepper !== 'undefined') {
                            QtyStepper.busy(btn, false);
                            QtyStepper.reset(btn);
                            if (!btn.closest('.product-card__buy')) btn.textContent = originalText;
                        } else {
                            btn.textContent = originalText;
                        }
                    }, 1500);
                }
            }

            // Quantity increase.
            //
            // Scoped to .cart-item (ERR-218). These two branches read a cart
            // line's data-item-key off the .quantity-selector they find; anything
            // else wearing those modifier classes would reach
            // _debouncedQuantityUpdate(undefined, n). The card stepper
            // deliberately uses different class names, and this guard is the
            // belt to that pair of braces.
            const increaseBtn = e.target.closest('.cart-item .quantity-selector__btn--increase');
            if (increaseBtn) {
                const selector = increaseBtn.closest('.quantity-selector');
                const input = selector.querySelector('.quantity-selector__input');
                const itemId = selector.dataset.itemKey || selector.dataset.itemId;
                const line = this._lineFor(itemId);
                const maxQty = this.maxQuantityFor(line);
                const newValue = parseInt(input.value) + 1;
                if (newValue <= maxQty) {
                    input.value = newValue;
                    this._debouncedQuantityUpdate(itemId, newValue);
                }
                if (newValue >= maxQty && maxQty < this.MAX_QUANTITY) {
                    increaseBtn.disabled = true;
                    this._toastStockCap(line.stock_quantity);
                }
            }

            // Quantity decrease — same .cart-item scoping as the increase above.
            const decreaseBtn = e.target.closest('.cart-item .quantity-selector__btn--decrease');
            if (decreaseBtn) {
                const selector = decreaseBtn.closest('.quantity-selector');
                const input = selector.querySelector('.quantity-selector__input');
                const itemId = selector.dataset.itemKey || selector.dataset.itemId;
                const newValue = parseInt(input.value) - 1;
                if (newValue >= 1) {
                    input.value = newValue;
                    this._debouncedQuantityUpdate(itemId, newValue);
                }
                // If user wants to go below 1, they must use the remove button
            }

            // Remove item
            const removeBtn = e.target.closest('.cart-item__remove, .btn-remove');
            if (removeBtn) {
                const cartItem = removeBtn.closest('.cart-item');
                if (cartItem) {
                    const itemId = cartItem.dataset.itemKey || cartItem.dataset.itemId;
                    // Disable BEFORE the await. The id-level guard in removeItem() is
                    // what actually protects the request, but it is not sufficient on
                    // its own: updateUI() rebuilds #cart-items via innerHTML between the
                    // two clicks of a double-click, so the second click can land on a
                    // DIFFERENT item's button at the same coordinates and remove the
                    // wrong line. The two guards cover both orderings.
                    if (removeBtn.disabled) return;
                    removeBtn.disabled = true;
                    cartItem.classList.add('cart-item--removing');
                    cartItem.setAttribute('aria-busy', 'true');
                    await this.removeItem(itemId);
                }
            }

            // Clear cart
            if (e.target.matches('.clear-cart-btn')) {
                if (confirm('Are you sure you want to clear your cart?')) {
                    await this.clear();
                }
            }

        });

        // Quantity input change (manual typing)
        document.addEventListener('change', async (e) => {
            if (e.target.matches('.quantity-selector__input')) {
                const selector = e.target.closest('.quantity-selector');
                const itemId = selector.dataset.itemKey || selector.dataset.itemId;
                const line = this._lineFor(itemId);
                const maxQty = this.maxQuantityFor(line);
                let newValue = parseInt(e.target.value);

                // Clamp to valid range
                if (isNaN(newValue) || newValue < 1) {
                    newValue = 1;
                    e.target.value = 1;
                }
                if (newValue > maxQty) {
                    newValue = maxQty;
                    e.target.value = maxQty;
                    if (maxQty < this.MAX_QUANTITY) this._toastStockCap(line.stock_quantity);
                }

                this._debouncedQuantityUpdate(itemId, newValue);
            }
        });
    },

    /**
     * Debounced quantity update to prevent rapid-fire API calls.
     * Uses surgical DOM updates instead of full innerHTML rebuild.
     */
    _debouncedQuantityUpdate: function(itemId, quantity) {
        if (this._quantityDebounceTimers[itemId]) {
            clearTimeout(this._quantityDebounceTimers[itemId]);
        }

        const item = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
        if (!item) return;

        // Changing a quantity supersedes an unconfirmed removal of the same line.
        this._dropPendingOpsFor(item.key || item.id);

        const clampedQty = Math.min(quantity, this.maxQuantityFor(item));
        const oldQty = item.quantity;
        item.quantity = clampedQty;
        this._mutationEpoch++;
        this.saveToLocalStorage();

        // The server's summary described the OLD quantity. It used to be
        // patched with a retail delta (subtotal and total only) while its
        // volume discount, shipping, GST, points and free-shipping figures
        // stayed at the old quantity — the owner's two screenshots on 6 Oct
        // ("qty 1 … Volume discount −$4.05 … Total $63.44 … 198 points") were
        // taken inside that window (FE master checklist item 14, ERR-307).
        // Drop it instead: PENDING paints "Updating…" in every server-only row
        // (_paintSummaryPending) until the PUT's own re-priced cart lands.
        if (oldQty !== clampedQty) this._losePricing(PRICING.PENDING);

        // Surgical DOM update — only touch the changed item + summary numbers
        this._updateCartItemDOM(itemId);
        this._updateCartSummaryDOM();

        // Remembered so an unload can dispatch the value the timer never got to.
        this._quantityPending[itemId] = clampedQty;

        this._quantityDebounceTimers[itemId] = setTimeout(async () => {
            delete this._quantityDebounceTimers[itemId];
            delete this._quantityPending[itemId];
            await this._executeQuantityUpdate(itemId, clampedQty);
        }, 400);
    },

    /**
     * Dispatch every debounced quantity change immediately, with `keepalive` so it
     * survives the unload that triggered this.
     *
     * Same bug class as the headline removal bug: a 400ms debounce plus an immediate
     * refresh silently loses the change. Bound to `pagehide` AND
     * `visibilitychange → hidden` because iOS Safari is unreliable on `pagehide`.
     * Deliberately NOT `beforeunload` — that would prompt the shopper.
     *
     * Fire-and-forget by necessity: nothing can be awaited during unload. This is
     * why the flush is a best-effort latency fix and not a durability guarantee —
     * quantity intents are last-write-wins and are not journaled (see ERR-136).
     */
    _flushPendingQuantityUpdates() {
        const ids = Object.keys(this._quantityPending);
        if (ids.length === 0) return;
        for (let i = 0; i < ids.length; i++) {
            const itemId = ids[i];
            const qty = this._quantityPending[itemId];
            if (this._quantityDebounceTimers[itemId]) {
                clearTimeout(this._quantityDebounceTimers[itemId]);
                delete this._quantityDebounceTimers[itemId];
            }
            delete this._quantityPending[itemId];

            const item = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
            const isCore = !item || !item.source || item.source === 'core';
            const actualId = item ? item.id : itemId;
            if (!isCore || typeof API === 'undefined') continue;
            try {
                API.updateCartItem(actualId, qty, { keepalive: true }).catch(function () { /* unload */ });
            } catch (e) {
                DebugLog.warn('Cart: quantity flush failed on unload:', e);
            }
        }
    },

    /**
     * Execute the actual quantity update after debounce.
     * Guarded per-item to prevent concurrent API calls for the same item.
     * Queues the latest value if an API call is already in-flight.
     */
    async _executeQuantityUpdate(itemId, quantity) {
        // Guard: if already in-flight for this item, queue the value
        if (this._quantityInFlight[itemId]) {
            this._quantityQueued[itemId] = quantity;
            return;
        }

        this._quantityInFlight[itemId] = true;
        const oldQuantity = quantity;
        const item = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
        const isCore = !item || !item.source || item.source === 'core';
        const actualId = item ? item.id : itemId;

        try {
            if (isCore && typeof API !== 'undefined') {
                try {
                    // The mutation epoch this PUT answers for. Read directly, not
                    // through _beginSnapshot(): that pair is reserved for (and
                    // counted against) API.getCart() reads.
                    const putEpoch = this._mutationEpoch;
                    const response = await API.updateCartItem(actualId, quantity);
                    const hasPendingUpdate = this._quantityQueued[itemId] !== undefined
                                          || this._quantityDebounceTimers[itemId];

                    if (response.ok) {
                        const putCart = this._putResponseCart(response);
                        if (putCart && this._mutationEpoch !== putEpoch) {
                            // The shopper changed the cart again while this PUT was
                            // in flight: its cart describes the past. The later
                            // mutation's own response re-prices; adopting this one
                            // would flash the older quantity back (item 14).
                        } else if (putCart) {
                            /* DELIBERATELY NOT GUARDED by _serverEmptyButWeHoldLines
                             * (ERR-259). Setting a quantity to zero removes the line,
                             * so an empty cart here is the CORRECT answer and the whole
                             * point of the request. Guarding it would resurrect the
                             * line the shopper just removed — the exact failure the
                             * predicate's pending-removal filter exists to prevent,
                             * reintroduced at a site where the emptiness is intended.
                             * Pinned by a test, so this stays a decision rather than
                             * an omission someone "completes" later. */
                            this._adoptMutationCart(putCart);
                        } else {
                            // Older backend, or its re-read failed (it then omits
                            // `cart`): read the cart the long way.
                            await this.loadFromServer();
                        }
                        // Only update DOM if no pending update (queue or debounce timer)
                        if (!hasPendingUpdate) {
                            this._updateCartItemDOM(itemId);
                            this._updateCartSummaryDOM();
                        }
                    } else {
                        // Generic failure — reload from server for correct state
                        await this.loadFromServer();
                        // Item 17: a stock refusal names the stock. Keep it on
                        // the line (after the reload, which rebuilt the lines)
                        // and say so, instead of "Failed to update".
                        const available = this.stockRefusal(response);
                        if (available !== null) this._applyStockRefusal(itemId, available);
                        if (!hasPendingUpdate) {
                            this._updateCartItemDOM(itemId);
                            this._updateCartSummaryDOM();
                        }
                        if (available === null && typeof showToast === 'function') {
                            if (this._isRateLimited(response)) showToast(this.RATE_LIMITED_QTY_TEXT, 'warning');
                            else showToast('Failed to update quantity. Please try again.', 'error');
                        }
                    }
                } catch (error) {
                    DebugLog.error('Failed to sync quantity to server:', error);
                    await this.loadFromServer();
                    // An older backend THREW its stock refusal (BAD_REQUEST +
                    // details.available): that was the "Network error" toast
                    // on 6 Oct when no network error had happened.
                    const available = this.stockRefusal(error);
                    if (available !== null) this._applyStockRefusal(itemId, available);
                    if (!this._quantityQueued[itemId] && !this._quantityDebounceTimers[itemId]) {
                        this._updateCartItemDOM(itemId);
                        this._updateCartSummaryDOM();
                    }
                    if (available === null && typeof showToast === 'function') {
                        if (this._isRateLimited(error)) showToast(this.RATE_LIMITED_QTY_TEXT, 'warning');
                        else showToast('Network error. Quantity may have reverted.', 'error');
                    }
                }
            }

            // Track analytics
            const trackItem = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
            if (typeof CartAnalytics !== 'undefined' && trackItem) {
                CartAnalytics.trackUpdateQuantity(trackItem, oldQuantity, trackItem.quantity);
            }
        } finally {
            delete this._quantityInFlight[itemId];

            // If a new value was queued while in-flight, fire it now
            if (this._quantityQueued[itemId] !== undefined) {
                const queued = this._quantityQueued[itemId];
                delete this._quantityQueued[itemId];
                await this._executeQuantityUpdate(itemId, queued);
            }
        }
    },

    /**
     * Surgically update a single cart item's DOM elements.
     * Avoids full innerHTML rebuild to prevent destroying in-flight interactions.
     */
    _updateCartItemDOM: function(itemId) {
        const item = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
        if (!item) return;

        const cartItemEl = document.querySelector('.cart-item[data-item-key="' + itemId + '"]')
            || document.querySelector('.cart-item[data-item-id="' + itemId + '"]');
        if (!cartItemEl) return;

        // Update quantity input (only if not focused — don't fight the user)
        const input = cartItemEl.querySelector('.quantity-selector__input');
        if (input && document.activeElement !== input) {
            input.value = item.quantity;
        }

        // Update input max and + button disabled state — the LINE's cap
        // (its stock, item 17), not the global one.
        const maxQty = this.maxQuantityFor(item);
        if (input) input.max = maxQty;
        cartItemEl.setAttribute('data-max-quantity', String(maxQty));
        const increaseBtn = cartItemEl.querySelector('.quantity-selector__btn--increase');
        if (increaseBtn) {
            increaseBtn.disabled = item.quantity >= maxQty;
        }

        // Update line total — the server's own figure when it still describes
        // this quantity, the retail arithmetic while a change is in flight.
        const totalEl = cartItemEl.querySelector('.cart-item__total');
        if (totalEl) {
            totalEl.innerHTML = this.lineTotalHtml(item);
        }

        // Both unit price cells follow the quantity's rung (item 14). The
        // desktop cell used to be left at whatever the full render printed.
        const priceHtml = this.unitPriceHtml(item);
        cartItemEl.querySelectorAll('.cart-item__price-mobile, .cart-item__price').forEach(function(el) {
            el.innerHTML = priceHtml;
        });
        if (typeof decorateExGst === 'function') decorateExGst(cartItemEl);

        // The volume nudge is a function of the quantity that just changed, so
        // the surgical path has to repaint it too. Skipping this here is exactly
        // how the loyalty row drifted between the two renderers (ERR-110): the
        // full paint would be right and the quantity-change path stale.
        cartItemEl.setAttribute('data-quantity', String(item.quantity));
        this.decorateVolumeNudges(cartItemEl.parentElement || cartItemEl);
    },

    /**
     * Volume nudges on cart lines: "Add 1 more to reach 5+ — $32.19 each,
     * saving $14.00 on this line."
     *
     * Fire-and-forget and additive: the retail lines are already painted and
     * correct for everyone; this only ever appends.
     *
     * The ladder is ingested from the cart's own lines, because /cart is a
     * surface a shopper can land on cold — no grid and no PDP has run, so
     * nothing else has handed a ladder over, and the nudge is exactly the
     * surface where "buy one more" pays for itself. `_parseServerCart` carries
     * `quantity_breaks`/`retail_price` through for exactly this; it used to drop
     * them, which made every call here a no-op (ERR-150).
     *
     * @param {Element} container
     */
    /**
     * The line's figures from the server, when they still describe it: the
     * server priced the quantity it holds, so an optimistic change makes them
     * stale until the next response (ERR-286). null = use the retail arithmetic.
     */
    lineTotalFigures: function(item) {
        const f = item && item.volume_figures;
        if (!f || f.quantity !== item.quantity || !Number.isFinite(f.line_total_after_discount)) return null;
        return f;
    },

    /**
     * The unit price this line is charged at its CURRENT quantity (FE master
     * checklist item 14, ERR-307). A lookup of server figures, never maths:
     *
     *   1. the server's own `volume_unit_price`, while its figures still
     *      describe this quantity (lineTotalFigures);
     *   2. the server priced this quantity with no unit figure ⇒ retail;
     *   3. otherwise (a change in flight) the highest rung of the line's own
     *      `quantity_breaks` with min_quantity ≤ quantity — the server builds
     *      that ladder per line, contract price included;
     *   4. else retail (`item.price`).
     *
     * GLC3313BK, live 6 Oct: rung 3 = 66.14 against retail 67.49, so qty 3
     * shows $66.14 at once instead of $67.49 until a reload.
     * @returns {number}
     */
    unitPriceFor: function(item) {
        const retail = Number(item && item.price);
        const f = this.lineTotalFigures(item);
        // Every unit on sale ⇒ the sale price. A split line shows its normal
        // unit price here; lineTotalHtml spells the split out.
        if (f && f.sale_units >= f.quantity && f.sale_unit_price > 0) return f.sale_unit_price;
        if (f) return Number.isFinite(f.unit_price) && f.unit_price > 0 ? f.unit_price : retail;
        const qty = Number(item && item.quantity);
        let best = null;
        (Array.isArray(item && item.quantity_breaks) ? item.quantity_breaks : []).forEach(function(b) {
            const min = Number(b && b.min_quantity);
            const price = Number(b && b.business_price);
            if (!Number.isFinite(min) || !(price > 0) || min > qty) return;
            if (!best || min > best.min) best = { min: min, price: price };
        });
        return best && Number.isFinite(retail) && best.price < retail ? best.price : retail;
    },

    /**
     * The unit price cell — desktop `.cart-item__price` AND mobile
     * `.cart-item__price-mobile` (item 14: both used to print `item.price`,
     * retail, in every render, and the surgical path repainted only one).
     * Below retail: retail struck through beside it. The ex-GST span (business
     * accounts, decorateExGst) carries the SAME figure.
     */
    unitPriceHtml: function(item) {
        const unit = this.unitPriceFor(item);
        const retail = Number(item.price);
        const exgst = '<span class="cart-item__exgst" data-exgst="' + Security.escapeAttr(Number.isFinite(unit) ? String(unit) : '') + '" hidden></span>'
            + (item.fleet_price_applied === true ? ' <span class="cart-item__fleet-price">Fleet price</span>' : '');
        if (Number.isFinite(unit) && Number.isFinite(retail) && unit < retail) {
            return '<s class="cart-item__price-was">' + formatPrice(retail) + '</s> ' +
                '<span class="cart-item__price-now">' + formatPrice(unit) + '</span> ' + exgst;
        }
        return formatPrice(item.price) + ' ' + exgst;
    },

    /**
     * The re-priced cart a PUT /api/cart/items/:id answered with, or null.
     * Since the backend's 6 Oct deploy it is `data.cart` (same shape as GET
     * /api/cart `data`) beside the old keys; an older shape put `items` on
     * `data` itself. Absent (the backend omits it when its re-read fails) ⇒
     * null ⇒ the caller reads the cart with a GET.
     */
    _putResponseCart: function(response) {
        const d = response && response.data;
        if (!d || typeof d !== 'object') return null;
        if (d.cart && typeof d.cart === 'object' && Array.isArray(d.cart.items)) return d.cart;
        if (Array.isArray(d.items)) return d;
        return null;
    },

    /**
     * Adopt the cart a quantity mutation answered with — the same steps
     * loadFromServer takes (parse, pending-removal filter, summary, coupon,
     * discount, loyalty, the inactive-drop notice), so one ~0.7 s request
     * replaces the PUT + GET pair (item 14).
     *
     * DELIBERATELY NOT GUARDED by _serverEmptyButWeHoldLines (ERR-259): a
     * quantity set to zero removes the line, so an empty cart here can be the
     * CORRECT answer; guarding it would resurrect what the shopper removed.
     */
    _adoptMutationCart: function(data) {
        const parsed = this._parseServerCart(data);
        parsed.items = this._filterPendingRemovals(parsed.items);
        this._announceDroppedInactive(parsed.summary);
        this.items = parsed.items;
        this._adoptServerSummary(parsed.summary);
        this.appliedCoupon = parsed.couponCode;
        this.discountAmount = parsed.discountAmount;
        this.loyalty = parsed.loyalty;
    },

    /**
     * "Updating…" must END. Every mutation path that sets PENDING is meant to
     * finish in a re-read, but some failure arms (a server-rejected add, for
     * one) roll back without one — harmless while PENDING painted fallback
     * figures, a frozen summary once it paints "Updating…". So if PENDING
     * outlives every in-flight mutation by PENDING_WATCHDOG_MS, re-read the
     * cart: it lands in OK or in a named, LOUD failure state.
     */
    PENDING_WATCHDOG_MS: 4000,
    _armPendingWatchdog: function() {
        if (this._pendingWatchdog) return;
        this._pendingWatchdog = setTimeout(() => {
            this._pendingWatchdog = null;
            if (!this._summaryPending()) return;
            if (this.loading || this._mutationRepriceComing()) { this._armPendingWatchdog(); return; }
            Promise.resolve(this.loadFromServer()).then(() => this.updateUI(), () => this.updateUI());
        }, this.PENDING_WATCHDOG_MS);
    },

    /** A quantity change is waiting for the server's re-price (item 14). */
    _summaryPending: function() {
        return this.pricingState === PRICING.PENDING && Array.isArray(this.items) && this.items.length > 0;
    },

    /**
     * While PENDING, every server-only row says "Updating…" or is hidden, so
     * the summary never shows the previous quantity's discount, shipping,
     * GST, total or points beside the new subtotal (item 14). The subtotal
     * itself is pre-discount retail — the server's own subtotal meaning —
     * so it may update at once. Called LAST by both summary renderers.
     */
    _paintSummaryPending: function() {
        const pending = this._summaryPending();
        const summary = document.querySelector('.cart-summary');
        if (summary) {
            if (pending) {
                summary.setAttribute('aria-busy', 'true');
                summary.dataset.pricing = 'pending';
            } else {
                summary.removeAttribute('aria-busy');
                delete summary.dataset.pricing;
            }
        }
        if (!pending) {
            // A settled server total: the cart wallet follows it (mounts if
            // the cart was empty/unpriced at load, keeps its amount current).
            if (typeof CartWallet !== 'undefined' && typeof CartWallet.sync === 'function') {
                try { CartWallet.sync(); } catch (e) { DebugLog.warn('CartWallet.sync failed:', e); }
            }
            return;
        }
        this._armPendingWatchdog();
        const UPDATING = 'Updating\u2026';
        const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
        const hide = (id) => { const el = document.getElementById(id); if (el) el.hidden = true; };
        set('cart-gst', UPDATING);
        set('cart-total', UPDATING);
        set('cart-total-label', 'Total');
        set('cart-sticky-label', 'Total');
        const row = document.getElementById('cart-total-row');
        if (row) row.dataset.totalSource = 'pending';
        set('cart-shipping', UPDATING);
        set('cart-shipping-label', 'Shipping');
        const points = document.getElementById('cart-points-earn');
        if (points && !points.hidden) {
            set('cart-points-earn-value', UPDATING);
            hide('cart-points-earn-worth');
            points.dataset.points = 'pending';
        }
        ['cart-sale-row', 'cart-savings-row', 'cart-loyalty-row', 'cart-b2b-row', 'cart-b2b-note',
            'cart-shipping-message', 'cart-shipping-bar'].forEach(hide);
    },

    /**
     * The line total cell. With a volume saving the server's after-discount
     * total is shown, and the pre-discount one struck through beside it — the
     * summary's subtotal is pre-discount with its own "You Save" row, so both
     * numbers stay on screen and the lines still add up to the subtotal.
     * FE never computes the discounted figure (it is the server's).
     */
    lineTotalHtml: function(item) {
        const f = this.lineTotalFigures(item);
        if (!f) {
            // A change in flight: the rung price × quantity from the line's own
            // ladder (item 14), retail × quantity when no rung applies.
            const unit = this.unitPriceFor(item);
            const retailTotal = item.price * item.quantity;
            if (!(unit < item.price)) return formatPrice(retailTotal);
            return '<s class="cart-item__total-was">' + formatPrice(retailTotal) + '</s> ' +
                '<span class="cart-item__total-now">' + formatPrice(Math.round(unit * item.quantity * 100) / 100) + '</span>' +
                '<span class="cart-item__total-unit">' + formatPrice(unit) + ' each · volume price</span>';
        }
        const before = Number.isFinite(f.line_total) ? f.line_total : item.price * item.quantity;
        const saleNote = this.saleNote(item);
        if (saleNote) {
            return '<s class="cart-item__total-was">' + formatPrice(before) + '</s> ' +
                '<span class="cart-item__total-now">' + formatPrice(f.line_total_after_discount) + '</span>' +
                '<span class="cart-item__total-unit">' + saleNote + '</span>';
        }
        if (!(f.line_savings > 0)) {
            return formatPrice(f.line_total_after_discount);
        }
        return '<s class="cart-item__total-was">' + formatPrice(before) + '</s> ' +
            '<span class="cart-item__total-now">' + formatPrice(f.line_total_after_discount) + '</span>' +
            (Number.isFinite(f.unit_price)
                ? '<span class="cart-item__total-unit">' + formatPrice(f.unit_price) + ' each · volume price</span>'
                : '');
    },

    decorateVolumeNudges: function(container) {
        if (typeof Business === 'undefined' || !container) return;
        if (Array.isArray(this.items)) Business.ingest(this.items);
        // The server's next break per line, keyed by SKU, with the quantity it
        // was computed for (ERR-286). Business uses it only while the line
        // still shows that quantity.
        const serverNext = new Map();
        (this.items || []).forEach(function(it) {
            const f = it && it.volume_figures;
            if (f && f.next_break !== undefined && it.sku) serverNext.set(it.sku, { quantity: f.quantity, next: f.next_break });
        });
        Business.decorateCartLines(container, this.MAX_QUANTITY, serverNext).catch(function(e) {
            DebugLog.warn('[Cart] volume nudges failed:', e && e.message);
        });
    },

    /**
     * Render the cart summary's three discount rows — "You Save", loyalty and
     * business account — from one breakdown.
     *
     * This exists because renderCartPage() and _updateCartSummaryDOM() used to
     * write these rows separately and had drifted: only the surgical path
     * rendered the loyalty row and netted it out, so on a fresh cart load the
     * loyalty row stayed hidden until the shopper changed a quantity. Adding a
     * third discount line to two divergent code paths would have doubled that
     * bug, so both paths now call this. (errors.md ERR-110)
     *
     * @param {number} discount  aggregate discount (Cart.getDiscount())
     */
    _renderDiscountRows: function(discount) {
        const { loyalty, b2b, sale, other, b2bMeta, shortfall, contract, contractLineCount } = computeDiscountBreakdown(this.serverSummary, discount);

        // The footing gate (ERR-169). Called from HERE rather than from the two
        // summary renderers because this is the one function both of them share —
        // the same reason the discount rows themselves were centralised (ERR-110).
        // A gate wired into only one of the two paths is a gate that passes by
        // being skipped.
        this._renderPricingNotice(shortfall);

        const setRow = (rowId, valueId, amount) => {
            const row = document.getElementById(rowId);
            const el = document.getElementById(valueId);
            if (!row || !el) return;
            if (amount > 0) {
                row.hidden = false;
                el.textContent = '-' + formatPrice(amount);
            } else {
                row.hidden = true;
            }
        };

        setRow('cart-sale-row', 'cart-sale', sale);
        setRow('cart-savings-row', 'cart-savings', other);
        setRow('cart-loyalty-row', 'cart-loyalty-discount', loyalty);
        setRow('cart-b2b-row', 'cart-b2b-discount', b2b);

        // Company label on the B2B row — never a percentage. See
        // businessDiscountLabel().
        const b2bLabel = document.getElementById('cart-b2b-label');
        if (b2bLabel && b2b > 0) b2bLabel.textContent = businessDiscountLabel(b2bMeta);

        // When the loss floor bit on one or more lines, say so plainly rather
        // than letting the shopper wonder why the ladder didn't pay out in full.
        //
        // `effective_percent` is stated as "across your cart" on purpose: it is
        // the realised rate over the WHOLE cart including lines below their
        // entry rung, so an unqualified "you saved 0.7%" would read as the
        // customer's discount rate rather than an average over their basket.
        const note = document.getElementById('cart-b2b-note');
        if (note) {
            const bits = [];
            const flooredLines = b2bMeta && Number(b2bMeta.floored_line_count) > 0;
            if (b2b > 0 && flooredLines) {
                const pct = b2bMeta && Number.isFinite(Number(b2bMeta.effective_percent))
                    ? Number(b2bMeta.effective_percent)
                    : null;
                const realised = pct != null && typeof Business !== 'undefined'
                    ? ` That works out at ${Business.formatPercent(pct)} across your cart.`
                    : '';
                bits.push('Some items are already at their best possible price.' + realised);
            }

            // CONTRACT PRICING. `contractLineCount` is null when this backend
            // does not report the split — say nothing then, rather than "0 lines
            // at your agreed price", which is a claim we cannot support.
            //
            // The number quoted is `contract`, which is a SUBSET of `b2b` and is
            // therefore already inside the row above. It is described as "of
            // this" for exactly that reason: two figures side by side invite
            // addition, and adding them would overstate the saving.
            if (b2b > 0 && contractLineCount != null && contractLineCount > 0) {
                const lines = `${contractLineCount} item${contractLineCount === 1 ? '' : 's'}`;
                bits.push(contract > 0 && contract < b2b - 0.005
                    ? `${lines} at your agreed price (${formatPrice(contract)} of this).`
                    : `${lines} at your agreed price.`);
            }

            if (bits.length) {
                note.textContent = bits.join(' ');
                note.hidden = false;
            } else {
                note.hidden = true;
            }
        }

        // A promo code the backend CLAMPED against the volume-pricing floor
        // (BF-035) saves less than its headline. Saying nothing would leave the
        // shopper to spot a smaller number than the code advertises and guess
        // why, so the reason is stated next to the savings row. The server's own
        // wording wins; ours is the fallback.
        const couponNote = document.getElementById('cart-coupon-note');
        if (couponNote) {
            const clamped = typeof isCouponClamped === 'function'
                ? isCouponClamped(this.serverCoupon)
                : !!(this.serverCoupon && this.serverCoupon.limited_by_volume_pricing === true);
            if (clamped) {
                couponNote.textContent = typeof couponClampText === 'function'
                    ? couponClampText(this.serverCoupon)
                    : 'This code was reduced because some items are already at their best volume price.';
                couponNote.hidden = false;
            } else {
                couponNote.hidden = true;
            }
        }
    },

    /**
     * Surgically update cart summary DOM elements.
     * Updates counts, subtotal, shipping, total, progress bar without rebuilding cart items.
     */
    _updateCartSummaryDOM: function() {
        // Update header cart count badges
        const itemCount = this.getItemCount();
        document.querySelectorAll('.cart-count, .cart-badge, #cart-count').forEach(el => {
            el.textContent = itemCount;
            el.hidden = itemCount === 0;
        });
        if (typeof updateCartCount === 'function') {
            updateCartCount(itemCount);
        }
        try { localStorage.setItem('cart_count', itemCount); } catch (e) { /* ignore */ }

        if (typeof CartDrawer !== 'undefined') CartDrawer.refresh();
        if (typeof ProductPage !== 'undefined') ProductPage.syncFreeShip();

        // Only update summary section if on cart page
        if (!document.querySelector('.cart-page')) return;

        const subtotal = this.getSubtotal();
        const discount = this.getDiscount();
        // The pre-shipping figure. Shown only when the server's own total is
        // missing — see _totalRowModel (ERR-305).
        const cartTotal = subtotal - discount;

        const itemCountEl = document.getElementById('cart-item-count');
        const subtotalEl = document.getElementById('cart-subtotal');
        const gstEl = document.getElementById('cart-gst');
        if (itemCountEl) itemCountEl.textContent = this._itemsLabel(itemCount);
        if (subtotalEl) subtotalEl.textContent = formatPrice(subtotal);
        if (gstEl) gstEl.textContent = formatPrice(this.serverSummary?.gst_amount != null ? this.serverSummary.gst_amount : calculateGST(cartTotal));
        this.renderTotalRow(cartTotal);
        this.renderShippingRow();
        this.renderPointsEarn();

        // Savings / loyalty / business-account rows — one shared renderer.
        this._renderDiscountRows(discount);
        this._paintSummaryPending();
        this._maybePrevalidate();

        // Cart summary class-based elements
        const cartSummary = document.querySelector('.cart-summary');
        if (cartSummary) {
            const subtotalClassEl = cartSummary.querySelector('.cart-summary__subtotal');
            const totalClassEl = cartSummary.querySelector('.cart-summary__total-value');

            if (subtotalClassEl) subtotalClassEl.textContent = formatPrice(subtotal);
            if (totalClassEl) totalClassEl.textContent = formatPrice(cartTotal);
        }
    },

    /**
     * Add item to cart - SERVER FIRST for all users
     * Both guest and authenticated users use server-side cart
     * Also saves to localStorage for cross-origin cookie fallback
     */
    /**
     * Emit `add_to_cart` — the one place that does.
     *
     * `cart-analytics.js` used to be loaded on THREE pages (cart, checkout,
     * payment) while this file is loaded on 33, so `typeof CartAnalytics !==
     * 'undefined'` was false on every page a shopper actually adds from: the
     * PDP, shop cards, the homepage, ribbons, favourites, business. The guard
     * was an off-switch. Over the whole of history `add_to_cart` recorded 56
     * events against `cart_viewed`'s 1,128 — the survivors were the cart page's
     * own value-pack swap and cross-sell modal, and when that trickle stopped on
     * 2026-08-11 the metric read as a feature breaking rather than as one that
     * had never worked. Every page loading cart.js now loads cart-analytics.js,
     * and tests/cart-funnel-enrolment-aug2026.test.js keeps it that way.
     *
     * The `typeof` guard stays: it is correct defensive style for a script that
     * could still be absent (a page that loads cart.js alone, a future template),
     * and it is not the bug. The missing <script> was.
     */
    _trackAdd(product) {
        if (typeof CartAnalytics === 'undefined' || !product) return;
        try {
            CartAnalytics.trackAddToCart(product, product.quantity || 1);
        } catch (err) {
            DebugLog.warn('add_to_cart tracking failed (non-fatal):', err);
        }
    },

    /**
     * Add a product to the cart.
     *
     * Takes ONE argument, a product OBJECT — quantity rides inside it as
     * `product.quantity`. There is no second parameter and there is no
     * `Cart.add` (ERR-218; pinned by tests/qty-stepper-sep2026.test.js).
     *
     * `product.silent` (opt-in) suppresses ONLY this method's own toasts. It
     * exists for callers that add several lines in one gesture — the `?add=`
     * cart deep link fires up to 12 adds, and 12 toasts is not a report. A
     * silent caller takes on the duty of reporting the outcome itself, which
     * is why the return value below exists.
     *
     * @returns {Promise<{ok: boolean, reason: string, error: ?string, confirmed: ?object}>}
     *   reason is one of:
     *     'confirmed'       server accepted it (`confirmed` holds the response body)
     *     'local-only'      non-core namespace (cross-sell); never POSTed
     *     'offline'         transport failed; the item IS in the cart, unsynced
     *     'server-rejected' server refused; the line was rolled back (ok: false)
     *
     * This used to return `undefined` on every path, so a caller could not tell
     * a successful add from a rejected one — the only signals were the toasts
     * fired here (ERR-269). Partial-ness belongs in the RETURN VALUE, not in a
     * toast the caller may have suppressed. Existing callers ignore the return
     * and are unaffected.
     */
    async addItem(product) {
        // The cart's `source` field is a SUBSYSTEM namespace — it tags where
        // the row was added from ('core' for the main catalog, 'cross-sell'
        // for upsell strips, etc.) and is part of the composite key so the
        // same SKU can live in both buckets. It is NOT the product's genuine/
        // compatible classification.
        //
        // For the COMPATIBLE/GENUINE badge we capture `product_source`
        // separately. May 2026 catalog overhaul (api-changes-may2026.md §2)
        // changed the compatible name format and asked us to stop parsing
        // names — `product_source` lets the cart, favourites, and checkout
        // render the badge from a real signal instead of `name.includes
        // ('compatible')`. Falls through `product.product_source` first for
        // explicit callers; otherwise treats `product.source` as the brand
        // source when it's a known catalog value (i.e. not the cart-namespace
        // sentinels 'core' / 'cross-sell').
        const source = product.source || 'core';
        const productSource = product.product_source
            || (product.source && !['core', 'cross-sell'].includes(product.source) ? product.source : null);
        const key = this.cartItemKey({ source: source, sku: product.sku, slug: product.slug, id: product.id });
        const isCore = source === 'core';

        // Printer context (data-tracking-capture aug2026 §1.2). The caller passes
        // a slug ONLY when a printer-scoped URL genuinely supplied one — never
        // derived from a brand, a name or a compatibility list. It is recorded
        // against the line key rather than only on the line, because the line is
        // about to be rebuilt from the server, which has no printer column.
        //
        // It is deliberately NOT part of cartItemKey: the same cartridge bought
        // for two printers is one cart line, and re-keying on it would orphan the
        // pending-op journal exactly the way `source` would (see _parseServerCart).
        // An explicit value from the caller wins (the PDP and the shop grid hold
        // the slug in state and stay authoritative even after the URL is
        // rewritten by a filter change). Otherwise fall back to the page's own
        // scope: an add made on a page whose URL carries ?printer_slug= IS an
        // add for that printer, which covers the generic card handler in
        // products.js and the ribbons grid without threading a parameter through
        // either. `fromLocation` reads ?printer_slug= and nothing else — never
        // ?printer_model= or ?printer_brand=, which are not slugs.
        const printerSlug = (typeof PrinterContext !== 'undefined')
            ? (PrinterContext.normalize(product.printer_slug) || PrinterContext.fromLocation())
            : null;
        if (printerSlug) PrinterContext.remember(key, printerSlug);

        // Re-adding supersedes any unconfirmed removal of the same line. Without
        // this, "remove → re-add → refresh" replays a DELETE against the row that was
        // just put back (ERR-136).
        this._dropPendingOpsFor(key);
        if (product.id) this._dropPendingOpsFor(product.id);

        // Update local cart first (instant feedback)
        const existingItem = this.items.find(function(item) {
            return (item.key || Cart.cartItemKey(item)) === key;
        });
        // Recorded for a surgical rollback. A whole-array snapshot taken here would
        // resurrect a DIFFERENT item whose removal landed while this add was in flight.
        const hadExisting = !!existingItem;
        const addedQty = product.quantity || 1;
        // What this line held BEFORE the add. The server's add-to-cart response
        // reports the resulting LINE TOTAL, so this is what turns it back into
        // the amount actually added for the Google Ads conversion. Read here,
        // before the local mutation two lines down, because that mutation has
        // already changed it by the time the server answers.
        const priorQty = existingItem ? (existingItem.quantity || 0) : 0;

        if (existingItem) {
            existingItem.quantity += product.quantity || 1;
            // Backfill product_source on legacy rows once we learn it
            if (productSource && !existingItem.product_source) {
                existingItem.product_source = productSource;
            }
            // Re-read rather than assigning printerSlug directly: remember()
            // may have just marked this line AMBIGUOUS (a second, different
            // printer), and slugFor() answers null for that. Writing the raw
            // value here would hand the payload a coin toss.
            if (typeof PrinterContext !== 'undefined') {
                const resolved = PrinterContext.slugFor(key);
                if (resolved) existingItem.printer_slug = resolved;
                else delete existingItem.printer_slug;
            }
        } else {
            this.items.push({
                id: product.id,
                name: product.name,
                display_name: product.display_name || null,
                price: product.price,
                image: product.image || '',
                sku: product.sku || '',
                brand: product.brand || '',
                color: product.color || '',
                color_hex: product.color_hex || null,
                quantity: product.quantity || 1,
                source: source,
                product_source: productSource,
                key: key,
                slug: product.slug || '',
                // Present only when known; absent is the honest default.
                ...(printerSlug ? { printer_slug: printerSlug } : {}),
                // Item 17: the caller's stock, so the cart caps this line before
                // the server has described it. Absent ⇒ unknown ⇒ MAX_QUANTITY.
                ...(product.stock_quantity != null && Number.isFinite(Number(product.stock_quantity))
                    ? { stock_quantity: Number(product.stock_quantity) } : {})
            });
        }

        // Invalidate server summary (will be refreshed after server confirms)
        this._losePricing(PRICING.PENDING);
        this._mutationEpoch++;

        // Always save to localStorage as backup (for cross-origin cookie issues)
        this.saveToLocalStorage();
        this.updateUI();

        // Sync to server only for core items
        let crossSellPayload = null;
        // The server's OWN numbers for this add, or null. Set on exactly one
        // branch — the 2xx — and it is what licenses the Google Ads conversion
        // below. See the branch table at the bottom of this function.
        let serverConfirmed = null;
        if (isCore && typeof API !== 'undefined') {
            try {
                const response = await API.addToCart(product.id, product.quantity || 1);
                if (!response.ok) {
                    // Server rejected — undo just this add, never a whole-array restore.
                    const self = this;
                    const at = this.items.findIndex(function(item) {
                        return (item.key || self.cartItemKey(item)) === key;
                    });
                    if (at >= 0) {
                        if (hadExisting) this.items[at].quantity = Math.max(0, this.items[at].quantity - addedQty);
                        if (!hadExisting || this.items[at].quantity <= 0) this.items.splice(at, 1);
                    }
                    this._mutationEpoch++;
                    this.saveToLocalStorage();
                    this.updateUI();

                    // An admin-only product the server will not sell (ERR-246).
                    //
                    // This branch is reached AT ALL only because api.js gives
                    // ADMIN_ONLY_PRODUCT and MIXED_TEST_CART an envelope. Before
                    // that, MIXED_TEST_CART was a plain 400, api.js THREW, and the
                    // throw landed in the transport catch at the bottom of this
                    // function — which keeps the item, saves it, and tells the
                    // shopper it will sync when the connection comes back. It
                    // would never have synced: the server was not down, it was
                    // saying no. Losing that distinction is ERR-063's family.
                    //
                    // The toast gets the longer dwell because the mixed-cart copy
                    // carries a remedy the shopper has to act on, and a 3s toast
                    // is not long enough to read an instruction.
                    const refused = (typeof AdminOnlyRefusal !== 'undefined')
                        && AdminOnlyRefusal.is(response);
                    // Hoisted out of the showToast() call so the same string can
                    // ride back in the return value (ERR-269). A caller that
                    // suppressed the toast still has to be able to say WHY.
                    const refusalMessage = refused
                        ? AdminOnlyRefusal.text(response)
                        : API.extractErrorMessage(response, 'Failed to add item to cart');
                    if (typeof showToast === 'function' && !product.silent) {
                        showToast(refusalMessage, 'error', refused ? 7000 : undefined);
                    }
                    // NO add_to_cart here, deliberately: the server refused, the
                    // line was rolled back, and the shopper's cart does not
                    // contain it. Contrast the transport-failure catch below,
                    // where the item IS in the cart. (The other half of that
                    // pair is the reason this comment exists — an add that the
                    // customer can see must be counted; one that was undone
                    // must not.)
                    return { ok: false, reason: 'server-rejected', error: refusalMessage, confirmed: null };
                }

                // THE SERVER ACCEPTED IT. Keep its payload.
                //
                // This response used to be read for exactly one field and thrown
                // away. It carries the only trustworthy version of what was
                // actually added — `price_snapshot` (what the shopper is charged,
                // after volume/contract pricing), the echoed `quantity` (a stock
                // clamp lands here, not in what we asked for) and `product.sku`.
                // Shape verified against production 2026-09-06.
                serverConfirmed = response.data || null;

                // Capture cross-sell hint from add-to-cart response.
                // Backend returns either `frequently_bought_together` (warm cache, inline)
                // or `frequently_bought_together_url` (cold, hand off to a lazy fetch).
                if (response.data) {
                    if (Array.isArray(response.data.frequently_bought_together) && response.data.frequently_bought_together.length) {
                        crossSellPayload = { products: response.data.frequently_bought_together };
                    } else if (response.data.frequently_bought_together_url) {
                        crossSellPayload = { url: response.data.frequently_bought_together_url };
                    }
                }

                // Server confirmed - refresh to get accurate server totals
                const itemsAfterAdd = JSON.parse(JSON.stringify(this.items));
                const addedKey = key;
                await this.loadFromServer();
                // Guard: if server returned empty (e.g. cross-origin cookie blocked), keep local state
                if (this.items.length === 0 && itemsAfterAdd.length > 0) {
                    this.items = itemsAfterAdd;
                    this.saveToLocalStorage();
                } else if (!this.items.find(i => (i.key || this.cartItemKey(i)) === addedKey)) {
                    // Server confirmed add but GET didn't return it yet — merge back
                    const localAdded = itemsAfterAdd.find(i => (i.key || this.cartItemKey(i)) === addedKey);
                    if (localAdded) {
                        this.items.push(localAdded);
                        this.saveToLocalStorage();
                    }
                }
                this.updateUI();
            } catch (error) {
                DebugLog.error('Failed to sync cart to server:', error);
                // Keep item locally — it's saved in localStorage for resilience.
                // Don't rollback; the server will get the item on next successful sync.
                if (typeof showToast === 'function' && !product.silent) {
                    showToast('Item saved locally. It will sync when connection is restored.', 'info');
                }
                // THE ADD HAPPENED — track it before returning. This branch keeps
                // the item, saves it, and shows it in the shopper's cart; the only
                // thing that failed is the server round-trip. Returning here
                // without emitting meant a spell of cart-API flakiness silently
                // zeroed add_to_cart while customers were still adding things,
                // and the metric gave no hint that it was measuring the API's
                // health rather than shopper behaviour.
                this._trackAdd(product);
                return { ok: true, reason: 'offline', error: null, confirmed: null };
            }
        }

        // The cart drawer (js/cart-drawer.js, ERR-316) IS the confirmation on
        // every page it runs on; the toast stays only where it does not
        // (/cart, /checkout, /payment, or a page without the script).
        if (typeof showToast === 'function' && !product.silent && !this.drawerHandlesAdds()) {
            this._addedToast(product);
        }

        /* THE ADD-TO-CART MOMENT, ANNOUNCED (ERR-276).
         *
         * Its first listener, js/rewards-nudge.js, was RETIRED in Sep 2026
         * (conversion handoff D-P0-1 — the popover itself was the defect). The
         * event stays: it is the one place "the shopper just added something"
         * is announced, and a future inline surface should listen here rather
         * than re-derive it. No listener today.
         *
         * DELIBERATELY OUTSIDE THE `!product.silent` GUARD ABOVE. `silent` is an
         * opt-in flag for callers that add several lines in one gesture — the
         * `?add=SKU:QTY` reorder deep link fires up to twelve adds and does not
         * want twelve toasts. A silent add is still a real add, and a listener
         * asking "did the shopper just put something in their cart" must see it.
         * Suppressing a TOAST and suppressing an EVENT are different decisions
         * and only one of them was made.
         *
         * Fires on every branch that reaches here, server-confirmed or not, and
         * says which in the detail. That is the opposite gate from the two
         * conversion trackers below, on purpose: they report money to Google and
         * must only count what the server confirmed; this reports that the
         * shopper did something, and from the shopper's side an optimistic add
         * is an add.
         *
         * Every guard here is deliberate, and the reason is the same one
         * consent-banner.js#announce gives: tests/cart-*.test.js run this file
         * in a VM against a hand-rolled DOM with no CustomEvent and no
         * dispatchEvent, and a UI nicety must never throw into the middle of an
         * add-to-cart. */
        try {
            if (typeof CustomEvent === 'function' && typeof document !== 'undefined'
                && typeof document.dispatchEvent === 'function') {
                document.dispatchEvent(new CustomEvent('cart:item-added', {
                    detail: {
                        name: product.name || null,
                        sku: product.sku || null,
                        quantity: product.quantity || 1,
                        serverConfirmed: !!serverConfirmed,
                        silent: !!product.silent,
                        // The add's frequently-bought-together hint, for the
                        // drawer's "You may also like" (ERR-316). Null when absent.
                        crossSell: crossSellPayload || null,
                    },
                }));
            }
        } catch (_) { /* never gate an add on an announcement */ }

        // Track analytics
        this._trackAdd(product);

        /* ────────────────────────────────────────────────────────────────────
         * GOOGLE ADS add-to-cart conversion (ERR-223).
         *
         * THE TWO TRACKERS DO NOT FIRE ON THE SAME SET OF BRANCHES, AND THAT IS
         * THE POINT. `_trackAdd` counts an add the SHOPPER CAN SEE. This counts
         * only an add the SERVER CONFIRMED, because it reports into the account
         * the owner bids real money from.
         *
         *   branch                                    _trackAdd   Ads   GA4
         *   ---------------------------------------   ---------   ---   ---
         *   server confirmed (2xx)                     yes         YES   YES
         *   server rejected (!response.ok, rolled back) no         no    no
         *   transport failure (item kept locally)      yes         no    no
         *   non-core (cross-sell, never POSTs)         yes         no    no
         *
         * The last two are the interesting ones. In both the item really is in
         * the shopper's cart, so the funnel must count it — but neither produced
         * a 2xx from POST /api/cart/items, so neither is something we can tell
         * Google happened. `serverConfirmed` is null on both, which is the whole
         * mechanism; there is no second condition to keep in sync.
         *
         * Sharp edge this survives: API.request returns an {ok:false} envelope
         * only for a whitelist of codes and THROWS for a plain 400, so a thrown
         * 400 lands in the transport-failure catch with the item still in the
         * cart. `serverConfirmed` is null there too.
         * ──────────────────────────────────────────────────────────────────── */
        if (serverConfirmed && typeof AdsConversions !== 'undefined') {
            AdsConversions.addToCart(serverConfirmed, {
                priorQuantity: priorQty,
                requestedQuantity: addedQty,
            });
        }

        /* GA4 add_to_cart - the twin of the Ads conversion above (ERR-256).
         *
         * SAME GATE, ON PURPOSE, and the table above now carries it as a third
         * column so the difference from _trackAdd stays written down in one
         * place. GA4's funnel is fed the adds the SERVER confirmed, so every
         * event carries the server's real price_snapshot and its real quantity
         * delta - the same two numbers, through the same readers, as the Ads
         * tag. Nothing is lost on the other branches: _trackAdd already records
         * them into cart_analytics_events, which is the dataset that can audit
         * this one precisely because the two do not share a gate.
         *
         * `brand` comes from the CALLER's product - on 3 of the 9 add-to-cart
         * surfaces there is none, and absent means the dimension is omitted,
         * never inferred from a name. `product_type` (and `pack_type`) are read
         * from the SERVER payload first: since 2026-09-21 the add response
         * carries both on `data.product` (ERR-286), so the caller's
         * product_type below is only the fallback for a payload without it. */
        if (serverConfirmed && typeof Ga4Ecommerce !== 'undefined') {
            const ga4Add = Ga4Ecommerce.addToCart(serverConfirmed, {
                priorQuantity: priorQty,
                requestedQuantity: addedQty,
            }, {
                brand: product.brand,
                category: product.product_type,
            });

            /* Microsoft's twin - INSIDE the same serverConfirmed gate, and
             * carrying GA4's figure verbatim rather than deriving its own.
             * resolveAddedQuantity() has already run once, over there;
             * `serverConfirmed.quantity` is the resulting LINE TOTAL and
             * reading it again here is how a one-unit add came to report
             * $290.97 (ERR-223/BF-060). The mirror does no arithmetic. */
            if (typeof UetTag !== 'undefined') {
                UetTag.addToCart(serverConfirmed, ga4Add);
            }
        }

        return {
            ok: true,
            reason: serverConfirmed ? 'confirmed' : 'local-only',
            error: null,
            confirmed: serverConfirmed,
        };
    },

    /**
     * The "frequently bought together" rows an add answered with, for the cart
     * drawer's "You may also like" (ERR-316). Accepts either { products: [...] }
     * (warm cache) or { url } (cold cache). Always resolves to an array; [] on
     * any failure — the drawer hides an empty section.
     *
     * The "Customers also bought" modal this used to render was retired by the
     * drawer (owner, 2026-10-12): the drawer carries View cart + Checkout, so
     * it also runs on phones, where the modal never did (D-P0-3).
     */
    async _crossSellProducts(payload) {
        let products = payload.products || null;
        if (!products && payload.url) {
            // Lazy-fetch on idle — backend says hot path is cache.set'd for 1h
            await new Promise(resolve => {
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(() => resolve(), { timeout: 1500 });
                } else {
                    setTimeout(resolve, 250);
                }
            });
            try {
                // credentials: 'omit' (ERR-124). This is a public catalog read
                // — the backend-supplied frequently_bought_together_url — and it
                // lives under the Cloudflare-edge-cached `/api/products/` prefix.
                // Sending cookies unconditionally was the one catalog fetch in
                // the codebase that could bypass the edge for every visitor,
                // signed in or not. Nothing here needs an identity.
                //
                // THE URL IS ROOT-RELATIVE AND THE API IS ON ANOTHER HOST.
                // The backend answers `frequently_bought_together_url:
                // "/api/products/<sku>/bought-together"`. Fetching that as-is
                // resolves it against the STOREFRONT origin — and nothing
                // proxies /api/ there:
                //   https://www.inkcartridges.co.nz/api/products/…  -> 404
                //   https://api.inkcartridges.co.nz/api/products/…  -> 200
                // so every cold-cache cross-sell died on arrival, silently: the
                // caller is `.catch(() => {})` and the failure is a `return`,
                // so the modal (now the drawer's upsell) simply never appeared and nothing was logged.
                // Found in-browser 2026-09-06 while verifying ERR-223.
                //
                // An ABSOLUTE url from the backend is left alone — it is
                // already addressed, and rewriting it would be us overriding a
                // decision the server made.
                const crossSellUrl = /^https?:\/\//i.test(payload.url)
                    ? payload.url
                    : (typeof Config !== 'undefined' && Config.API_URL ? Config.API_URL : '') + payload.url;
                const res = await fetch(crossSellUrl, { credentials: 'omit' });
                if (!res.ok) return [];
                const json = await res.json();
                products = json?.data?.bought_together || json?.data?.products || [];
            } catch (_) {
                return [];
            }
        }
        return Array.isArray(products) ? products : [];
    },

    /**
     * Update item quantity - called directly only for programmatic updates
     * UI-triggered updates go through _debouncedQuantityUpdate
     */
    async updateQuantity(itemId, quantity) {
        if (quantity <= 0) {
            await this.removeItem(itemId);
            return;
        }

        // Store old quantity for potential rollback
        const item = this.items.find(function(i) { return i.key === itemId || i.id === itemId; });
        const oldQuantity = item ? item.quantity : 0;
        const isCore = !item || !item.source || item.source === 'core';
        const actualId = item ? item.id : itemId;

        // Changing a quantity supersedes an unconfirmed removal of the same line.
        if (item) {
            this._dropPendingOpsFor(item.key || item.id);
        }

        // The line's cap (its stock, item 17; else MAX_QUANTITY). The SAME
        // clamped figure goes to the server: the raw one was sent before, so a
        // set-above-stock earned a 400 the cap had already avoided locally.
        const target = item ? Math.min(quantity, this.maxQuantityFor(item)) : Math.min(quantity, this.MAX_QUANTITY);

        // Update locally first (instant feedback)
        if (item) {
            // Single cap. This clamped to 99 while the six other sites used 100, so a
            // programmatic set-to-100 silently became 99.
            item.quantity = target;
            this._losePricing(PRICING.PENDING); // Invalidate until server confirms
            this._mutationEpoch++;
            this.saveToLocalStorage();
            this.updateUI();
        }

        // Sync to server only for core items
        if (isCore && typeof API !== 'undefined') {
            try {
                const putEpoch = this._mutationEpoch;
                const response = await API.updateCartItem(actualId, target);
                const putCart = response.ok ? this._putResponseCart(response) : null;
                if (putCart && this._mutationEpoch === putEpoch) {
                    // The PUT's own re-priced cart (item 14): no second request.
                    this._adoptMutationCart(putCart);
                    this.updateUI();
                } else if (response.ok) {
                    // Refresh from server for accurate totals
                    await this.loadFromServer();
                    this.updateUI();
                } else {
                    // Generic failure - rollback, then re-price: PENDING must
                    // end in a server answer or a named failure, never linger
                    // as "Updating…" (item 14).
                    if (item) {
                        item.quantity = oldQuantity;
                        this.saveToLocalStorage();
                        await this.loadFromServer();
                    }
                    const available = this.stockRefusal(response);
                    if (available !== null) this._applyStockRefusal(itemId, available);
                    if (item) this.updateUI();
                    if (available === null && typeof showToast === 'function') {
                        if (this._isRateLimited(response)) showToast(this.RATE_LIMITED_QTY_TEXT, 'warning');
                        else showToast('Failed to update quantity. Please try again.', 'error');
                    }
                }
            } catch (error) {
                DebugLog.error('Failed to sync quantity to server:', error);
                // Rollback on error, then re-price (see above)
                if (item) {
                    item.quantity = oldQuantity;
                    this.saveToLocalStorage();
                    await this.loadFromServer();
                }
                const available = this.stockRefusal(error);
                if (available !== null) this._applyStockRefusal(itemId, available);
                if (item) this.updateUI();
                if (available === null && typeof showToast === 'function') {
                    if (this._isRateLimited(error)) showToast(this.RATE_LIMITED_QTY_TEXT, 'warning');
                    else showToast('Network error. Quantity reverted.', 'error');
                }
            }
        }

        // Track analytics
        if (typeof CartAnalytics !== 'undefined' && item) {
            CartAnalytics.trackUpdateQuantity(item, oldQuantity, item.quantity);
        }
    },

    /**
     * Remove item from cart — durable, with surgical rollback (ERR-136).
     *
     * Ordering is load-bearing: the intent is JOURNALED before the local mutation
     * and before the request, so a crash anywhere after this point fails toward
     * "we will replay" rather than "we forgot".
     *
     * A transient failure (offline, 5xx, timeout) does NOT roll back and does NOT
     * toast. That used to say "Item not removed", which with a durable journal is a
     * lie in the other direction — the removal WILL happen. Only exhaustion or an
     * outright rejection puts the row back, and that path is loud.
     *
     * @returns {Promise<{ok: boolean, state: string, verified: boolean}>}
     */
    async removeItem(itemId) {
        const idx = this.items.findIndex(function(item) {
            return item.key === itemId || item.id === itemId;
        });
        const removedItem = idx >= 0 ? this.items[idx] : null;
        const isCore = !removedItem || !removedItem.source || removedItem.source === 'core';
        const actualId = removedItem ? removedItem.id : itemId;
        const itemKey = removedItem && removedItem.key ? removedItem.key : null;

        // Double-click guard. Without it two DELETEs fire for one row and the first
        // `finally` clears the in-flight marker while the second is still running.
        if (this._removingItems.has(actualId) || (itemKey && this._removingItems.has(itemKey))) {
            return { ok: false, state: 'in_flight', verified: false };
        }

        // Journal FIRST — before this.items changes, before saveToLocalStorage().
        // Non-core rows (cross-sell) never reach the server, so they are never
        // journaled; journaling them would let a cross-sell removal hide the core
        // row of the same product.
        let record = null;
        if (isCore && removedItem) {
            record = this._journalRemoval(removedItem, idx >= 0 ? idx : 0);
        }

        // Remove locally (instant feedback)
        this.items = this.items.filter(function(item) {
            return item.key !== itemId && item.id !== itemId;
        });
        this._losePricing(PRICING.PENDING); // Invalidate until server confirms
        this._mutationEpoch++;
        this.saveToLocalStorage();
        this.updateUI();

        // Sync to server only for core items
        if (isCore && typeof API !== 'undefined') {
            this._removingItems.add(actualId);
            if (itemKey) this._removingItems.add(itemKey);

            const online = typeof navigator === 'undefined' || navigator.onLine !== false;
            let response = null;
            let error = null;
            try {
                // keepalive so an immediate refresh does not abort the request.
                response = await API.removeFromCart(actualId, { keepalive: true });
            } catch (e) {
                error = e;
                DebugLog.error('Failed to sync removal to server:', e);
            }

            const state = classifyRemovalOutcome(response, error, { replay: false, online: online });

            try {
                if (state === 'reject' || (!this._pendingOpsDurable && (state === 'retry' || state === 'defer'))) {
                    // Either the server refused outright, or we could not journal the
                    // intent so no replay can rescue it. Put the row back where it was —
                    // surgically, never from a whole-array snapshot, which would
                    // resurrect a DIFFERENT item removed in between.
                    if (record) this._dropPendingOpsFor(record.key || record.id);
                    if (removedItem) {
                        const already = this.items.some(function(item) {
                            return item.key === removedItem.key || item.id === removedItem.id;
                        });
                        if (!already) {
                            const at = Math.min(Math.max(idx, 0), this.items.length);
                            this.items.splice(at, 0, removedItem);
                        }
                    }
                    this._mutationEpoch++;
                    this.saveToLocalStorage();
                    this.updateUI();
                    if (typeof showToast === 'function') {
                        showToast('Failed to remove item. Please try again.', 'error');
                    }
                    return { ok: false, state: state, verified: true };
                }

                if (state === 'retry' || state === 'defer') {
                    // The intent is durable. Leave the UI optimistic — the replay owns it.
                    DebugLog.warn('Cart: removal not yet confirmed (' + state + '); journaled for replay');
                    return { ok: true, state: state, verified: false };
                }

                // confirmed / confirmed_unverified / absent — the row is gone as far as
                // this request can tell.
                if (record) this._dropPendingOpsFor(record.key || record.id);
                this._mutationEpoch++;
                await this.loadFromServer();
                this.saveToLocalStorage();
                this.updateUI();

                if (state === 'confirmed_unverified' && removedItem) {
                    // `removed: 0` on a FRESH delete, or a bodyless 204. Either the row was
                    // already gone, or the request resolved against a DIFFERENT cart
                    // (rotated guest sid, expired session) — the count cannot tell those
                    // apart, so verify instead of assuming.
                    const stillThere = this.items.some(function(item) {
                        return item.key === removedItem.key || item.id === removedItem.id;
                    });
                    if (stillThere) {
                        this._renderRemovalNotice({
                            failed: [{ id: actualId, sku: removedItem.sku, name: removedItem.name, reason: 'still_present' }]
                        });
                        return { ok: false, state: 'still_present', verified: true };
                    }
                }

                this._renderRemovalNotice({ failed: [] });
            } finally {
                this._removingItems.delete(actualId);
                if (itemKey) this._removingItems.delete(itemKey);
            }

            if (typeof showToast === 'function') {
                showToast('Item removed from cart', 'info');
            }
            if (typeof CartAnalytics !== 'undefined' && removedItem) {
                CartAnalytics.trackRemoveFromCart(removedItem, removedItem.quantity);
            }
            return { ok: true, state: state, verified: true };
        }

        if (typeof showToast === 'function') {
            showToast('Item removed from cart', 'info');
        }

        // Track analytics
        if (typeof CartAnalytics !== 'undefined' && removedItem) {
            CartAnalytics.trackRemoveFromCart(removedItem, removedItem.quantity);
        }
        return { ok: true, state: 'local_only', verified: true };
    },

    /**
     * Clear entire cart - Local first, then sync to server
     * Syncs to server for both guest and authenticated users
     */
    async clear() {
        // Snapshot for rollback. Legitimate here, unlike in removeItem/addItem: a
        // clear IS the whole array, so restoring the whole array cannot resurrect a
        // row that some other operation removed in the meantime.
        const previousItems = JSON.parse(JSON.stringify(this.items));
        const previousCoupon = this.appliedCoupon;
        const previousDiscount = this.discountAmount;

        // Clear locally first (instant)
        this.items = [];
        this.appliedCoupon = null;
        this.discountAmount = 0;
        this._losePricing(PRICING.PENDING);
        this._mutationEpoch++;
        // NOTE: the localStorage mirror is NOT dropped here. It used to be, before
        // the server had confirmed anything, so a failed clear left the rollback
        // restoring in-memory state over an already-emptied mirror. It is written on
        // confirmation, and rewritten from the snapshot on failure (ERR-136).
        this.updateUI();

        // Sync to server for both guest and authenticated users
        if (typeof API !== 'undefined') {
            const restore = () => {
                this.items = previousItems;
                this.appliedCoupon = previousCoupon;
                this.discountAmount = previousDiscount;
                this._mutationEpoch++;
                this.saveToLocalStorage();
                this.updateUI();
            };
            try {
                const response = await API.clearCart();
                if (response && !response.ok) {
                    restore();
                    if (typeof showToast === 'function') {
                        showToast('Failed to clear cart. Please try again.', 'error');
                    }
                    return;
                }
                // Confirmed. A cleared cart subsumes every pending removal in it, and
                // the mirror can now safely go.
                try {
                    localStorage.removeItem(this.STORAGE_KEY);
                } catch (e) {
                    DebugLog.warn('Cart: could not clear the localStorage mirror:', e);
                }
                this.purgePendingOps('cart cleared');
                this._mutationEpoch++;
            } catch (error) {
                DebugLog.error('Failed to sync cart clear to server:', error);
                restore();
                if (typeof showToast === 'function') {
                    showToast('Network error. Cart not cleared.', 'error');
                }
            }
        } else {
            try {
                localStorage.removeItem(this.STORAGE_KEY);
            } catch (e) { /* storage unavailable */ }
        }
    },

    /**
     * Check if we have server-verified pricing
     * SECURITY: Checkout should be blocked if this returns false
     */
    /** True when the cart drawer will confirm an add on this page (ERR-316). */
    drawerHandlesAdds: function() {
        return typeof CartDrawer !== 'undefined' && typeof CartDrawer.enabled === 'function' && CartDrawer.enabled();
    },

    hasServerPricing: function() {
        return this.serverSummary && this.serverSummary.subtotal !== undefined;
    },

    /**
     * Adopt a server summary. The ONE place `serverSummary` becomes non-null.
     *
     * Centralised so the reason can never drift out of step with the value —
     * previously ~6 sites assigned the summary and 8 nulled it, and nothing tied
     * the two together.
     */
    _adoptServerSummary(summary) {
        this.serverSummary = summary;
        this.pricingState = PRICING.OK;
        this._pricingRefetches = 0;
        this._everPriced = true;
        // Every recovery budget is PER EPISODE, and this is the one place an
        // episode ends. `_staleRefetches` used to be reset ONLY inside
        // loadFromServer's success arm, so the two other success paths
        // (loadCart's guest branch and syncWithServer) never cleared it and the
        // budget leaked across the whole page lifetime: three discarded
        // snapshots at ANY point in a session — three rapid + clicks, each
        // legitimately racing a GET — added up to a "we couldn't confirm today's
        // prices" banner while the server was perfectly healthy. (ERR-210)
        this._staleRefetches = 0;
        this._revalidateAttempts = 0;
        this._cancelPricingRevalidation();
        return summary;
    },

    /**
     * Drop server pricing, RECORDING WHY.
     *
     * Deliberately not defaulted: every caller must state its reason, so a new
     * failure path cannot inherit "pending" and vanish from the UI. Callers pass
     * PRICING.PENDING when they are invalidating ahead of a confirmed mutation —
     * that is not a failure and raises no notice.
     */
    _losePricing(reason) {
        this.serverSummary = null;
        this.pricingState = reason;
        if (PRICING_DEGRADED.has(reason)) {
            // DebugLog is a no-op in production, which is exactly why this state
            // went unseen for so long. The durable channel is the on-page notice
            // rendered by _renderPricingNotice(); this line is for local dev.
            DebugLog.error('Cart: no server pricing (' + reason + ') — showing local estimates, '
                + 'which do NOT include volume discounts.');
            // A degraded state now OWES the shopper a retry before it owes them a
            // warning (ERR-210). SESSION_EXPIRED is excluded inside the scheduler:
            // re-reading cannot fix a signed-out session.
            this._schedulePricingRevalidation(reason);
        }
    },

    /**
     * Are we showing prices we could not confirm with the server?
     *
     * TRUE only for genuine failures. An in-flight re-price (PENDING) is not a
     * degraded state and must not be reported as one.
     */
    isPricingDegraded: function() {
        return !this.hasServerPricing() && PRICING_DEGRADED.has(this.pricingState);
    },

    /**
     * Is a re-price already on its way? (ERR-210)
     *
     * `loading` covers loadCart() and NOTHING else, so every post-load refresh —
     * a debounced quantity update, a coupon apply, a removal replay, the
     * revalidation below — was uncovered, and a fault that healed 300ms later
     * still painted a durable warning in the meantime.
     *
     * This DEFERS the announcement, it does not suppress it: every degraded
     * reason schedules a bounded revalidation, and when that budget is spent the
     * notice paints from the next updateUI(). If you ever make this return true
     * without a retry behind it, it stops being a deferral and becomes an
     * off-switch (the ERR-167 shape). `.cart-layout--syncing` is the in-flight
     * signal the shopper actually sees while this is true.
     */
    _isRepriceInFlight: function() {
        return !!(this.loading
            || this._pricingRevalidating
            || this._revalidateTimer
            || this._mutationRepriceComing());
    },

    /**
     * Is a MUTATION going to re-read the cart on its own? (ERR-210)
     *
     * Narrower than _isRepriceInFlight on purpose, and the two are not
     * interchangeable. This one answers "is a future GET guaranteed by something
     * already in motion", which is the only thing that makes a discarded stale
     * snapshot safe to shrug off. `loading` and `_pricingRevalidating` are
     * deliberately NOT in here: during those, the read that was just discarded
     * WAS the read, and nothing else is coming.
     *
     * Every branch below ends in a loadFromServer(): the debounce timer fires
     * _executeQuantityUpdate, the in-flight map is inside it, removeItem reloads
     * on confirmation, and the pending-op replay bumps the epoch and reloads.
     */
    _mutationRepriceComing: function() {
        return !!(Object.keys(this._quantityDebounceTimers || {}).length > 0
            || Object.keys(this._quantityInFlight || {}).length > 0
            || (this._removingItems && this._removingItems.size > 0)
            || this._replayInFlight);
    },

    /**
     * Classify an `{ ok: false }` cart read into a PRICING reason (ERR-210).
     *
     * `API.request()` only THROWS for a transport failure or a 5xx whose body
     * would not parse as JSON. Everything else — 401, 403, 429, and a 5xx that
     * did parse — comes back as a resolved envelope, which is why these states
     * were invisible: the three cart GETs tested `response.ok` and had no `else`.
     */
    _pricingReasonFor: function(response) {
        const code = response && response.code;
        if (code === 'UNAUTHORIZED') return PRICING.SESSION_EXPIRED;
        if (code === 'RATE_LIMITED') return PRICING.RATE_LIMITED;
        return PRICING.SERVER_ERROR;
    },

    /**
     * Adopt a failed (but resolved) cart read, then try once more.
     *
     * The one helper all three GET sites call, so a new read site cannot quietly
     * inherit the old no-`else` behaviour.
     */
    async _adoptCartReadFailure(response, where) {
        const reason = this._pricingReasonFor(response);
        DebugLog.warn('Cart: ' + where + ' returned a failure envelope ('
            + (response && response.code ? response.code : 'no code') + ') — ' + reason);
        this._losePricing(reason);
        // A signed-out session is not a transport blip: _fetchWithAuth already
        // spent its refresh ladder before handing us this envelope, so replaying
        // the same GET just burns another round trip to be told the same thing.
        if (reason === PRICING.SESSION_EXPIRED) return false;
        return this._retryPricingOnce(where);
    },

    /**
     * Schedule the next bounded revalidation of a degraded cart (ERR-210).
     *
     * Backoff 2s / 6s / 15s, three attempts per episode, reset by
     * _adoptServerSummary. Deliberately a schedule rather than a tight loop: the
     * fault we are usually waiting out is a Render cold start, and hammering it
     * does not warm it faster.
     */
    _schedulePricingRevalidation: function(reason) {
        if (typeof setTimeout === 'undefined') return;
        // Nothing a re-read can fix.
        if (reason === PRICING.SESSION_EXPIRED) return;
        if (reason === PRICING.NO_API || typeof API === 'undefined') return;
        if (this._revalidateTimer) return;
        if (this._revalidateAttempts >= this.PRICING_REVALIDATE_DELAYS.length) return;

        const delay = this.PRICING_REVALIDATE_DELAYS[this._revalidateAttempts];
        this._revalidateAttempts++;
        this._revalidateTimer = setTimeout(() => {
            this._revalidateTimer = null;
            this.revalidatePricing({ reason: 'backoff:' + reason });
        }, delay);
    },

    _cancelPricingRevalidation: function() {
        if (this._revalidateTimer && typeof clearTimeout !== 'undefined') {
            clearTimeout(this._revalidateTimer);
        }
        this._revalidateTimer = null;
    },

    /**
     * Re-read the cart for the sole purpose of recovering pricing (ERR-210).
     *
     * The old copy ended "Refresh to try again" and meant it literally: nothing
     * in the page ever tried again. The durability listeners (online, pageshow,
     * visibilitychange) already existed but replayed REMOVALS only.
     *
     * Returns whether pricing was recovered. A bare await that silently either
     * worked or did not is the habit this whole area exists to break.
     */
    async revalidatePricing(opts) {
        const where = (opts && opts.reason) || 'revalidate';
        if (typeof API === 'undefined') return false;
        if (this.hasServerPricing()) return true;
        if (this.pricingState === PRICING.SESSION_EXPIRED) return false;
        // A mutation already owns the next read; piling on would race it and burn
        // the stale-snapshot budget this change exists to stop leaking.
        if (this._pricingRevalidating || this.loading) return false;
        if (Object.keys(this._quantityInFlight || {}).length > 0) return false;
        if (Object.keys(this._quantityDebounceTimers || {}).length > 0) return false;

        this._pricingRevalidating = true;
        try {
            await this.loadFromServer();
        } catch (e) {
            DebugLog.error('Cart: pricing revalidation threw (' + where + '):', e);
        } finally {
            this._pricingRevalidating = false;
        }

        const recovered = !!this.hasServerPricing();
        DebugLog[recovered ? 'log' : 'warn']('Cart: pricing revalidation ' + where + ' — '
            + (recovered ? 'recovered' : 'still degraded (' + this.pricingState + ')'));
        // Paint either way: on success this clears the notice, and on the final
        // failure it is what finally shows it.
        this.updateUI();
        return recovered;
    },

    /**
     * Get cart subtotal - uses server summary when available
     * Returns estimate for display only when server unavailable
     */
    getSubtotal: function() {
        if (this.serverSummary && this.serverSummary.subtotal !== undefined) {
            return this.serverSummary.subtotal;
        }
        // DISPLAY ONLY estimate - never use for checkout
        // This is only for showing approximate cart value when offline
        return this.items.reduce((total, item) => {
            return total + (item.price * item.quantity);
        }, 0);
    },

    /**
     * Check if current prices are estimates (not server-verified)
     */
    isUsingEstimatedPrices: function() {
        return !this.hasServerPricing();
    },

    /**
     * Get total item count
     */
    getItemCount: function() {
        return this.items.reduce((count, item) => count + item.quantity, 0);
    },

    /**
     * Get shipping cost - uses server summary when available
     * Returns estimate for display only when server unavailable
     */
    getShipping: function() {
        if (this.serverSummary && this.serverSummary.shipping !== undefined) {
            return this.serverSummary.shipping;
        }
        // DISPLAY ONLY estimate via Shipping module
        if (typeof Shipping !== 'undefined') {
            return Shipping.calculate(this.items, this.getSubtotal()).fee;
        }
        // Ultimate fallback (North Island urban light rate)
        const threshold = typeof Config !== 'undefined' ? Config.getSetting('FREE_SHIPPING_THRESHOLD', 100) : 100;
        return this.getSubtotal() >= threshold ? 0 : 7;
    },

    /**
     * Get discount amount from applied coupon
     */
    getDiscount: function() {
        if (this.serverSummary && this.serverSummary.discount !== undefined) {
            return this.serverSummary.discount;
        }
        // Discount is calculated server-side for authenticated users
        // For guests, no discounts available (must login)
        return this.discountAmount || 0;
    },

    /**
     * Get cart total - uses server summary when available
     * Returns estimate for display only when server unavailable
     * SECURITY: Never use this for payment - backend calculates final total
     */
    getTotal: function() {
        if (this.serverSummary && this.serverSummary.total !== undefined) {
            return this.serverSummary.total;
        }
        // DISPLAY ONLY estimate - includes shipping estimate
        // SECURITY: Never use this for payment - backend calculates final total
        return this.getSubtotal() + this.getShipping() - this.getDiscount();
    },

    /**
     * Check if any cart items are out of stock
     */
    hasOutOfStockItems: function() {
        return false;
    },

    /**
     * Update UI to reflect cart state
     */
    updateUI: function() {
        if (typeof updateCartCount === 'function') {
            updateCartCount(this.getItemCount());
        }

        document.querySelectorAll('.cart-count, .cart-badge, #cart-count').forEach(el => {
            el.textContent = this.getItemCount();
            el.hidden = this.getItemCount() === 0;
        });

        const cartPage = document.querySelector('.cart-page');
        if (cartPage) {
            this.renderCartPage();
        }

        if (typeof CartDrawer !== 'undefined') CartDrawer.refresh();
        if (typeof ProductPage !== 'undefined') ProductPage.syncFreeShip();
    },

    /**
     * Render the loyalty message chip on the cart page (earn nudge or applied summary).
     * Hidden when the loyalty service couldn't be queried (no `message`).
     * Uses loyalty.message verbatim — do not interpolate from numeric fields.
     * The interactive redeem control (amount/Max/Apply/Remove) lives in cart-page.js.
     *
     * GUESTS (conversion handoff 2026-09-23 §5): the backend now populates
     * `loyalty` for guest carts too — `{guest: true, earn_on_this_order,
     * earn_value_dollars, welcome_bonus_points, redemption_rate, message}` —
     * where it used to be null. The message is still rendered verbatim; a guest
     * additionally gets the link that makes it actionable. It never blocks
     * checkout — it is a link, not a gate.
     */
    _renderLoyaltyChip: function() {
        this._fillLoyaltyChip(document.getElementById('cart-loyalty-chip'));
    },

    /**
     * The ONE writer of a loyalty chip's content (ERR-333): the cart page's
     * #cart-loyalty-chip and the drawer's #cart-drawer-loyalty both route here,
     * so the drawer can never say something the cart page would not.
     */
    _fillLoyaltyChip: function(chipEl) {
        if (!chipEl) return;
        const lo = this.loyalty;
        if (!lo || !lo.message) {
            chipEl.hidden = true;
            chipEl.textContent = '';
            return;
        }
        chipEl.textContent = lo.message;
        if (lo.guest === true) {
            const link = document.createElement('a');
            link.className = 'cart-summary__loyalty-link';
            link.href = '/account/login?tab=register&redirect=' + encodeURIComponent('/cart');
            link.textContent = 'Create a free account';
            chipEl.appendChild(document.createTextNode(' '));
            chipEl.appendChild(link);
        }
        chipEl.hidden = false;
    },

    /**
     * The cart's Shipping row (conversion handoff 2026-09-23 §3).
     *
     * It used to say "Calculated at checkout" and checkout then said "$7.00" —
     * the first time a shopper saw shipping was one step from paying. The cart
     * response already carries the figure. Rules, SERVER NUMBERS ONLY:
     *   qualifies                          → "Free"
     *   shipping > 0, is_shipping_estimate → "$7.00 · free over $100" (row label
     *                                        reads "Shipping (est.)"; ERR-305
     *                                        dropped "From" — the figure is now
     *                                        INSIDE the estimated total, and a
     *                                        total cannot contain a "from")
     *   shipping > 0, not an estimate      → "$7.00"
     *   anything else (absent, null, 0)    → "Calculated at checkout"
     * The threshold is the cart's own `free_shipping_threshold`; no local
     * constant. A 0 that is not "qualifies" is NOT printed as free — that
     * would be absence-read-as-zero (ERR-063 family).
     *
     * @param {object|null} summary  server cart summary
     * @param {boolean} serverQualifies
     * @returns {string}
     */
    _shippingRowText: function(summary, serverQualifies) {
        if (serverQualifies) return 'Free';
        const s = summary || {};
        const ship = typeof s.shipping === 'number' ? s.shipping : NaN;
        if (!(ship > 0)) return 'Calculated at checkout';
        const money = (n) => (typeof formatPrice === 'function' ? formatPrice(n) : '$' + Number(n).toFixed(2));
        if (s.is_shipping_estimate === false) return money(ship);
        const t = typeof s.free_shipping_threshold === 'number' && s.free_shipping_threshold > 0
            ? s.free_shipping_threshold : null;
        // "$100", not "$100.00", for a whole-dollar threshold — it is a headline.
        const tStr = t === null ? '' : (Number.isInteger(t) ? '$' + t : money(t));
        return money(ship) + (tStr ? ' · free over ' + tStr : '');
    },

    /**
     * Paint the Shipping row: its label ("Shipping (est.)" only while the
     * server calls the figure an estimate) and its value (_shippingRowText).
     */
    renderShippingRow: function() {
        const s = this.serverSummary || {};
        const qualifies = s.qualifies_for_free_shipping === true;
        const shipEl = document.getElementById('cart-shipping');
        if (shipEl) shipEl.textContent = this._shippingRowText(this.serverSummary, qualifies);
        const labelEl = document.getElementById('cart-shipping-label');
        if (labelEl) {
            labelEl.textContent = (!qualifies && s.shipping > 0 && s.is_shipping_estimate !== false)
                ? 'Shipping (est.)' : 'Shipping';
        }
    },

    /**
     * The cart's total row — ONE shipping figure, inside the total (ERR-305,
     * ad-clicks handoff §8.3 / FE master checklist item 4).
     *
     * The cart used to show "Total before shipping $48.99" and checkout then
     * showed a bigger number: a total that grows at checkout is a classic
     * reason to abandon. The server's cart summary already carries `total`
     * (subtotal + the urban shipping estimate − discount: 30.79 + 7 = 37.79,
     * measured 2026-10-05), so the row SHOWS that figure. Nothing is added up
     * here — the FE never computes a price.
     *
     *   server total + qualifies for free shipping → "Total"            (server)
     *   server total + shipping > 0, not estimate  → "Total"            (server)
     *   server total + shipping > 0, estimate      → "Estimated total"  (server)
     *   anything else (no server total, or the
     *   shipping figure is unknown / 0-not-free)   → "Total before shipping"
     *                                                = subtotal − discount (fallback)
     *
     * The last arm is the ERR-296 label, kept for a cart the server has not
     * priced (offline, first paint, a 5xx). `source` is written onto the row
     * as data-total-source so the partial state is LOUD, not silent.
     *
     * PURE. @param {object|null} summary  server cart summary
     * @param {number} beforeShipping  subtotal − discount (fallback figure)
     * @returns {{label:string, value:number, source:'server'|'fallback'}}
     */
    _totalRowModel: function(summary, beforeShipping) {
        const s = summary || {};
        const total = typeof s.total === 'number' && Number.isFinite(s.total) ? s.total : null;
        const ship = typeof s.shipping === 'number' && Number.isFinite(s.shipping) ? s.shipping : null;
        const fallback = { label: 'Total before shipping', value: beforeShipping, source: 'fallback' };
        if (total === null) return fallback;
        if (s.qualifies_for_free_shipping === true) return { label: 'Total', value: total, source: 'server' };
        if (!(ship > 0)) return fallback;
        return {
            label: s.is_shipping_estimate === false ? 'Total' : 'Estimated total',
            value: total,
            source: 'server',
        };
    },

    /** Paint the total row (and the mobile sticky bar's label) from _totalRowModel. */
    renderTotalRow: function(beforeShipping) {
        const model = this._totalRowModel(this.serverSummary, beforeShipping);
        const totalEl = document.getElementById('cart-total');
        if (totalEl) totalEl.textContent = formatPrice(model.value) + ' NZD';
        const labelEl = document.getElementById('cart-total-label');
        if (labelEl) labelEl.textContent = model.label;
        const rowEl = document.getElementById('cart-total-row');
        if (rowEl) rowEl.dataset.totalSource = model.source;
        const stickyLabel = document.getElementById('cart-sticky-label');
        if (stickyLabel) stickyLabel.textContent = model.label === 'Total before shipping' ? 'Before shipping' : model.label;
        return model;
    },

    /**
     * "Points to be earned: N points" (FE master checklist item 6, cart half;
     * ERR-305). The cart response's `loyalty.earn_on_this_order` arrives for
     * members AND guests (measured 2026-10-05: guest, $30.79 cart → 30). The
     * guest's "how to collect them" wording is NOT repeated here: the loyalty
     * chip (_renderLoyaltyChip) already prints `loyalty.message` verbatim. Absent / non-numeric ⇒ the block stays hidden with
     * data-points="absent" — never printed as 0 (absence-as-zero, ERR-063).
     */
    renderPointsEarn: function() {
        const box = document.getElementById('cart-points-earn');
        if (!box) return;
        const lo = this.loyalty || null;
        const n = lo && typeof lo.earn_on_this_order === 'number' && Number.isFinite(lo.earn_on_this_order)
            ? Math.floor(lo.earn_on_this_order) : null;
        if (n === null || n <= 0 || this.getItemCount() === 0) {
            box.hidden = true;
            box.dataset.points = n === null ? 'absent' : 'zero';
            return;
        }
        const valueEl = document.getElementById('cart-points-earn-value');
        if (valueEl) valueEl.textContent = n.toLocaleString('en-NZ') + (n === 1 ? ' point' : ' points');
        // The dollar value is its own line under the row: in one nowrap string
        // it ran out of the 340px summary (owner 2026-12-06).
        const worthEl = document.getElementById('cart-points-earn-worth');
        if (worthEl) {
            const dollars = lo.earn_value_dollars;
            const has = typeof dollars === 'number' && Number.isFinite(dollars) && dollars > 0;
            const money = has ? (typeof formatPrice === 'function' ? formatPrice(dollars) : '$' + dollars.toFixed(2)) : '';
            worthEl.textContent = has ? money + ' value toward your next order' : '';
            worthEl.hidden = !has;
        }
        box.dataset.points = String(n);
        box.hidden = false;
    },

    /**
     * Render cart page content
     */
    renderCartPage: function() {
        const cartItems = document.querySelector('.cart-items') || document.getElementById('cart-items');
        const cartEmpty = document.querySelector('.cart-empty') || document.getElementById('cart-empty');
        const cartLayout = document.querySelector('.cart-layout') || document.getElementById('cart-layout');
        const cartLoading = document.getElementById('cart-loading');
        const cartSummary = document.querySelector('.cart-summary');

        // Show loading skeleton only if loading AND localStorage had items
        // If localStorage is empty, show the empty state immediately rather than
        // blocking on a server round-trip (Render cold starts can take 10-30s)
        if (this.loading && this.items.length === 0 && cartLoading) {
            if (this._localStorageHadItems) {
                // localStorage had items — worth waiting for server to confirm
                cartLoading.hidden = false;
                if (cartLayout) cartLayout.hidden = true;
                if (cartEmpty) cartEmpty.hidden = true;
                return;
            }
            // localStorage was empty — show empty state instantly, server will
            // update the UI if it turns out a cookie-based guest cart exists
        }

        // Hide loading state
        if (cartLoading) cartLoading.hidden = true;

        // Add syncing indicator if loading with existing items
        if (cartLayout) {
            if (this.loading && this.items.length > 0) {
                cartLayout.classList.add('cart-layout--syncing');
            } else {
                cartLayout.classList.remove('cart-layout--syncing');
            }
        }

        if (this.items.length === 0) {
            if (cartLayout) cartLayout.hidden = true;
            if (cartEmpty) cartEmpty.hidden = false;
        } else {
            if (cartLayout) cartLayout.hidden = false;
            if (cartEmpty) cartEmpty.hidden = true;

            if (cartItems) {
                const self = this;
                cartItems.innerHTML = this.items.map(function(item) {
                    const escapedName = Security.escapeHtml((typeof ProductName !== 'undefined') ? ProductName.clean(item) : item.name);
                    const escapedBrand = Security.escapeHtml(item.brand || '');
                    const escapedSku = Security.escapeHtml(item.sku || '');
                    const itemKey = item.key || self.cartItemKey(item);
                    // The line's own cap (its stock, item 17).
                    const maxQty = self.maxQuantityFor(item);

                    let productLink;
                    if (item.canonical_url) {
                        try { productLink = new URL(item.canonical_url).pathname; }
                        catch (_) { productLink = item.canonical_url; }
                    } else if (item.slug) {
                        productLink = '/products/' + encodeURIComponent(item.slug) + '/' + encodeURIComponent(item.sku || '');
                    } else {
                        productLink = '/p/' + encodeURIComponent(item.sku || '');
                    }

                    return '\
                    <article class="cart-item" data-item-id="' + item.id + '" data-item-key="' + Security.escapeAttr(itemKey) + '" data-sku="' + Security.escapeAttr(item.sku || '') + '" data-quantity="' + Security.escapeAttr(String(item.quantity)) + '" data-max-quantity="' + maxQty + '">\
                        <div class="cart-item__image">\
                            ' + self.getItemImageHTML(item) + '\
                        </div>\
                        <div class="cart-item__details">\
                            ' + BrandSource.badgeHTML(item) + '\
                            <h3 class="cart-item__name">\
                                <a href="' + productLink + '">' + escapedName + '</a>\
                            </h3>\
                            ' + (escapedBrand ? '<p class="cart-item__brand">' + escapedBrand + '</p>' : '') + '\
                            ' + (escapedSku ? '<p class="cart-item__sku">SKU: ' + escapedSku + '</p>' : '') + '\
                            \
                            <p class="cart-item__price-mobile">' + self.unitPriceHtml(item) + '</p>\
                            ' + self.renderLinePackSuggestion(item) + '\
                        </div>\
                        <div class="cart-item__price">\
                            ' + self.unitPriceHtml(item) + '\
                        </div>\
                        <div class="cart-item__quantity">\
                            <div class="quantity-selector" data-item-id="' + item.id + '" data-item-key="' + Security.escapeAttr(itemKey) + '">\
                                <button type="button" class="quantity-selector__btn quantity-selector__btn--decrease" aria-label="Decrease quantity">\
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">\
                                        <line x1="5" y1="12" x2="19" y2="12"></line>\
                                    </svg>\
                                </button>\
                                <input type="number" class="quantity-selector__input" value="' + item.quantity + '" min="1" max="' + maxQty + '" aria-label="Quantity">\
                                <button type="button" class="quantity-selector__btn quantity-selector__btn--increase" aria-label="Increase quantity"' + (item.quantity >= maxQty ? ' disabled' : '') + '>\
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">\
                                        <line x1="12" y1="5" x2="12" y2="19"></line>\
                                        <line x1="5" y1="12" x2="19" y2="12"></line>\
                                    </svg>\
                                </button>\
                            </div>\
                        </div>\
                        <div class="cart-item__total">\
                            ' + self.lineTotalHtml(item) + '\
                        </div>\
                        <button type="button" class="cart-item__remove" aria-label="Remove ' + escapedName + '">\
                            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">\
                                <polyline points="3 6 5 6 21 6"></polyline>\
                                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>\
                            </svg>\
                        </button>\
                    </article>';
                }).join('');
                // Bind image error fallbacks (replaces inline onerror)
                this.bindImageFallbacks(cartItems);
                this.decorateVolumeNudges(cartItems);
                // Ex-GST under each unit price, business accounts only (ERR-296).
                if (typeof decorateExGst === 'function') decorateExGst(cartItems);
                this.renderMarginOffers(cartItems);
            }

            const subtotal = this.getSubtotal();
            const discount = this.getDiscount();
            // The pre-shipping figure. Shown only when the server's own total is
            // missing — see _totalRowModel (ERR-305).
            const cartTotal = subtotal - discount;
            const itemCount = this.getItemCount();

            const itemCountEl = document.getElementById('cart-item-count');
            const subtotalEl = document.getElementById('cart-subtotal');
            const gstEl = document.getElementById('cart-gst');

            if (itemCountEl) itemCountEl.textContent = this._itemsLabel(itemCount);
            if (subtotalEl) subtotalEl.textContent = formatPrice(subtotal);
            if (gstEl) gstEl.textContent = formatPrice(this.serverSummary?.gst_amount != null ? this.serverSummary.gst_amount : calculateGST(cartTotal));
            this.renderTotalRow(cartTotal);
            this.renderPointsEarn();

            // Savings / loyalty / business-account rows — one shared renderer.
            this._renderDiscountRows(discount);

            if (cartSummary) {
                const subtotalClassEl = cartSummary.querySelector('.cart-summary__subtotal');
                const totalClassEl = cartSummary.querySelector('.cart-summary__total-value');

                if (subtotalClassEl) subtotalClassEl.textContent = formatPrice(subtotal);
                if (totalClassEl) totalClassEl.textContent = formatPrice(cartTotal);
            }

            // Free shipping nudge + progress bar.
            // Backend cart summary now provides:
            //   free_shipping_message  — null on empty cart, or pre-formatted copy
            //   qualifies_for_free_shipping
            //   free_shipping_threshold / free_shipping_remaining
            // Render verbatim when present; fall back to local Shipping helper when not.
            const shippingMsgEl = document.getElementById('cart-shipping-message');
            const shippingBarEl = document.getElementById('cart-shipping-bar');
            const barFillEl = document.getElementById('shipping-bar-fill');

            // Shipping row. Only the SERVER may put a price in a money row: the
            // local Shipping.getSpendMore fallback below is a frontend threshold
            // calc, fine for nudge copy but never good enough to print. Unknown
            // shipping stays "Calculated at checkout" and is never shown as free.
            this.renderShippingRow();

            if (shippingMsgEl) {
                const summary = this.serverSummary || {};
                const hasServerNudge = summary.free_shipping_message !== undefined
                    && summary.free_shipping_threshold != null;

                if (hasServerNudge) {
                    // Compose a message ourselves when the backend provides
                    // numbers but no copy — keeps the nudge useful on every
                    // cart state.
                    // Item 23b (ERR-371): the server's message in BOTH states, as it
                    // is, and the tick only when the cart qualifies. The line now
                    // sits between the Shipping row and the total, where "you
                    // qualify" reads as the reason the Shipping row says Free.
                    let copy = summary.free_shipping_message || '';
                    if (!copy && !summary.qualifies_for_free_shipping
                        && typeof summary.free_shipping_remaining === 'number'
                        && summary.free_shipping_remaining > 0) {
                        const priceStr = (typeof formatPrice === 'function')
                            ? formatPrice(summary.free_shipping_remaining)
                            : '$' + summary.free_shipping_remaining.toFixed(2);
                        copy = 'Add ' + priceStr + ' more for FREE shipping';
                    }

                    if (copy) {
                        shippingMsgEl.querySelector('span').textContent = copy;
                        shippingMsgEl.className = 'cart-summary__shipping-message'
                            + (summary.qualifies_for_free_shipping ? ' cart-summary__shipping-message--success' : '');
                        shippingMsgEl.hidden = false;
                    } else {
                        shippingMsgEl.hidden = true;
                    }

                    if (shippingBarEl && barFillEl) {
                        if (summary.qualifies_for_free_shipping || !copy) {
                            shippingBarEl.hidden = true;
                        } else {
                            const threshold = summary.free_shipping_threshold;
                            // Prefer backend-derived progress: (threshold - remaining)/threshold.
                            // Fall back to subtotal/threshold for safety.
                            const pct = threshold > 0
                                ? (typeof summary.free_shipping_remaining === 'number'
                                    ? Math.min(Math.round(((threshold - summary.free_shipping_remaining) / threshold) * 100), 100)
                                    : Math.min(Math.round((subtotal / threshold) * 100), 100))
                                : 0;
                            barFillEl.style.width = Math.max(pct, 0) + '%';
                            barFillEl.className = 'shipping-bar__fill' + (pct >= 100 ? ' shipping-bar__fill--complete' : '');
                            shippingBarEl.hidden = false;
                        }
                    }
                } else {
                    // Fallback: local Shipping helper (server didn't return the nudge fields)
                    const spendMore = (typeof Shipping !== 'undefined') ? Shipping.getSpendMore(subtotal) : null;

                    if (spendMore && spendMore.qualifies) {
                        // NEVER a local "you qualify" (ERR-316 phase 5, owner 13 Oct).
                        // This branch runs exactly when the server sent no nudge
                        // fields — commonly no pricing at all — and the row above
                        // then reads "Calculated at checkout" under "Total before
                        // shipping". A green "You've qualified for FREE shipping!"
                        // from the hardcoded $100 beside that was a contradiction
                        // on screen, and a promise the server had not made. When
                        // the server DOES qualify the cart, the row says "Free".
                        shippingMsgEl.hidden = true;
                        if (shippingBarEl) shippingBarEl.hidden = true;
                    } else if (spendMore) {
                        const priceStr = (typeof formatPrice === 'function') ? formatPrice(spendMore.needed) : '$' + spendMore.needed.toFixed(2);
                        shippingMsgEl.querySelector('span').textContent = 'Add ' + priceStr + ' more for free shipping!';
                        shippingMsgEl.className = 'cart-summary__shipping-message';
                        shippingMsgEl.hidden = false;

                        if (shippingBarEl && barFillEl) {
                            const threshold = (typeof Config !== 'undefined') ? Config.getSetting('FREE_SHIPPING_THRESHOLD', 100) : 100;
                            const pct = Math.min(Math.round((subtotal / threshold) * 100), 100);
                            barFillEl.style.width = pct + '%';
                            barFillEl.className = 'shipping-bar__fill' + (pct >= 100 ? ' shipping-bar__fill--complete' : '');
                            shippingBarEl.hidden = false;
                        }
                    } else {
                        shippingMsgEl.hidden = true;
                        if (shippingBarEl) shippingBarEl.hidden = true;
                    }
                }
            }

            // Loyalty message chip (auth users only, null for guests / loyalty downtime)
            this._renderLoyaltyChip();
            // Refresh the interactive redeem control state from the latest cart
            if (typeof renderCartLoyaltyControl === 'function') {
                renderCartLoyaltyControl();
            }
            // Last: a pending re-price overrides every server-only row (item 14).
            this._paintSummaryPending();
            this._maybePrevalidate();

            // Disable checkout if cart has out-of-stock items
            const checkoutBtn = document.getElementById('checkout-btn');
            if (checkoutBtn) {
                checkoutBtn.classList.remove('btn--disabled');
                checkoutBtn.removeAttribute('aria-disabled');
                checkoutBtn.title = '';
            }
        }

        // Conversion signals (delivery estimate, trust badges, free-shipping
        // unlock with add-ons, guest cart-saved nudge). Fail-soft; hides on an
        // empty cart or when the backend omitted the fields.
        this.renderCartSignals();
    },

    /**
     * Per-line value-pack upsell chip (mobile-ux-audit-jul2026 §3c). Mirrors the
     * PDP's renderPackSuggestion guards: only renders when the line carries a
     * complete, sane `pack_suggestion_for_line` with a positive dollar saving.
     * Savings render as DOLLARS ONLY (value-pack convention, May 2026). One tap
     * on the swap button replaces the single line with the pack SKU (delegated
     * handler in _initCartSignalHandlers). Returns '' when not applicable.
     */
    renderLinePackSuggestion: function(item) {
        const ps = item && item.pack_suggestion_for_line;
        const savings = ps ? parseFloat(ps.savings_amount) : NaN;
        // ERR-376 (handoff 26 Oct, item 56): a line of 1 only. The swap adds ONE
        // pack in place of ONE single; on a line of 2+ it would silently drop
        // units, and "switch" to one set is not what a shopper buying three
        // blacks chose.
        if (!ps || typeof ps !== 'object' || !ps.sku || Number(item.quantity) !== 1
            || !Number.isFinite(savings) || savings <= 0) {
            return '';
        }
        const label = this.packChipLabel(ps, savings);
        return '<button type="button" class="cart-line-pack" data-pack-sku="'
            + Security.escapeAttr(ps.sku) + '" data-single-key="'
            + Security.escapeAttr(item.key || this.cartItemKey(item))
            + '" data-suggest-surface="pack_suggestion" data-sku="' + Security.escapeAttr(ps.sku)
            + '" data-track="cta_click" data-track-cta="pack_swap" data-track-location="cart">'
            + '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>'
            + '<span>' + Security.escapeHtml(label) + '</span>'
            + '</button>';
    },

    /**
     * The chip says WHAT it compares (item 56, ERR-376): the set and its price
     * against the singles it replaces — backend figures only
     * (`cartridge_count`, `pack_price`, `savings_amount`). "Save $X" alone hid
     * that the basis was the four singles. No "save up to", no "best value".
     * Missing count or price ⇒ the honest short form, never a guessed number.
     * PURE.
     */
    packChipLabel(ps, savings) {
        const n = Number(ps && ps.cartridge_count);
        const price = parseFloat(ps && ps.pack_price);
        const less = formatPrice(savings);
        if (Number.isInteger(n) && n > 1 && Number.isFinite(price) && price > 0) {
            return n + '-cartridge set ' + formatPrice(price) + ' — ' + less + ' less than the ' + n + ' singles';
        }
        return 'Value pack — ' + less + ' less than buying the singles';
    },

    /** "1 item" / "3 items" — the whole label, never a bare number (item 58, ERR-376). PURE. */
    _itemsLabel(n) {
        return n + ' item' + (n === 1 ? '' : 's');
    },

    /**
     * Render the cart conversion signals from this.serverCartMeta into their
     * fail-soft containers (mobile-ux-audit-jul2026 §4h/§6). Every block hides
     * itself when its data is absent or the cart is empty. Nothing here computes
     * a price — all figures are backend-provided.
     */
    renderCartSignals: function() {
        const meta = this.serverCartMeta || {};
        const hasItems = this.items.length > 0;

        // Delivery estimate — "Order by 12pm — arrives in X–Y days".
        const deliveryEl = document.getElementById('cart-delivery');
        if (deliveryEl) {
            const d = hasItems ? meta.delivery_estimate : null;
            const promise = d && (d.promise || d.label);
            if (promise) {
                deliveryEl.innerHTML =
                    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>'
                    + '<span>' + Security.escapeHtml(String(promise)) + '</span>';
                deliveryEl.hidden = false;
            } else {
                deliveryEl.hidden = true;
            }
        }

        // Same-day dispatch countdown (traffic-conversion-jul2026 §4) — the
        // urgency line right where the shopper decides to check out.
        //
        // renderCartSignals re-runs after EVERY cart mutation, so mount() must
        // stop the previous timer before starting a new one; it keys the handle
        // off the element itself so repeated calls can't stack intervals (which
        // would tick the number down several times a second). An empty cart
        // passes null and the element hides.
        const dispatchEl = document.getElementById('cart-dispatch-countdown');
        if (dispatchEl && typeof DispatchCountdown !== 'undefined') {
            DispatchCountdown.mount(dispatchEl, hasItems ? meta.delivery_estimate : null);
        }

        // Trust signals — guarantee / returns / shipping badges.
        const trustEl = document.getElementById('cart-trust-signals');
        if (trustEl) {
            const badges = hasItems ? this._trustBadgeList(meta.trust_signals) : [];
            if (badges.length) {
                trustEl.innerHTML = badges.map(function(text) {
                    return '<span class="cart-trust-badge">'
                        + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 12l2 2 4-4"/><path d="M12 3l7 4v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V7z"/></svg>'
                        + '<span>' + Security.escapeHtml(text) + '</span></span>';
                }).join('');
                trustEl.hidden = false;
            } else {
                trustEl.hidden = true;
            }
        }

        // Free-shipping unlock — "Add $X for free shipping" + cheap in-stock
        // add-ons that cross the gap. Supersedes the plain free-shipping nudge.
        this._renderFreeShipUnlock(hasItems ? meta.free_shipping_unlock : null);

        // Cart-saved-until nudge (guests, non-empty cart).
        const savedEl = document.getElementById('cart-saved-until');
        if (savedEl) {
            const days = this._daysUntil(hasItems ? meta.cart_saved_until : null);
            if (days && days > 0) {
                const noun = days === 1 ? 'day' : 'days';
                savedEl.textContent = 'Your cart is saved for ' + days + ' ' + noun + '.';
                savedEl.hidden = false;
            } else {
                savedEl.hidden = true;
            }
        }

        this._initCartSignalHandlers();
    },

    /**
     * Normalise the backend trust_signals object into a short list of badge
     * strings. Tolerant of shape: accepts {guarantee, returns, shipping, org}
     * as strings or {label}/{text}/{promise} objects; ignores anything else.
     * Caps at 3 to keep the mobile summary tidy.
     */
    _trustBadgeList: function(ts) {
        if (!ts || typeof ts !== 'object') return [];
        const pick = function(v) {
            if (!v) return null;
            if (typeof v === 'string') return v;
            if (typeof v === 'object') return v.label || v.text || v.promise || v.title || null;
            return null;
        };
        const out = [];
        ['guarantee', 'returns', 'shipping', 'shipping_promise', 'org'].forEach(function(k) {
            const s = pick(ts[k]);
            if (s && out.indexOf(s) === -1) out.push(s);
        });
        return out.slice(0, 3);
    },

    _renderFreeShipUnlock: function(unlock) {
        const el = document.getElementById('cart-free-ship-unlock');
        if (!el) return;
        const msgEl = document.getElementById('cart-shipping-message');

        const amountShort = unlock ? parseFloat(unlock.amount_short) : NaN;
        const suggestions = (unlock && Array.isArray(unlock.suggested_products))
            ? unlock.suggested_products.slice(0, 3) : [];

        if (!unlock || unlock.qualifies || !Number.isFinite(amountShort) || amountShort <= 0) {
            el.hidden = true;
            el.innerHTML = '';
            return; // leave the existing plain nudge in place
        }

        // ERR-371 (item 23b): the free-shipping line + bar now live INSIDE the
        // totals and stay there; this block keeps only its filler tiles. Its
        // own lead line repeats the totals' message, so it shows only when that
        // message is not on screen (no server nudge).
        const leadNeeded = !msgEl || msgEl.hidden;

        const chips = this.freeShipChipsHtml(suggestions, 'cart');

        el.innerHTML =
            (leadNeeded ? '<p class="cart-free-ship-unlock__lead">Add ' + Security.escapeHtml(formatPrice(amountShort)) + ' more for FREE shipping</p>' : '')
            + (chips ? '<div class="cart-addon-row">' + chips + '</div>' : '');
        el.hidden = false;
        this.bindImageFallbacks(el);
    },

    /**
     * The add confirmation where the cart drawer does NOT run — /cart,
     * /checkout, /payment (checklist item 29, ERR-371; owner 2026-10-24: keep
     * the drawer everywhere else, it already carries View cart + Checkout).
     * Adds the next step and one free-shipping line to the plain toast:
     *   - the actions that lead somewhere from THIS page (Checkout on /cart;
     *     View cart on /checkout and /payment);
     *   - `summary.free_shipping_message`, or "Free shipping unlocked" when
     *     `qualifies_for_free_shipping` — from the cart re-read addItem has
     *     just done (loadFromServer), never computed here.
     * 6 seconds, dismissible (the toast's own ×). Placement is components.css's
     * (top on phones, top-right on /cart: never over an Add).
     */
    _addedToast: function(product) {
        const toast = showToast(product.name + ' added to cart', 'success', 6000);
        if (!toast || typeof toast.querySelector !== 'function') return toast;
        const path = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';
        const onCart = /^\/(html\/)?cart(\/|$|\.html)/.test(path);
        const actions = onCart
            ? [{ label: 'Checkout', href: '/checkout' }]
            : [{ label: 'View cart', href: '/cart' }];
        const s = this.serverSummary || {};
        const ship = s.qualifies_for_free_shipping === true
            ? 'Free shipping unlocked'
            : (typeof s.free_shipping_message === 'string' ? s.free_shipping_message.trim() : '');
        const extra = document.createElement('div');
        extra.className = 'toast__next';
        extra.innerHTML = (ship ? '<p class="toast__ship">' + Security.escapeHtml(ship) + '</p>' : '')
            + '<p class="toast__actions">' + actions.map(function(a) {
                return '<a class="toast__action" href="' + Security.escapeAttr(a.href) + '">' + Security.escapeHtml(a.label) + '</a>';
            }).join('') + '</p>';
        const msg = toast.querySelector('.toast__message');
        if (msg && msg.parentNode) msg.parentNode.insertBefore(extra, msg.nextSibling);
        else toast.appendChild(extra);
        return toast;
    },

    /**
     * The free-shipping filler tiles (`free_shipping_unlock.suggested_products`,
     * at most 3), as HTML. ONE builder for the cart page and the cart drawer
     * (checklist item 23c, ERR-371). Prices are the server's retail_price.
     * @param {Array} suggestions  already sliced to the 3 shown
     * @param {string} location    data-track-location ('cart' | 'drawer')
     */
    freeShipChipsHtml: function(suggestions, location) {
        const self = this;
        return (Array.isArray(suggestions) ? suggestions : []).map(function(p) {
            const href = self._suggestedProductHref(p);
            const img = self._suggestedProductImage(p);
            const price = (p.retail_price != null) ? formatPrice(parseFloat(p.retail_price)) : '';
            return '<a class="cart-addon" href="' + Security.escapeAttr(href) + '" data-suggest-surface="free_shipping_unlock" data-sku="' + Security.escapeAttr(p.sku || '') + '" data-track="cta_click" data-track-cta="free_ship_addon" data-track-location="' + Security.escapeAttr(location || 'cart') + '">'
                + img
                + '<span class="cart-addon__name">' + Security.escapeHtml(((typeof ProductName !== 'undefined') ? ProductName.clean(p) : p.name) || p.sku || '') + '</span>'
                + (price ? '<span class="cart-addon__price">' + Security.escapeHtml(price) + '</span>' : '')
                + '</a>';
        }).join('');
    },

    _suggestedProductHref: function(p) {
        if (p.canonical_url) {
            try { return new URL(p.canonical_url).pathname; } catch (_) { return p.canonical_url; }
        }
        if (p.slug) return '/products/' + encodeURIComponent(p.slug) + '/' + encodeURIComponent(p.sku || '');
        return '/p/' + encodeURIComponent(p.sku || '');
    },

    _suggestedProductImage: function(p) {
        // Prefer the backend's optimized thumbnail (mobile-ux-audit-jul2026 §6);
        // fall back to a hand-built optimized URL, then the placeholder path.
        let raw = p.image_thumbnail_url
            || (p.image_url && typeof optimizedImageUrl === 'function' ? optimizedImageUrl(p.image_url, 96) : p.image_url)
            || '';
        if (!raw) return '<span class="cart-addon__img cart-addon__img--empty" aria-hidden="true"></span>';
        const src = (typeof Security !== 'undefined' && Security.sanitizeUrl) ? Security.sanitizeUrl(raw) : raw;
        const rawFallback = (typeof storageUrlRaw === 'function' && p.image_url) ? storageUrlRaw(p.image_url) : '';
        return '<img class="cart-addon__img" src="' + Security.escapeAttr(src) + '"'
            + (rawFallback ? ' data-raw-src="' + Security.escapeAttr(rawFallback) + '"' : '')
            + ' alt="" width="40" height="40" loading="lazy" decoding="async">';
    },

    /** Whole days from now until an ISO date, or null if invalid/past. */
    _daysUntil: function(iso) {
        if (!iso) return null;
        const then = new Date(iso).getTime();
        if (!Number.isFinite(then)) return null;
        const diff = then - Date.now();
        if (diff <= 0) return null;
        return Math.ceil(diff / (24 * 60 * 60 * 1000));
    },

    /**
     * Delegated click handlers for the signal CTAs. Idempotent — bound once via
     * a guard flag so repeated renderCartPage() calls don't stack listeners.
     * The pack-swap removes the single line then adds the pack SKU (qty 1),
     * reusing the existing Cart mutation methods so all server/localStorage
     * plumbing and re-render happen normally.
     */
    _initCartSignalHandlers: function() {
        if (this._cartSignalHandlersBound) return;
        this._cartSignalHandlersBound = true;
        const self = this;
        const container = document.getElementById('cart-items');
        if (!container) return;
        container.addEventListener('click', function(e) {
            const btn = e.target.closest('.cart-line-pack');
            if (!btn) return;
            e.preventDefault();
            const packSku = btn.getAttribute('data-pack-sku');
            const singleKey = btn.getAttribute('data-single-key');
            if (!packSku) return;
            btn.disabled = true;
            self._swapLineForPack(singleKey, packSku).catch(function(err) {
                DebugLog.error('Pack swap failed:', err);
                btn.disabled = false;
                if (typeof showToast === 'function') showToast('Could not switch to the value pack. Please try again.', 'error');
            });
        });
    },

    async _swapLineForPack(singleKey, packSku) {
        // Resolve the pack product from its SKU, add it, then drop the single.
        // Order matters: add first so a failed lookup leaves the cart intact.
        if (typeof API === 'undefined' || typeof API.getProduct !== 'function') {
            throw new Error('product lookup unavailable');
        }
        const res = await API.getProduct(packSku);
        const product = (res && res.ok && res.data) ? res.data : null;
        if (!product || !product.id) throw new Error('pack product not found');
        await this.addItem({
            id: product.id,
            name: product.name,
            price: product.retail_price,
            sku: product.sku || packSku,
            slug: product.slug || '',
            brand: (product.brand && product.brand.name) || '',
            color: product.color || '',
            color_hex: product.color_hex || null,
            image: (typeof storageUrl === 'function' ? storageUrl(product.image_url) : product.image_url) || '',
            quantity: 1,
            source: 'core',
            product_source: product.source || null
        });
        const single = this.items.find(function(i) { return (i.key || '') === singleKey; });
        if (single) {
            // Never drop units (item 56): the chip only shows on a line of 1,
            // but the line can have grown since it was painted — take ONE.
            const key = single.key || this.cartItemKey(single);
            const qty = Number(single.quantity) || 1;
            if (qty > 1) await this.updateQuantity(key, qty - 1);
            else await this.removeItem(key);
        }
        if (typeof showToast === 'function') showToast('Switched to the value pack.', 'success');
    }
};

/**
 * "Email me a copy of my cart if I don't finish" — the guest cart reminder
 * opt-in (conversion handoff 2026-09-23 §6a.1; switched on and added to /cart
 * by ERR-302, ad-clicks-to-orders handoff §4).
 *
 * ONE owner for both surfaces: /cart (its own email field) and /checkout (the
 * order email field). It lives here because cart.js is the one script both
 * pages load.
 *
 * - NZ UEMA: express consent. The box ships UNTICKED and the call carries
 *   `consent: true` only after the shopper ticks it. Nothing is sent unticked.
 * - Guests only, decided AFTER Auth has restored its session — a signed-in
 *   shopper must never see a guest consent box flash and vanish.
 * - Sends on box change and on email blur, once per address, only when ticked
 *   and the address is valid. `API.guestContact` takes the body id and the
 *   X-Guest-Session header from the same store, so the backend's
 *   GUEST_SESSION_MISMATCH cannot happen by construction; a thrown 400 or a
 *   RATE_LIMITED envelope still lands in "failed".
 * - LOUD fail-soft: the outcome is told to the shopper (aria-live status) and
 *   written to `data-guest-contact="sent|failed"` on the root for probes. A
 *   failure never blocks the cart or checkout.
 */
const GuestCartEmail = {
    SENT_COPY: (email) => `We'll email a copy of this cart to ${email} if you don't finish. Every email has an unsubscribe link.`,
    FAILED_COPY: "We couldn't save that just now. Your cart is unaffected. Try again, or carry on to checkout.",
    NEED_EMAIL_COPY: 'Enter your email address to get the copy.',
    WITHDRAWN_COPY: "Done. We won't email you about this cart.",
    WITHDRAW_FAILED_COPY: "We couldn't remove your address just now, so a reminder may still be sent. Tick and untick the box to try again, or use the unsubscribe link in the email.",

    enabled() {
        return typeof Config !== 'undefined' && !!Config.DARK_FEATURES && Config.DARK_FEATURES.guestCartEmail === true;
    },

    /**
     * @param {{root: Element, box: HTMLInputElement, email: HTMLInputElement, status?: Element}} els
     * @returns {Promise<{bound: boolean, reason?: string}>}
     */
    bind(els) {
        const { root, box, email, status } = els || {};
        if (!this.enabled()) return Promise.resolve({ bound: false, reason: 'flag-off' });
        if (!root || !box || !email) return Promise.resolve({ bound: false, reason: 'no-markup' });
        const ready = (typeof Auth !== 'undefined' && Auth.readyPromise && typeof Auth.readyPromise.then === 'function')
            ? Auth.readyPromise.then(() => {}, () => {}) : Promise.resolve();
        return ready.then(() => {
            if (typeof Auth !== 'undefined' && typeof Auth.isAuthenticated === 'function' && Auth.isAuthenticated()) {
                return { bound: false, reason: 'signed-in' };
            }
            this._wire(root, box, email, status || null);
            return { bound: true };
        });
    },

    _wire(root, box, email, status) {
        const say = (text) => { if (status) { status.textContent = text; status.hidden = !text; } };
        let sentFor = null;
        const sync = async (ticked, value, valid) => {
            if (!ticked) {
                if (!sentFor) { say(''); return; }
                // Untick after a send WITHDRAWS it server-side (BF-099). Until
                // the server says ok, the address is still on file — say so.
                let ok = false;
                try {
                    const resp = await API.withdrawGuestContact();
                    ok = !!(resp && resp.ok);
                } catch (_) { ok = false; }
                root.dataset.guestContact = ok ? 'withdrawn' : 'withdraw-failed';
                if (ok) sentFor = null;
                say(ok ? this.WITHDRAWN_COPY : this.WITHDRAW_FAILED_COPY);
                return;
            }
            if (!value || !valid) { say(this.NEED_EMAIL_COPY); return; }
            if (value === sentFor) { say(this.SENT_COPY(value)); return; }
            sentFor = value;
            let ok = false;
            try {
                const resp = await API.guestContact(value);
                ok = !!(resp && resp.ok);
            } catch (_) { ok = false; }
            root.dataset.guestContact = ok ? 'sent' : 'failed';
            if (!ok) sentFor = null;
            say(ok ? this.SENT_COPY(value) : this.FAILED_COPY);
        };
        // One request at a time, in event order, each with the box and the
        // address AS THEY WERE AT THAT EVENT: a fast tick → untick must send
        // the opt-in and then the withdrawal, never the reverse or neither.
        let queue = Promise.resolve();
        const send = () => {
            const ticked = box.checked;
            const value = (email.value || '').trim();
            const valid = email.checkValidity();
            const run = () => sync(ticked, value, valid);
            return (queue = queue.then(run, run));
        };
        box.checked = false;
        root.hidden = false;
        email.addEventListener('blur', send);
        box.addEventListener('change', send);
    },
};
if (typeof window !== 'undefined') window.GuestCartEmail = GuestCartEmail;

// Initialize cart when DOM is ready
document.addEventListener('DOMContentLoaded', function() {
    Cart.init();
});
