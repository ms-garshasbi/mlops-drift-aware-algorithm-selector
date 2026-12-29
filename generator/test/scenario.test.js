'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createScenario, scaleDemand } = require('../src/scenario');
const { scenarioFeatures } = require('../src/features');
const { loadConfig, resolveProfile } = require('../src/settings');
const config = loadConfig();

test('the same seed gives the same scenario, another seed a different one', () => {
  const p = resolveProfile(config, 'normal');
  assert.deepStrictEqual(createScenario(p, 5), createScenario(p, 5));
  assert.notDeepStrictEqual(createScenario(p, 5), createScenario(p, 6));
});

test('profiles control the number of users and the demand', () => {
  for (const name of Object.keys(config.profiles)) {
    const p = resolveProfile(config, name);
    for (const seed of [11, 12, 13]) {
      const f = scenarioFeatures(createScenario(p, seed));
      assert.ok(f.users >= p.users[0] && f.users <= p.users[1], `${name}: ${f.users} users`);
      assert.ok(f.service_data_size_mean >= p.dataSizeMin[0] && f.service_data_size_mean <= p.dataSizeMin[1] * 3);
      for (const [k, v] of Object.entries(f)) assert.ok(Number.isFinite(v), `${k} is ${v}`);
    }
  }
});

test('CPU and memory demand can change separately', () => {
  const ratio = name => {
    const f = scenarioFeatures(createScenario(resolveProfile(config, name), 21));
    return (f.service_cpu_mean / f.node_cpu_mean) / (f.service_memory_mean / f.node_memory_mean);
  };
  const normal = ratio('normal');
  assert.ok(ratio('cpu-heavy') > normal * 2);
  assert.ok(ratio('memory-heavy') < normal / 2);
  const services = () => [{ components: [{ versions: [{ characteristics: { cpu: 100, cpuWorkloadMI: 25, memory: 100 } }] }] }];
  assert.deepStrictEqual(scaleDemand(services(), {}, 1), services());
  assert.throws(() => scaleDemand(services(), { cpuDemandScale: [2, 2] }, 1), /at most 1/);
});
