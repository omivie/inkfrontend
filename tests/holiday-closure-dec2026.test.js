// Holiday shipping (owner 2026-12-25; first built 2026-12-09 as a closure).
// The shop always takes orders. Over the breaks set in Settings → Holiday
// Shipping, a line under the header says when an order ships and links to
// /holiday-hours. The backend decides the phase (GET /api/site/lock
// `closure`); site-guard.js only renders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const JS = path.join(__dirname, '../inkcartridges/js');
const read = (f) => fs.readFileSync(path.join(JS, f), 'utf8');
const guard = read('site-guard.js');

// Run the pure helpers out of the IIFE.
const pick = (name) => guard.match(new RegExp(`  function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`))[0];
const NAMES = ['nzFormat', 'nzTime', 'nzShortDay', 'nzLongDay', 'nzKey', 'shipCutoff', 'holidayShipDays', 'holidayNext', 'holidayNoticeText', 'holidayDays', 'holidayShipRows'];
const H = new Function(`const NZ = 'Pacific/Auckland'; const SHIP_CUTOFF_HOUR = 12;${NAMES.map(pick).join('')}; return { ${NAMES.join(', ')} };`)();

// Owner's dates: ship until 12pm Wed 23 Dec, again Tue 29 Dec to 12pm Thu
// 31 Dec, then from Tue 5 Jan 2027 (NZDT, UTC+13).
const TWO = [
  { closes_at: '2026-12-22T23:00:00Z', reopens_at: '2026-12-28T11:01:00Z' },
  { closes_at: '2026-12-30T23:00:00Z', reopens_at: '2027-01-04T11:01:00Z' },
];
// What the backend sends in each spell.
const BEFORE = { phase: 'notice', ...TWO[0], periods: TWO };
const XMAS = { phase: 'closed', ...TWO[0], periods: TWO };
const OPEN = { phase: 'notice', ...TWO[1], periods: TWO };
const NEW_YEAR = { phase: 'closed', ...TWO[1], periods: TWO };

test('site-guard renders the backend phase and never computes it from the clock', () => {
  assert.match(guard, /closure\.phase === 'notice' \|\| closure\.phase === 'closed'\)\) showHolidayNotice\(closure\)/);
  assert.match(guard, /const SHIP_CUTOFF_HOUR = 12;/);
  // The clock is read once: for the built-in dates, when the backend has none.
  assert.strictEqual(guard.split('Date.now()').length - 1, 1);
  assert.match(guard, /\(lock && lock\.closure\) \|\| builtInHoliday\(Date\.now\(\)\)/, 'saved dates win');
});

test('no saved dates: the owner dates in the code apply, then end by themselves', () => {
  const dates = guard.match(/  const HOLIDAY_DATES = \{[\s\S]*?\n  \};\n/)[0];
  const at = new Function(`${dates}${pick('builtInHoliday')}; return (iso) => builtInHoliday(Date.parse(iso));`)();
  const is = (iso, want) => {
    const { phase, closes_at, reopens_at, periods } = at(iso);
    assert.deepStrictEqual({ phase, closes_at, reopens_at, periods }, want, iso);
  };
  is('2026-12-24T22:00:00Z', XMAS);
  is('2026-12-28T11:00:59Z', XMAS);
  is('2026-12-28T11:01:00Z', OPEN);
  is('2026-12-30T22:59:59Z', OPEN);
  is('2026-12-30T23:00:00Z', NEW_YEAR);
  assert.strictEqual(at('2027-01-04T11:01:00Z'), null);
});

