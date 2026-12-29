'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createServer } = require('../src/server');
const { readHistory } = require('../src/history');

const listen = async (t, server) => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}`;
};
const series = (name, values, labels = {}) => ({ metric: { __name__: name, ...labels }, values: values.map((v, i) => [100 + i * 5, String(v)]) });

async function setup(t, change = {}) {
  const calls = [];
  const parts = await listen(t, http.createServer(async (q, r) => {
    let body = ''; for await (const c of q) body += c;
    const route = q.url.split('?')[0];
    calls.push({ method: q.method, url: q.url, body, host: q.headers.host });
    const answers = {
      '/status': { state: 'stable' }, '/scenarios': { scenarios: [{ number: 7, requestId: 'r7' }] }, '/ready': { model_version: '3' }, '/choices/r7': { algorithms: ['LRC'] }, '/running': { running: false }, '/settings': { profile: 'more-users' }, '/run': { run: { length: 5 } },
      '/api/v1/query_range': { data: { result: [series('drift_level', [0.2, 0.3])] } }, ...change
    };
    const answer = answers[route];
    r.writeHead(answer?.error ? 400 : 200, { 'content-type': 'application/json' });
    r.end(JSON.stringify(answer ?? {}));
  }));
  const down = 'http://127.0.0.1:1';
  const url = await listen(t, createServer({ simulator: parts, monitor: change.monitorDown ? down : parts, api: change.apiDown ? down : parts, prometheus: parts }));
  const press = (name, body, type = 'application/json') => fetch(`${url}/api/${name}`, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });
  return { url, calls, press };
}

test('the page and its files are served, and nothing else', async t => {
  const { url } = await setup(t);
  for (const [file, type] of [['/', 'text/html'], ['/page.js', 'text/javascript'], ['/diagram.js', 'text/javascript'], ['/charts.js', 'text/javascript'], ['/settings.js', 'text/javascript'], ['/page.css', 'text/css'], ['/health', 'application/json']]) {
    const r = await fetch(url + file);
    assert.strictEqual(r.status, 200);
    assert.ok(r.headers.get('content-type').startsWith(type), file);
  }
  for (const file of ['/server.js', '/..%2fsrc/server.js', '/package.json']) assert.strictEqual((await fetch(url + file)).status, 404);
});

test('the state still arrives when one part is down', async t => {
  const ok = await setup(t);
  for (let i = 0; i < 2; i++) {
    assert.deepStrictEqual(await (await fetch(`${ok.url}/api/state`)).json(), {
      simulator: { state: 'stable' }, monitor: { state: 'stable' }, api: { model_version: '3' }, scenarios: [{ number: 7, requestId: 'r7' }], choices: { algorithms: ['LRC'] }
    });
  }
  assert.strictEqual(ok.calls.filter(c => c.url === '/choices/r7').length, 1);
  const partly = await setup(t, { monitorDown: true });
  const state = await (await fetch(`${partly.url}/api/state`)).json();
  assert.strictEqual(state.monitor, null);
  assert.strictEqual(state.scenarios.length, 1);
  const noApi = await setup(t, { apiDown: true });
  const rest = await (await fetch(`${noApi.url}/api/state`)).json();
  assert.deepStrictEqual([rest.api, rest.choices, rest.scenarios.length], [null, null, 1]);
});

test('the buttons reach the simulator, and only from this page', async t => {
  const { calls, press } = await setup(t);
  assert.deepStrictEqual(await (await press('running', { running: false })).json(), { running: false });
  assert.strictEqual((await press('settings', { values: {} })).status, 200);
  assert.deepStrictEqual(calls.map(c => [c.method, c.url, c.body]), [['POST', '/running', '{"running":false}'], ['POST', '/settings', '{"values":{}}']]);
  assert.strictEqual((await press('running', { running: false }, 'text/plain')).status, 415);
  assert.strictEqual((await press('label', { name: 'x', last: 5 })).status, 405);
  assert.strictEqual((await press('running', { x: 'y'.repeat(6000) })).status, 413);
  assert.strictEqual(calls.length, 2);
  const refused = await setup(t, { '/settings': { error: 'Users needs two numbers' } });
  const answer = await refused.press('settings', { values: {} });
  assert.deepStrictEqual([answer.status, await answer.json()], [400, { error: 'Users needs two numbers' }]);
});

test('earlier scenarios are passed on for the averages', async t => {
  const { url, calls } = await setup(t);
  assert.strictEqual((await (await fetch(`${url}/api/scenarios?last=350`)).json()).scenarios.length, 1);
  assert.strictEqual(calls[0].url, '/scenarios?last=350');
  assert.deepStrictEqual(await (await fetch(`${url}/api/settings`)).json(), { profile: 'more-users' });
});

test('the history covers the last 30 minutes', async t => {
  const { url, calls } = await setup(t);
  const h = await (await fetch(`${url}/api/history`)).json();
  assert.strictEqual(h.end - h.start, 1800);
  assert.deepStrictEqual(h.level, [[100, 0.2], [105, 0.3]]);
  assert.match(calls[0].url, /query_range\?.*step=10/);
});

test('model changes are found in the measurements', () => {
  const { level, events } = readHistory([
    series('drift_level', [0.2, 0.5, 0.6, 0, 0.3]),
    series('drift_retrainings_total', [0, 1, 1, 0, 1], { outcome: 'rejected' }),
    series('drift_retrainings_total', [0, 0, 1, 0, 0], { outcome: 'promoted' })
  ]);
  assert.deepStrictEqual(level.map(p => p[1]), [0.2, 0.5, 0.6, 0.3]);
  assert.deepStrictEqual(events, [{ time: 105, kind: 'rejected' }, { time: 110, kind: 'promoted' }, { time: 120, kind: 'rejected' }]);
  assert.deepStrictEqual(readHistory([]), { level: [], events: [] });
});
