'use strict';

function normalisedCosts(results, pool, weights, fallback) {
  const ok = pool.filter(a => results[a] && !results[a].error);
  if (ok.length === 0) return null;
  const max = key => Math.max(...ok.map(a => results[a][key]));
  const ratio = (value, limit) => (limit > 0 ? value / limit : 0);
  const [rt, soft, hard, time] = ['responseTime', 'softwareReliability', 'hardwareReliability', 'runtimeMs'].map(max);
  const quality = {};
  const all = [...new Set(fallback ? [...pool, fallback] : pool)];
  for (const a of all) {
    if (!results[a] || results[a].error) continue;
    const r = results[a];
    quality[a] = weights.responseTime * ratio(r.responseTime, rt)
      + weights.softwareReliability * (1 - ratio(r.softwareReliability, soft))
      + weights.hardwareReliability * (1 - ratio(r.hardwareReliability, hard));
  }
  const worst = Math.max(...ok.map(a => quality[a]));
  const limit = value => Math.min(1, Math.max(0, value));
  const out = {};
  for (const a of all) {
    out[a] = quality[a] === undefined
      ? { quality: 1, runtime: 1 }
      : { quality: limit(ratio(quality[a], worst)), runtime: limit(ratio(results[a].runtimeMs, time)) };
  }
  return out;
}

function labelScenario(results, pool, weights, alphas, fallback) {
  const n = normalisedCosts(results, pool, weights, fallback);
  if (!n) return null;
  return alphas.map(alpha => {
    const beta = Number((1 - alpha).toFixed(4));
    const cost = a => alpha * n[a].quality + beta * n[a].runtime;
    const costs = Object.fromEntries(pool.map(a => [a, cost(a)]));
    const label = pool.reduce((best, a) => (costs[a] < costs[best] ? a : best), pool[0]);
    return { alpha, beta, costs, label, ...(fallback && { fallbackCost: cost(fallback) }) };
  });
}

module.exports = { normalisedCosts, labelScenario };
