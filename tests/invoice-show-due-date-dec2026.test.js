// Backend mig 242 stores standalone_invoices.show_due_date and hides the
// "Payment due by" line on its PDF from it. Hiding the line must not null the
// due date itself: overdue and aging read payment_due.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'inkcartridges', 'js', 'admin', 'pages', 'invoices.js'), 'utf8');

function fnBody(src, signature) {
  const start = src.indexOf(signature);
  assert.notEqual(start, -1, `not found: ${signature}`);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  assert.fail(`unbalanced braces after ${signature}`);
}

test('buildPayload sends show_due_date and never nulls payment_due because of it', () => {
  const body = fnBody(SRC, 'function buildPayload(d)');
  assert.match(body, /show_due_date: d\.show_due_date !== false/);
  assert.match(body, /payment_due: effectiveDueDate\(d\) \|\| null/);
  assert.doesNotMatch(body, /payment_due:[^\n]*show_due_date/, 'hiding the line must not erase the due date');
});

test('a loaded invoice keeps the stored flag (absent = shown)', () => {
  assert.match(SRC, /d\.show_due_date = rec\.show_due_date !== false/);
});
