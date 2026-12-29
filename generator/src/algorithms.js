'use strict';
const path = require('path');
const { ROOT, SIMULATOR_DIR, readJSON } = require('./settings');
const solvers = require(path.join(SIMULATOR_DIR, 'server', 'solvers.js'));

const HEURISTICS = { LRC: solvers.leastRequiredCPU, TCA: solvers.taskContinuationAffinity, MP: solvers.mostPowerful, LP: solvers.leastPowerful, MR: solvers.mostReliablity, MDS: solvers.mostDataSize };
const NEURAL = readJSON(path.join(ROOT, 'models', 'neural-placement-weights.json')).models;
const clone = value => JSON.parse(JSON.stringify(value));

class NeuralPlacement extends solvers.NCO {
  constructor(scenario, layers) {
    super(scenario);
    this.layers = layers;
    this.values = layers.map(n => new Float64Array(n));
  }
  _normalizationScale(values, label) {
    let maximum = 0;
    for (const value of values.map(Number)) {
      if (!Number.isFinite(value) || value < 0) throw new Error(`NCO normalization received an invalid ${label} value.`);
      if (value > maximum) maximum = value;
    }
    return maximum > 0 ? maximum : 1;
  }
  validateWeights(w) {
    let expected = 0;
    for (let l = 1; l < this.layers.length; l++) expected += this.layers[l] * this.layers[l - 1];
    if (w.length !== expected) throw new Error(`Expected ${expected} weights, received ${w.length}`);
  }
  formula(bandwidth, node, version, w, scale) {
    const c = node.characteristics;
    const x = this.values[0];
    x[0] = this._resource(c, 'memory') / scale.nodeMemory;
    x[1] = this._resource(c, 'cpu') / scale.nodeCPU;
    x[2] = this._nodeReliability(node);
    x[3] = this._resource(version, 'memory') / scale.versionMemory;
    x[4] = this._resource(version, 'cpu') / scale.versionCPU;
    x[5] = version.dataSize / scale.dataSize;
    x[6] = version.reliabilityScore;
    x[7] = Number.isFinite(bandwidth) ? bandwidth / scale.bandwidth : 1;
    const last = this.layers.length - 1;
    let t = 0;
    for (let l = 1; l <= last; l++) {
      const input = this.values[l - 1];
      const output = this.values[l];
      for (let j = 0; j < output.length; j++) {
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += w[t++] * input[i];
        output[j] = l === last ? sum : Math.tanh(sum);
      }
    }
    return this.values[last][0];
  }
}

function withScoreFix(solver, reference) {
  solver._responseTimeUpperBoundCached = () => reference;
  return solver;
}

function runHeuristic(name, scenario) { return new HEURISTICS[name](clone(scenario)).run().solution; }

function prepare(name, scenario, reference, config) {
  const settings = config.algorithms[name];
  if (HEURISTICS[name]) {
    const solver = new HEURISTICS[name](clone(scenario));
    return () => solver.run().solution;
  }
  if (NEURAL[name]) {
    const solver = new NeuralPlacement(clone(scenario), NEURAL[name].layers);
    return () => solver.test(NEURAL[name].weights).solution;
  }
  if (name === 'SA') {
    const solver = withScoreFix(new solvers.simulatedAnnealing({ ans: { ...clone(scenario), configsSA: settings }, algo: 'SA' }), reference);
    return () => solver.run().solution;
  }
  if (name === 'GA') {
    const solver = withScoreFix(new solvers.geneticAlgorithm({ ans: { ...clone(scenario), configsGA: settings }, algo: 'GA' }), reference);
    return () => solver.run().solution;
  }
  if (name === 'H-PSO') {
    const { seedMutationRate, ...pso } = settings;
    const ans = { ...clone(scenario), configsPSO: pso, configsSA: { temperature: 1, termination: 0.5, alpha: 0.5, rate: seedMutationRate } };
    const solver = withScoreFix(new solvers.particleSwarmOptimization({ ans, algo: 'PSO' }), reference);
    const mutator = new solvers.simulatedAnnealing({ ans, algo: 'SA' });
    return () => {
      const swarm = [];
      for (const h of config.referenceHeuristics) {
        try { swarm.push(runHeuristic(h, scenario)); } catch {  }
      }
      const seeds = swarm.length;
      for (let i = 0; seeds > 0 && swarm.length < pso.populationSize && i < 20 * pso.populationSize; i++) {
        const candidate = mutator.neighborSolution(swarm[i % seeds]);
        if (mutator._isResourceFeasible(candidate)) swarm.push(candidate);
      }
      return solver.run(swarm).solution;
    };
  }
  throw new Error(`Unknown algorithm "${name}"`);
}

function measure(evaluator, solution) {
  evaluator.assertFeasibleSolution(solution, 'solution');
  const m = evaluator.calculateAll(solution);
  return { responseTime: m.ResponseTime, softwareReliability: m.ServiceReliability, hardwareReliability: m.PlatformReliability };
}

function responseTimeReference(scenario, config) {
  const evaluator = new solvers.solutionOperation(scenario);
  const times = [];
  for (const h of config.referenceHeuristics) {
    try { times.push(measure(evaluator, runHeuristic(h, scenario)).responseTime); } catch {  }
  }
  return times.length ? Math.max(...times) : null;
}

function runPool(scenario, reference, config, names = [...new Set([...config.pool, config.fallback])], placed = () => {}) {
  const evaluator = new solvers.solutionOperation(scenario);
  const results = {};
  for (const name of names) {
    try {
      const run = prepare(name, scenario, reference, config);
      const start = performance.now();
      const solution = run();
      const runtimeMs = performance.now() - start;
      results[name] = { ...measure(evaluator, solution), runtimeMs };
      placed(solution);
    } catch (error) {
      results[name] = { error: String(error.message || error).slice(0, 200) };
    }
  }
  return results;
}

module.exports = { runPool, responseTimeReference, NeuralPlacement, solvers, NEURAL };
