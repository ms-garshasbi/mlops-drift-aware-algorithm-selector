'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { QUERY, readHistory } = require('./history');

const PUBLIC = path.join(__dirname, '..', 'public');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
  '/diagram.js': ['diagram.js', 'text/javascript; charset=utf-8'],
  '/charts.js': ['charts.js', 'text/javascript; charset=utf-8'],
  '/settings.js': ['settings.js', 'text/javascript; charset=utf-8'],
  '/page.css': ['page.css', 'text/css; charset=utf-8']
};
const SAFE = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'cache-control': 'no-store'
};
const BUTTONS = new Set(['running', 'run', 'speed', 'auto', 'settings', 'clear']);

async function get(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(4000), ...options });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || `answered ${response.status}`), { status: response.status });
  return body;
}

function createServer({ simulator, monitor, api, prometheus, files = PUBLIC }) {
  const orNull = promise => promise.catch(() => null);

  async function state() {
    const [s, m, a, latest] = await Promise.all([
      orNull(get(`${simulator}/status`)), orNull(get(`${monitor}/status`)), orNull(get(`${api}/ready`)), orNull(get(`${simulator}/scenarios?last=5`))
    ]);
    const scenarios = latest?.scenarios || [];
    return { simulator: s, monitor: m, api: a, scenarios, choices: a && await choices(scenarios[0]?.requestId, a.model_version) };
  }

  let known = {};
  async function choices(id, version) {
    if (!id) return null;
    const key = `${id} ${version}`;
    if (known.key !== key) known = { key, answer: orNull(get(`${api}/choices/${encodeURIComponent(id)}`)) };
    return known.answer;
  }

  async function history() {
    const [seconds, step] = [30 * 60, 10];
    const end = Math.floor(Date.now() / 1000 / step) * step;
    const { data } = await get(`${prometheus}/api/v1/query_range?${new URLSearchParams({ query: QUERY, start: end - seconds, end, step })}`);
    return { start: end - seconds, end, ...readHistory(data.result) };
  }

  async function button(name, request) {
    if (!/^application\/json\b/.test(request.headers['content-type'] || '')) throw Object.assign(new Error('send JSON'), { status: 415 });
    let text = '';
    for await (const chunk of request) { text += chunk; if (text.length > 5000) throw Object.assign(new Error('too large'), { status: 413 }); }
    return get(`${simulator}/${name}`, { method: 'POST', body: text });
  }

  return http.createServer(async (request, response) => {
    const reply = (status, body, type = 'application/json') => { response.writeHead(status, { ...SAFE, 'content-type': type }); response.end(body); };
    try {
      const url = new URL(request.url, 'http://localhost');
      const route = url.pathname;
      if (request.method === 'POST' && BUTTONS.has(route.slice(5)) && route.startsWith('/api/')) {
        return reply(200, JSON.stringify(await button(route.slice(5), request)));
      }
      if (request.method !== 'GET') return reply(405, '{"error":"not allowed"}');
      if (route === '/health') return reply(200, '{"status":"ok"}');
      if (route === '/api/state') return reply(200, JSON.stringify(await state()));
      if (route === '/api/scenarios') return reply(200, JSON.stringify(await get(`${simulator}/scenarios?last=${Number(url.searchParams.get('last')) || 300}`)));
      if (route === '/api/settings') return reply(200, JSON.stringify(await get(`${simulator}/settings`)));
      if (route === '/api/history') return reply(200, JSON.stringify(await history()));
      if (FILES[route]) return reply(200, fs.readFileSync(path.join(files, FILES[route][0])), FILES[route][1]);
      return reply(404, '{"error":"not found"}');
    } catch (error) { return reply(error.status || 502, JSON.stringify({ error: error.message })); }
  });
}

if (require.main === module) {
  const env = process.env;
  const server = createServer({
    simulator: env.SIMULATOR_URL || 'http://127.0.0.1:8010', monitor: env.MONITOR_URL || 'http://127.0.0.1:8020',
    api: env.API_URL || 'http://127.0.0.1:8000',
    prometheus: env.PROMETHEUS_URL || 'http://127.0.0.1:9090'
  });
  server.listen(Number(env.PORT || 3000), env.HOST || '127.0.0.1', () => console.log(`Dashboard on port ${server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
}

module.exports = { createServer };
