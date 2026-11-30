/**
 * Promotions page ↔ backend contract: /api/admin/promotions, the rows behind the
 * Google Merchant Center promotions feed. Mirrors the backend's
 * createPromotionSchema / updatePromotionSchema (src/validators/schemas.js) so
 * the page refuses what the API would, with a readable message.
 */

export const OFFER_TYPE_LABEL = { no_code: 'No code needed', generic_code: 'Coupon code' };
export const VALUE_TYPE_LABEL = { percent_off: 'Percent off', money_off: 'Money off', free_shipping: 'Free shipping' };

/** ISO (UTC) → the local wall time a datetime-local input shows. */
export function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const num = (v) => (v === '' || v == null ? null : Number(v));

/**
 * Form fields → { payload } or { error }. An edit leaves promotion_id out (the
 * update schema has none) and carries is_active; a create leaves is_active to
 * the column default.
 */
export function buildPromotionPayload(f, { isEdit = false } = {}) {
  const promotion_id = String(f.promotion_id || '').trim();
  const long_title = String(f.long_title || '').trim();
  const offer_type = f.offer_type === 'generic_code' ? 'generic_code' : 'no_code';
  const coupon_code = String(f.coupon_code || '').trim().toUpperCase();
  const value_type = f.coupon_value_type || null;
  const percent_off = value_type === 'percent_off' ? num(f.percent_off) : null;
  const money_off_amount = value_type === 'money_off' ? num(f.money_off_amount) : null;
  const minimum_purchase_amount = num(f.minimum_purchase_amount);
  const specific = f.product_applicability === 'specific_products';
  const skus = String(f.product_skus || '').split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
  const start = f.promotion_effective_start ? new Date(f.promotion_effective_start) : null;
  const end = f.promotion_effective_end ? new Date(f.promotion_effective_end) : null;

  if (!isEdit && !promotion_id) return { error: 'Promotion ID is required' };
  if (promotion_id.length > 50) return { error: 'Promotion ID must be 50 characters or fewer' };
  if (!long_title) return { error: 'Title is required' };
  if (long_title.length > 60) return { error: 'Title must be 60 characters or fewer' };
  if (offer_type === 'generic_code' && !coupon_code) return { error: 'A coupon-code offer needs its code' };
  if (coupon_code.length > 50) return { error: 'Coupon code must be 50 characters or fewer' };
  if (value_type === 'percent_off' && !(percent_off >= 0 && percent_off <= 100)) return { error: 'Percent off must be between 0 and 100' };
  if (value_type === 'money_off' && !(money_off_amount >= 0)) return { error: 'Enter the amount off' };
  if (minimum_purchase_amount !== null && !(minimum_purchase_amount >= 0)) return { error: 'Minimum spend cannot be negative' };
  if (specific && !skus.length) return { error: 'List at least one SKU for a specific-products offer' };
  if (!start || !end || isNaN(start) || isNaN(end)) return { error: 'Start and end dates are required' };
  if (end <= start) return { error: 'The end date must be after the start date' };

  const payload = {
    ...(isEdit ? {} : { promotion_id }),
    long_title,
    offer_type,
    coupon_code: offer_type === 'generic_code' ? coupon_code : null,
    coupon_value_type: value_type,
    percent_off,
    money_off_amount,
    minimum_purchase_amount,
    product_applicability: specific ? 'specific_products' : 'all_products',
    product_skus: specific ? skus : null,
    promotion_effective_start: start.toISOString(),
    promotion_effective_end: end.toISOString(),
  };
  if (isEdit) payload.is_active = !!f.is_active;
  return { payload };
}

/** What the feed does with a row: it publishes only active rows not yet ended. */
export function promotionStatus(row, now = new Date()) {
  if (row.is_active === false) return 'inactive';
  if (new Date(row.promotion_effective_end) <= now) return 'expired';
  if (new Date(row.promotion_effective_start) > now) return 'scheduled';
  return 'live';
}

/** "10% off", "$5.00 off", "Free shipping", or "—". */
export function describeValue(row) {
  if (row.coupon_value_type === 'percent_off' && row.percent_off != null) return `${Number(row.percent_off)}% off`;
  if (row.coupon_value_type === 'money_off' && row.money_off_amount != null) return `$${Number(row.money_off_amount).toFixed(2)} off`;
  if (row.coupon_value_type === 'free_shipping') return 'Free shipping';
  return '—';
}
