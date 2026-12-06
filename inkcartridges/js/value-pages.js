/**
 * VALUE-PAGES.JS — /rewards, /bulk-pricing
 * ========================================
 * The explainer pages from the conversion handoff (2026-09-23 §4.3),
 * linked from the value strip and, later, from the Ads account as sitelinks.
 *
 * EVERY FACT IS RENDERED FROM `GET /api/site/value-props` (ValueProps, in
 * utils.js). The HTML carries headings and a loading line and no numbers, so
 * the day the programme changes these pages change with it. If the read fails
 * the page says so in words — it never falls back to remembered terms.
 *
 * Copy rules (handoff §4, pinned by tests/conversion-fixes-sep2026.test.js):
 *   - no "save up to", "lowest", "best", "cheapest";
 *   - `max_discount_percent` is never printed.
 *
 * /value-packs was a third page here until 2026-12-06 (ERR-415, owner: the
 * page is redundant). It now redirects to /shop.
 */
'use strict';

const ValuePages = {
    /** Plain money for headline figures: "$100", "$1", "$0.50". */
    money(n) {
        const v = Number(n);
        if (!Number.isFinite(v)) return '';
        return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
    },

    unavailable(el) {
        el.innerHTML = '<p class="value-page__error">We couldn\'t load the current details just now. '
            + 'Please refresh the page, or call <a href="tel:+64274740115">027 474 0115</a>.</p>';
    },

    /** Loyalty facts as a list. Pure: returns HTML for a normalised loyalty object. */
    rewardsHtml(lo) {
        const esc = Security.escapeHtml;
        const perDollarOff = lo.pointsPerDollarOff;
        const items = [
            `<li><strong>Earn:</strong> ${esc(String(lo.pointsPerDollar))} point${lo.pointsPerDollar === 1 ? '' : 's'} for every $1 you spend on goods. Shipping doesn't earn points.</li>`,
            `<li><strong>Spend:</strong> ${esc(String(perDollarOff))} points = $1 off a future order, applied at checkout.</li>`,
        ];
        if (lo.welcomeBonus) {
            items.push(`<li><strong>Welcome:</strong> new accounts get ${esc(lo.welcomeBonus.toLocaleString('en-NZ'))} points.</li>`);
        }
        items.push('<li><strong>Ordered as a guest?</strong> Create a free account with the same email and the points from those orders are added when you first sign in.</li>');
        return (lo.headline ? `<p class="value-page__lead">${esc(lo.headline)}</p>` : '')
            + `<ul class="value-page__list">${items.join('')}</ul>`
            + (lo.detail ? `<p class="value-page__detail">${esc(lo.detail)}</p>` : '');
    },

    /**
     * The tier ladder as a table: one row per price band, listing that band's
     * own breaks in order ("3+ 4% off · 4+ 5% off · 7+ 8% off"). Not a grid
     * of quantity columns: a band with no rung at 5 still gives its 4+ rate
     * at 5, and a "—" in that cell would read as "no discount". Pure;
     * `tiers` is value-props `volume_pricing.tiers`.
     */
    tiersTableHtml(tiers) {
        const esc = Security.escapeHtml;
        const rows = (Array.isArray(tiers) ? tiers : []).filter(t =>
            t && Number.isFinite(Number(t.min_price)) && Number.isFinite(Number(t.min_quantity)) && Number.isFinite(Number(t.discount_percent)));
        if (!rows.length) return '';
        const bandKey = (t) => `${Number(t.min_price)}|${t.max_price == null ? '' : Number(t.max_price)}`;
        const bands = [];
        const byBand = new Map();
        for (const t of rows) {
            const k = bandKey(t);
            if (!byBand.has(k)) { byBand.set(k, []); bands.push(t); }
            byBand.get(k).push(t);
        }
        bands.sort((a, b) => Number(a.min_price) - Number(b.min_price));
        const bandLabel = (t) => (t.max_price == null
            ? `${this.money(t.min_price)} and over`
            : `${this.money(t.min_price)} – ${this.money(t.max_price)}`);
        const pct = (p) => `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
        const body = bands.map(b => {
            const breaks = byBand.get(bandKey(b))
                .slice()
                .sort((x, y) => Number(x.min_quantity) - Number(y.min_quantity))
                .map(t => `${Number(t.min_quantity)}+ ${pct(Number(t.discount_percent))} off`)
                .join(' · ');
            return `<tr><th scope="row">${esc(bandLabel(b))}</th><td>${esc(breaks)}</td></tr>`;
        }).join('');
        return '<table class="value-page__table"><caption>Price breaks when you buy more of the same cartridge</caption>'
            + '<thead><tr><th scope="col">Price of one cartridge</th><th scope="col">Buy this many, pay this much less each</th></tr></thead>'
            + `<tbody>${body}</tbody></table>`;
    },

    async renderRewards(facts, data) {
        const lo = ValueProps.loyalty(data);
        if (!lo) { this.unavailable(facts); return; }
        facts.innerHTML = this.rewardsHtml(lo);
    },

    async renderBulk(facts, data) {
        const vol = ValueProps.volume(data);
        if (!vol) { this.unavailable(facts); return; }
        const esc = Security.escapeHtml;
        // The page h1 already IS the headline here; don't print it twice.
        const h1 = document.querySelector('.value-page__title');
        const dup = h1 && vol.headline && h1.textContent.trim().toLowerCase() === vol.headline.trim().toLowerCase();
        facts.innerHTML = (vol.headline && !dup ? `<p class="value-page__lead">${esc(vol.headline)}</p>` : '')
            + (vol.detail ? `<p class="value-page__detail">${esc(vol.detail)}</p>` : '')
            + '<p class="value-page__note">The table is the general rule. Each product shows its own price at every quantity on its page and in your cart — '
            + 'on some products the drop is smaller than the table, and that product price is the one you pay.</p>';
        const wrap = document.getElementById('value-page-tiers');
        const table = this.tiersTableHtml(vol.tiers);
        if (wrap && table) { wrap.innerHTML = table; wrap.hidden = false; }
    },

    async init() {
        const root = document.querySelector('[data-value-page]');
        const facts = document.getElementById('value-page-facts');
        if (!root || !facts || typeof ValueProps === 'undefined') return;
        const res = await ValueProps.load();
        const kind = root.getAttribute('data-value-page');
        if (!res.ok) { this.unavailable(facts); return; }
        if (kind === 'rewards') return this.renderRewards(facts, res.data);
        if (kind === 'bulk-pricing') return this.renderBulk(facts, res.data);
    },
};

if (typeof module !== 'undefined' && module.exports) module.exports = { ValuePages };
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    window.ValuePages = ValuePages;
    document.addEventListener('DOMContentLoaded', () => { ValuePages.init(); });
}
