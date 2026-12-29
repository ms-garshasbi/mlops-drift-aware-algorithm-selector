'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Service, loadRecords } = require('../src/simulate');
const { loadConfig } = require('../src/settings');
const config = loadConfig();

const until = async (check, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 20))) if (await check()) return;
  assert.fail('timed out');
};
const placement = i => ({ responseTime: 1 + i, softwareReliability: 0.9, hardwareReliability: 0.9, runtimeMs: 1 + i / 10 });
const everyResult = () => Object.fromEntries([config.fallback, ...config.pool].map((a, i) => [a, a === 'SA' ? { error: 'none' } : placement(i)]));

class FakeRunner {
  constructor(change = {}) { this.calls = []; this.change = change; }
  async call(m) {
    this.calls.push(m);
    if (this.change[m.action || 'measure']) return this.change[m.action || 'measure'](m);
    if (m.action === 'create') return { seed: m.seed, features: { users: m.profile.users[0], components: 4, nodes: 3 } };
    if (m.action === 'solve') return { result: everyResult()[m.algorithm], layers: { cloud: 1, edge: 2, accessPoints: 0, devices: 2 } };
    return { seed: m.seed, features: { users: m.profile.users[0], nodes: 3 }, results: everyResult() };
  }
  stop() {}
}

async function setup(t, options = {}, advice = 'LRC') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecsp-sim-'));
  const calls = { predict: [], feedback: [] };
  let up = true;
  const api = http.createServer(async (q, r) => {
    let text = ''; for await (const c of q) text += c;
    if (!up) { r.writeHead(503); return r.end('down'); }
    const name = q.url.slice(1); calls[name].push(JSON.parse(text));
    r.end(JSON.stringify(name === 'predict' ? { request_id: String(calls.predict.length), algorithm: advice } : {}));
  });
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  const service = new Service({ config, dataDir: dir, api: `http://127.0.0.1:${api.address().port}`, runner: new FakeRunner(), labellers: [new FakeRunner()], ...options });
  const port = await service.listen(0, '127.0.0.1');
  t.after(() => { service.stop(); api.close(); api.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const request = async (route, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${route}`, body && { method: 'POST', body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: route === '/metrics' ? text : JSON.parse(text) };
  };
  return { dir, calls, service, request, setApi: v => { up = v; } };
}

test('each scenario gets one request and one algorithm, one after the other', async t => {
  const s = await setup(t);
  for (let i = 0; i < 3; i++) await s.service.round();
  assert.deepStrictEqual(s.service.runner.calls.map(c => c.action), ['create', 'solve', 'create', 'solve', 'create', 'solve']);
  assert.ok(s.service.runner.calls.filter(c => c.action === 'solve').every(c => c.algorithm === 'LRC'));
  assert.strictEqual(s.calls.predict.length, 3);
  assert.strictEqual(s.calls.feedback.length, 0);
  const [r] = s.service.records;
  assert.deepStrictEqual([r.chosen, r.used, r.result.responseTime], ['LRC', 'LRC', 2]);
  assert.deepStrictEqual(loadRecords(path.join(s.dir, 'live', 'scenarios.jsonl')), s.service.records);
  const { scenarios } = (await s.request('/scenarios?last=2')).body;
  assert.deepStrictEqual(scenarios.map(x => [x.number, x.chosen, x.used, x.result.runtimeMs]), [[3, 'LRC', 'LRC', 1.1], [2, 'LRC', 'LRC', 1.1]]);
  assert.strictEqual(scenarios[0].requestId, '3');
  assert.strictEqual(scenarios[0].components, scenarios[0].users * 4);
  assert.deepStrictEqual(scenarios.map(x => x.placement), [{ cloud: 1, edge: 2, accessPoints: 0, devices: 2 }, undefined]);
  assert.strictEqual((await s.request('/scenarios?last=0')).status, 400);
});

test('the backup is used when the choice fails and when the API is down', async t => {
  const s = await setup(t, {}, 'SA');
  await s.service.round();
  s.setApi(false);
  await s.service.round();
  assert.deepStrictEqual(s.service.records.map(r => [r.chosen, r.used]), [['SA', config.fallback], [config.fallback, config.fallback]]);
  assert.strictEqual(s.service.counts.fallbacks, 1);
  assert.strictEqual(s.service.counts.apiErrors, 1);
  s.service.runner.change = { solve: () => ({ result: { error: 'none' } }) };
  await s.service.round();
  assert.strictEqual(s.service.counts.unplaced, 1);
  assert.strictEqual(s.service.records[2].result, null);
});

test('the last scenarios are labelled with every algorithm, on request', async t => {
  const s = await setup(t);
  for (let i = 0; i < 12; i++) await s.service.round();
  const last = s.service.records.slice(-10);
  s.service.labellers[0].change = { measure: m => (m.seed === last[0].seed ? { skipped: 'no placement' } : new FakeRunner().call(m)) };
  assert.strictEqual((await s.request('/label', { name: 'drift-1', last: 10 })).body.state, 'running');
  await until(async () => (await s.request('/status')).body.labelling.state === 'done');
  const { labelling } = (await s.request('/status')).body;
  assert.deepStrictEqual([labelling.done, labelling.labelled], [10, 9]);
  assert.deepStrictEqual(s.service.labellers[0].calls.map(c => c.seed), last.map(r => r.seed));
  assert.deepStrictEqual(s.service.labellers[0].calls[0].profile, last[0].settings);
  const lines = fs.readFileSync(path.join(s.dir, 'datasets', 'drift-1', 'dataset.csv'), 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 1 + 9 * 11);
  assert.ok(lines[1].startsWith(last[1].id));

  assert.strictEqual(s.calls.feedback.length, 9);
  const f = s.calls.feedback[0];
  assert.deepStrictEqual(Object.keys(f.costs).sort(), [...config.pool].sort());
  assert.deepStrictEqual([f.request_id, f.failed, f.costs.SA], [last[1].requestId, ['SA'], 1]);
  assert.ok(f.fallback_cost > 0 && f.fallback_cost < 1);

  assert.strictEqual((await s.request('/label', { name: 'drift-1', last: 10 })).body.state, 'done');
  assert.strictEqual((await s.request('/label', { name: 'drift-2', last: 13 })).status, 400);
  assert.strictEqual((await s.request('/label', { name: '../escape', last: 5 })).status, 400);
});

test('the loop can be paused, and the traffic drifts incrementally', async t => {
  const s = await setup(t, { intervalMs: 2, over: 40 });
  s.service.start();
  await until(() => s.service.records.length >= 3);
  assert.strictEqual((await s.request('/profile', { profile: 'more-users' })).body.profile, 'more-users');
  assert.match((await s.request('/metrics')).body, /simulator_active_profile\{profile="more-users"\} 1/);
  await until(async () => (await s.request('/status')).body.progress === 1);
  const users = s.service.records.map(r => r.features.users);
  assert.ok(users.every((u, i) => i === 0 || (u >= users[i - 1] && u - users[i - 1] <= 3)), users.join(' '));
  assert.strictEqual((await s.request('/profile', { profile: 'nope' })).status, 400);
  assert.strictEqual((await s.request('/nothing')).status, 404);
  await s.request('/running', { running: false });
  const n = s.service.records.length;
  await new Promise(r => setTimeout(r, 100));
  assert.ok(s.service.records.length <= n + 1);
  assert.match((await s.request('/metrics')).body, /simulator_running 0/);
});

test('own settings start a drift, and settings equal to a profile are that profile', async t => {
  const s = await setup(t);
  const { controls, presets, values, profile } = (await s.request('/settings')).body;
  assert.deepStrictEqual([profile, values], ['normal', presets.normal]);
  assert.ok(controls.every(c => values[c.key].length === 2));
  const own = { ...values, users: [30, 40] };
  assert.strictEqual((await s.request('/settings', { values: own, over: 2 })).body.profile, 'custom');
  await s.service.round();
  await s.service.round();
  assert.deepStrictEqual(s.service.records.map(r => [r.traffic, r.settings.users[0]]), [['custom', 16], ['custom', 30]]);
  assert.deepStrictEqual((await s.request('/settings')).body.values, own);
  assert.match((await s.request('/metrics')).body, /profile="custom"\} 1/);
  s.service.label('own', 2);
  await until(() => s.service.labelling.state === 'done');
  const manifest = JSON.parse(fs.readFileSync(path.join(s.dir, 'datasets', 'own', 'manifest.json'), 'utf8'));
  assert.deepStrictEqual(manifest.config.profiles.custom.users, [30, 40]);
  assert.strictEqual((await s.request('/settings', { values: presets['more-users'], over: 0 })).body.profile, 'more-users');
  assert.strictEqual((await s.request('/settings', { values: { ...own, users: [5, 9999] } })).status, 400);
});

test('the automatic mode makes one drift after the other', async t => {
  const s = await setup(t, { intervalMs: 0 });
  assert.strictEqual((await s.request('/auto', { on: true, over: 4, hold: 3 })).body.auto.on, true);
  const seen = [];
  for (let i = 0; i < 40; i++) {
    s.service.automate();
    await s.service.round();
    const { profile, progress } = s.service.traffic;
    seen.push([profile, progress]);
  }
  const names = seen.map(x => x[0]);
  assert.notStrictEqual(names[0], 'normal');
  for (let i = 0; i < 40; i++) assert.deepStrictEqual([names[i], seen[i][1]], [names[i - i % 7], Math.min(1, (i % 7 + 1) / 4)]);
  for (let i = 7; i < 40; i += 7) assert.notStrictEqual(names[i], names[i - 7]);
  assert.strictEqual((await s.request('/auto', { hold: 0 })).status, 400);
  const { values } = (await s.request('/settings')).body;
  assert.strictEqual((await s.request('/settings', { values })).body.auto.on, false);
});

test('a restart continues where the simulator stopped', async t => {
  const s = await setup(t);
  const { values } = (await s.request('/settings')).body;
  await s.request('/settings', { values: { ...values, users: [30, 40] }, over: 10 });
  for (let i = 0; i < 4; i++) await s.service.round();
  await s.request('/run', { length: 90 });
  await s.request('/auto', { hold: 70 });
  await s.request('/running', { running: false });
  const next = new Service({ config, dataDir: s.dir, api: 'http://127.0.0.1:1', runner: new FakeRunner(), labellers: [new FakeRunner()] });
  next.restore();
  assert.deepStrictEqual(next.traffic.current(), s.service.traffic.current());
  const seen = x => { const { running, run, auto, profile, progress } = x.status(); return { running, run, auto, profile, progress }; };
  assert.deepStrictEqual(seen(next), seen(s.service));
  assert.deepStrictEqual([next.running, next.run.length, next.traffic.progress], [false, 90, 0.4]);
  fs.writeFileSync(next.stateFile, '{ broken');
  next.restore();
  assert.strictEqual(next.run.length, 90);
});

test('the start of a run saved by an older version is worked out', async t => {
  const s = await setup(t);
  for (let i = 0; i < 5; i++) await s.service.round();
  const { records } = s.service;
  const next = new Service({ config, dataDir: s.dir, api: 'http://127.0.0.1:1', records, runner: new FakeRunner(), labellers: [new FakeRunner()] });
  fs.writeFileSync(next.stateFile, JSON.stringify({ traffic: s.service.traffic, run: { length: null, done: 2 } }));
  next.restore();
  assert.deepStrictEqual(next.run, { length: null, done: 2, after: 3, since: records[3].at });
});

test('the speed can be changed while it runs', async t => {
  const s = await setup(t, { intervalMs: 60_000 });
  const loop = s.service.start();
  while (!s.service.run.done) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 150));
  assert.strictEqual(s.service.run.done, 1);
  assert.strictEqual((await s.request('/speed', { intervalMs: 0 })).body.intervalMs, 0);
  const start = Date.now();
  while (s.service.run.done < 5 && Date.now() - start < 3000) await new Promise(r => setTimeout(r, 10));
  assert.ok(s.service.run.done >= 5);
  for (const intervalMs of [-1, 1.5, 60_001, '5', undefined]) assert.strictEqual((await s.request('/speed', { intervalMs })).status, 400);
  s.service.stopped = true;
  await loop;
});

test('a run stops at its length and can be started again', async t => {
  const s = await setup(t, { intervalMs: 1, running: false });
  s.service.start();
  assert.deepStrictEqual((await s.request('/run', { length: 5 })).body.run, { length: 5, done: 0, after: 0, since: null });
  await s.request('/running', { running: true });
  await until(() => !s.service.running);
  assert.deepStrictEqual([s.service.run.done, s.service.records.length], [5, 5]);
  await s.request('/run', { length: 8 });
  await s.request('/running', { running: true });
  await until(() => !s.service.running);
  assert.strictEqual(s.service.records.length, 8);
  assert.strictEqual(s.service.run.after, 0);
  await s.request('/running', { running: true });
  await until(() => !s.service.running);
  assert.strictEqual(s.service.records.length, 16);
  assert.strictEqual(s.service.run.after, 8);
  assert.ok(Date.now() / 1000 - s.service.run.since < 60);
  const { run } = (await s.request('/run', { length: null, restart: true })).body;
  assert.deepStrictEqual([run.done, run.after], [0, s.service.records.length]);
  assert.strictEqual((await s.request('/run', { length: 0 })).status, 400);
});

test('clearing forgets the scenarios, keeps their file and never repeats a number', async t => {
  const s = await setup(t);
  for (let i = 0; i < 3; i++) await s.service.round();
  const { body } = await s.request('/clear', {});
  assert.deepStrictEqual([body.available, body.saved, body.arrived, body.run.done, body.run.after], [0, 0, 3, 0, 3]);
  assert.deepStrictEqual((await s.request('/scenarios?last=5')).body.scenarios, []);
  const live = path.join(s.dir, 'live'), kept = fs.readdirSync(path.join(live, 'cleared'));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(loadRecords(path.join(live, 'cleared', kept[0])).length, 3);
  assert.ok(!fs.existsSync(path.join(live, 'scenarios.jsonl')));

  const again = new Service({ config, dataDir: s.dir, api: s.service.api, runner: new FakeRunner(), records: loadRecords(path.join(live, 'scenarios.jsonl')) });
  again.restore();
  await again.round();
  assert.deepStrictEqual([again.latest(5).map(x => x.number), again.status().saved], [[4], 1]);
});

test('a scenario that was being calculated while clearing is dropped', async t => {
  const s = await setup(t);
  s.service.runner.change.solve = () => { s.service.clear(); return { result: placement(1), layers: {} }; };
  await s.service.round();
  assert.deepStrictEqual([s.service.records.length, s.service.status().saved], [0, 0]);
});

test('several processes share the labelling, and the scenarios stay in order', async t => {
  const slow = ms => { const l = new FakeRunner(); const call = l.call.bind(l); l.call = async m => { await new Promise(r => setTimeout(r, ms)); return call(m); }; return l; };
  const s = await setup(t, { labellers: [slow(12), slow(2), slow(5)] });
  for (let i = 0; i < 12; i++) await s.service.round();
  const last = s.service.records.slice(-10).map(r => r.id);
  s.service.label('shared', 10);
  await until(() => s.service.labelling.state !== 'running');
  assert.deepStrictEqual([s.service.labelling.state, s.service.labelling.done, s.service.labelling.labelled], ['done', 10, 10]);
  assert.ok(s.service.labellers.every(l => l.calls.length > 0));
  const saved = fs.readFileSync(path.join(s.dir, 'datasets', 'shared', 'measurements.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).id);
  assert.deepStrictEqual(saved, last);
});

test('with the real algorithms: a repeated scenario is identical when it is labelled', async t => {
  const s = await setup(t, { runner: undefined, labellers: undefined });
  while (s.service.records.length < 2) await s.service.round();
  s.service.label('real', 2);
  await until(() => s.service.labelling.state !== 'running');
  assert.strictEqual(s.service.labelling.state, 'done');
  const measured = loadRecords(path.join(s.dir, 'datasets', 'real', 'measurements.jsonl'));
  for (const m of measured) {
    const r = s.service.records.find(x => x.id === m.id);
    assert.deepStrictEqual(m.features, r.features);
    if (r.result) assert.strictEqual(m.results[r.used].responseTime, r.result.responseTime);
  }
});
