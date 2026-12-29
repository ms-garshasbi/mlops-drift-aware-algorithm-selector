'use strict';
const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { loadConfig, resolveProfile } = require('./settings');
const { writeDataset } = require('./dataset');

function parseArgs(argv) {
  const args = { scenarios: 20, profile: 'normal', seed: 1, workers: 6, out: null };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    if (!(key in args) || argv[i + 1] === undefined) throw new Error(`Unknown or incomplete option: ${argv[i]}`);
    args[key] = typeof args[key] === 'number' ? Number(argv[i + 1]) : argv[i + 1];
  }
  for (const k of ['scenarios', 'seed', 'workers']) if (!Number.isInteger(args[k]) || args[k] < 1) throw new Error(`--${k} must be a positive integer`);
  args.out = path.resolve(args.out || path.join('data', `${args.profile}-seed${args.seed}`));
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const profile = resolveProfile(config, args.profile);
  if (fs.existsSync(args.out)) throw new Error(`${args.out} already exists; choose another --out`);
  const start = Date.now();
  const records = [];
  const skipped = [];
  let next = args.seed * 1_000_000;
  let running = 0;
  const limit = next + args.scenarios * 3 + 20;
  await new Promise((resolve, reject) => {
    const workers = Array.from({ length: Math.min(args.workers, args.scenarios) }, () => fork(path.join(__dirname, 'worker.js')));
    const finish = error => { workers.forEach(w => { w.removeAllListeners('exit'); w.kill(); }); error ? reject(error) : resolve(); };
    const assign = w => {
      if (records.length + running < args.scenarios && next < limit) { running++; w.send({ seed: next++, profile }); }
      else if (running === 0) finish();
    };
    for (const w of workers) {
      w.on('message', m => {
        running--;
        if (m.skipped) skipped.push({ seed: m.seed, reason: m.skipped }); else records.push(m);
        if (!m.skipped && records.length % 25 === 0) console.log(`${records.length}/${args.scenarios} scenarios, ${Math.round((Date.now() - start) / 1000)} s`);
        assign(w);
      });
      w.on('exit', code => finish(new Error(`A worker stopped unexpectedly (exit code ${code})`)));
      assign(w);
    }
  });
  if (records.length < args.scenarios) throw new Error(`Only ${records.length} of ${args.scenarios} scenarios could be created. First reason: ${skipped[0]?.reason}`);
  records.sort((a, b) => a.seed - b.seed);
  const m = writeDataset({
    out: args.out, profile: args.profile, profileSettings: { [args.profile]: profile }, config, records,
    details: { seed: args.seed, workers: args.workers, seconds: Math.round((Date.now() - start) / 1000), skipped }
  });
  console.log(`Wrote ${m.baseScenarios} scenarios (${m.rows} rows) to ${args.out} in ${m.seconds} s`);
  console.log('Wins:', m.wins, 'Failures:', m.failures, 'Skipped:', skipped.length);
}

if (require.main === module) main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });

module.exports = { parseArgs };
