'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalisedCosts, labelScenario } = require('../src/labels');
const { loadConfig, alphas } = require('../src/settings');

const weights = { responseTime: 1 / 3, softwareReliability: 1 / 3, hardwareReliability: 1 / 3 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
const results = {
  fast: { responseTime: 2, softwareReliability: 0.8, hardwareReliability: 1, runtimeMs: 1 },
  good: { responseTime: 1, softwareReliability: 1, hardwareReliability: 1, runtimeMs: 100 },
  broken: { error: 'no placement' }
};
const pool = ['fast', 'good', 'broken'];

test('costs match a hand calculation of Eq. 8 and Eq. 9', () => {
  const n = normalisedCosts(results, pool, weights);
  near(n.fast.quality, 1); near(n.good.quality, (1 / 6) / 0.4);
  near(n.fast.runtime, 0.01); near(n.good.runtime, 1);
  assert.deepStrictEqual(n.broken, { quality: 1, runtime: 1 });
  const [row] = labelScenario(results, pool, weights, [0.5]);
  near(row.costs.fast, 0.505); near(row.costs.good, 0.5 * (1 / 6) / 0.4 + 0.5);
});

test('the label follows the SLA weights and is always the cheapest algorithm', () => {
  const rows = labelScenario(results, pool, weights, alphas(loadConfig().trainingAlphaStep));
  assert.strictEqual(rows.length, 11);
  assert.strictEqual(rows[0].label, 'fast');
  assert.strictEqual(rows[10].label, 'good');
  for (const r of rows) { near(r.alpha + r.beta, 1); near(r.costs[r.label], Math.min(...Object.values(r.costs))); near(r.costs.broken, 1); }
});

test('a scenario where every algorithm failed has no label', () => {
  assert.strictEqual(labelScenario({ a: { error: 'x' } }, ['a'], weights, [0, 1]), null);
});

test('a fallback outside the pool is scored on the scale of the pool and never becomes the label', () => {
  const more = { ...results, spare: { responseTime: 0.5, softwareReliability: 1, hardwareReliability: 1, runtimeMs: 500 } };
  const plain = labelScenario(more, pool, weights, [0, 1]);
  const rows = labelScenario(more, pool, weights, [0, 1], 'spare');
  assert.deepStrictEqual(rows.map(r => r.costs), plain.map(r => r.costs));
  near(rows[0].fallbackCost, 1);
  near(rows[1].fallbackCost, (0.25 / 3) / 0.4);
  assert.ok(rows.every(r => pool.includes(r.label)));
  near(labelScenario(more, pool, weights, [1], 'broken')[0].fallbackCost, 1);
  near(labelScenario(more, pool, weights, [1], 'good')[0].fallbackCost, rows[1].costs.good);
});
