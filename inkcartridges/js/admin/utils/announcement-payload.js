/**
 * Segments page campaign modal ↔ POST /api/admin/email/send-announcement.
 * Mirrors sendAnnouncementSchema (backend src/validators/schemas.js): subject
 * one line ≤150, body ≤20000, both or neither. Plain text: the backend escapes.
 */

export const SUBJECT_MAX = 150;
export const BODY_MAX = 20000;
export const PREHEADER_MAX = 200;

/** Form { subject, preheader, body, segment_id } → { payload } or { error }. */
export function buildAnnouncementPayload(f = {}) {
  const subject = String(f.subject || '').trim();
  const preheader = String(f.preheader || '').trim();
  const body = String(f.body || '').trim();
  const segment_id = String(f.segment_id || '').trim();

  if (!subject) return { error: 'Enter a subject' };
  if (/[\r\n]/.test(subject)) return { error: 'Subject must be one line' };
  if (subject.length > SUBJECT_MAX) return { error: `Subject must be ${SUBJECT_MAX} characters or fewer` };
  if (!body) return { error: 'Enter the email body' };
  if (body.length > BODY_MAX) return { error: `Body must be ${BODY_MAX} characters or fewer` };
  if (preheader.length > PREHEADER_MAX) return { error: `Preview text must be ${PREHEADER_MAX} characters or fewer` };

  const payload = { subject, body };
  if (preheader) payload.preheader = preheader;
  if (segment_id) payload.segment_id = segment_id;
  return { payload };
}

/** Dry-run result → the confirm() text before the real send. */
export function confirmText(r = {}) {
  const n = Number(r.will_send) || 0;
  const subject = r.subject || '';
  if (n === 0) return `Nobody to send "${subject}" to: everyone eligible has already received it or opted out.`;
  return `Send "${subject}" to ${n} recipient${n === 1 ? '' : 's'}?`;
}

/** 202 from the real send → "Queued N (skipped: X opted out, Y already sent)". */
export function queuedText(r = {}) {
  const n = (v) => Number(v) || 0;
  return `Queued ${n(r.queued)} (skipped: ${n(r.skipped_opted_out)} opted out, ${n(r.skipped_already_sent)} already sent)`;
}

/** Progress poll → "Sent S of T" (+ failed count). */
export function progressText(p = {}) {
  const n = (v) => Number(v) || 0;
  const failed = n(p.failed);
  return `Sent ${n(p.sent)} of ${n(p.total)}${failed ? `, ${failed} failed` : ''}${p.done ? ' (done)' : ''}`;
}

/** Polling window: every 5 s, give up after 15 min. */
export const POLL_MS = 5000;
export const POLL_MAX_MS = 15 * 60 * 1000;
