'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { mulberry32 } = require('./random');
const { ROOT, SIMULATOR_DIR, readJSON } = require('./settings');

function drawComputers({ tierNodes, computingNodes }, int, real) {
  if (tierNodes) {
    const [cloudNodes, edge, accessPoints] = [tierNodes.cloud, tierNodes.edge, tierNodes.accessPoints].map(int);
    return { nodes: cloudNodes + edge + accessPoints, accessPoints, cloudNodes };
  }
  const nodes = int(computingNodes);
  const accessPoints = Math.max(1, Math.round(nodes * real([0.2, 0.5])));
  const cloudNodes = Math.max(1, Math.round(nodes * real([0.1, 0.3])));
  return { nodes, accessPoints, cloudNodes };
}

function drawConfiguration(base, profile, seed) {
  const rnd = mulberry32(seed);
  const real = ([a, b]) => a + rnd() * (b - a);
  const int = ([a, b]) => a + Math.floor(rnd() * (b - a + 1));
  const c = JSON.parse(JSON.stringify(base));

  const users = int(profile.users);
  const { nodes, accessPoints, cloudNodes } = drawComputers(profile, int, real);
  Object.assign(c.useCase.new, {
    numberOfUsers: users,
    numberOfHelpers: Math.ceil(users / 2),
    numberOfAccessPoints: accessPoints,
    numberOfCloudNodes: cloudNodes,
    numberOfEdgeNodes: Math.max(1, nodes - accessPoints - cloudNodes),
    numberOfServiceComponentsPerService: int(profile.components),
    numberOfServiceComponentsVersions: int(profile.versions)
  });

  const dataSize = real(profile.dataSizeMin);
  const together = (a, b) => { const x = rnd(); return [a, b].map(([low, high]) => low + x * (high - low)); };
  let level;
  if (profile.cpuDemand) {
    const [cpu, memory] = together(profile.cpuDemand, profile.memoryDemand);
    level = Math.max(cpu, memory);
    c.demand = { cpu: cpu / level, memory: memory / level };
  } else level = real(profile.capacityPercentage);
  Object.assign(c.useCase.serviceConfig, {
    capacityPercentage: level,
    executionWorkloadSeconds: profile.workloadSeconds[int([0, profile.workloadSeconds.length - 1])],
    minDataSize: dataSize,
    maxDataSize: dataSize * 3,
    minReliability: real(profile.serviceReliabilityMin),
    maxReliability: 0.998
  });

  const bandwidth = real(profile.bandwidthScale);
  const delay = real(profile.delayScale);
  const [cpuCapacity, memoryCapacity] = together(profile.cpuCapacity || profile.capacityScale, profile.memoryCapacity || profile.capacityScale);
  const drop = real(profile.nodeReliabilityDrop);
  const infra = c.useCase.computingNodesConfig;
  for (const key of Object.keys(infra)) {
    if (/Bandwidth/.test(key)) infra[key] *= bandwidth;
    else if (/Rtt/.test(key)) infra[key] *= delay;
    else if (/CPUMIPS/.test(key)) infra[key] *= cpuCapacity;
    else if (/MemoryMB/.test(key)) infra[key] *= memoryCapacity;
    else if (/^min.*Reliability/.test(key)) infra[key] -= drop;
  }
  Object.assign(c, { type: 'new', dataGeneration: false, scale: 'scenario' });
  return c;
}

function scaleDemand(services, profile, seed, demand) {
  const rnd = mulberry32(seed ^ 0x5ca1ab1e);
  const real = range => (range ? range[0] + rnd() * (range[1] - range[0]) : 1);
  const cpu = demand?.cpu ?? real(profile.cpuDemandScale);
  const memory = demand?.memory ?? real(profile.memoryDemandScale);
  if (cpu === 1 && memory === 1) return services;
  for (const factor of [cpu, memory]) if (!(factor > 0 && factor <= 1)) throw new Error('Demand scales must be above 0 and at most 1');
  for (const { characteristics: c } of services.flatMap(s => s.components.flatMap(part => part.versions))) {
    c.cpu *= cpu;
    c.cpuWorkloadMI *= cpu;
    c.memory *= memory;
  }
  return services;
}

function createScenario(profile, seed) {
  const base = readJSON(path.join(SIMULATOR_DIR, 'client', 'configurations.json'));
  const configuration = drawConfiguration(base, profile, seed);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecsp-'));
  try {
    fs.writeFileSync(path.join(dir, 'configurations.json'), JSON.stringify(configuration));
    execFileSync(process.execPath, ['-r', path.join(__dirname, 'random.js'), path.join(SIMULATOR_DIR, 'client', 'platform-simulator.js')], {
      cwd: dir,
      stdio: 'pipe',
      env: { ...process.env, ECSP_SEED: String(seed), NODE_PATH: path.join(ROOT, 'node_modules') }
    });
    const read = name => readJSON(path.join(dir, 'scenario', `${name}.json`));
    return {
      computingNodes: read('nodes'),
      helperNodes: read('helpers'),
      usersNodes: read('users'),
      services: scaleDemand(read('services'), profile, seed, configuration.demand),
      componentConnections: read('componentsConnections'),
      infraConnections: read('infraConnections'),
      executionWorkloadSeconds: configuration.useCase.serviceConfig.executionWorkloadSeconds
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { createScenario, drawConfiguration, scaleDemand };
