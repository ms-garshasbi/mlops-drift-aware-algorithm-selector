'use strict';
const MAX_PARTS = 8000;

const CONTROLS = [
  { key: 'users', group: 'Load', name: 'Users', min: 1, max: 2000, step: 1, log: true },
  { key: 'components', group: 'Load', name: 'Components per service', min: 3, max: 50, step: 1 },
  { key: 'versions', group: 'Load', name: 'Versions per component', min: 1, max: 10, step: 1 },
  { key: 'cpuDemand', group: 'Demand', name: 'CPU demand', unit: '% of capacity', min: 5, max: 90, step: 1 },
  { key: 'memoryDemand', group: 'Demand', name: 'Memory demand', unit: '% of capacity', min: 5, max: 90, step: 1 },
  { key: 'dataSize', group: 'Demand', name: 'Data size', min: 1, max: 100, step: 0.5, log: true },
  { key: 'work', group: 'Demand', name: 'Work per component', unit: 's', min: 0.05, max: 5, step: 0.05, log: true },
  { key: 'cloud', group: 'Computers', name: 'Cloud', min: 1, max: 50, step: 1, log: true },
  { key: 'edge', group: 'Computers', name: 'Edge', min: 1, max: 100, step: 1, log: true },
  { key: 'accessPoints', group: 'Computers', name: 'Access points', min: 1, max: 100, step: 1, log: true },
  { key: 'cpuCapacity', group: 'Computers', name: 'CPU capacity', unit: '× standard', min: 0.2, max: 5, step: 0.1, log: true },
  { key: 'memoryCapacity', group: 'Computers', name: 'Memory capacity', unit: '× standard', min: 0.2, max: 5, step: 0.1, log: true },
  { key: 'bandwidth', group: 'Network', name: 'Bandwidth', unit: '× standard', min: 0.1, max: 10, step: 0.1, log: true },
  { key: 'delay', group: 'Network', name: 'Network delay', unit: '× standard', min: 0.1, max: 10, step: 0.1, log: true },
  { key: 'softwareReliability', group: 'Reliability', name: 'Weakest software', unit: '%', min: 50, max: 99, step: 0.5 },
  { key: 'hardwareReliability', group: 'Reliability', name: 'Weakest computer', unit: '%', min: 50, max: 98, step: 0.5 }
];
const DIRECT = { users: 'users', components: 'components', versions: 'versions', dataSize: 'dataSizeMin', cpuCapacity: 'cpuCapacity', memoryCapacity: 'memoryCapacity', bandwidth: 'bandwidthScale', delay: 'delayScale' };
const PERCENT = { cpuDemand: 'cpuDemand', memoryDemand: 'memoryDemand', softwareReliability: 'serviceReliabilityMin' };
const TIERS = ['cloud', 'edge', 'accessPoints'];
const WEAKEST = 98;

function split(computers) {
  const each = computers.map(n => {
    const cloud = Math.max(1, Math.round(n * 0.2)), accessPoints = Math.max(1, Math.round(n * 0.35));
    return { cloud, edge: Math.max(1, n - cloud - accessPoints), accessPoints };
  });
  return Object.fromEntries(TIERS.map(t => [t, each.map(e => e[t])]));
}
function computersOf(values) {
  const tiers = Object.fromEntries(TIERS.map(t => [t, values[t]]));
  const total = [0, 1].map(i => TIERS.reduce((n, t) => n + tiers[t][i], 0));
  return JSON.stringify(split(total)) === JSON.stringify(tiers) ? { computingNodes: total } : { tierNodes: tiers };
}

function separate(profile) {
  const { capacityPercentage: level, cpuDemandScale = [1, 1], memoryDemandScale = [1, 1], capacityScale, ...rest } = profile;
  return {
    cpuDemand: level?.map((v, i) => v * cpuDemandScale[i]), memoryDemand: level?.map((v, i) => v * memoryDemandScale[i]),
    cpuCapacity: capacityScale, memoryCapacity: capacityScale, ...rest
  };
}

function toControls(profile) {
  const p = separate(profile);
  const work = p.workloadSeconds;
  const out = { ...(p.tierNodes || split(p.computingNodes)), work: [work[0], work.at(-1)], hardwareReliability: [WEAKEST - p.nodeReliabilityDrop[1] * 100, WEAKEST - p.nodeReliabilityDrop[0] * 100] };
  for (const [key, name] of Object.entries(DIRECT)) out[key] = p[name];
  for (const [key, name] of Object.entries(PERCENT)) out[key] = p[name].map(v => v * 100);
  return Object.fromEntries(CONTROLS.map(({ key }) => [key, out[key].map(v => Number(v.toFixed(3)))]));
}

function check(values) {
  const known = new Set(CONTROLS.map(c => c.key));
  const unknown = Object.keys(values || {}).filter(k => !known.has(k));
  if (unknown.length) throw new Error(`Unknown setting: ${unknown.join(', ')}`);
  for (const { key, name, min, max, step } of CONTROLS) {
    const range = values?.[key];
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite)) throw new Error(`${name} needs two numbers`);
    if (range[0] > range[1]) throw new Error(`${name}: the first number must not be larger than the second`);
    if (range[0] < min || range[1] > max) throw new Error(`${name} must be from ${min} to ${max}`);
    if (step === 1 && !range.every(v => Number.isInteger(v) || /Demand$/.test(key))) throw new Error(`${name} must be whole numbers`);
  }
  const parts = values.users[1] * values.components[1];
  if (parts > MAX_PARTS) throw new Error(`Users × components may be at most ${MAX_PARTS.toLocaleString('en')}, but this can reach ${parts.toLocaleString('en')}. Lower one of them.`);
}

function fromControls(values) {
  check(values);
  const [low, high] = values.work;
  const profile = {
    ...computersOf(values),
    workloadSeconds: low === 0.1 && high === 1 ? [0.1, 0.25, 0.5, 1] : [0, 1, 2, 3].map(i => low * (high / low) ** (i / 3)),
    nodeReliabilityDrop: [1, 0].map(i => Number(((WEAKEST - values.hardwareReliability[i]) / 100).toFixed(5)))
  };
  for (const [key, name] of Object.entries(DIRECT)) profile[name] = values[key];
  for (const [key, name] of Object.entries(PERCENT)) profile[name] = values[key].map(v => Number((v / 100).toFixed(5)));
  return profile;
}

module.exports = { CONTROLS, MAX_PARTS, split, separate, toControls, fromControls };
