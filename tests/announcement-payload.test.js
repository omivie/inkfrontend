import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnnouncementPayload, confirmText } from '../inkcartridges/js/admin/utils/announcement-payload.js';

test('builds a trimmed payload; optional fields are omitted when blank', () => {
  assert.deepEqual(buildAnnouncementPayload({ subject: ' Hi ', body: ' Hello {first_name} ', preheader: '', segment_id: '' }),
    { payload: { subject: 'Hi', body: 'Hello {first_name}' } });
  const r = buildAnnouncementPayload({ subject: 'S', body: 'B', preheader: 'P', segment_id: 'abc' });
  assert.deepEqual(r.payload, { subject: 'S', body: 'B', preheader: 'P', segment_id: 'abc' });
});

test('refuses what the backend schema refuses', () => {
  assert.ok(buildAnnouncementPayload({ subject: '', body: 'B' }).error);
  assert.ok(buildAnnouncementPayload({ subject: 'S', body: '  ' }).error);
  assert.match(buildAnnouncementPayload({ subject: 'a\nb', body: 'B' }).error, /one line/);
  assert.ok(buildAnnouncementPayload({ subject: 'x'.repeat(151), body: 'B' }).error);
  assert.ok(buildAnnouncementPayload({ subject: 'S', body: 'x'.repeat(20001) }).error);
  assert.ok(buildAnnouncementPayload({ subject: 'S', body: 'B', preheader: 'x'.repeat(201) }).error);
  assert.ok(buildAnnouncementPayload({ subject: 'x'.repeat(150), body: 'x'.repeat(20000) }).payload);
});

test('confirmText names the subject and count, and says when nobody is left', () => {
  assert.equal(confirmText({ will_send: 12, subject: 'News' }), 'Send "News" to 12 recipients?');
  assert.equal(confirmText({ will_send: 1, subject: 'News' }), 'Send "News" to 1 recipient?');
  assert.match(confirmText({ will_send: 0, subject: 'News' }), /^Nobody to send/);
});

test('segments page wires dry run -> confirm -> send with dry_run:false', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../inkcartridges/js/admin/pages/segments.js', import.meta.url), 'utf8');
  assert.match(src, /dry_run: true/);
  assert.match(src, /dry_run: false/);
  assert.ok(src.indexOf('dry_run: true') < src.indexOf('confirm(') && src.indexOf('confirm(') < src.indexOf('dry_run: false'));
  assert.match(src, /ALL subscribers/);
});

import { queuedText, progressText } from '../inkcartridges/js/admin/utils/announcement-payload.js';
import { quickOrderErrorMessage } from '../inkcartridges/js/admin/utils/quick-order-error.js';

test('202 queued text and progress text', () => {
  assert.equal(queuedText({ queued: 40, skipped_opted_out: 3, skipped_already_sent: 2 }),
    'Queued 40 (skipped: 3 opted out, 2 already sent)');
  assert.equal(queuedText({}), 'Queued 0 (skipped: 0 opted out, 0 already sent)');
  assert.equal(progressText({ total: 40, sent: 12, failed: 0 }), 'Sent 12 of 40');
  assert.equal(progressText({ total: 40, sent: 38, failed: 2, done: true }), 'Sent 38 of 40, 2 failed (done)');
});

test('QUICK_ORDER_INVOICED shows the backend message, not a generic one', () => {
  const e = Object.assign(new Error('Void the invoice first'), { code: 'QUICK_ORDER_INVOICED' });
  assert.equal(quickOrderErrorMessage(e), 'Void the invoice first');
  const g = Object.assign(new Error('Update quick order failed'), { code: 'QUICK_ORDER_INVOICED' });
  assert.equal(quickOrderErrorMessage(g), 'Void the invoice first');
  assert.equal(quickOrderErrorMessage(new Error('boom')), 'boom');
  assert.match(quickOrderErrorMessage(null), /Could not save/);
});
