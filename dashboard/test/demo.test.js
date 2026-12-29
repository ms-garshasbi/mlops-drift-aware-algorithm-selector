'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { compact } = require('../demo/compact');
const { files, SITE } = require('../demo/build');

const scenario = number => ({ number, at: 100 + number, requestId: `r${number}`, users: 3, computers: 9, components: 12, alpha: 0.5, chosen: 'LRC', used: 'LRC', result: { responseTime: 0.123456789, runtimeMs: 2 } });
const state = (t, number, change = {}) => ({ t, kind: 'state', data: {
  simulator: { running: true, saved: number, pool: ['LRC', 'SA'] }, monitor: { state: 'stable', events: [], ...change }, api: { model_version: '1' },
  scenarios: [{ ...scenario(number), placement: { cloud: number } }, scenario(number - 1)], choices: { alphas: [0, 0.5, 1], algorithms: ['LRC', 'LRC', 'SA'] } } });
const records = [
  { t: 100, kind: 'scenarios', data: { scenarios: [scenario(1), scenario(2)] } }, state(100, 2), state(101, 3), state(103, 5, { state: 'labelling' }),
  { t: 103, kind: 'history', data: { level: [[90, 0.2], [100, 0.4]], events: [{ time: 101, kind: 'rejected' }] } },
  { t: 103, kind: 'settings', data: { profile: 'normal' } }
];

function open(film) {
  let now = 0;
  const page = { listeners: {}, reloads: 0 };
  const context = {
    Date: class extends Date {}, Response, URL, performance: { now: () => now },
    document: { hidden: false, getElementById: () => ({}), addEventListener: (name, f) => { page.listeners[name] = f; } },
    location: { hostname: 'localhost', pathname: '/', reload: () => page.reloads++ },
    fetch: async () => new Response(JSON.stringify(film))
  };
  context.window = context;
  vm.runInNewContext(files()['replay.js'], context);
  const ask = async (name, body) => { const r = await context.fetch(`/api/${name}`, body && { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { page, ask, wait: seconds => { now += seconds * 1000 / 3; } };
}

test('the recording gives back the same states', async () => {
  const { page, ask, wait } = open(compact(records));
  const first = (await ask('state')).body;
  assert.deepStrictEqual(first.simulator, records[1].data.simulator);
  assert.deepStrictEqual(first.choices, records[1].data.choices);
  assert.deepStrictEqual(first.scenarios.map(s => s.number), [2, 1]);
  wait(1.5);
  const second = (await ask('state')).body;
  assert.strictEqual(second.scenarios[0].number, 3);
  assert.deepStrictEqual(second.scenarios.map(s => s.placement?.cloud), [3, 2, undefined]);
  assert.strictEqual(second.monitor.state, 'stable');
  assert.strictEqual(page.reloads, 0);
  wait(5);
  assert.strictEqual((await ask('state')).body.monitor.state, 'labelling');
  assert.strictEqual(page.reloads, 1);
});

test('pause works, and the other buttons do nothing', async () => {
  const { ask, wait } = open(compact(records));
  await ask('state');
  assert.strictEqual((await ask('running', { running: false })).body.running, false);
  wait(2);
  assert.strictEqual((await ask('state')).body.scenarios[0].number, 2);
  await ask('running', { running: true });
  wait(1.5);
  assert.strictEqual((await ask('state')).body.scenarios[0].number, 3);
  assert.strictEqual((await ask('clear', {})).status, 400);
  assert.deepStrictEqual((await ask('settings')).body, { profile: 'normal' });
});

test('the recording keeps no request ids', () => {
  assert.ok(!JSON.stringify(compact(records)).includes('requestId'));
});

test('the published files match the dashboard', () => {
  for (const [name, text] of Object.entries(files())) assert.strictEqual(fs.readFileSync(path.join(SITE, name), 'utf8'), text, `docs/${name} is old: run "node dashboard/demo/build.js"`);
  const film = JSON.parse(fs.readFileSync(path.join(SITE, 'recording.json'), 'utf8'));
  assert.ok(film.frames.length > 10 && film.scenarios.length > 10);
});
