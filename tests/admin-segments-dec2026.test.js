/**
 * Admin Segments create/edit payload. Pins the shape the backend's
 * __tests__/admin-segments.test.js accepts (createSegmentSchema /
 * updateSegmentSchema): slug derived from the name, discount sent as
 * pricing_rule, edit never sends the immutable slug.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '../inkcartridges/js/admin/utils/segment-payload.js')).href);
const FORM = { name: 'VIP Customers', slug: 'vip-customers', description: ' Top spenders ', discount: '7.5', priority: '5' };

test('slugify lowercases, collapses non-alphanumerics and trims hyphens', async () => {
  const { slugify } = await load();
  assert.equal(slugify('  VIP  Customers! '), 'vip-customers');
  assert.equal(slugify('--A & B--'), 'a-b');
  assert.equal(slugify(''), '');
});

test('create sends slug and the discount as pricing_rule', async () => {
  const { buildSegmentPayload } = await load();
  assert.deepEqual(buildSegmentPayload(FORM).payload, {
    name: 'VIP Customers', slug: 'vip-customers', description: 'Top spenders',
    pricing_rule: { type: 'discount_percent', value: 7.5 }, priority: 5,
  });
});

test('priority defaults to 0 and an empty description is null', async () => {
  const { buildSegmentPayload } = await load();
  const { payload } = buildSegmentPayload({ ...FORM, priority: '', description: '' });
  assert.equal(payload.priority, 0);
  assert.equal(payload.description, null);
});

test('edit omits slug, even when the form has one', async () => {
  const { buildSegmentPayload } = await load();
  const { payload } = buildSegmentPayload(FORM, { isEdit: true });
  assert.equal('slug' in payload, false);
  assert.deepEqual(buildSegmentPayload({ ...FORM, slug: '' }, { isEdit: true }).error, undefined);
});

test('refusals carry readable messages', async () => {
  const { buildSegmentPayload } = await load();
  const err = (patch, opts) => buildSegmentPayload({ ...FORM, ...patch }, opts).error;
  assert.match(err({ name: ' ' }), /Name is required/);
  assert.match(err({ slug: '' }), /Slug is required/);
  assert.match(err({ slug: 'Bad Slug' }), /lowercase letters, numbers, and hyphens/);
  assert.match(err({ discount: '' }), /Discount % is required/);
  assert.match(err({ discount: 'abc' }), /Discount % is required/);
  assert.match(err({ discount: '101' }), /between 0 and 100/);
  assert.match(err({ discount: '-1' }), /between 0 and 100/);
  assert.match(err({ discount: '1.234' }), /2 decimal/);
  assert.match(err({ priority: '1001' }), /0 to 1000/);
  assert.match(err({ priority: '1.5' }), /whole number/);
  assert.match(err({ description: 'x'.repeat(501) }), /500/);
  assert.equal(err({ discount: '0' }), undefined);
  assert.equal(err({ discount: '100' }), undefined);
});

test('a 409 reads as the duplicate message', async () => {
  const { segmentErrorMessage, DUPLICATE_MESSAGE } = await load();
  assert.equal(segmentErrorMessage({ status: 409, message: 'x' }), DUPLICATE_MESSAGE);
  assert.equal(segmentErrorMessage({ status: 500, message: 'boom' }), 'boom');
});
