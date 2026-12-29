'use strict';
const { solvers } = require('./algorithms');

function stats(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return [mean, Math.sqrt(variance)];
}
const total = values => values.reduce((a, b) => a + b, 0);

function scenarioFeatures(scenario) {
  const op = new solvers.solutionOperation(scenario);
  const nodes = scenario.computingNodes.map(n => n.characteristics);
  const versions = scenario.services.flatMap(s => s.components.flatMap(c => c.versions.map(v => v.characteristics)));
  const versionCount = scenario.services[0].components[0].versions.length;
  const bandwidth = [];
  const delay = [];
  scenario.infraConnections.forEach((row, i) => row.forEach((link, j) => {
    if (i !== j && link[0] > 0 && Number.isFinite(link[1])) { bandwidth.push(link[0]); delay.push(link[1]); }
  }));

  const f = {};
  const add = (name, values) => { [f[`${name}_mean`], f[`${name}_std`]] = stats(values); };
  const cpu = nodes.map(n => op._resource(n, 'cpu'));
  const memory = nodes.map(n => op._resource(n, 'memory'));
  const cpuDemand = versions.map(v => op._resource(v, 'cpu'));
  const memoryDemand = versions.map(v => op._resource(v, 'memory'));
  const dataSize = versions.map(v => v.dataSize);
  add('node_cpu', cpu);
  add('node_memory', memory);
  add('node_reliability', scenario.computingNodes.map(n => op._nodeReliability(n)));
  f.cpu_ratio = total(cpu) / (total(cpuDemand) / versionCount);
  f.memory_ratio = total(memory) / (total(memoryDemand) / versionCount);
  add('service_cpu', cpuDemand);
  add('service_memory', memoryDemand);
  add('service_data_size', dataSize);
  add('service_reliability', versions.map(v => v.reliabilityScore));
  add('link_bandwidth', bandwidth);
  add('link_delay', delay);
  f.bandwidth_ratio = total(bandwidth) / (total(dataSize) / versionCount);
  f.users = scenario.usersNodes.length;
  f.computing_nodes = scenario.computingNodes.length;
  f.components = scenario.services[0].components.length;
  f.versions = versionCount;
  return f;
}

module.exports = { scenarioFeatures };
