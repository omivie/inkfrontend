// Planner opens on the day the owner was last on, not today (owner 2026-12-06).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../inkcartridges/js/admin/pages/planner.js'), 'utf8');

test('planner init reads the remembered day and falls back to today', () => {
  const init = src.slice(src.indexOf('async init(container)'));
  assert.match(init, /localStorage\.getItem\(LAST_DAY_KEY\)/);
  assert.match(init, /_selectedDate = lastOk \? last : isoDate\(new Date\(\)\)/);
  assert.match(init, /_anchorDate\s+= lastOk \? parseLocalDate\(last\) : new Date\(\)/);
});

test('renderAll is the one writer of the remembered day', () => {
  assert.strictEqual(src.split('localStorage.setItem(LAST_DAY_KEY').length - 1, 1);
  const render = src.slice(src.indexOf('function renderAll()'), src.indexOf('function renderAll()') + 400);
  assert.match(render, /localStorage\.setItem\(LAST_DAY_KEY, _selectedDate\)/);
});

// One business list, no personal columns (owner 2026-12-25).
test('planner shows one business list and hides the retired personal tasks', () => {
  assert.match(src, /RETIRED_OWNERS = \['vieland', 'jackson'\]/);
  assert.match(src, /_tasks = rows\.filter\(t => !RETIRED_OWNERS\.includes\(t\.owner\)\)/);
  assert.strictEqual(src.split('class="planner-col"').length - 1, 1);
  assert.doesNotMatch(src, /name="owner"|data-region="(vieland|jackson)"/);
  assert.match(src, /owner:\s+'general',/);
});

test('planner days are local days, not UTC days', () => {
  const start = src.indexOf('function isoDate(date)');
  const isoDate = new Function(`${src.slice(start, src.indexOf('\n}', start) + 2)}; return isoDate;`)();
  assert.strictEqual(isoDate(new Date(2026, 11, 26)), '2026-12-26');
  assert.strictEqual(isoDate(new Date(2026, 11, 26, 23, 59)), '2026-12-26');
});
