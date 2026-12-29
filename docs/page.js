import { decide, forgetScenario, number, playScenario, setPool, showMeasured, showParts } from './diagram.js';
import { drawAlpha, drawDrift, drawRegret, drawResults, drawTable } from './charts.js';
import { setup, trafficName } from './settings.js';
const $ = id => document.getElementById(id);
const KEEP = 550;
let state = null, busy = false, history = null;
let scenarios = [];
let version, traffic;
const own = [];

function sentence(s, m) {
  if (!s || !m) return `No answer from the ${s ? 'drift monitor' : 'simulator'}. Trying again…`;
  if (m.state === 'labelling') return 'Drift found, testing all algorithms';
  if (m.state === 'training') return 'Training a new model';
  if (!s.running) return 'Paused';
  if (m.state === 'waiting') return 'Working';
  return 'Working';
}

const lengthAt = p => { if (p >= 100) return null; const n = 10 * 500 ** (p / 99), step = n < 100 ? 10 : n < 1000 ? 50 : 100; return Math.round(n / step) * step; };
const positionOf = n => (n === null ? 100 : Math.max(0, Math.min(99, Math.round(99 * Math.log(n / 10) / Math.log(500)))));
const lengthText = n => (n === null ? 'no limit' : `${number(n)} scenarios`);
const PAUSES = [10_000, 5000, 3000, 2000, 1000, 500, 200, 0];
const speedText = p => (PAUSES[p] ? `pause of ${PAUSES[p] / 1000} s` : 'no pause');
const speedOf = ms => PAUSES.reduce((best, p, i) => (Math.abs(p - ms) < Math.abs(PAUSES[best] - ms) ? i : best), 0);
let speeding = false;
const count = n => `${number(n)} scenario${n === 1 ? '' : 's'}`;
let dragging = false;

function pace() {
  const gaps = scenarios.slice(-11).map((x, i, all) => (i ? x.at - all[i - 1].at : 0)).slice(1).filter(g => g > 0).sort((a, b) => a - b);
  return gaps.length > 4 ? gaps[Math.floor(gaps.length / 2)] : null;
}
function duration(seconds) {
  if (seconds < 90) return 'about a minute';
  return seconds < 5400 ? `about ${Math.round(seconds / 60)} minutes` : `about ${Math.round(seconds / 3600)} hours`;
}

function showControls() {
  const { simulator: s, monitor: m } = state;
  const ended = s?.run.length !== null && s?.run.done >= s?.run.length;
  $('now').textContent = s && ended && sentence(s, m) === 'Paused' ? `The run is finished: ${count(s.run.done)}.` : s?.problem ? `These settings gave no usable scenario: ${s.problem}` : sentence(s, m);
  const learning = ['labelling', 'training'].includes(m?.state);
  $('now').className = !s || !m || s.problem ? 'problem' : learning ? 'learning' : s.running ? 'working' : '';
  $('run').disabled = $('clear').disabled = $('restart').disabled = $('length').disabled = $('speed').disabled = $('finish').disabled = busy || !s;
  if (!s) return;
  const { length, done } = s.run;
  $('run').textContent = s.running ? 'Pause' : ended ? 'Start a new run' : done ? 'Continue' : 'Start';
  $('restart').hidden = s.running || ended || !done;
  $('run-text').textContent = length === null ? count(done) : `${number(done)} of ${count(length)}`;
  const seconds = pace();
  $('run-left').textContent = length === null ? (s.running && seconds ? `${Math.max(1, Math.round(60 / seconds))} per minute` : '') : ended ? 'finished' : !s.running ? 'paused' : seconds ? `${duration((length - done) * seconds)} left` : '';
  $('run-bar').hidden = length === null;
  $('run-bar').max = length ?? 1; $('run-bar').value = length === null ? 0 : Math.min(done, length);
  if (!dragging) { $('length').value = positionOf(length); $('length-text').textContent = lengthText(length); }
  if (!speeding) { $('speed').value = speedOf(s.intervalMs); $('speed-text').textContent = speedText(speedOf(s.intervalMs)); }
  $('traffic').textContent = trafficName(s.profile);
  $('finish').hidden = s.progress >= 1 || s.auto.on;
  $('moving').textContent = s.progress < 1 ? `changing: ${Math.round(s.progress * 100)}%` : s.auto.on ? `next in ${number(s.auto.next)}` : '';
  showMode(s.auto);
  $('moving-bar').value = s.progress;
  $('moving-bar').hidden = s.progress >= 1;
}

let run = { after: 0 };
function drawLists() {
  const mine = scenarios.filter(x => x.number > run.after).map(x => ({ ...x, number: x.number - run.after }));
  drawResults(mine);
  drawTable(mine);
  drawAlpha(mine, state.choices, state.simulator?.pool || []);
}

