'use strict';
// Pins the Dec 2026 storefront CSS audit fixes (contrast + tap targets).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = (f) => fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'css', f), 'utf8');
const BASE = css('base.css'), LAYOUT = css('layout.css'), SEARCH = css('search.css'), PAGES = css('pages.css'), COMP = css('components.css');

test('item 1: --color-text-muted is steel-500 on light; footer small print stays steel-400 (dark surface)', () => {
    assert.match(BASE, /:root\s*\{[\s\S]*?--color-text-muted:\s*var\(--steel-500\);/);
    assert.match(PAGES, /\.footer-brand__disambiguation\s*\{\s*color:\s*var\(--steel-400\)/);
    assert.match(PAGES, /\.product-info__sku\s*\{[^}]*color:\s*var\(--steel-500\)/);
    assert.match(LAYOUT, /\.search-form--nav \.search-form__input::placeholder\s*\{\s*color:\s*var\(--steel-500\)/);
});

test('item 2: search pagination buttons are at least 44px, also under 640px', () => {
    const m = SEARCH.match(/@media \(max-width: 640px\)\s*\{[\s\S]*?\.search-pagination \.pagination__btn\s*\{([^}]*)\}/g);
    assert.ok(m, 'mobile pagination rule present');
    assert.match(m[m.length - 1], /min-width:\s*44px;\s*height:\s*44px/);
    assert.match(SEARCH, /\.search-pagination \.pagination__btn\s*\{[^}]*min-width:\s*44px;\s*height:\s*44px/);
});

test('item 4: value-strip close control is 44px', () => {
    assert.match(LAYOUT, /@media \(pointer: coarse\), \(max-width: 768px\) \{\n    \.value-strip__close \{ width: 44px; height: 44px; \}/);
    assert.match(LAYOUT, /\.value-strip__close \{\n    flex: 0 0 auto;\n    width: 32px;\n    height: 32px;/); // desktop strip unchanged
});

test('item 9: skip-link keeps white text on hover/focus', () => {
    assert.match(BASE, /\.skip-link:hover,\s*\.skip-link:focus\s*\{\s*color:\s*var\(--color-text-inverse\)/);
});

test('item 10: desktop nav links are white, mobile drawer base rule unchanged', () => {
    assert.match(LAYOUT, /\.nav-menu__link\s*\{[^}]*color:\s*var\(--steel-200\)/);
    assert.match(LAYOUT, /@media \(min-width: 1100px\)\s*\{[\s\S]*?\.nav-menu__link\s*\{[^}]*color:\s*var\(--color-text-inverse\)/);
});
test('product-card SKU text uses steel-500 (AA on white; customers reorder by SKU)', () => {
  assert.match(css('components.css'), /\.product-card__sku \{[^}]*color: var\(--steel-500\);/);
});
test('outline button hover text is brand-dark on the light-blue hover fill', () => {
  assert.match(css('components.css'), /\.btn--outline:hover \{\n    border-color: var\(--color-primary\);\n    color: var\(--color-primary-dark\);/);
});

// ── Dec 2026 viewport sweep: touch targets (44x44) ────────────────────────
const CART = css('cart-checkout.css');
const rule = (src, sel) => { const m = src.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')); return m ? m[1] : ''; };

test('sweep 1: value-strip links fill the 44px strip on touch (were 31px bare anchors)', () => {
    const at = LAYOUT.indexOf('@media (pointer: coarse), (max-width: 768px) {\n    .value-strip__list');
    assert.ok(at > LAYOUT.indexOf('.value-strip__item a:hover') - 600, 'touch rule present, after the 7px-padding rule');
    assert.match(LAYOUT.slice(at, at + 400), /\.value-strip__item a\s*\{[^}]*display:\s*inline-flex;[^}]*min-height:\s*44px/);
});

test('sweep 2: coarse qty buttons cannot be squeezed below 44px by the input', () => {
    assert.match(COMP, /\.product-card__qty-btn \{ width: 44px; min-height: 44px; flex: 0 0 44px; \}/);
    assert.match(COMP, /\.product-card__buy \.product-card__qty-input \{[^}]*min-width:\s*0/);
});

test('sweep 3: brands mega links reach 44 wide; logo link keeps a box before its image loads', () => {
    assert.match(PAGES, /@media \(pointer: coarse\), \(max-width: 1099\.98px\) \{\s*[^{]*\.brands-mega__card-link,\s*\.brands-mega__logo-link \{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px/);
});

test('sweep 4: cart "continue shopping" is 44px on touch (the scoped 36px rule no longer wins)', () => {
    assert.match(CART, /@media \(pointer: coarse\), \(max-width: 768px\) \{\s*\.cart-page__header \.cart-actions__continue \{ min-height: 44px; \}/);
});

test('sweep 5: PDP badge-help and reviews link are 44px hit boxes with the line box kept', () => {
    assert.match(PAGES, /\.product-info__badge-help,\s*\.pay-reassurance a \{\s*display:\s*inline-block;\s*padding:\s*13px 0;\s*margin-top:\s*-13px;\s*margin-bottom:\s*-13px/);
    assert.match(PAGES, /\.product-promise__reviews \{\s*display:\s*inline-flex;\s*align-items:\s*center;\s*padding:\s*13px 0;\s*margin:\s*-13px 0;/);
});

test('sweep 6: /rewards value-page__link is a standalone action, 44px (not an inline-in-text link)', () => {
    assert.match(PAGES, /\.value-page__link \{\s*display:\s*inline-flex;\s*align-items:\s*center;\s*min-height:\s*44px;/);
});

test('sweep 7: phone header mark has a 44px hit box without moving layout', () => {
    assert.match(PAGES, /@media \(max-width: 767\.98px\) \{[^@]*\.header-lead__logo \{\s*padding:\s*2px;\s*margin:\s*-2px;/);
    assert.match(LAYOUT, /\.header-lead__logo \.logo__icon \{ height: 40px; \}/);
});

test('sweep 9: sticky bars stay lifted over the consent banner; the Google badge yields to the visible checkout bar', () => {
    assert.match(COMP, /body\.has-consent-banner \.cart-sticky-bar,\s*body\.has-consent-banner \.sticky-atc \{\s*bottom:\s*var\(--consent-banner-height, 0px\);/);
    assert.match(CART, /body:has\(\.cart-sticky-bar\.is-visible\) #google-reviews-badge \{ display: none !important; \}/);
});
