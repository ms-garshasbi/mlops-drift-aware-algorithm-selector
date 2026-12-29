'use strict';
console.log = () => {};
const { seedGlobalRandom } = require('./random');
const { createScenario } = require('./scenario');
const { runPool, responseTimeReference } = require('./algorithms');
const { scenarioFeatures } = require('./features');
const { layersOf } = require('./placement');
const { loadConfig } = require('./settings');

const config = loadConfig();
const quick = config.pool.filter(a => a !== 'GA');
let warm = false;
let kept = null;

function warmUp(scenario, reference) {
  if (!warm) for (let i = 0; i < 3; i++) runPool(scenario, reference, config, quick);
  warm = true;
}

function measure({ seed, profile }) {
  const scenario = createScenario(profile, seed);
  const reference = responseTimeReference(scenario, config);
  if (reference === null) return { skipped: 'no heuristic placement' };
  const features = scenarioFeatures(scenario);
  warmUp(scenario, reference);
  seedGlobalRandom(seed);
  const results = runPool(scenario, reference, config);
  if (config.pool.every(a => results[a].error)) return { skipped: 'no algorithm in the pool found a placement' };
  return { features, results };
}

function create({ seed, profile }) {
  const scenario = createScenario(profile, seed);
  if (!warm) warmUp(scenario, responseTimeReference(scenario, config) ?? 1);
  kept = { seed, scenario };
  return { features: scenarioFeatures(scenario) };
}

function solve({ algorithm }) {
  const reference = algorithm === 'SA' || algorithm === 'GA' || algorithm === 'H-PSO' ? responseTimeReference(kept.scenario, config) : null;
  seedGlobalRandom(kept.seed);
  let layers = null;
  const result = runPool(kept.scenario, reference, config, [algorithm], solution => { layers = layersOf(kept.scenario, solution); })[algorithm];
  return { result, layers };
}

process.on('message', message => {
  const seed = message.seed ?? kept?.seed;
  try {
    process.send({ seed, ...({ create, solve }[message.action] || measure)(message) });
  } catch (error) {
    process.send({ seed, skipped: String(error.message || error).slice(0, 200) });
  }
});
process.on('disconnect', () => process.exit(0));
