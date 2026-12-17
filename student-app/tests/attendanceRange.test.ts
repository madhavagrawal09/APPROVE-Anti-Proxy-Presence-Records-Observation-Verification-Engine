import {test} from 'node:test';
import assert from 'node:assert/strict';
import {customRange,isReportDate,recentRange} from '../src/attendanceRange.ts';

test('relative presets include today and cross a month or year boundary in UTC', () => {
  const now = new Date('2027-01-05T00:20:00Z');
  assert.deepEqual(recentRange(7,now),{from:'2026-12-30',to:'2027-01-05'});
  assert.deepEqual(recentRange(15,now),{from:'2026-12-22',to:'2027-01-05'});
  assert.deepEqual(recentRange(30,now),{from:'2026-12-07',to:'2027-01-05'});
});
test('custom ranges enforce valid dates, inclusive equality, and ordering', () => {
  assert.equal(isReportDate('2026-02-29'),false);
  assert.equal(isReportDate('2028-02-29'),true);
  assert.equal(isReportDate('0000-01-01'),false);
  assert.equal(customRange('2026-11-15','2026-11-01'),null);
  assert.equal(customRange('2026-2-1','2026-02-01'),null);
  assert.deepEqual(customRange(' 2026-11-01 ','2026-11-01'),{from:'2026-11-01',to:'2026-11-01'});
});
