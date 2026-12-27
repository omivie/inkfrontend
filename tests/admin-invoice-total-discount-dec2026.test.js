/**
 * Whole-invoice discount before GST, and the printable receipt (ERR-426).
 * Runs the real page functions in a vm; no network, nothing is written.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.resolve(__dirname, '..', 'inkcartridges', 'js', 'admin');
const PAGE = fs.readFileSync(path.join(ADMIN, 'pages', 'invoices.js'), 'utf8');
const ORDERS = fs.readFileSync(path.join(ADMIN, 'pages', 'orders.js'), 'utf8');

/** Top-level declaration by its opening text, up to the first line that closes it. */
function decl(src, head) {
  const start = src.indexOf(`\n${head}`);
  assert.notEqual(start, -1, `not found: ${head}`);
  const end = src.indexOf('\n}', start + 1);
  return src.slice(start + 1, src.indexOf('\n', end + 1));
}

/** The page's own functions over a stub editor. `value`/`unit` are the discount box. */
async function page(lines, { value = '30', unit = 'pct' } = {}) {
  const math = await import(path.join(ADMIN, 'utils', 'invoice-math.js'));
  const cells = {};
  // One live pair of inputs, so what the page writes back is what it reads next.
  const amount = { value, focus() {} }, unitSel = { value: unit };
  const box = { set value(v) { amount.value = v; }, get value() { return amount.value; }, set unit(v) { unitSel.value = v; }, get unit() { return unitSel.value; } };
  const warnings = [];
  const calls = { quote: 0 };
  const ctx = vm.createContext({
    ...math, num: (v) => (Number.isFinite(Number(v)) ? Number(v) : 0),
    round2: (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100,
    PRICE_MANUAL: 'manual', PRICE_AUTO: 'auto',
    hasManualDiscount: (l) => l.discountSaving > 0, clearInvoiceErrors() {}, validateInvoice: () => [],
    Toast: { warning: (m) => warnings.push(m) }, money: (n) => `$${n}`,
    renderLines() {}, scheduleQuote() { calls.quote++; },
    refreshPreview() { ctx.syncTotalDiscount(); },
    _draft: { lines, freight: 0 },
    _editorRefs: { drawer: { body: { querySelector: (sel) => {
      if (sel === '#inv-total-disc') return { querySelector: (s) => (s.includes('unit') ? unitSel : amount) };
      if (sel === '[data-total-disc]') return amount;
      return (cells[sel] ||= {});
    } } } },
  });
  vm.runInContext(['const blankLine = ', 'const adjustmentLine = ', 'function onlyRowIsBlank(', 'function pushLine(', 'function totalDiscountShown(',
    'function paintTotalDiscountBox(', 'function totalDiscountPending(', 'function scaleDiscountSaving(', 'function ensureInvoiceValid(', 'function applyTotalDiscount(', 'function syncTotalDiscount(']
    .map((h) => decl(PAGE, h)).join('\n'), ctx);
  return { ctx, math, cells, box, warnings, calls, totals: () => math.computeInvoiceTotals(ctx._draft) };
}

const line = (qty, unitCost, extra = {}) => ({ code: 'SKU', description: 'Toner', qty, unitCost, supplierCost: 10, costSource: 'manual', discountSaving: null, discountNote: '', ...extra });

test('30% comes off the goods before GST, and freight is not discounted', async () => {
  const p = await page([line(2, 100), line(1, 50)]);
  p.ctx._draft.freight = 10;
  p.ctx.applyTotalDiscount();
  const last = p.ctx._draft.lines.at(-1);
  assert.equal(last.unitCost, -75);
  assert.equal(last.description, 'Discount 30%');
  const t = p.totals();
  assert.equal(t.subtotal, 175);
  assert.equal(t.gst, 27.75);       // (175 + 10) x 15%, not (250 + 10) x 15%
  assert.equal(t.total, 212.75);
});

test('it re-works itself when another line changes, and settles after one pass', async () => {
  const p = await page([line(1, 100)]);
  p.ctx.applyTotalDiscount();
  p.ctx._draft.lines[0].qty = 3;
  assert.equal(p.ctx.syncTotalDiscount(), true);
  assert.equal(p.ctx._draft.lines[1].unitCost, -90);
  assert.equal(p.cells['[data-line="1"][data-lfield="unitCost"]'].value, -90, 'the visible cell follows');
  assert.equal(p.ctx.syncTotalDiscount(), false, 'or refreshPreview and the quote would loop');
});

test('applying again replaces it, a new row goes above it, and $ stays fixed', async () => {
  const p = await page([line(1, 100)]);
  p.ctx.applyTotalDiscount();
  p.box.value = '10';
  p.ctx.applyTotalDiscount();
  assert.equal(p.ctx._draft.lines.length, 2);
  assert.equal(p.ctx._draft.lines[1].unitCost, -10, '10% of 100, never 10% of an already discounted 70');
  assert.equal(p.ctx.pushLine(line(1, 100)), 1);
  assert.equal(p.math.isTotalDiscount(p.ctx._draft.lines[2]), true);
  Object.assign(p.box, { value: '25', unit: 'amt' });
  p.ctx.applyTotalDiscount();
  p.ctx._draft.lines[0].qty = 9;
  assert.equal(p.ctx.syncTotalDiscount(), false);
  assert.equal(p.ctx._draft.lines.at(-1).unitCost, -25);
});

test('bad input is refused and changes nothing', async () => {
  for (const value of ['', '0', '-5', '101', 'abc']) {
    const p = await page([line(1, 100)], { value });
    p.ctx.applyTotalDiscount();
    assert.equal(p.ctx._draft.lines.length, 1, `value "${value}"`);
    assert.equal(p.warnings.length, 1);
  }
});

test('it reduces profit by exactly the discount and never touches cost', async () => {
  const p = await page([line(2, 100)]);
  const cost = p.math.computeInvoiceCogs(p.ctx._draft);
  p.ctx.applyTotalDiscount();
  assert.deepEqual(p.math.computeInvoiceCogs(p.ctx._draft), cost);
  assert.equal(p.totals().subtotal, 140);
});

test('rounding to the cent, 100%, and a document already at or below zero', async () => {
  const { totalDiscountPrice } = await import(path.join(ADMIN, 'utils', 'invoice-math.js'));
  assert.equal(totalDiscountPrice([line(3, 33.33)], 33.33), -33.33);   // 99.99 x 33.33% = 33.3267
  assert.equal(totalDiscountPrice([line(1, 80)], 100), -80);
  assert.equal(Math.abs(totalDiscountPrice([line(1, -80)], 30)), 0, 'never a surcharge');
});

test('the marker survives save and reopen, and an ordinary line is never mistaken for it', async () => {
  const { isTotalDiscount, totalDiscountPercent, totalDiscountNote } = await import(path.join(ADMIN, 'utils', 'invoice-math.js'));
  const reopened = (note, extra = {}) => ({ code: '', ref: '', discountNote: note, discountSaving: null, ...extra });
  assert.equal(totalDiscountPercent(reopened(totalDiscountNote(12.5))), 12.5);
  assert.equal(isTotalDiscount(reopened(totalDiscountNote())), true);
  assert.equal(totalDiscountPercent(reopened(totalDiscountNote())), null);
  assert.equal(isTotalDiscount(reopened('30% off total', { discountSaving: 5 })), false, 'a per-line discount');
  assert.equal(isTotalDiscount(reopened('30% off total', { code: 'TN2450' })), false);
  assert.equal(isTotalDiscount(reopened('Regular customer')), false);

  // Both halves of the round trip: what is sent, and what is read back.
  const send = decl(PAGE, 'function buildPayload(');
  const read = decl(PAGE, 'function draftFromInvoice(');
  for (const k of ['discount_saving_excl_gst', 'discount_note']) {
    assert.match(send, new RegExp(`${k}:`));
    assert.match(read, new RegExp(`l\\.${k}`), `${k} was sent but never read back, so a re-save wiped it`);
  }
});

test('a discount typed but not applied stops the save; emptying the box removes it', async () => {
  const p = await page([line(1, 100)], { value: '' });
  assert.equal(p.ctx.ensureInvoiceValid(), true, 'an untouched box is not a pending discount');
  p.box.value = '30';
  assert.equal(p.ctx.ensureInvoiceValid(), false);
  assert.match(p.warnings[0], /isn’t applied yet/);
  p.ctx.applyTotalDiscount();
  assert.equal(p.ctx.ensureInvoiceValid(), true);
  p.box.unit = 'amt';
  assert.equal(p.ctx.ensureInvoiceValid(), false, '30% on the lines, $30 in the box');
  p.ctx.applyTotalDiscount();
  assert.deepEqual([p.ctx._draft.lines.at(-1).unitCost, p.box.value, p.box.unit], [-30, 30, 'amt']);
  p.box.value = '';
  p.ctx.applyTotalDiscount();
  assert.equal(p.ctx._draft.lines.length, 1);
  assert.equal(p.ctx.ensureInvoiceValid(), true);
});

test('a discount row does not stop the first blank row being replaced', async () => {
  const p = await page([{ code: '', description: '', qty: 1, unitCost: 0 }]);
  assert.equal(p.ctx.onlyRowIsBlank(), true);
  p.ctx.applyTotalDiscount();
  assert.equal(p.ctx.onlyRowIsBlank(), true);
  p.ctx._draft.lines[0].description = 'Toner';
  assert.equal(p.ctx.onlyRowIsBlank(), false);
});

test('a per-line saving follows the quantity, even through an emptied box', async () => {
  const p = await page([]);
  const l = line(2, 80, { discountSaving: 40 });
  for (const [typed, saving] of [['3', 60], ['', null], ['5', 100], ['2', 40]]) {
    p.ctx.scaleDiscountSaving(l, typed);
    l.qty = typed;
    assert.equal(l.discountSaving, saving, `qty "${typed}"`);
  }
  const plain = line(2, 80);
  p.ctx.scaleDiscountSaving(plain, '9');
  assert.equal(plain.discountSaving, null, 'no discount is ever invented');
});

test('each line is rounded before the percentage, as the server stores it', async () => {
  const { totalDiscountPrice } = await import(path.join(ADMIN, 'utils', 'invoice-math.js'));
  // Two lines of 0.5 x 0.01 store as 0.01 each: 100% off must be 0.02, not 0.01.
  assert.equal(totalDiscountPrice([line(0.5, 0.01), line(0.5, 0.01)], 100), -0.02);
});

test('the box is wired: Apply, Enter, and every edit re-works a percentage', () => {
  assert.match(PAGE, /data-form-action="total-discount"/);
  assert.match(decl(PAGE, 'function onFormClick('), /act === 'total-discount'\) \{ applyTotalDiscount\(\); \}/);
  assert.match(decl(PAGE, 'function bindEditorBody('), /e\.key !== 'Enter' \|\| !e\.target\.matches\('\[data-total-disc\]'\)[\s\S]*applyTotalDiscount\(\)/);
  assert.match(decl(PAGE, 'function refreshPreview('), /^\s*(?:if \()?syncTotalDiscount\(\)/m);
});

// The worst faults the reviews found: an edited invoice emailed with its old PDF, and a
// reply that landed in whichever invoice was open by then. Real save, Email and Download code.
function saver() {
  const pdfs = []; const sent = []; const writes = []; const toasts = [];
  const hooks = { duringSave: () => {}, duringUpload: async () => {} };
  const say = (m) => { toasts.push(m); };
  const ctx = vm.createContext({
    structuredClone, buildPayload: (d) => ({ invoice_number: d.invoice_number || null, qty: d.qty, volume_percent: d.volume }),
    serverTotals: (r) => ({ total: r.qty * 10 }),
    verifyLineCodes: async () => {}, noteRefEcho() {}, flipTargetFrom: () => null, flipSourceQuickOrder: async () => {},
    deliveryStoreState: () => 'server', DeliveryKeep: { write() {} }, _deliveryNotStored: false, warn() {},
    ensureInvoiceValid: () => true, totalDiscountPending: () => false, surfaceUnresolvedCodes: () => false,
    saveErrorMessage: (e) => e.message, rebuildEditor() {}, loadData() {}, _editorToken: 1,
    Toast: { success: say, warning: say, error: say },
    _editorRefs: { drawer: { footer: { querySelector: () => null } } },
    openEmailDialog: () => sent.push('email'),
    generateClientPdf: (d) => sent.push({ qty: d.qty, total: d._serverTotals.total }),
    buildInvoiceDoc: (d) => { pdfs.push({ id: d.id, no: d.invoice_number, qty: d.qty, total: d._serverTotals.total }); return { output: () => 'x,abc' }; },
    AdminAPI: {
      createInvoice: async (p) => { writes.push('new'); await hooks.duringSave(); return { ...p, id: 'i1', invoice_number: 'N1' }; },
      updateInvoice: async (id, p) => { writes.push(id); await hooks.duringSave(); return { ...p, id }; },
      uploadInvoicePdf: () => hooks.duringUpload(),
    },
    _draft: { qty: 1, volume: null },
  });
  const consts = ['const editorAlive = ', 'const payloadKey = ', 'const hasUnsavedEdits = ', 'let _saving = '].map((h) => {
    const at = PAGE.indexOf(`\n${h}`); assert.notEqual(at, -1, h);
    return PAGE.slice(at + 1, PAGE.indexOf('\n', at + 1));
  });
  vm.runInContext([...consts, ...['async function syncStoredPdf(', 'async function persistDraft(', 'async function writeDraft(', 'async function downloadPdf(', 'async function onEditorFooterClick(']
    .map((h) => decl(PAGE, h))].join('\n'), ctx);
  const press = (act) => ctx.onEditorFooterClick({ target: { closest: () => ({ dataset: { edAction: act } }) } });
  return { ctx, pdfs, sent, writes, toasts, hooks, press };
}

test('Email and Download save an edited invoice first, and store the PDF of what was saved', async () => {
  const { ctx, pdfs, sent, writes, toasts, hooks, press } = saver();
  await press('email');                                   // new: saved, then composed
  assert.deepEqual([pdfs.length, sent.pop()], [1, 'email']);
  assert.deepEqual({ ...pdfs[0] }, { id: 'i1', no: 'N1', qty: 1, total: 10 });
  ctx._draft.volume = 5;                                  // a bulk-price note is not an edit
  await press('email');
  assert.equal(writes.length, 1, 'nothing edited, nothing written');

  ctx._draft.qty = 2;                                     // edited after the save
  await press('email');
  assert.equal(pdfs.at(-1).total, 20, 'the emailed PDF has the new figures');

  ctx._draft.qty = 3;
  await ctx.downloadPdf(ctx._draft);
  assert.deepEqual([writes.length, pdfs.at(-1).total], [3, 30], 'Download saved the reopened invoice first');
  assert.deepEqual({ ...sent.at(-1) }, { qty: 3, total: 30 }, 'and printed the saved figures');

  // Changed while the save is in flight: the PDF is the saved document, and nothing goes out.
  for (const go of [() => press('email'), () => ctx.downloadPdf(ctx._draft)]) {
    const before = sent.length;
    ctx._draft.qty = 4;
    hooks.duringSave = () => { ctx._draft.qty = 9; };
    await go();
    assert.deepEqual([pdfs.at(-1).qty, pdfs.at(-1).total], [4, 40]);
    assert.equal(sent.length, before);
    assert.match(toasts.at(-1), /changed while it was saving/);
    hooks.duringSave = () => {};
    await go();
    assert.deepEqual([pdfs.at(-1).qty, sent.length], [9, before + 1], 'pressing again sends the new figures');
  }
  assert.match(decl(PAGE, 'async function openExisting('), /_savedAs = payloadKey\(buildPayload\(d\)\)/);
});

test('a reply that lands after another invoice was opened never touches that invoice', async () => {
  for (const act of ['email', 'download']) {
    const { ctx, pdfs, sent, writes, hooks, press } = saver();
    const a = { id: 'A', invoice_number: 'NA', qty: 2 }, b = { id: 'B', invoice_number: 'NB', qty: 7 };
    ctx._draft = a;
    hooks.duringSave = () => { ctx._draft = b; ctx._editorToken++; };   // Escape, open B
    await (act === 'email' ? press('email') : ctx.downloadPdf(a));
    assert.deepEqual(b, { id: 'B', invoice_number: 'NB', qty: 7 }, `${act}: B is untouched`);
    assert.equal(sent.length, 0, `${act}: nothing goes out from the wrong editor`);
    assert.deepEqual([writes.length, writes[0], pdfs[0].id], [1, 'A', 'A'], `${act}: A itself is still saved`);
  }
  // Closed with nothing opened after it: _draft is null when the reply lands.
  const { ctx, hooks } = saver();
  hooks.duringSave = () => { ctx._draft = null; ctx._editorRefs = null; };
  await assert.doesNotReject(ctx.persistDraft());
});

test('a second save waits its turn, so an old PDF cannot land on top of a new one', { timeout: 5000 }, async () => {
  const { ctx, writes, hooks } = saver();
  let release; hooks.duringUpload = () => new Promise((r) => { release = r; });
  const first = ctx.persistDraft();
  await new Promise((r) => setTimeout(r));
  await assert.rejects(ctx.persistDraft(), /still being saved/);
  release(); await first;
  assert.equal(writes.length, 1);
  hooks.duringUpload = async () => {};
  ctx.AdminAPI.updateInvoice = async () => { throw new Error('server down'); };
  await assert.rejects(ctx.persistDraft(), /server down/);
  await assert.rejects(ctx.persistDraft(), /server down/, 'a failed save does not lock the page');
});

test('the smaller faults: 0 removes, too much warns, a 10% line reason is not the invoice discount', async () => {
  const p = await page([line(1, 200)], { value: '500', unit: 'amt' });
  p.ctx.applyTotalDiscount();
  assert.match(p.warnings[0], /more than/);
  p.box.value = '0';
  assert.equal(p.ctx.ensureInvoiceValid(), false);
  p.ctx.applyTotalDiscount();
  assert.equal(p.ctx._draft.lines.length, 1);
  assert.equal(p.ctx.ensureInvoiceValid(), true, 'never a dead end');

  assert.equal(p.math.isTotalDiscount({ code: '', qty: '', unitCost: 90, discountSaving: null, discountEach: 10, discountNote: '10% off total' }), false);

  // An order fills over the lines: the discount goes back to "not applied", never lost quietly.
  const q = await page([line(1, 100)]);
  q.ctx.applyTotalDiscount();
  q.ctx._draft.lines = [line(1, 500)];
  assert.equal(q.ctx.totalDiscountPending(), true);
  assert.equal(q.ctx.ensureInvoiceValid(), false);

  const click = decl(PAGE, 'function onFormClick(');
  assert.equal(click.split('...clearDiscount(_draft.lines[i])').length - 1, 2, 'both price offers drop a line discount');
  assert.match(click, /if \(isTotalDiscount\(gone\)\) paintTotalDiscountBox\(\)/, 'a typed discount survives removing another line');
  assert.match(decl(PAGE, 'function rebuildEditor('), /totalDiscountPending\(\)/, 'and survives "Fill details from"');
  assert.match(decl(PAGE, 'function onFormInput('), /scaleDiscountSaving\(/);
  assert.match(decl(PAGE, 'function onFormInput('), /e\.type === 'input'/);
});

test('Print Receipt opens the invoice PDF for an invoice sale, the receipt for the rest', async () => {
  const run = async (order, { status, blocked } = {}) => {
    const seen = []; const errors = [];
    const tab = { location: {}, close() { seen.push('closed'); } };
    const fail = () => { throw Object.assign(new Error('x'), { status }); };
    const ctx = vm.createContext({
      ORDER_CHANNEL: { WEB: 'web', INVOICE: 'invoice', QUICK_ORDER: 'quick_order' },
      orderChannel: (o) => o.channel,
      window: { open: () => (blocked ? null : tab) },
      Toast: { error: (m) => errors.push(m), warning: (m) => errors.push(m) },
      AdminAPI: {
        downloadInvoicePdf: async (id) => (status ? fail() : `invoice:${id}`),
        getOrderReceiptUrl: async (id) => (status ? fail() : `receipt:${id}`),
      },
    });
    vm.runInContext(decl(ORDERS, 'async function printOrderReceipt('), ctx);
    await ctx.printOrderReceipt(order);
    return { href: tab.location.href, seen, errors };
  };
  assert.equal((await run({ id: 'o1', channel: 'web' })).href, 'receipt:o1');
  assert.equal((await run({ id: 'o1', channel: 'invoice', invoice_id: 'i9' })).href, 'invoice:i9');
  assert.equal((await run({ id: 'o1', channel: 'quick_order', invoice_id: 'i9' })).href, 'invoice:i9');
  const quick = await run({ id: 'o1', channel: 'quick_order' });
  assert.equal(quick.href, undefined, 'the server receipt for a quick order is wrong, so it is never opened');
  assert.match(quick.errors[0], /Create its invoice first/);
  assert.match((await run({ id: 'o1', channel: 'invoice', invoice_id: 'i9' }, { status: 403 })).errors[0], /admin role/);
  assert.match(ORDERS, /data-action="print-receipt"/);
  assert.match(ORDERS, /\[data-action="print-receipt"\]'\)\?\.addEventListener\('click', \(\) => printOrderReceipt\(order\)\)/);
  const missing = await run({ id: 'o1', channel: 'web' }, { status: 404 });
  assert.deepEqual(missing.seen, ['closed'], 'no blank tab left behind');
  assert.match(missing.errors[0], /no receipt for this order yet/);
  assert.match((await run({ id: 'o1', channel: 'web' }, { blocked: true })).errors[0], /pop-ups/);
});
