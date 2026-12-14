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
