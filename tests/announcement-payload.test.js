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
