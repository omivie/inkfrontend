/**
 * PUT /api/admin/quick-orders/:id refuses 409 QUICK_ORDER_INVOICED when an
 * invoiced quick order is moved back to open/cancelled. Show the backend's own
 * message (it says what to do), never a generic "Save failed".
 */
export function quickOrderErrorMessage(err, fallback = 'Could not save this quick order. Try again.') {
  if (err?.code === 'QUICK_ORDER_INVOICED') {
    return err.message && err.message !== 'Update quick order failed'
      ? err.message : 'Void the invoice first';
  }
  return err?.message || fallback;
}