function show() {
  const { simulator: s, monitor: m, api: a } = state;
  showControls();
  if (s?.pool) setPool(s.pool);
  showParts(state);
  if (s) { if (traffic && traffic !== s.profile) own.push({ at: Date.now() / 1000, kind: 'traffic', name: trafficName(s.profile) }); traffic = s.profile; }
  if (a) { if (version && version !== a.model_version) own.push({ at: Date.now() / 1000, kind: 'loaded', version: a.model_version }); version = a.model_version; }
  if (m) { decide([...(m.events || []), ...own]); drawRegret(m.events || []); }

  const cleared = s && (s.run.after ?? 0) !== run.after;
  if (s) run = { after: s.run.after ?? 0, since: s.run.since };
  if (cleared && history) drawDrift(history, run.since);
  const before = scenarios.at(-1)?.number;
  const fresh = state.scenarios.filter(x => before === undefined || x.number > before).reverse();
  scenarios = [...scenarios, ...fresh].slice(-KEEP);
  if (fresh.length) { playScenario(scenarios.at(-1), before !== undefined, s?.saved); }
  if (fresh.length || cleared) drawLists();
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function press(name, body) {
  busy = true; showControls();
  let problem;
  try {
    state.simulator = await fetchJson(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (error) { problem = error; }
  busy = false; show();
  if (problem) $('now').textContent = `That did not work: ${problem.message}`;
  return !problem;
}

async function refreshState() {
  if (busy) return;
  let next;
  try { next = await fetchJson('/api/state'); } catch { $('now').textContent = 'No connection. Trying again…'; return; }
  const newest = next.scenarios[0]?.number;
  const missed = newest - scenarios.at(-1)?.number;
  if (newest !== undefined && !(missed >= 0 && missed < next.scenarios.length)) {
    try { scenarios = (await fetchJson('/api/scenarios?last=500')).scenarios.reverse().filter(x => x.number < newest); } catch {  }
  }
  if (!busy) { state = next; show(); }
}
async function refreshHistory() {
  try {
    history = await fetchJson('/api/history');
    drawDrift(history, run.since);
    showMeasured(true);
  } catch { showMeasured(false); }
}
const repeat = (work, ms) => { const run = async () => { if (!document.hidden) await work(); setTimeout(run, ms); }; run(); };

const AUTO = ['over', 'hold'];
const autoText = { over: n => (n ? `${number(n)} scenarios` : 'at once'), hold: n => `${number(n)} scenarios` };
let moving = null;
function showMode(auto) {
  if (busy) return;
  document.querySelector(`[name=mode][value=${auto.on ? 'auto' : 'manual'}]`).checked = true;
  $('automatic').hidden = !auto.on; $('manual').hidden = auto.on;
  for (const name of AUTO) if (moving !== name) { $(`auto-${name}`).value = auto[name]; $(`auto-${name}-text`).textContent = autoText[name](auto[name]); }
}
for (const radio of document.querySelectorAll('[name=mode]')) radio.addEventListener('change', () => press('auto', { on: radio.value === 'auto' }));
for (const name of AUTO) {
  const slider = $(`auto-${name}`);
  slider.addEventListener('input', () => { moving = name; $(`auto-${name}-text`).textContent = autoText[name](Number(slider.value)); });
  slider.addEventListener('change', async () => { await press('auto', { [name]: Number(slider.value) }); moving = null; });
}

$('run').addEventListener('click', () => press('running', { running: !state.simulator.running }));
$('restart').addEventListener('click', async () => { if (await press('run', { restart: true })) press('running', { running: true }); });
let doubt;
function sure(on) {
  clearTimeout(doubt);
  $('clear').classList.toggle('sure', on); $('clear').textContent = on ? 'Clear all?' : 'Clear';
  if (on) doubt = setTimeout(() => sure(false), 4000);
}
$('clear').addEventListener('click', async () => {
  if (!$('clear').classList.contains('sure')) return sure(true);
  sure(false);
  if (await press('clear', {})) forgetScenario();
});
$('length').addEventListener('input', () => { dragging = true; $('length-text').textContent = lengthText(lengthAt(Number($('length').value))); });
$('length').addEventListener('change', async () => { await press('run', { length: lengthAt(Number($('length').value)) }); dragging = false; });
$('speed').addEventListener('input', () => { speeding = true; $('speed-text').textContent = speedText(Number($('speed').value)); });
$('speed').addEventListener('change', async () => { await press('speed', { intervalMs: PAUSES[Number($('speed').value)] }); speeding = false; });
$('finish').addEventListener('click', async () => press('settings', { values: (await fetchJson('/api/settings')).values, over: 0 }));
const refreshSettings = setup(fetchJson, values => press('settings', values));
let width = 0;
new ResizeObserver(([entry]) => { if (entry.contentRect.width === width) return; width = entry.contentRect.width; if (state) { drawLists(); drawRegret(state.monitor?.events || []); } if (history) drawDrift(history, run.since); }).observe($('results'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshState(); refreshHistory(); } });
repeat(refreshState, 1000);
repeat(refreshHistory, 5000);
repeat(() => refreshSettings().catch(() => {}), 3000);
