import test from 'node:test';
import assert from 'node:assert/strict';
import { availabilityWindows, splitAvailability } from '../src/lib/availability.ts';

const date = '2030-03-01';
const window = (from:string, until:string) => ({date,from,until});
const plan = (windows:ReturnType<typeof window>[], minutes='30') => splitAvailability(windows,minutes,0);

test('multiple Moscow intervals split independently, sorted, leaving gaps and short tails', () => {
  const {slots,remainder} = plan([window('15:00','15:45'),window('10:00','11:40')], '45');
  assert.equal(slots.length,3);
  assert.equal(remainder,10);
  assert.deepEqual(slots.map(slot => slot.start.toISOString().slice(11,16)),['07:00','07:45','12:00']);
  assert.ok(slots.every(slot => slot.end.getTime()-slot.start.getTime() === 45*60000));
});

test('touching windows and midnight endpoints preserve exact boundaries', () => {
  const {slots,remainder} = plan([window('23:00','23:30'),window('23:30','00:00')]);
  assert.equal(remainder,0);
  assert.equal(slots.length,2);
  assert.equal(slots[1].end.toISOString(),'2030-03-01T21:00:00.000Z');
});

test('invalid durations, windows, overlaps, past dates and incomplete rows are rejected', () => {
  for (const minutes of ['0','','-1','0.5','60']) assert.throws(() => plan([window('10:00','10:30')],minutes));
  for (const windows of [[],[window('11:00','10:00')],[window('12:00','12:00')],[window('10:00','11:00'),window('10:30','11:30')]]) {
    assert.throws(() => plan(windows));
  }
  assert.throws(() => splitAvailability([window('10:00','11:00')],'30',Date.UTC(2031,0)));
  const fields = new FormData();
  fields.append('window_date',date);
  assert.throws(() => availabilityWindows(fields));
});
