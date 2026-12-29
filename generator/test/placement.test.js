'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createScenario } = require('../src/scenario');
const { runPool, responseTimeReference } = require('../src/algorithms');
const { layersOf } = require('../src/placement');
const { loadConfig, resolveProfile } = require('../src/settings');
const config = loadConfig();

test('every component of a real placement is counted in its layer', () => {
  const scenario = createScenario(resolveProfile(config, 'normal'), 5);
  const log = console.log; console.log = () => {};
  let solution;
  runPool(scenario, responseTimeReference(scenario, config), config, ['LRC'], found => { solution = found; });
  console.log = log;
  const layers = layersOf(scenario, solution);
  const components = scenario.services.flatMap(s => s.components).length;
  assert.strictEqual(Object.values(layers).reduce((a, b) => a + b), components);
  assert.strictEqual(layers.devices, 2 * scenario.services.length);
  const last = scenario.computingNodes.length;
  assert.deepStrictEqual(layersOf(scenario, [[1, 1, 1, last + 1], [1, 2, 1, 1], [1, 3, 1, last], [1, 4, 1, last]]), { cloud: 2, edge: 0, accessPoints: 1, devices: 1 });
});
