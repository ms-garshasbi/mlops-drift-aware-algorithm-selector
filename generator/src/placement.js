'use strict';
const TIERS = { 1: 'accessPoints', 2: 'edge', 3: 'cloud' };

function layersOf(scenario, solution) {
  const layers = { cloud: 0, edge: 0, accessPoints: 0, devices: 0 };
  for (const [, , , node] of solution) layers[TIERS[scenario.computingNodes[node - 1]?.nodeTier] || 'devices']++;
  return layers;
}

module.exports = { layersOf };
