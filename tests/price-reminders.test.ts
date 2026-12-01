import test from 'node:test';
import assert from 'node:assert/strict';
import { createPriceReminderTracker, priceReminderCandidates, PRICE_STOP_MS } from '../src/services/priceReminders';
import type { Place } from '../src/types/admin';

const stamp = Date.parse('2026-12-01T14:00:00Z');
const site = (kind: Place['kind']): Place => ({
  kind, id: kind, name: kind, lat: -23.55, lng: -46.63, active: true,
  address: '', sourceUrl: '', description: '', website: '', phone: ''
});
const fix = (after: number, latitude = -23.55, speed: number | null = 0, accuracy = 9) => ({
  timestamp: stamp + after, coords: [latitude, -46.63] as [number, number], speedMetersPerSecond: speed, accuracyMeters: accuracy
});

test('station and hotel reminders require a minute of stationary fixes near the same place', () => {
  for (const kind of ['fuel', 'hotel', 'inn'] as const) {
    const candidates = priceReminderCandidates([site(kind)], []);
    const tracker = createPriceReminderTracker();
    for (let after = 0; after < PRICE_STOP_MS; after += 4000) {
      const sample = fix(after, undefined, null);
      assert.equal(tracker.observe(sample, candidates, sample.timestamp)?.visited, undefined);
    }
    const sample = fix(PRICE_STOP_MS, undefined, null);
    const update = tracker.observe(sample, candidates, sample.timestamp);
    assert.equal(update?.parked, true);
    assert.equal(update?.visited?.id, kind);
  }
});

test('movement, unsupported accuracy and GPS gaps interrupt a visit', () => {
  const candidates = priceReminderCandidates([site('fuel')], []);
  const tracker = createPriceReminderTracker();
  for (let after = 0; after <= PRICE_STOP_MS * 2; after += 4000) {
    const sample = fix(after, undefined, after === 56_000 ? 15 : 0, after === 100_000 ? 100 : 10);
    assert.equal(tracker.observe(sample, candidates, sample.timestamp)?.visited, undefined);
  }
  const sample = fix(300_000);
  assert.equal(tracker.observe(sample, candidates, sample.timestamp)?.visited, undefined);
});

test('a toll reminder requires the approach and departure on opposite sides', () => {
  const candidates = priceReminderCandidates([site('toll')], []);
  const crossing = createPriceReminderTracker();
  const sequence = [fix(0, -23.552, 20), fix(5000, -23.5501, 20), fix(10_000, -23.5483, 20)];
  assert.equal(crossing.observe(sequence[0], candidates, sequence[0].timestamp)?.passed, undefined);
  assert.equal(crossing.observe(sequence[1], candidates, sequence[1].timestamp)?.passed, undefined);
  const result = crossing.observe(sequence[2], candidates, sequence[2].timestamp);
  assert.equal(result?.passed?.id, 'toll');
  assert.equal(result?.parked, false);
  const turn = createPriceReminderTracker();
  for (const sample of [...sequence.slice(0, 2), fix(10_000, -23.5518, 18)]) {
    assert.equal(turn.observe(sample, candidates, sample.timestamp)?.passed, undefined);
  }
});

test('short gaps between fixes can still verify a gantry crossing', () => {
  const candidates = priceReminderCandidates([site('toll')], []);
  const tracker = createPriceReminderTracker();
  const before = fix(0, -23.5512, 32);
  const after = fix(8000, -23.5488, 32);
  tracker.observe(before, candidates, before.timestamp);
  assert.equal(tracker.observe(after, candidates, after.timestamp)?.passed?.id, 'toll');
});
