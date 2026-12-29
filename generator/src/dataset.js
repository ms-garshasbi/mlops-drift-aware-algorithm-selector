'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { SIMULATOR_DIR, ROOT, alphas } = require('./settings');
const { labelScenario } = require('./labels');

const recordId = (record, profile) => record.id || `${profile}-${record.seed}`;

function writeDataset({ out, profile, profileSettings, config, records, details = {} }) {
  if (fs.existsSync(out)) throw new Error(`${out} already exists`);
  if (records.length === 0) throw new Error('There are no scenarios to write');
  const pool = config.pool;
  const featureNames = Object.keys(records[0].features);
  const lines = [['scenario_id', ...featureNames, 'alpha', 'beta', ...pool.map(a => `cost_${a}`), 'fallback_cost', 'label'].join(',')];
  const wins = Object.fromEntries(pool.map(a => [a, 0]));
  const failures = Object.fromEntries(pool.map(a => [a, 0]));
  for (const r of records) {
    for (const a of pool) if (r.results[a].error) failures[a]++;
    for (const row of labelScenario(r.results, pool, config.qualityWeights, alphas(config.trainingAlphaStep), config.fallback)) {
      wins[row.label]++;
      lines.push([recordId(r, profile), ...featureNames.map(f => r.features[f]), row.alpha, row.beta, ...pool.map(a => row.costs[a]), row.fallbackCost, row.label].join(','));
    }
  }
  const temporary = `${out}.partial-${process.pid}`;
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });
  fs.writeFileSync(path.join(temporary, 'dataset.csv'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(temporary, 'measurements.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');
  let commit = process.env.SIMULATOR_COMMIT || null;
  if (!commit) try { commit = execFileSync('git', ['-C', SIMULATOR_DIR, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {  }
  const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const manifest = {
    createdAt: new Date().toISOString(), profile, ...details,
    baseScenarios: records.length, rows: lines.length - 1, wins, failures, features: [...featureNames, 'alpha', 'beta'],
    simulatorCommit: commit, neuralWeightsSha256: hash(path.join(ROOT, 'models', 'neural-placement-weights.json')),
    datasetSha256: hash(path.join(temporary, 'dataset.csv')), config: { ...config, profiles: profileSettings }
  };
  fs.writeFileSync(path.join(temporary, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.renameSync(temporary, out);
  return manifest;
}

module.exports = { writeDataset };
