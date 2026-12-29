'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Traffic } = require('../src/traffic');
const { createScenario } = require('../src/scenario');
const { scenarioFeatures } = require('../src/features');
const { loadConfig, resolveProfile } = require('../src/settings');
const { CONTROLS, toControls, fromControls } = require('../src/controls');
const config = loadConfig();
const normal = () => toControls(resolveProfile(config, 'normal'));

test('the traffic moves to another profile in small steps', () => {
  const t = new Traffic(config, 'normal');
  assert.deepStrictEqual(t.next(), resolveProfile(config, 'normal'));
  t.moveTo('more-users', 100);
  let before = resolveProfile(config, 'normal').users;
  for (let i = 1; i <= 100; i++) {
    const { users } = t.next();
    assert.ok(users.every(Number.isInteger) && users[0] >= before[0] && users[1] - before[1] <= 2, `step ${i}: ${users}`);
    before = users;
    if (i === 50) assert.deepStrictEqual(users, [31, 70]);
  }
  assert.deepStrictEqual(t.next(), resolveProfile(config, 'more-users'));
  assert.strictEqual(t.progress, 1);
});

test('a change of direction starts from where the traffic is now', () => {
  const t = new Traffic(config, 'normal');
  t.moveTo('cpu-heavy', 10);
  for (let i = 0; i < 5; i++) t.next();
  const half = t.current();
  const rounded = range => range.map(v => Number(v.toFixed(4)));
  assert.deepStrictEqual([rounded(half.cpuDemand), rounded(half.memoryDemand)], [[0.425, 0.725], [0.185, 0.47]]);
  t.moveTo('normal', 10);
  assert.deepStrictEqual(t.current(), half);
  for (let i = 0; i < 10; i++) t.next();
  assert.deepStrictEqual(t.current(), resolveProfile(config, 'normal'));
  t.moveTo('shifted-demand', 0);
  assert.deepStrictEqual(t.next(), resolveProfile(config, 'shifted-demand'));
  assert.throws(() => t.moveTo('nope', 10), /Unknown profile/);
  assert.throws(() => t.moveTo('normal', -1), /whole number/);
});

test('every profile gives a usable scenario halfway', () => {
  for (const name of Object.keys(config.profiles)) {
    const t = new Traffic(config, 'normal');
    t.moveTo(name, 2);
    const f = scenarioFeatures(createScenario(t.next(), 21));
    for (const [k, v] of Object.entries(f)) assert.ok(Number.isFinite(v), `${name}: ${k} is ${v}`);
  }
});

test('the sliders describe the same scenarios as the profile they start from', () => {
  for (const seed of [3, 4]) {
    const own = createScenario(fromControls(normal()), seed);
    assert.deepStrictEqual(scenarioFeatures(own), scenarioFeatures(createScenario(resolveProfile(config, 'normal'), seed)));
  }
});

test('every slider changes what it says', () => {
  const at = change => scenarioFeatures(createScenario(fromControls({ ...normal(), users: [10, 10], cloud: [4, 4], edge: [9, 9], accessPoints: [7, 7], ...change }), 5));
  const plain = at({});
  const ratio = (change, feature) => at(change)[feature] / plain[feature];
  assert.strictEqual(at({ users: [200, 200] }).users, 200);
  assert.strictEqual(at({ components: [50, 50] }).components, 50);
  assert.strictEqual(at({ versions: [10, 10] }).versions, 10);
  assert.strictEqual(at({ edge: [100, 100] }).computing_nodes, 111);
  assert.ok(ratio({ cpuDemand: [80, 80] }, 'service_cpu_mean') > 1.2);
  assert.ok(Math.abs(ratio({ cpuDemand: [80, 80] }, 'service_memory_mean') - 1) < 0.1);
  assert.ok(ratio({ memoryDemand: [80, 80] }, 'service_memory_mean') > 1.2);
  assert.ok(ratio({ cpuCapacity: [5, 5] }, 'node_cpu_mean') > 2.5 && Math.abs(ratio({ cpuCapacity: [5, 5] }, 'node_memory_mean') - 1) < 0.02);
  assert.ok(ratio({ memoryCapacity: [5, 5] }, 'node_memory_mean') > 2.5);
  assert.ok(ratio({ dataSize: [100, 100] }, 'service_data_size_mean') > 5);
  assert.ok(ratio({ bandwidth: [10, 10] }, 'link_bandwidth_mean') > 4);
  assert.ok(ratio({ delay: [10, 10] }, 'link_delay_mean') > 3);
  assert.ok(ratio({ softwareReliability: [50, 50] }, 'service_reliability_mean') < 0.95);
  assert.ok(ratio({ hardwareReliability: [50, 50] }, 'node_reliability_mean') < 0.9);
  assert.deepStrictEqual(fromControls({ ...normal(), work: [5, 5] }).workloadSeconds, [5, 5, 5, 5]);
});

test('every tier can get its own number of computers', () => {
  const own = { ...normal(), cloud: [2, 2], edge: [30, 30], accessPoints: [5, 5] };
  const tiers = profile => { const nodes = createScenario(profile, 8).computingNodes; return [3, 2, 1].map(x => nodes.filter(n => n.nodeTier === x).length); };
  assert.deepStrictEqual(tiers(fromControls(own)), [2, 30, 5]);
  const t = new Traffic(config, 'normal');
  assert.deepStrictEqual([t.values.cloud, t.values.edge, t.values.accessPoints], [[1, 10], [2, 22], [1, 18]]);
  t.moveToValues(own, 2);
  assert.deepStrictEqual(t.next().tierNodes, { cloud: [2, 6], edge: [16, 26], accessPoints: [3, 12] });
  assert.deepStrictEqual(tiers(t.next()), [2, 30, 5]);
  t.moveToValues(normal(), 2);
  assert.ok(t.next().tierNodes);
  assert.deepStrictEqual(t.next(), resolveProfile(config, 'normal'));
});

test('settings saved before the tiers had their own sliders still work', () => {
  const { cloud, edge, accessPoints, ...rest } = normal();
  const t = new Traffic(config, 'normal');
  t.restore({ ...t.save(), profile: 'custom', values: { ...rest, computers: [4, 50] } });
  assert.deepStrictEqual(t.values, normal());
});

test('impossible settings are refused', () => {
  const refused = (change, message) => assert.throws(() => fromControls({ ...normal(), ...change }), message);
  refused({ users: [20, 2] }, /must not be larger/);
  refused({ users: [1, 2001] }, /from 1 to 2000/);
  refused({ users: [1.5, 2] }, /whole/);
  refused({ users: undefined }, /two numbers/);
  refused({ extra: [1, 2] }, /Unknown setting/);
  refused({ users: [2, 2000], components: [3, 50] }, /at most 8,000/);
  assert.strictEqual(CONTROLS.length, Object.keys(normal()).length);
});
