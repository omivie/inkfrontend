// Hermetic browser proof of the admin announcement send + progress polling.
// Run: [PW_CHROMIUM=/path/to/chrome-headless-shell] npx playwright test tests/e2e-announcement-polling.spec.js
// Real segments.js / api.js / modal.js / toast.js served from inkcartridges/ by a local
// static server; only admin/app.js (the whole admin shell) is replaced by a tiny stub that
// re-exports the REAL AdminAPI. All /api/* is mocked with page.route; any other host is aborted.
const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'inkcartridges');
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const STUB_APP = `import { AdminAPI } from './api.js';
export { AdminAPI };
export const icon = () => '';
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));`;
const HARNESS = `<!doctype html><html><body><div id="page"></div>
<script>
  const call = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    return r.ok ? j : { ok: false, status: r.status, error: j.error || 'HTTP ' + r.status };
  };
  window.API = { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
</script>
<script type="module">
  import seg from '/js/admin/pages/segments.js';
  window.__seg = seg;
  await seg.init(document.getElementById('page'));
  window.__ready = true;
</script></body></html>`;

// PW_CHROMIUM=<path> uses an already-cached Chromium when the pinned build is not installed.
if (process.env.PW_CHROMIUM) test.use({ launchOptions: { executablePath: process.env.PW_CHROMIUM } });

let server, base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/harness.html') { res.setHeader('content-type', 'text/html'); return res.end(HARNESS); }
    if (p === '/js/admin/app.js') { res.setHeader('content-type', 'text/javascript'); return res.end(STUB_APP); }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream');
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server.close());

const ok = (data) => ({ ok: true, data });
const POLL_MS = 5000;

// progress: array of responses, one per poll; each is an object (200) or 'err500' / 'abort'.
async function setup(page, progress) {
  const reqs = { post: [], poll: [] };
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== '127.0.0.1') return route.abort();
    if (!u.pathname.startsWith('/api/')) return route.fallback();
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/admin/segments') return json(200, ok([{ id: 's1', name: 'Seg One' }]));
    if (u.pathname === '/api/admin/email/send-announcement' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      reqs.post.push(body);
      if (body.dry_run) return json(200, ok({ will_send: 3, subject: body.subject }));
      return json(202, ok({
        queued: 3, skipped_opted_out: 1, skipped_already_sent: 0, email_type: 'custom_announcement', subject: body.subject,
        progress_url: `/api/admin/email/send-announcement/progress?email_type=custom_announcement&subject=${encodeURIComponent(body.subject)}`,
      }));
    }
    if (u.pathname === '/api/admin/email/send-announcement/progress') {
      const step = progress[Math.min(reqs.poll.length, progress.length - 1)];
      reqs.poll.push(u.search);
      if (step === 'abort') return route.abort();
      if (step === 'err500') return json(500, { ok: false, error: 'Failed to read announcement progress' });
      return json(200, ok(step));
    }
    return json(404, { ok: false, error: 'unmocked ' + u.pathname });
  });
  await page.clock.install();
  page.on('dialog', (d) => d.accept());
  await page.goto(`${base}/harness.html`);
  await page.waitForFunction(() => window.__ready);
  await page.click('#send-campaign-btn');
  await page.fill('#em-subject', 'Hello');
  await page.fill('#em-body', 'Hi {first_name}, news.');
  await page.click('[data-action="send"]');
  await expect(page.locator('#em-progress')).toContainText('Queued 3 (skipped: 1 opted out, 0 already sent)');
  return reqs;
}
const line = (page) => page.locator('#em-progress');
const tickPoll = async (page) => { await page.clock.runFor(POLL_MS + 50); await page.waitForTimeout(100); };
const quiet = async (page, reqs, n = 2) => {
  const before = reqs.poll.length;
  for (let i = 0; i < n; i++) await tickPoll(page);
  return reqs.poll.length - before;
};

test('1 happy path: 202, rising counts, done, polling stops', async ({ page }) => {
  const reqs = await setup(page, [
    { total: 3, sent: 1, failed: 0, done: false },
    { total: 3, sent: 2, failed: 0, done: false },
    { total: 3, sent: 3, failed: 0, done: true },
  ]);
  expect(reqs.post.map((b) => b.dry_run)).toEqual([true, false]);
  expect(reqs.poll.length).toBe(0); // nothing polled before the first interval
  await tickPoll(page);
  await expect(line(page)).toContainText('Sent 1 of 3');
  await tickPoll(page);
  await expect(line(page)).toContainText('Sent 2 of 3');
  await tickPoll(page);
  await expect(line(page)).toContainText('Sent 3 of 3 (done)');
  expect(reqs.poll.length).toBe(3);
  expect(reqs.poll[0]).toContain('email_type=custom_announcement');
  expect(await quiet(page, reqs, 2)).toBe(0);
});

test('2 partial failure is shown and polling stops', async ({ page }) => {
  const reqs = await setup(page, [
    { total: 3, sent: 1, failed: 0, done: false },
    { total: 3, sent: 2, failed: 1, done: true },
  ]);
  await tickPoll(page); await tickPoll(page);
  await expect(line(page)).toContainText('Sent 2 of 3, 1 failed (done)');
  expect(await quiet(page, reqs, 2)).toBe(0);
});

for (const kind of ['err500', 'abort']) {
  test(`3 one poll fails (${kind}): message shown, polling stops (no silent spin)`, async ({ page }) => {
    const reqs = await setup(page, [{ total: 3, sent: 1, failed: 0, done: false }, kind]);
    await tickPoll(page);
    await expect(line(page)).toContainText('Sent 1 of 3');
    await tickPoll(page);
    await expect(line(page)).toContainText('Progress check failed:');
    expect(reqs.poll.length).toBe(2);
    expect(await quiet(page, reqs, 2)).toBe(0); // stops for good: one blip ends monitoring
  });
}

test('4a closing the dialog mid-poll stops polling', async ({ page }) => {
  const reqs = await setup(page, [{ total: 3, sent: 1, failed: 0, done: false }]);
  await tickPoll(page);
  expect(reqs.poll.length).toBe(1);
  await page.click('[data-action="close"]');
  await page.clock.runFor(300); // Modal.close removes the backdrop after 250ms
  await expect(page.locator('.admin-modal-backdrop')).toHaveCount(0);
  expect(await quiet(page, reqs, 3)).toBe(0);
});

test('4b SPA navigation away (page.destroy) mid-poll stops polling', async ({ page }) => {
  const reqs = await setup(page, [{ total: 3, sent: 1, failed: 0, done: false }]);
  await tickPoll(page);
  await page.evaluate(() => window.__seg.destroy()); // what app.js does on route change
  await page.clock.runFor(300);
  expect(await quiet(page, reqs, 3)).toBe(0);
});