test('a holiday never covers the shop: only the maintenance lock does', () => {
  assert.doesNotMatch(guard, /showHolidayClosed|sg-holiday'|Closed for the holidays|orders are paused/);
  const run = guard.slice(guard.indexOf('async function run()'));
  assert.strictEqual(run.split('showOverlay(').length - 1, 1);
  assert.ok(run.indexOf('if (!lock?.enabled) return;') < run.indexOf('showOverlay('));
});

test('ship dates: every order time in the break has one clear row', () => {
  const rows = (c) => H.holidayShipRows(c).map((r) => r.join(' | '));
  const tail = [
    'After 12pm Thu 31 Dec, before 12pm Tue 5 Jan | Tue 5 Jan',
    'After 12pm Tue 5 Jan | Back to normal',
  ];
  const spell = ['Before 12pm Tue 29 Dec | Tue 29 Dec', 'Before 12pm Wed 30 Dec | Wed 30 Dec', 'Before 12pm Thu 31 Dec | Thu 31 Dec'];
  assert.deepStrictEqual(rows(XMAS), [...spell, ...tail]);
  assert.deepStrictEqual(rows(OPEN), [...spell, ...tail]);
  assert.deepStrictEqual(rows(NEW_YEAR), ['Before 12pm Tue 5 Jan | Tue 5 Jan', tail[1]]);
  assert.deepStrictEqual(rows(BEFORE).slice(0, 2), ['Before 12pm Wed 23 Dec | Wed 23 Dec', 'After 12pm Wed 23 Dec, before 12pm Tue 29 Dec | Tue 29 Dec']);
  // One break without `periods`; reopening on a Saturday ships on Monday, in
  // winter time (UTC+12) too.
  const winter = { phase: 'closed', closes_at: '2027-06-23T00:00:00Z', reopens_at: '2027-06-25T12:01:00Z' };
  assert.deepStrictEqual(rows(winter), ['Before 12pm Mon 28 Jun | Mon 28 Jun', 'After 12pm Mon 28 Jun | Back to normal']);
});

test('notice owns the value strip and renderStrip steps aside', () => {
  assert.match(guard, /strip\.dataset\.holiday = '1'/);
  assert.match(guard, /classList\.remove\('value-strip--idle'\)/, 'a failed value-props read must not leave the holiday line invisible');
  const utils = read('utils.js');
  const render = utils.slice(utils.indexOf('ValueProps.renderStrip = async function'), utils.indexOf('if (typeof window !== \'undefined\') window.ValueProps'));
  const guards = render.split('if (strip.dataset.holiday) return').length - 1;
  assert.strictEqual(guards, 2, 'checked before the dismissed branch AND after the await');
  assert.ok(render.lastIndexOf('if (strip.dataset.holiday) return') > render.indexOf('await this.load()'));
});

test('line under the header: names the ship day, or the next cutoff', () => {
  const closed = (day) => ({ long: `We are open for orders. Order now and it ships ${day}.`, short: `Orders ship ${day}` });
  assert.deepStrictEqual(H.holidayNoticeText(XMAS), closed('Tue 29 Dec'));
  assert.deepStrictEqual(H.holidayNoticeText(NEW_YEAR), closed('Tue 5 Jan'));
  assert.deepStrictEqual(H.holidayNoticeText(OPEN), { long: 'Order before 12pm Thu 31 Dec, or it ships Tue 5 Jan.', short: 'Order by 12pm Thu 31 Dec' });
  // The owner's own text wins, each in its own phase only.
  assert.strictEqual(H.holidayNoticeText({ ...OPEN, notice_message: ' Hello ' }).long, 'Hello');
  assert.deepStrictEqual(H.holidayNoticeText({ ...XMAS, notice_message: 'Hello' }), closed('Tue 29 Dec'));
  assert.strictEqual(H.holidayNoticeText({ ...XMAS, closed_message: 'Hi' }).short, 'Hi');
});

test('admin tab is registered and writes the holiday_closure row', () => {
  const settings = read('admin/pages/settings.js');
  assert.match(settings, /\{ id: 'holiday',\s+label: 'Holiday Shipping', module: '\.\/holiday-closure\.js' \}/);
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
  assert.match(m.validate({ ...row, reopens_at: row.closes_at }), /after "Last shipping cutoff"/);
  assert.match(m.validate({ ...row, notice_from: '2026-12-30T00:00:00Z' }), /on or before/);
  assert.strictEqual(m.fromLocalInput(m.toLocalInput(row.closes_at)), '2026-12-22T23:00:00.000Z');
});

test('day-by-day shipping: the shop never says it is closed', () => {
  assert.deepStrictEqual(H.holidayDays(TWO).map((r) => `${r.days}: ${r.hours}`), [
    'Wed 23 Dec: Shipping until 12pm',
    'Thu 24 Dec – Mon 28 Dec: No shipping',
    'Tue 29 Dec – Wed 30 Dec: Shipping',
    'Thu 31 Dec: Shipping until 12pm',
    'Fri 1 Jan – Mon 4 Jan: No shipping',
    'Tue 5 Jan: Shipping as normal',
  ]);
  assert.deepStrictEqual(H.holidayDays([]), []);
});

test('strip links to /holiday-hours; the page has its slots; checkout carries the line', () => {
  assert.match(guard, /a\.href = '\/holiday-hours'/);
  assert.match(guard, /Press here for shipping dates/);
  assert.match(guard, /getElementById\('holiday-ship-note'\)/);
  const checkout = fs.readFileSync(path.join(__dirname, '../inkcartridges/html/checkout.html'), 'utf8');
  assert.match(checkout, /<p id="holiday-ship-note"[^>]* hidden><\/p>/);
  assert.match(guard, /closure\.periods \|\| \[closure\]/, 'old backend without periods = one period');
  const page = fs.readFileSync(path.join(__dirname, '../inkcartridges/html/holiday-hours.html'), 'utf8');
  assert.match(page, /id="holiday-hours"/);
  assert.match(page, /data-hh-status/);
  assert.match(page, /data-hh-details hidden/);
  assert.match(page, /data-hh-ships/);
  assert.match(page, /data-hh-list/);
  assert.doesNotMatch(page.slice(page.indexOf('<main'), page.indexOf('</main>')), /cannot take orders|\bclosed\b|holiday hours/i);
  assert.doesNotMatch(guard, /'Closed'|`Open |'Open'/);
  assert.match(page, /\/js\/site-guard\.js\?v=/);
  for (const f of ['vercel.json', 'serve.json']) {
    assert.match(fs.readFileSync(path.join(__dirname, '../inkcartridges', f), 'utf8'), /"holiday-hours"|"\/holiday-hours"/);
  }
});

test('admin: several periods, overall span on top for an old backend', async () => {
  const page = read('admin/pages/holiday-closure.js');
  const pure = page.slice(page.indexOf('// ISO instant'), page.indexOf('function nz('));
  const tmp = path.join(os.tmpdir(), `hc2-${process.pid}.mjs`);
  fs.writeFileSync(tmp, pure);
  const m = await import(tmp);
  fs.unlinkSync(tmp);
  const row = { notice_from: '2026-12-09T11:00:00Z', periods: TWO, closes_at: TWO[0].closes_at, reopens_at: TWO[1].reopens_at };
  const at = (iso) => m.phaseAt(row, Date.parse(iso));
  assert.strictEqual(at('2026-12-22T23:00:00Z'), 'closed');
  assert.strictEqual(at('2026-12-28T11:01:00Z'), 'notice', 'open spell');
  assert.strictEqual(at('2026-12-30T23:00:00Z'), 'closed');
  assert.strictEqual(at('2027-01-04T11:01:00Z'), 'ended');
  assert.strictEqual(m.validate(row), null);
  assert.match(m.validate({ ...row, periods: [TWO[1], TWO[0]] }), /date order/);
  assert.match(page, /closes_at: periods\[0\]\?\.closes_at/);
  assert.match(page, /reopens_at: periods\[periods\.length - 1\]\?\.reopens_at/);
});
