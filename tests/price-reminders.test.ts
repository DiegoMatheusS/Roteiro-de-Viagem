import test from 'node:test';
import assert from 'node:assert/strict';
import { createPriceReminderTracker, FUEL_STOP_MS, markPriceReminderShown, priceReminderCandidates, priceReminderNotification, priceReminderOnCooldown, PRICE_STOP_MS, planPriceReminder, readPriceRemindersPreference, writePriceRemindersPreference } from '../src/services/priceReminders';
import type { Place } from '../src/types/admin';

const stamp = Date.parse('2026-12-01T14:00:00Z');
const site = (kind: Place['kind']): Place => ({
  kind, id: kind, name: kind, lat: -23.55, lng: -46.63, active: true,
  address: '', sourceUrl: '', description: '', website: '', phone: ''
});
const fix = (after: number, latitude = -23.55, speed: number | null = 0, accuracy = 9) => ({
  timestamp: stamp + after, coords: [latitude, -46.63] as [number, number], speedMetersPerSecond: speed, accuracyMeters: accuracy
});

test('station reminders require a few minutes stopped; lodging requires a minute', () => {
  for (const kind of ['fuel', 'hotel', 'inn'] as const) {
    const stopMs = kind === 'fuel' ? FUEL_STOP_MS : PRICE_STOP_MS;
    const candidates = priceReminderCandidates([site(kind)], []);
    const tracker = createPriceReminderTracker();
    for (let after = 0; after < stopMs; after += 4000) {
      const sample = fix(after, undefined, null);
      assert.equal(tracker.observe(sample, candidates, sample.timestamp)?.visited, undefined);
    }
    const sample = fix(stopMs, undefined, null);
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
  const sequence = [fix(0, -23.552, 20), fix(5000, -23.5501, 20), fix(10_000, -23.5478, 20)];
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
  const after = fix(8000, -23.548, 32);
  tracker.observe(before, candidates, before.timestamp);
  assert.equal(tracker.observe(after, candidates, after.timestamp)?.passed?.id, 'toll');
});

test('fuel reminder fires within 150 m of the station, not beyond', () => {
  const candidates = priceReminderCandidates([site('fuel')], []);
  const near = createPriceReminderTracker(); // ~111 m north of the station
  let visited;
  for (let after = 0; after <= FUEL_STOP_MS; after += 4000) {
    const sample = fix(after, -23.549, null);
    visited = near.observe(sample, candidates, sample.timestamp)?.visited ?? visited;
  }
  assert.equal(visited?.id, 'fuel');
  const far = createPriceReminderTracker(); // ~222 m north
  for (let after = 0; after <= FUEL_STOP_MS; after += 4000) {
    const sample = fix(after, -23.548, null);
    assert.equal(far.observe(sample, candidates, sample.timestamp)?.visited, undefined);
  }
});

test('preference defaults on, can be turned off, and cooldown persists per place for a day', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  assert.equal(readPriceRemindersPreference(storage), true);
  writePriceRemindersPreference(false, storage);
  assert.equal(readPriceRemindersPreference(storage), false);
  assert.equal(priceReminderOnCooldown('posto-1', stamp, storage), false);
  markPriceReminderShown('posto-1', stamp, storage);
  assert.equal(priceReminderOnCooldown('posto-1', stamp + 60_000, storage), true);
  assert.equal(priceReminderOnCooldown('posto-2', stamp + 60_000, storage), false);
  assert.equal(priceReminderOnCooldown('posto-1', stamp + 25 * 60 * 60_000, storage), false);
});

test('fuel notification text asks for the fuel price in Portuguese', () => {
  const [reminder] = priceReminderCandidates([{ ...site('fuel'), name: 'Posto Central' }], []);
  const { title, body } = priceReminderNotification(reminder);
  assert.match(title, /posto/i);
  assert.match(body, /preço do combustível em Posto Central/);
});

test('toll reminder waits until about 200 m past the toll and does not fire while stopped there', () => {
  const candidates = priceReminderCandidates([site('toll')], []);
  const tracker = createPriceReminderTracker();
  // Approach, stop at the booth for a while: no reminder yet.
  assert.equal(tracker.observe(fix(0, -23.552, 20), candidates, stamp)?.passed, undefined);
  for (let after = 5000; after <= 120_000; after += 5000) {
    const sample = fix(after, -23.55005, 0);
    assert.equal(tracker.observe(sample, candidates, sample.timestamp)?.passed, undefined);
  }
  // Leaving: ~100 m past is still too early.
  assert.equal(tracker.observe(fix(125_000, -23.5491, 15), candidates, stamp + 125_000)?.passed, undefined);
  // ~220 m past: notify once.
  const done = tracker.observe(fix(132_000, -23.548, 15), candidates, stamp + 132_000);
  assert.equal(done?.passed?.id, 'toll');
  // Continuing away does not repeat.
  assert.equal(tracker.observe(fix(140_000, -23.547, 15), candidates, stamp + 140_000)?.passed, undefined);
});

test('in the background a reminder that cannot be notified waits and keeps its cooldown', () => {
  const fuel = { id: 'posto', name: 'Posto', coords: [-23.5, -46.6] as [number, number], kind: 'fuel' as const };
  const toll = { id: 'pedagio', name: 'Pedágio', coords: [-23.4, -46.5] as [number, number], kind: 'toll' as const, toll: {} as any };
  const base = { busy: false, queued: null, now: 1000, onCooldown: () => false };
  // Parked at the station, app hidden, no notification possible: nothing is spent.
  assert.deepEqual(planPriceReminder({ ...base, update: { parked: true, visited: fuel }, hidden: true, notify: () => false }), {});
  // Same with a notification: it counts as shown, no banner while hidden.
  assert.deepEqual(planPriceReminder({ ...base, update: { parked: true, visited: fuel }, hidden: true, notify: () => true }), { mark: 'posto' });
  // Visible again: the banner appears and only then the cooldown starts.
  assert.deepEqual(planPriceReminder({ ...base, update: { parked: true, visited: fuel }, hidden: false, notify: () => { throw new Error('no notification in front'); } }),
    { mark: 'posto', banner: fuel });
  // Toll passed in the background without notification: queued, not marked.
  const queued = planPriceReminder({ ...base, update: { parked: false, passed: toll }, hidden: true, notify: () => false });
  assert.deepEqual(queued, { queue: { place: toll, until: 1000 + 30 * 60_000, marked: false } });
  // Later, stopped with the app visible: banner and cooldown.
  assert.deepEqual(planPriceReminder({ ...base, queued: queued.queue!, update: { parked: true }, hidden: false, notify: () => false }),
    { mark: 'pedagio', banner: toll, queue: null });
  // A toll already notified does not spend the cooldown twice.
  assert.deepEqual(planPriceReminder({ ...base, queued: { place: toll, until: 5000, marked: true }, update: { parked: true }, hidden: false, notify: () => false }),
    { queue: null, banner: toll });
  // Cooldown blocks everything.
  assert.deepEqual(planPriceReminder({ ...base, onCooldown: () => true, update: { parked: true, visited: fuel }, hidden: false, notify: () => true }), {});
  // Driving away hides a fuel banner but keeps a toll banner.
  assert.deepEqual(planPriceReminder({ ...base, bannerKind: 'fuel', update: { parked: false }, hidden: false, notify: () => false }), { banner: null });
  assert.deepEqual(planPriceReminder({ ...base, bannerKind: 'toll', update: { parked: false }, hidden: false, notify: () => false }), {});
});
