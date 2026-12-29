'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const cli = path.join(__dirname, '..', 'src', 'generate.js');
const run = (out, workers) => spawnSync(process.execPath, [cli, '--scenarios', '3', '--seed', '7', '--workers', String(workers), '--out', out], { encoding: 'utf8' });

test('the command writes a complete, repeatable dataset and never overwrites one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecsp-test-'));
  try {
    const [a, b] = [path.join(dir, 'a'), path.join(dir, 'b')];
    const first = run(a, 3);
    assert.strictEqual(first.status, 0, first.stderr);
    assert.strictEqual(run(b, 1).status, 0);
    const placements = d => fs.readFileSync(path.join(d, 'measurements.jsonl'), 'utf8').trim().split('\n').map(line => {
      const r = JSON.parse(line);
      for (const v of Object.values(r.results)) delete v.runtimeMs;
      return r;
    });
    assert.deepStrictEqual(placements(a), placements(b));
    const lines = fs.readFileSync(path.join(a, 'dataset.csv'), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 1 + 3 * 11);
    assert.ok(lines.every(l => l.split(',').length === lines[0].split(',').length));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(a, 'manifest.json'))).baseScenarios, 3);
    const again = run(a, 1);
    assert.strictEqual(again.status, 1);
    assert.match(again.stderr, /already exists/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
