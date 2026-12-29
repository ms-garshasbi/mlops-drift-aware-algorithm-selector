const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const pause = ms => new Promise(r => setTimeout(r, ms));
export const number = n => n.toLocaleString('en');
const BACKUP = 'TCA';

function svg(tag, attributes, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

const text = (x, y, words, kind = '') => `<text class="${kind}" x="${x}" y="${y}">${words}</text>`;
const panel = (id, x, y, w, h, name) => `<g class="part panel" id="${id}"><rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/><text class="caption" x="${x + w / 2}" y="${y + 26}">${name}</text>`;
const lines = (x, y, h, names, more) => {
  const all = [...names.map(n => [n, 'name']), ['', 'value'], ...(more ? [['', 'value more']] : [])];
  return all.map(([words, kind], i) => text(x, y + h / 2 - all.length * 9.5 + 14.5 + i * 19, words, kind)).join('');
};
const box = (id, x, y, w, h, names, { gauge, more } = {}) => `<g class="part" id="${id}"><rect class="shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>${lines(x + w / 2, y, gauge ? h - 14 : h, names, more)}${gauge ? `<rect class="gauge" x="${x + 16}" y="${y + h - 15}" width="${w - 32}" height="5" rx="2.5"/><rect class="fill" x="${x + 16}" y="${y + h - 15}" width="0" height="5" rx="2.5"/>` : ''}</g>`;
const store = (id, x, y, w, h, names) => `<g class="part" id="${id}"><path class="shape" d="M${x} ${y + 7}V${y + h - 7}A${w / 2} 7 0 0 0 ${x + w} ${y + h - 7}V${y + 7}"/><ellipse class="shape" cx="${x + w / 2}" cy="${y + 7}" rx="${w / 2}" ry="7"/>${lines(x + w / 2, y + 9, h - 9, names)}</g>`;
const LAYERS = { cloud: 'Cloud', edge: 'Edge', accessPoints: 'Access points', devices: 'User devices' };
const WIRES = {
  ask: 'M210 175H258', feed: 'M440 175H554', choose: 'M700 175L864 175', run: 'M1140 128H1174', save: 'M1255 156V206', check: 'M1255 270V380',
  alarm: 'M1190 430H1116', learn: 'M970 430H896', test: 'M760 430H681', accept: 'M565 430H420', live: 'M339 386V325H630V236', reject: 'M620 470V502', measure: 'M240 418H200', charts: 'M110 450V474'
};
$('system').innerHTML = `
<defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>
${panel('simulator', 10, 30, 200, 280, 'Edge–cloud continuum')}
  ${Object.entries(LAYERS).map(([key, name], i) => { const y = 74 + i * 46; return `${i ? `<path class="link" d="M110 ${y - 10}V${y}"/>` : ''}<rect class="layer" x="26" y="${y}" width="168" height="36" rx="4"/>${text(38, y + 23, name, 'left name')}${text(182, y + 23, '–', 'right number').replace('<text', `<text id="row-${key}"`)}`; }).join('')}
  ${text(110, 271, 'Service components', 'value-like')}${text(110, 293, '', 'value')}</g>
${panel('selection', 240, 30, 1110, 280, 'Algorithm selection, for every scenario')}</g>
${box('system-features', 264, 74, 176, 50, ['System features'])}${box('service-features', 264, 141, 176, 68, ['Service features'], { more: true })}${box('sla', 264, 226, 176, 50, ['SLA requirements'])}
<path class="wire plain" d="M440 99H480V251H440"/>
${box('api', 560, 120, 140, 110, ['Selector'])}
<g class="part" id="algorithms"><rect class="shape" x="840" y="70" width="300" height="228" rx="4"/>${text(990, 91, 'Pool of algorithms', 'name')}<g id="pool"></g></g>
${box('execute', 1180, 100, 150, 56, ['Execute algorithm'])}${store('saved', 1180, 208, 150, 62, ['Saved scenarios'])}
${panel('monitoring', 10, 340, 200, 222, 'Monitoring')}</g>
<g class="part"><rect class="shape" x="26" y="480" width="168" height="44" rx="4"/>${text(110, 507, 'Dashboard', 'name')}</g>${box('metrics', 26, 386, 168, 64, ['Prometheus'])}
${panel('adaptation', 240, 340, 1110, 222, 'Model adaptation, after a drift')}</g>
${box('monitor', 1190, 386, 140, 88, ['Drift', 'monitor'], { gauge: true })}${box('label', 970, 386, 140, 88, ['Run all', 'algorithms'], { gauge: true })}${box('train', 760, 386, 130, 88, ['Train', 'new model'])}
<g class="part" id="exam"><path class="shape" d="M620 390L675 430L620 470L565 430z"/>${text(620, 435, 'Better?', 'name')}</g>
${store('mlflow', 264, 384, 150, 92, ['Model registry', '(MLflow)'])}${box('kept', 535, 508, 170, 44, ['Old model stays'])}
${text(492, 420, 'yes', 'note')}${text(636, 490, 'no', 'note')}
<g id="wires">${Object.entries(WIRES).map(([name, d]) => `<path class="wire${['measure', 'charts'].includes(name) ? ' measured' : ''}" id="wire-${name}" d="${d}" marker-end="url(#tip)"/>`).join('')}</g>
${text(680, 588, 'Solid arrows: data and models. Dashed arrows: measurements.', 'foot')}`;

async function send(name, kind = '', ms = 150) {
  if (calm.matches || document.hidden) return;
  const wire = $(`wire-${name}`), length = wire.getTotalLength();
  const dot = svg('circle', { r: 7, class: `parcel ${kind}` });
  $('wires').append(dot);
  const steps = Array.from({ length: 9 }, (_, i) => { const p = wire.getPointAtLength(length * i / 8); return { transform: `translate(${p.x}px, ${p.y}px)` }; });
  await Promise.race([dot.animate(steps, { duration: ms, fill: 'both' }).finished, pause(ms + 200)]);
  dot.remove();
}
const flow = (name, on) => $(`wire-${name}`).classList.toggle('busy', on);
const timers = {};
function flash(id, kind, ms) {
  clearTimeout(timers[id + kind]);
  $(id).classList.add(kind);
  timers[id + kind] = setTimeout(() => $(id).classList.remove(kind), ms);
}
function write(id, words, line = '.value') {
  const place = $(id).querySelector(line);
  if (place.textContent !== words) place.textContent = words;
}
const fill = (id, share) => $(id).querySelector('.fill').setAttribute('width', $(id).querySelector('.gauge').getAttribute('width') * Math.min(1, share));

const META = ['SA', 'GA', 'PSO', 'H-PSO', 'H-SA'], neural = name => /^M-\d/.test(name);
const GROUPS = [['Heuristics', n => !META.includes(n) && !neural(n)], ['Metaheuristics', n => META.includes(n)], ['ML models', neural]];
let pool = [];
const aims = {};
export const colour = name => (pool.includes(name) ? `var(--a${pool.indexOf(name) + 1})` : 'var(--backup)');
export function setPool(names) {
  if (names.join() === pool.join()) return;
  pool = names;
  const groups = GROUPS.map(([title, belongs]) => [title, pool.filter(belongs)]).filter(([, members]) => members.length);
  const rows = [...groups, ['Backup', [BACKUP]]], gap = 6, W = 128, left = 868;
  const pitch = Math.min(32, (192 - gap * groups.length) / rows.flatMap(([, members]) => members).length), high = pitch - 4;
  const algorithm = (name, y) => {
    const g = svg('g', { class: `algorithm${name === BACKUP ? ' backup' : ''}`, 'data-name': name });
    g.style.setProperty('--mine', colour(name));
    g.append(svg('rect', { x: left, y, width: W, height: high, rx: 4 }), svg('text', { x: left + W / 2, y: y + high / 2 + 5 }, name));
    if (name !== BACKUP) g.append(svg('circle', { class: 'key', cx: left + 14, cy: y + high / 2, r: 4 }));
    aims[name] = y + high / 2;
    return g;
  };
  let y = 102;
  $('pool').replaceChildren(...rows.flatMap(([title, members]) => {
    const top = y, chips = members.map(name => { const chip = algorithm(name, y); y += pitch; return chip; }), end = y - 4;
    y += gap;
    return [...chips, svg('path', { class: 'bracket', d: `M${left + W + 6} ${top}h6V${end}h-6` }), svg('text', { class: 'heading left', x: left + W + 20, y: (top + end) / 2 + 5 }, title)];
  }));
}
function mark(on, failed) {
  for (const a of $('pool').querySelectorAll('.algorithm')) { a.classList.toggle('on', a.dataset.name === on); a.classList.toggle('failed', a.dataset.name === failed); }
}

let aim = 175, swing = 0;
async function point(name, ms = 320) {
  const from = aim, to = aims[name], turn = ++swing, start = performance.now();
  if (to === undefined) return;
  const draw = y => { aim = y; $('wire-choose').setAttribute('d', `M700 175L864 ${y.toFixed(1)}`); };
  if (!calm.matches && !document.hidden && Math.abs(to - from) > 1) {
    await Promise.race([pause(ms + 200), new Promise(done => {
      const frame = now => {
        if (turn !== swing) return done();
        const t = Math.min(1, Math.max(0, now - start) / ms);
        draw(from + (to - from) * (1 - (1 - t) ** 3));
        if (t < 1) requestAnimationFrame(frame); else done();
      };
      requestAnimationFrame(frame);
    })]);
  }
  if (turn === swing) { swing++; draw(to); }
}

let playing = false, forgotten = 0;
export async function playScenario(s, animate, saved) {
  if (playing) return;
  playing = true;
  const mine = forgotten, still = () => { if (mine !== forgotten) throw forgetScenario; };
  const go = async (wire, ...ids) => { if (animate) { await send(wire, '', 120); still(); for (const id of ids) flash(id, 'busy', 260); } };
  try {
    await go('ask', 'system-features', 'service-features', 'sla');
    write('system-features', `${s.computers} computing nodes`); write('service-features', `${s.users} user${s.users === 1 ? '' : 's'}`); write('service-features', `${number(s.components)} service components`, '.more'); write('sla', `α = ${s.alpha}`);
    await go('feed', 'api');
    const failed = s.chosen !== s.used ? s.chosen : null;
    const choose = async (on, no) => { const moved = point(on ?? no); if (animate) await moved; still(); mark(on, no); await go('choose'); };
    if (failed && animate) { await choose(null, failed); await pause(250); }
    await choose(s.used, failed);
    await go('run', 'execute');
    write('execute', s.result ? `${s.used}, ${time(s.result.runtimeMs)}` : 'no placement');
    for (const key of Object.keys(LAYERS)) $(`row-${key}`).textContent = s.placement ? number(s.placement[key]) : '–';
    await go('save', 'saved');
    write('saved', number(saved ?? s.number));
  } catch (error) { if (error !== forgetScenario) throw error; } finally { playing = false; }
}
export function forgetScenario() {
  forgotten++;
  mark();
  for (const id of ['system-features', 'service-features', 'sla', 'execute']) write(id, '');
  for (const key of Object.keys(LAYERS)) $(`row-${key}`).textContent = '–';
  write('service-features', '', '.more');
  write('saved', '0');
}
export const time = ms => (ms < 10 ? `${ms.toFixed(1)} ms` : ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`);

const FEATURES = {
  users: 'users', computing_nodes: 'computers', components: 'parts per app', versions: 'versions', node_cpu: 'computer CPU', node_memory: 'computer memory',
  node_reliability: 'hardware reliability', service_cpu: 'CPU demand', service_memory: 'memory demand', service_data_size: 'data size', service_reliability: 'software reliability',
  link_bandwidth: 'bandwidth', link_delay: 'network delay', cpu_ratio: 'CPU capacity ÷ demand', memory_ratio: 'memory capacity ÷ demand', bandwidth_ratio: 'bandwidth ÷ demand'
};
const plain = names => {
  const words = [...new Set(names.map(n => FEATURES[n.replace(/_(mean|std)$/, '')] || n.replaceAll('_', ' ')))];
  return words.slice(0, 2).join(' and ') + (words.length > 2 ? ` and ${words.length - 2} more` : '');
};
const compared = e => (e.new_regret == null ? '' : ` (regret ${e.new_regret.toFixed(4)}, old ${e.live_regret.toFixed(4)})`);

const DECISIONS = {
  drift: {
    text: e => `Drift found: ${plain(e.features)} changed`,
    async show() { flash('monitor', 'alarm', 6000); for (let i = 0; i < 3; i++) await send('alarm', 'alarm', 500); }
  },
  labelled: { text: e => `${e.scenarios} scenarios labelled, training starts`, show: () => send('learn', '', 600) },
  promoted: {
    text: e => `Version ${e.version} is better and goes live${compared(e)}`,
    async show() {
      flash('exam', 'good', 7000); await send('test', '', 500); await send('accept', 'good', 700);
      flash('mlflow', 'good', 6000);
    }
  },
  rejected: {
    text: e => `Version ${e.version} is not better, the old model stays${compared(e)}`,
    async show() { flash('exam', 'kept', 7000); await send('test', '', 500); await send('reject', 'kept', 800); flash('kept', 'kept', 6500); }
  },
  failed: { text: () => 'The training failed, the old model stays', async show() { flash('train', 'alarm', 6000); flash('kept', 'kept', 6000); } },
  resumed: { text: () => 'Enough new scenarios, drift can start a training again', async show() { flash('monitor', 'busy', 3000); } },
  traffic: { text: e => `Traffic starts to change: ${e.name}`, async show() { flash('simulator', 'busy', 4000); } },
  loaded: { text: e => `The API has loaded version ${e.version}`, async show() { await send('live', 'good', 800); flash('api', 'good', 5000); } }
};
const clock = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const known = new Set();
let decisions = [], seen = null, showing = Promise.resolve();
export function decide(list) {
  const fresh = list.filter(e => DECISIONS[e.kind] && !known.has(`${e.kind} ${e.at}`)).sort((a, b) => a.at - b.at);
  if (fresh.length) {
    for (const e of fresh) known.add(`${e.kind} ${e.at}`);
    decisions = [...decisions, ...fresh].sort((a, b) => a.at - b.at).slice(-15);
    if (seen) for (const e of fresh) showing = showing.then(() => DECISIONS[e.kind].show()).catch(() => {});
    $('earlier').replaceChildren(...[...decisions].reverse().map(e => {
      const item = document.createElement('li'), when = document.createElement('time');
      when.textContent = clock(e.at);
      item.append(when, DECISIONS[e.kind].text(e));
      return item;
    }));
  }
  $('earlier').parentElement.hidden = !decisions.length;
  seen = true;
}

let level;
export function showParts({ simulator: s, monitor: m, api: a }) {
  $('simulator').classList.toggle('alarm', !s);
  $('simulator').classList.toggle('moving', Boolean(s && s.progress < 1));
  write('simulator', !s ? 'no answer' : s.progress < 1 ? `settings changing: ${Math.round(s.progress * 100)}%` : '');
  const running = s?.busy && Date.now() / 1000 - s.busy.since;
  if (running > 2 && !playing) { mark(s.busy.algorithm); point(s.busy.algorithm); write('execute', `${s.busy.algorithm}, ${Math.round(running)} s …`); flash('execute', 'busy', 1500); }
  write('api', a ? `model v${a.model_version}` : 'no answer');
  $('api').classList.toggle('alarm', !a);
  const state = m?.state, labelling = state === 'labelling', training = state === 'training';
  $('monitor').classList.toggle('alarm', !m || m.drifted_features.length > 0);
  write('monitor', !m ? 'no answer' : m.drift_level == null ? 'collecting' : `level ${m.drift_level.toFixed(2)}`);
  fill('monitor', m?.drift_level || 0);
  if (m && level !== undefined && m.drift_level !== level) send('check', '', 500);
  level = m?.drift_level;

  $('label').classList.toggle('busy', labelling);
  write('label', labelling ? `${m.labelled} of ${m.last_scenarios}` : `last ${m?.last_scenarios ?? 100}`);
  fill('label', labelling ? m.labelled / m.last_scenarios : 0);
  $('train').classList.toggle('busy', training);
  write('train', training ? 'learning' : 'waiting');
  const t = m?.last_training;
  write('mlflow', t?.version ? `newest: v${t.version}` : a ? `live: v${a.model_version}` : '');
  write('kept', t?.version && t.outcome !== 'promoted' ? `v${t.version} rejected` : '–');
  flow('alarm', labelling); flow('learn', training);
}

export function showMeasured(ok) {
  $('metrics').classList.toggle('alarm', !ok);
  write('metrics', ok ? 'measurements' : 'no answer');
  if (ok) send('measure', '', 400).then(() => send('charts', '', 400));
}
