// Toast for "Apply to all variants with prefix" (POST /api/admin/compatibility/
// bulk-by-prefix). The backend runs every pair through its §8 guards and returns
// { products: [sku], linked, already_linked, refused: [{ sku, printer_id,
// printer_name, reason }], missing_printer_ids }. A refused pair is never
// written, so the toast must say which ones and why, not just "Applied".

export const COMPAT_REFUSAL_LABEL = {
  suppressed: 'on the do-not-link list',
  type: 'wrong printer type for this cartridge',
  cross_brand: 'genuine cartridge on another brand’s printer',
  unknown_brand: 'new printer whose brand could not be established',
};

export const COMPAT_FLAG_LABEL = {
  unverified_type: 'printer type could not be verified',
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const SHOWN = 5;

export function describeBulkCompatResult(result, prefix) {
  const r = result || {};
  const linked = r.linked || 0;
  const already = r.already_linked || 0;
  const variants = Array.isArray(r.products) ? r.products.length : 0;
  const refused = Array.isArray(r.refused) ? r.refused : [];
  const missing = Array.isArray(r.missing_printer_ids) ? r.missing_printer_ids.length : 0;

  let text = `Prefix “${prefix}”: linked ${plural(linked, 'new pair')}`;
  if (variants) text += ` across ${plural(variants, 'variant')}`;
  if (already) text += `, ${already} already linked`;
  if (missing) text += `, ${plural(missing, 'printer')} not found`;
  if (!refused.length) return { type: missing ? 'warning' : 'success', text: `${text}.` };

  const shown = refused.slice(0, SHOWN).map(p =>
    `${p.sku} → ${p.printer_name || p.printer_id} (${COMPAT_REFUSAL_LABEL[p.reason] || p.reason})`);
  const more = refused.length > SHOWN ? `; +${refused.length - SHOWN} more` : '';
  return { type: 'warning', text: `${text}. ${refused.length} refused: ${shown.join('; ')}${more}.` };
}
