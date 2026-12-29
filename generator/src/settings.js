'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SIMULATOR_DIR = path.resolve(process.env.SIMULATOR_DIR || path.join(ROOT, '..', '..', 'service-placement-simulator'));

const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const loadConfig = file => readJSON(file || process.env.GENERATOR_CONFIG || path.join(ROOT, 'config.json'));

function resolveProfile(config, name) {
  const profile = config.profiles[name];
  if (!profile) throw new Error(`Unknown profile "${name}". Available: ${Object.keys(config.profiles).join(', ')}`);
  const { extends: parent, ...own } = profile;
  return parent ? { ...resolveProfile(config, parent), ...own } : own;
}

function alphas(step) {
  const n = Math.round(1 / step);
  return Array.from({ length: n + 1 }, (_, i) => Number((i / n).toFixed(4)));
}

module.exports = { ROOT, SIMULATOR_DIR, readJSON, loadConfig, resolveProfile, alphas };
