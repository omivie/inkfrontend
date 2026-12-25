/**
 * ERR-424 — Add Product created nothing: the Create click threw before the request.
 *
 * products.js called forUseInCreateValue() without importing it (since 2026-09-20,
 * ERR-272). `node --check` and every source-grep suite stayed green, because a
 * missing import is only an error when the line RUNS. §1 catches that whole class
 * across the admin; the rest covers the faults behind the crash.
 *
 * Run: node --test tests/admin-add-product-dec2026.test.js
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const stripComments = require('./helpers/strip-comments');

const ADMIN = path.join(__dirname, '..', 'inkcartridges', 'js', 'admin');
const SOURCES = new Map(fs.readdirSync(ADMIN, { recursive: true })
  .filter((f) => f.endsWith('.js'))
  .map((f) => [f, stripComments(fs.readFileSync(path.join(ADMIN, f), 'utf8'))]));
const PAGE = SOURCES.get(path.join('pages', 'products.js'));

/** Exported admin functions that `src` calls bare but neither imports nor declares. */
function missingImports(src, exported) {
  return exported.filter((name) => {
    if (!new RegExp(`(?<![.\\w$])${name}\\(`).test(src)) return false;
    const bound = new RegExp([
      `function\\s+${name}\\b`,
      `(?:const|let|var)\\s+${name}\\b`,
      `(?:import|const|let|var)\\s*(?:\\w+\\s*,\\s*)?{[^}]*\\b${name}\\b[^}]*}`,
      `\\b${name}\\s*=\\s*(?:async\\s*)?\\(`, // a parameter with a function default
    ].join('|'));
    return !bound.test(src);
  });
}

const EXPORTED = [...new Set([...SOURCES.values()].flatMap((src) =>
  [...src.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1])))];

/** Slice a top-level or nested block starting at `head`, to its balanced brace. */
function block(head) {
  const start = PAGE.indexOf(head);
  assert.notEqual(start, -1, `"${head}" must exist`);
  const params = PAGE.indexOf(')', start);
  let depth = 0;
  for (let i = PAGE.indexOf('{', params); i < PAGE.length; i++) {
    if (PAGE[i] === '{') depth++;
    else if (PAGE[i] === '}' && --depth === 0) return PAGE.slice(start, i + 1);
  }
  throw new Error(`unbalanced braces after ${head}`);
}

test('§1 every admin module imports the admin functions it calls', () => {
  assert.ok(SOURCES.size > 100 && EXPORTED.length > 300, 'the scan must really see the admin');
  const missing = [...SOURCES].flatMap(([file, src]) =>
    missingImports(src, EXPORTED).map((name) => `${file}: ${name}()`));
  assert.deepEqual(missing, []);
});

test('§1 [CONTROL] the scan reports the import that broke Create', () => {
  const before = PAGE.replace(', forUseInCreateValue }', ' }');
  assert.notEqual(before, PAGE, 'the import must be where this control removes it');
  assert.deepEqual(missingImports(before, EXPORTED), ['forUseInCreateValue']);
});

/** The shipped requireField over a one-field stand-in for the form. */
function field(value, next) {
  const el = {
    value, style: {}, nextElementSibling: next || null, focus() {}, addEventListener() {},
    after(node) { this.nextElementSibling = node; },
  };
  const tabs = [];
  const make = new Function('modal', 'switchToTab', 'document',
    `${block('const requireField = (').replace('const requireField =', 'return')}`);
  const requireField = make({ querySelector: () => el }, (i) => tabs.push(i), {
    createElement: () => {
      const node = { style: {}, classList: { contains: (c) => c === node.className } };
      return node;
    },
  });
  return { el, tabs, requireField };
}

test('§2 a price of 0 is refused WITH a message, on the Pricing tab', () => {
  const call = PAGE.match(/requireField\('edit-retail-price', (\d+), '([^']+)', (\(v\) => [^)]+\) > 0)\)/);
  assert.ok(call, 'the price check must pass its own rule');
  const valid = new Function(`return ${call[3]}`)();
  for (const bad of ['0', '-5', '']) {
    const { el, tabs, requireField } = field(bad);
    assert.equal(requireField('edit-retail-price', Number(call[1]), call[2], valid), true, `"${bad}" is refused`);
    assert.equal(el.nextElementSibling.textContent, call[2]);
    assert.deepEqual(tabs, [3]);
  }
  assert.equal(field('49.99').requireField('edit-retail-price', 3, 'm', valid), false);
});

test("§2 a passing field keeps its hint; only our own error is removed", () => {
  let removed = 0;
  const sibling = (cls) => ({ classList: { contains: (c) => c === cls }, remove: () => { removed++; } });
  field('49.99', sibling('manual-price-override__hint')).requireField('x', 3, 'm');
  assert.equal(removed, 0, 'the hint stays');
  field('49.99', sibling('field-error')).requireField('x', 3, 'm');
  assert.equal(removed, 1, 'the error goes');
});

test('§3 the create form shows the stock it will send, and checks it', () => {
  assert.match(PAGE, /id="edit-stock-quantity" type="number"[^>]*value="\$\{CREATE_STOCK_DEFAULT\}"/);
  assert.match(PAGE, /stock_quantity: Number\(val\('edit-stock-quantity'\)\)/);
  const rule = PAGE.match(/requireField\('edit-stock-quantity', 4,[\s\S]*?(\(v\) => .*?CREATE_STOCK_MAX)\)\) return;/);
  assert.ok(rule, 'stock is validated on the Inventory tab');
  const valid = new Function('CREATE_STOCK_MAX', `return ${rule[1]}`)(100000);
  for (const ok of ['0', '100', '100000']) assert.equal(valid(ok), true, ok);
  for (const bad of ['', '-1', '1.5', '1e3', '100001']) assert.equal(valid(bad), false, bad);
});

test('§4 ink fields the server did not keep are named; a kept null is not', () => {
  const describe = new Function(`return ${block('function describeDroppedInkFields(')}`)();
  assert.match(describe({ ink_type: 'dye', ink_volume_ml: 72 }, { id: 1 }), /ink type and ink volume did not/);
  assert.match(describe({ ink_type: null, ink_volume_ml: 72 }, { id: 1 }), /its ink volume did not/);
  assert.equal(describe({ ink_type: null, ink_volume_ml: null }, { id: 1 }), null, 'nothing entered');
  assert.equal(describe({ ink_type: 'dye', ink_volume_ml: 72 }, { ink_type: 'dye', ink_volume_ml: 72 }), null);
  assert.equal(PAGE.split('describeDroppedInkFields(data, ').length - 1, 2, 'create AND edit report it');
});

test('§5 loadProducts() without a table on screen does nothing, instead of throwing', async () => {
  const load = new Function(`let _table = null; return ${block('async function loadProducts(')}`)();
  await assert.doesNotReject(load());
});
