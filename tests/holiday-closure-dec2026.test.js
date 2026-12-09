// Holiday closure (owner 2026-12-09): closed 12:00pm Wed 23 Dec 2026 to
// 12:01am Tue 5 Jan 2027 NZT, notice before that, all set from
// Settings → Holiday Closure. The backend decides the phase (GET /api/site/lock
// `closure`) and refuses orders while closed; site-guard.js only renders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const JS = path.join(__dirname, '../inkcartridges/js');
const read = (f) => fs.readFileSync(path.join(JS, f), 'utf8');
const guard = read('site-guard.js');

test('site-guard renders the backend phase and never computes it from the clock', () => {
  assert.match(guard, /closure\.phase === 'notice'\) showHolidayNotice\(closure\)/);
  assert.match(guard, /closure && closure\.phase === 'closed'\) \{/);
  assert.doesNotMatch(guard, /Date\.now\(\)/, 'phase comes from the backend, not the shopper clock');
});

test('closed page covers first, then lets a verified admin through', () => {
  const block = guard.slice(guard.indexOf("closure.phase === 'closed') {"), guard.indexOf('if (!lock?.enabled) return;'));
  assert.ok(block.indexOf('showHolidayClosed(closure)') < block.indexOf('isAdminSession(session)'));
  assert.match(block, /cover\.remove\(\)/);
  assert.match(block, /if \(isPreview\) return;/, 'preview never runs the admin check');
});

test('closed page: messages via textContent, kept out of snippets, reopen day in NZ time', () => {
  assert.match(guard, /querySelector\('\.sg-h-msg'\)\.textContent = msg/);
  assert.match(guard, /setAttribute\('data-nosnippet', ''\)/);
  assert.match(guard, /const NZ = 'Pacific\/Auckland'/);
});

test('notice owns the value strip and renderStrip steps aside', () => {
  assert.match(guard, /strip\.dataset\.holiday = '1'/);
  const utils = read('utils.js');
  const render = utils.slice(utils.indexOf('ValueProps.renderStrip = async function'), utils.indexOf('if (typeof window !== \'undefined\') window.ValueProps'));
  const guards = render.split('if (strip.dataset.holiday) return').length - 1;
  assert.strictEqual(guards, 2, 'checked before the dismissed branch AND after the await');
  assert.ok(render.lastIndexOf('if (strip.dataset.holiday) return') > render.indexOf('await this.load()'));
});

test('notice default wording for this year', async () => {
  // Run the formatting helpers out of the IIFE.
  const pick = (name) => guard.match(new RegExp(`  function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`))[0];
  const src = `const NZ = 'Pacific/Auckland';${pick('nzFormat')}${pick('nzTime')}${pick('nzShortDay')}${pick('nzLongDay')}${pick('holidayNoticeText')}`;
  const fn = new Function(`${src}; return { holidayNoticeText, nzLongDay };`)();
  const c = { closes_at: '2026-12-22T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z', notice_message: null };
  assert.deepStrictEqual(fn.holidayNoticeText(c), {
    long: 'Holiday break: last orders 12pm Wed 23 Dec. We reopen Tue 5 Jan.',
    short: 'Last orders 12pm Wed 23 Dec · Back Tue 5 Jan',
  });
  assert.strictEqual(fn.nzLongDay(c.reopens_at), 'Tuesday 5 January 2027');
  assert.deepStrictEqual(fn.holidayNoticeText({ ...c, notice_message: ' Closing soon ' }), { long: 'Closing soon', short: 'Closing soon' });
});

test('admin tab is registered and writes the holiday_closure row', () => {
  const settings = read('admin/pages/settings.js');
  assert.match(settings, /\{ id: 'holiday',\s+label: 'Holiday Closure', module: '\.\/holiday-closure\.js' \}/);
  const page = read('admin/pages/holiday-closure.js');
  assert.match(page, /const KEY = 'holiday_closure'/);
  assert.match(page, /from\('site_settings'\)\.upsert\(\{\s*key: KEY/);
});

test('admin phase + validation rules match the backend', async () => {
  // ESM page imports app.js; copy just the pure helpers out.
  const page = read('admin/pages/holiday-closure.js');
  const pure = page.slice(page.indexOf('// ISO instant'), page.indexOf('function nz('));
  const tmp = path.join(os.tmpdir(), `hc-${process.pid}.mjs`);
  fs.writeFileSync(tmp, pure);
  const m = await import(tmp);
  fs.unlinkSync(tmp);
  const row = { notice_from: '2026-12-09T11:00:00Z', closes_at: '2026-12-22T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z' };
  const at = (iso) => m.phaseAt(row, Date.parse(iso));
  assert.strictEqual(at('2026-12-09T10:59:59Z'), 'scheduled');
  assert.strictEqual(at('2026-12-22T22:59:59Z'), 'notice');
  assert.strictEqual(at('2026-12-22T23:00:00Z'), 'closed');
  assert.strictEqual(at('2027-01-04T11:01:00Z'), 'ended');
  assert.strictEqual(m.phaseAt(null), 'none');
  assert.strictEqual(m.validate(row), null);
  assert.match(m.validate({ ...row, reopens_at: row.closes_at }), /after "Close at"/);
  assert.match(m.validate({ ...row, notice_from: '2026-12-30T00:00:00Z' }), /on or before/);
  assert.strictEqual(m.fromLocalInput(m.toLocalInput(row.closes_at)), '2026-12-22T23:00:00.000Z');
});
