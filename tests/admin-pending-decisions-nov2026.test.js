/**
 * Admin pending audit decisions (30 Nov 2026), items 1, 2, 5 and 6.
 *
 *  1. "New Order" creates through POST /api/admin/quick-orders (the backend's
 *     one atomic, audit-logged order path for phone / walk-in sales). The old
 *     AdminAPI.createOrder posted to /api/admin/orders, which has no POST route.
 *  2. Deleting an order is owner-only on the backend (both doors are
 *     super_admin), so the delete controls and "New Order" render only for the
 *     owner, and the backend's `owner_only` reason has copy.
 *  5. The bulk-by-prefix toast reports linked pairs AND refused pairs with the
 *     backend's §8 reasons.
 *  6. The Promotions page writes the Google Merchant Center promotion fields
 *     the backend schema takes (it used to post coupon fields the schema
 *     stripped, so every save failed). PAGE_PAYLOAD below is byte-for-byte the
 *     payload the backend's __tests__/admin-promotions-contract.test.js pins.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(path.resolve(__dirname, '..'), 'inkcartridges', 'js', 'admin');
const read = (p) => fs.readFileSync(path.join(ADMIN, p), 'utf8');
const ordersJs = read('pages/orders.js');
const apiJs = read('api.js');
const productsJs = read('pages/products.js');
const load = (p) => import('file://' + path.join(ADMIN, p));

// Admin rebuild 2026-12-21 (ERR-422): the Orders drawer was a thin copy of the Quick
// orders form on the same POST /api/admin/quick-orders. "New Order" now opens that form.
const quickOrderJs = read('pages/quick-order.js');

test('item 1: New Order opens the ONE quick-order form (the duplicate drawer is gone)', () => {
  assert.doesNotMatch(ordersJs, /function openCreateOrderDrawer/);
  assert.doesNotMatch(ordersJs, /AdminAPI\.createQuickOrder\(/);
  assert.match(ordersJs, /window\.location\.hash = 'quick-order\?new=1'/);
  assert.match(quickOrderJs, /\[\?&\]new=1/);
  assert.match(quickOrderJs, /AdminAPI\.createQuickOrder\(/);
  assert.doesNotMatch(ordersJs, /AdminAPI\.createOrder\(/);
});

test('item 1: AdminAPI no longer posts to the non-existent POST /api/admin/orders', () => {
  assert.doesNotMatch(apiJs, /async createOrder\(/);
  assert.doesNotMatch(apiJs, /post\(\s*['"`]\/api\/admin\/orders['"`]/);
  assert.match(apiJs, /\/api\/admin\/quick-orders/);
});

test('item 2: delete controls and New Order render only for the owner', () => {
  assert.match(ordersJs, /const ownerMayDelete = AdminAuth\.isOwner\(\);/);
  assert.match(ordersJs, /if \(ownerMayDelete && right\.deletable\)/);
  assert.match(ordersJs, /AdminAuth\.isOwner\(\) \? `<button[^`]*data-bulk="delete"/);
  assert.match(ordersJs, /AdminAuth\.isOwner\(\) \? `<button[^`]*id="create-order-btn"/);
  assert.match(ordersJs, /querySelector\('\[data-bulk="delete"\]'\)\?\.addEventListener/);
  assert.match(ordersJs, /querySelector\('#create-order-btn'\)\?\.addEventListener/);
});

test('item 2: the backend owner_only reason has its own copy', async () => {
  const { BLOCK_REASON, blockedReasonCopy, orderDeleteRight } = await load('utils/order-deletability.js');
  assert.equal(BLOCK_REASON.OWNER_ONLY, 'owner_only');
  assert.equal(blockedReasonCopy('owner_only'), 'Only the owner can delete orders.');
  const right = orderDeleteRight({ id: 'o1', status: 'cancelled', deletable: false, delete_method: null, delete_blocked_reason: 'owner_only' });
  assert.equal(right.deletable, false);
  assert.equal(right.reason, 'owner_only');
});

test('item 5: bulk-by-prefix toast reports linked and refused pairs with reasons', async () => {
  const { describeBulkCompatResult } = await load('utils/compat-bulk-result.js');
  assert.deepEqual({ ...describeBulkCompatResult({ products: ['A1', 'A2'], linked: 3, already_linked: 1, refused: [] }, 'A') }, {
    type: 'success', text: 'Prefix “A”: linked 3 new pairs across 2 variants, 1 already linked.',
  });
  const r = describeBulkCompatResult({
    products: ['A1'], linked: 0, already_linked: 0,
    refused: [
      { sku: 'A1', printer_id: 'p1', printer_name: 'HP DeskJet 2620', reason: 'suppressed' },
      { sku: 'A1', printer_id: 'p2', reason: 'type' },
      { sku: 'A1', printer_id: 'p3', printer_name: 'X', reason: 'brand_new' },
    ],
  }, 'A');
  assert.equal(r.type, 'warning');
  assert.equal(r.text, 'Prefix “A”: linked 0 new pairs across 1 variant. 3 refused: '
    + 'A1 → HP DeskJet 2620 (on the do-not-link list); A1 → p2 (wrong printer type for this cartridge); A1 → X (brand_new).');
  const many = describeBulkCompatResult({ linked: 1, refused: Array.from({ length: 7 }, (_, i) => ({ sku: 'S', printer_id: `p${i}`, reason: 'cross_brand' })) }, 'S');
  assert.match(many.text, /^Prefix “S”: linked 1 new pair\. 7 refused: /);
  assert.match(many.text, /; \+2 more\.$/);
});

test('item 5: products.js shows that toast instead of a blanket "Applied"', () => {
  assert.match(productsJs, /import \{ describeBulkCompatResult \} from '\.\.\/utils\/compat-bulk-result\.js';/);
  assert.match(productsJs, /describeBulkCompatResult\(result, skuPrefix\)/);
  assert.doesNotMatch(productsJs, /Applied to all variants with prefix/);
});

// ---- item 6: Promotions page ↔ /api/admin/promotions (GMC schema) ----
const PAGE_PAYLOAD = {
  promotion_id: 'SUMMER10',
  long_title: '10% off all ink cartridges',
  offer_type: 'generic_code',
  coupon_code: 'SUMMER10',
  coupon_value_type: 'percent_off',
  percent_off: 10,
  money_off_amount: null,
  minimum_purchase_amount: 50,
  product_applicability: 'all_products',
  product_skus: null,
  promotion_effective_start: '2026-12-01T00:00:00.000Z',
  promotion_effective_end: '2026-12-31T23:59:00.000Z',
};
const FORM = {
  promotion_id: ' SUMMER10 ', long_title: '10% off all ink cartridges', offer_type: 'generic_code',
  coupon_code: 'summer10', coupon_value_type: 'percent_off', percent_off: '10', money_off_amount: '5',
  minimum_purchase_amount: '50', product_applicability: 'all_products', product_skus: 'CHP65XLBK',
  promotion_effective_start: '2026-12-01T00:00:00.000Z', promotion_effective_end: '2026-12-31T23:59:00.000Z',
  is_active: true,
};

test('item 6: the create payload is exactly the backend contract payload', async () => {
  const { buildPromotionPayload } = await load('utils/promotion-payload.js');
  const { payload, error } = buildPromotionPayload(FORM);
  assert.equal(error, undefined);
  assert.deepEqual({ ...payload }, PAGE_PAYLOAD);
});

test('item 6: an edit drops promotion_id (not in the update schema) and carries is_active', async () => {
  const { buildPromotionPayload } = await load('utils/promotion-payload.js');
  const { payload } = buildPromotionPayload({ ...FORM, is_active: false }, { isEdit: true });
  assert.equal('promotion_id' in payload, false);
  assert.equal(payload.is_active, false);
  const { payload: noCode } = buildPromotionPayload({ ...FORM, offer_type: 'no_code', coupon_value_type: 'free_shipping' }, { isEdit: true });
  assert.equal(noCode.coupon_code, null);
  assert.equal(noCode.percent_off, null);
});

test('item 6: the page refuses what the backend schema refuses', async () => {
  const { buildPromotionPayload } = await load('utils/promotion-payload.js');
  const err = (f) => buildPromotionPayload({ ...FORM, ...f }).error;
  assert.match(err({ coupon_code: ' ' }), /needs its code/);
  assert.match(err({ promotion_effective_end: FORM.promotion_effective_start }), /after the start/);
  assert.match(err({ product_applicability: 'specific_products', product_skus: '' }), /at least one SKU/);
  assert.match(err({ long_title: 'x'.repeat(61) }), /60/);
  assert.match(err({ percent_off: '101' }), /between 0 and 100/);
  const specific = buildPromotionPayload({ ...FORM, product_applicability: 'specific_products', product_skus: 'chp65xlbk, CHP65XLC\nCHP65XLM' }).payload;
  assert.deepEqual([...specific.product_skus], ['CHP65XLBK', 'CHP65XLC', 'CHP65XLM']);
});

test('item 6: status mirrors the feed (active and not yet ended)', async () => {
  const { promotionStatus } = await load('utils/promotion-payload.js');
  const now = new Date('2026-12-15T00:00:00Z');
  const row = { is_active: true, promotion_effective_start: '2026-12-01T00:00:00Z', promotion_effective_end: '2026-12-31T00:00:00Z' };
  assert.equal(promotionStatus(row, now), 'live');
  assert.equal(promotionStatus({ ...row, is_active: false }, now), 'inactive');
  assert.equal(promotionStatus({ ...row, promotion_effective_end: '2026-12-10T00:00:00Z' }, now), 'expired');
  assert.equal(promotionStatus({ ...row, promotion_effective_start: '2026-12-20T00:00:00Z' }, now), 'scheduled');
});

test('item 6: promotions.js reads { promotions } and writes through the shared builder, no coupon fields left', () => {
  const src = read('pages/promotions.js');
  assert.match(src, /getPromotions\(\{ limit: 100 \}\)/);
  assert.match(src, /data\?\.promotions/);
  assert.match(src, /buildPromotionPayload\(/);
  assert.doesNotMatch(src, /discount_type|discount_value|min_order_amount|usage_limit|expires_at/);
  assert.match(src, /Deactivate/);
  assert.match(apiJs, /async getPromotions[\s\S]*?\/api\/admin\/promotions/);
  assert.match(apiJs, /async updatePromotion\(id, payload\)[\s\S]*?put\(`\/api\/admin\/promotions\/\$\{id\}`/);
});
