/**
 * Segments page <-> backend contract: /api/admin/segments. Mirrors the backend's
 * createSegmentSchema / updateSegmentSchema (src/validators/schemas.js) so the
 * page refuses what the API would, with a readable message. The discount is
 * RECORDED on the segment only; no storefront price reads it.
 */

export const DISCOUNT_NOTE = 'The discount is recorded on the segment and is not applied to storefront prices.';
export const DUPLICATE_MESSAGE = 'A segment with this name or slug already exists';

/** "VIP Customers!" -> "vip-customers" */
export function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
}

/** Form fields -> { payload } or { error }. An edit never sends slug (immutable). */
export function buildSegmentPayload(f, { isEdit = false } = {}) {
  const name = String(f.name || '').trim();
  const slug = String(f.slug || '').trim().toLowerCase();
  const description = String(f.description || '').trim();
  const discountRaw = String(f.discount ?? '').trim();
  const priorityRaw = String(f.priority ?? '').trim();

  if (!name) return { error: 'Name is required' };
  if (name.length > 100) return { error: 'Name must be 100 characters or fewer' };
  if (!isEdit) {
    if (!slug) return { error: 'Slug is required' };
    if (!/^[a-z0-9-]+$/.test(slug)) return { error: 'Slug must contain only lowercase letters, numbers, and hyphens' };
    if (slug.length > 100) return { error: 'Slug must be 100 characters or fewer' };
  }
  if (description.length > 500) return { error: 'Description must be 500 characters or fewer' };

  if (discountRaw === '' || !Number.isFinite(Number(discountRaw))) return { error: 'Discount % is required (0 to 100)' };
  const value = Number(discountRaw);
  if (value < 0 || value > 100) return { error: 'Discount % must be between 0 and 100' };
  if (Math.round(value * 100) / 100 !== value) return { error: 'Discount % can have at most 2 decimal places' };

  const priority = priorityRaw === '' ? 0 : Number(priorityRaw);
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000) return { error: 'Priority must be a whole number from 0 to 1000' };

  const payload = {
    name,
    description: description || null,
    pricing_rule: { type: 'discount_percent', value },
    priority,
  };
  if (!isEdit) payload.slug = slug;
  return { payload };
}

/** A 409 from create/update -> the plain message; anything else keeps its own. */
export function segmentErrorMessage(e) {
  return (e && (e.status === 409 || e.code === 409)) ? DUPLICATE_MESSAGE : (e?.message || 'Save failed');
}
