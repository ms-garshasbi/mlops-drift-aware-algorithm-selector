'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ROOT, loadConfig, alphas } = require('./settings');
const { labelScenario } = require('./labels');
const { writeDataset } = require('./dataset');
const { Runner } = require('./runner');
const { Traffic, OWN } = require('./traffic');
const { CONTROLS, MAX_PARTS } = require('./controls');

const FIRST_LIVE_SEED = 1_000_000_000;
const KEEP = 5000;
const LARGE = 1000;
const RECENT = 50;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Service {
  constructor({ config, api, dataDir, profile = 'normal', intervalMs = 0, over = 300, running = true, records = [], runner = new Runner(), labellers = [new Runner()] }) {
    Object.assign(this, { config, api, dataDir, intervalMs, over, running, records, runner, labellers });
    this.traffic = new Traffic(config, profile);
    this.seed = records.reduce((m, r) => Math.max(m, r.seed), FIRST_LIVE_SEED - 1) + 1;
    this.recordFile = path.join(dataDir, 'live', 'scenarios.jsonl');
    fs.mkdirSync(path.dirname(this.recordFile), { recursive: true });
    this.counts = { scenarios: 0, skipped: 0, apiErrors: 0, fallbacks: 0, unplaced: 0 };
    this.labelling = null;
    this.run = { length: null, done: 0, after: 0, since: null };
    this.auto = { on: false, over: this.over, hold: 200, calm: 0 };
    this.cleared = 0;
    this.placement = null;
    this.busy = null;
    this.stateFile = path.join(dataDir, 'live', 'state.json');
    this.problem = null;
  }

  async call(route, body) {
    const response = await fetch(this.api + route, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`${route} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    return response.json();
  }

  apiProblem(error) {
    this.counts.apiErrors++;
    if (this.lastProblem !== error.message) console.error(`API problem: ${error.message}`);
    this.lastProblem = error.message;
  }

  async round() {
    const seed = this.seed++;
    const settings = this.traffic.next();
    const { features, skipped } = await this.runner.call({ action: 'create', seed, profile: settings });
    this.problem = skipped || null;
    if (skipped) { this.counts.skipped++; console.error(`Scenario skipped: ${skipped}`); return; }

    const weights = alphas(this.config.alphaStep);
    const alpha = weights[Math.floor(Math.random() * weights.length)];
    const { fallback } = this.config;
    let answer = { algorithm: fallback };
    try { answer = await this.call('/predict', { features, alpha }); } catch (error) { this.apiProblem(error); }

    let algorithm = answer.algorithm;
    let { result, layers } = await this.solve(algorithm);
    if ((!result || result.error) && algorithm !== fallback) {
      this.counts.fallbacks++;
      algorithm = fallback;
      ({ result, layers } = await this.solve(algorithm));
    }
    if (!result || result.error) { this.counts.unplaced++; result = null; }

    if (seed < FIRST_LIVE_SEED + this.cleared) return;
    const record = {
      id: `live-${seed}`, seed, at: Date.now() / 1000, traffic: this.traffic.profile, settings, features, alpha,
      requestId: answer.request_id, chosen: answer.algorithm, used: algorithm, result
    };
    this.placement = { id: record.id, layers: result && layers };
    this.records.push(record);
    if (this.records.length > KEEP) this.records.shift();
    fs.appendFileSync(this.recordFile, JSON.stringify(record) + '\n');
    this.counts.scenarios++;
  }

  async solve(algorithm) {
    this.busy = { algorithm, since: Date.now() / 1000 };
    try { return await this.runner.call({ action: 'solve', algorithm }); } finally { this.busy = null; }
  }

  newRun() { Object.assign(this.run, { done: 0, after: this.seed - FIRST_LIVE_SEED, since: Date.now() / 1000 }); }
  get finished() { return this.run.length !== null && this.run.done >= this.run.length; }
  setRunning(running) {
    if (running && this.finished) this.newRun();
    this.running = running;
  }
  setRun({ length, restart }) {
    if (length !== undefined) {
      if (length !== null && !(Number.isInteger(length) && length >= 1 && length <= 100_000)) throw new Error('length must be a whole number from 1 to 100000, or null for no limit');
      this.run.length = length;
    }
    if (restart) this.newRun();
    if (this.finished) this.running = false;
  }

  clear() {
    if (fs.existsSync(this.recordFile)) {
      const folder = path.join(this.dataDir, 'live', 'cleared');
      fs.mkdirSync(folder, { recursive: true });
      fs.renameSync(this.recordFile, path.join(folder, `scenarios-${Date.now()}.jsonl`));
    }
    this.records = [];
    this.placement = null;
    this.cleared = this.seed - FIRST_LIVE_SEED;
    this.newRun();
  }

  save() {
    const { running, run, auto, intervalMs, placement, cleared, seed } = this;
    fs.writeFileSync(`${this.stateFile}.new`, JSON.stringify({ running, run, auto, intervalMs, placement, cleared, seed, traffic: this.traffic.save() }));
    fs.renameSync(`${this.stateFile}.new`, this.stateFile);
  }
  restore() {
    if (!fs.existsSync(this.stateFile)) return;
    try {
      const { traffic, seed = 0, ...rest } = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      this.traffic.restore(traffic);
      Object.assign(this, rest);
      this.seed = Math.max(this.seed, seed);
      if (this.run.after === undefined) {
        const mine = this.run.done ? this.records.slice(-this.run.done) : [];
        this.run = { ...this.run, after: mine.length ? mine[0].seed - FIRST_LIVE_SEED : this.seed - FIRST_LIVE_SEED, since: mine[0]?.at ?? null };
      }
    } catch (error) { console.error(`The saved state cannot be used: ${error.message}`); }
  }

  setSpeed({ intervalMs }) {
    if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 60_000) throw new Error('intervalMs must be a whole number from 0 to 60000');
    this.intervalMs = intervalMs;
  }
  async wait() {
    const start = Date.now();
    do await sleep(Math.max(0, Math.min(100, start + this.intervalMs - Date.now()))); while (this.running && !this.stopped && Date.now() - start < this.intervalMs);
  }

  setAuto({ on, over, hold }) {
    for (const [name, value, least] of [['over', over, 0], ['hold', hold, 1]]) {
      if (value === undefined) continue;
      if (!Number.isInteger(value) || value < least || value > 5000) throw new Error(`${name} must be a whole number from ${least} to 5000`);
      this.auto[name] = value;
    }
    if (on === undefined) return;
    if (typeof on !== 'boolean') throw new Error('on must be true or false');
    if (on && !this.auto.on) this.auto.calm = this.auto.hold;
    this.auto.on = on;
  }

  automate() {
    if (!this.auto.on || this.traffic.progress < 1) return;
    if (this.auto.calm < this.auto.hold) { this.auto.calm++; return; }
    const others = Object.keys(this.config.profiles).filter(p => p !== this.traffic.profile);
    this.traffic.moveTo(others[Math.floor(Math.random() * others.length)], this.auto.over);
    this.auto.calm = 0;
  }

  async start() {
    while (!this.stopped) {
      if (!this.running) { await sleep(200); continue; }
      this.automate();
      const { since } = this.run;
      try { await this.round(); } catch (error) { this.counts.skipped++; console.error(`Round failed: ${error.message}`); }
      if (this.run.since === since) this.run.done++;
      if (this.finished) this.running = false;
      this.save();
      await this.wait();
    }
  }

  label(name, last) {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(name || '')) throw new Error('name may only contain a-z, 0-9 and -');
    if (!Number.isInteger(last) || last < 1) throw new Error('last must be a positive whole number');
    if (this.labelling?.name === name && this.labelling.state !== 'failed') return this.labelling;
    if (this.labelling?.state === 'running') throw new Error(`Still labelling ${this.labelling.name}`);
    const out = path.join(this.dataDir, 'datasets', name);
    if (fs.existsSync(out)) throw new Error(`${name} already exists`);
    const chosen = this.records.slice(-last);
    if (chosen.length < last) throw new Error(`Only ${chosen.length} scenarios have arrived so far`);
    this.labelling = { name, state: 'running', done: 0, total: last, labelled: 0 };
    this.labelAll(chosen, out, this.labelling).catch(error => {
      console.error(`Labelling failed: ${error.message}`);
      Object.assign(this.labelling, { state: 'failed', error: error.message });
    });
    return this.labelling;
  }

  async labelAll(chosen, out, progress) {
    const { config } = this;
    const labelled = [], queue = [...chosen.entries()];
    const large = chosen.some(({ settings: s }) => s.users[1] * s.components[1] > LARGE);
    await Promise.all((large ? this.labellers.slice(0, 1) : this.labellers).map(async labeller => {
      for (let next; !this.stopped && (next = queue.shift());) {
        const [i, r] = next;
        const { features, results, skipped } = await labeller.call({ seed: r.seed, profile: r.settings });
        progress.done++;
        if (skipped) continue;
        labelled[i] = { id: r.id, seed: r.seed, profile: r.traffic, at: r.at, features, results };
        progress.labelled++;
        if (r.requestId) await this.report(r, results);
      }
    }));
    if (this.stopped) return;
    for (const labeller of this.labellers) labeller.stop();
    const records = labelled.filter(Boolean);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const used = [...new Set(records.map(r => r.profile))];
    const settingsOf = p => config.profiles[p] || chosen.findLast(r => r.traffic === p).settings;
    writeDataset({
      out, profile: 'live', config, records, details: { lastScenarios: chosen.length, trafficProfiles: used },
      profileSettings: Object.fromEntries(used.map(p => [p, settingsOf(p)]))
    });
    progress.state = 'done';
  }

  async report(record, results) {
    const { pool, qualityWeights, fallback } = this.config;
    const [{ costs, fallbackCost }] = labelScenario(results, pool, qualityWeights, [record.alpha], fallback);
    const body = { request_id: record.requestId, costs, failed: pool.filter(a => results[a].error), fallback_cost: fallbackCost };
    try { await this.call('/feedback', body); } catch (error) {
      if (!/answered (404|409)/.test(error.message)) this.apiProblem(error);
    }
  }

  status() {
    return {
      running: this.running, profile: this.traffic.profile, progress: Number(this.traffic.progress.toFixed(3)),
      pool: this.config.pool, profiles: Object.keys(this.config.profiles), run: this.run, intervalMs: this.intervalMs, auto: { on: this.auto.on, over: this.auto.over, hold: this.auto.hold, next: Math.max(0, this.auto.hold - this.auto.calm) }, busy: this.busy, problem: this.problem, available: this.records.length, arrived: this.seed - FIRST_LIVE_SEED, saved: this.seed - FIRST_LIVE_SEED - this.cleared, ...this.counts, labelling: this.labelling
    };
  }

  latest(count) {
    if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('last must be a whole number from 1 to 500');
    return this.records.slice(-count).reverse().map(r => ({
      number: r.seed - FIRST_LIVE_SEED + 1, at: r.at, users: r.features.users, components: r.features.users * r.features.components, computers: r.features.computing_nodes,
      alpha: r.alpha, chosen: r.chosen, used: r.used, requestId: r.requestId,
      placement: r.id === this.placement?.id ? this.placement.layers : undefined,
      result: r.result
    }));
  }

  metrics() {
    const recent = this.records.slice(-RECENT);
    const placed = recent.filter(r => r.result);
    const mean = (list, value) => (list.length ? list.reduce((s, r) => s + value(r), 0) / list.length : NaN);
    const gauge = (name, value) => [`# TYPE simulator_${name} gauge`, `simulator_${name} ${value}`];
    const counter = (name, value) => [`# TYPE simulator_${name}_total counter`, `simulator_${name}_total ${value}`];
    return [
      ...gauge('running', Number(this.running)),
      '# TYPE simulator_active_profile gauge',
      ...[...Object.keys(this.config.profiles), OWN].map(p => `simulator_active_profile{profile="${p}"} ${Number(p === this.traffic.profile)}`),
      ...gauge('traffic_progress', this.traffic.progress),
      ...gauge('run_done', this.run.done),
      ...counter('scenarios', this.counts.scenarios),
      ...counter('skipped', this.counts.skipped),
      ...counter('api_errors', this.counts.apiErrors),
      ...counter('fallbacks', this.counts.fallbacks),
      ...counter('unplaced', this.counts.unplaced),
      ...gauge('recent_response_time', mean(placed, r => r.result.responseTime)),
      ...gauge('recent_runtime_ms', mean(placed, r => r.result.runtimeMs)),
      ...gauge('recent_users', mean(recent, r => r.features.users)),
      ...gauge('labelling_done', this.labelling?.state === 'running' ? this.labelling.done : 0)
    ].join('\n') + '\n';
  }

  handle(method, url, body) {
    const route = `${method} ${url.pathname}`;
    if (route === 'GET /health') return { status: 'ok' };
    if (route === 'GET /status') return this.status();
    if (route === 'GET /scenarios') return { scenarios: this.latest(Number(url.searchParams.get('last') || 10)) };
    if (route === 'POST /profile') { this.traffic.moveTo(body.profile, body.over ?? this.over); this.auto.on = false; return this.status(); }
    if (route === 'POST /running') {
      if (typeof body.running !== 'boolean') throw new Error('running must be true or false');
      this.setRunning(body.running);
      return this.status();
    }
    if (route === 'POST /run') { this.setRun(body); return this.status(); }
    if (route === 'POST /clear') { this.clear(); return this.status(); }
    if (route === 'GET /settings') return { controls: CONTROLS, maxParts: MAX_PARTS, presets: this.traffic.presets, profile: this.traffic.profile, values: this.traffic.values, over: this.over };
    if (route === 'POST /settings') { this.traffic.moveToValues(body.values, body.over ?? this.over); this.auto.on = false; return this.status(); }
    if (route === 'POST /speed') { this.setSpeed(body); return this.status(); }
    if (route === 'POST /auto') { this.setAuto(body); return this.status(); }
    if (route === 'POST /label') return this.label(body.name, body.last);
    return null;
  }

  listen(port, host) {
    this.server = http.createServer(async (request, response) => {
      const reply = (status, text, type = 'application/json') => { response.writeHead(status, { 'content-type': type }); response.end(text); };
      try {
        const url = new URL(request.url, 'http://localhost');
        if (request.method === 'GET' && url.pathname === '/metrics') return reply(200, this.metrics(), 'text/plain; version=0.0.4');
        let text = '';
        for await (const chunk of request) { text += chunk; if (text.length > 10_000) return reply(413, '{"error":"too large"}'); }
        const out = this.handle(request.method, url, text ? JSON.parse(text) : {});
        if (out && request.method === 'POST') this.save();
        return out ? reply(200, JSON.stringify(out)) : reply(404, '{"error":"not found"}');
      } catch (error) { return reply(400, JSON.stringify({ error: error.message })); }
    });
    return new Promise(resolve => this.server.listen(port, host, () => resolve(this.server.address().port)));
  }

  stop() { this.stopped = true; this.runner.stop(); this.labellers.forEach(l => l.stop()); this.server?.close(); this.server?.closeAllConnections(); }
}

function loadRecords(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(-KEEP - 1)) {
    try { if (line) out.push(JSON.parse(line)); } catch {  }
  }
  return out;
}

async function main() {
  const env = process.env;
  const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, '..', 'runtime'));
  const service = new Service({
    config: loadConfig(), dataDir, records: loadRecords(path.join(dataDir, 'live', 'scenarios.jsonl')),
    api: env.API_URL || 'http://127.0.0.1:8000', profile: env.PROFILE || 'normal', intervalMs: Number(env.INTERVAL_MS || 1000),
    over: Number(env.DRIFT_SCENARIOS || 300), running: env.PAUSED !== 'true',
    labellers: Array.from({ length: Number(env.LABEL_WORKERS || 4) }, () => new Runner())
  });
  service.restore();
  const port = await service.listen(Number(env.PORT || 8010), env.HOST || '127.0.0.1');
  console.log(`Simulator service on port ${port}, traffic ${service.traffic.profile}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { service.stop(); process.exit(0); });
  await service.start();
}

if (require.main === module) main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });

module.exports = { Service, loadRecords };
