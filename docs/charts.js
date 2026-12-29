import { colour, number, time } from './diagram.js';
const $ = id => document.getElementById(id);
const AVERAGE = 50, SHOWN = 50;
const H = 252;

const FIGURES = [
  { key: 'responseTime', label: 'Response time (ms)', empty: [10_000], series: [{ key: 'responseTime', factor: 1000 }] },
  { key: 'runtime', label: 'Algorithm runtime (ms)', log: true, empty: [1, 1000], series: [{ key: 'runtimeMs', factor: 1 }] },
  { key: 'reliability', label: 'Reliability (%)', percent: true, empty: [100], series: [{ key: 'softwareReliability', factor: 100, name: 'Software' }, { key: 'hardwareReliability', factor: 100, name: 'Hardware' }] }
];
const COLOURS = ['var(--a1)', 'var(--a2)'];

function svg(tag, attributes, text) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}
function html(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}
const clock = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const plain = v => (v >= 100 ? Math.round(v).toLocaleString('en') : v.toFixed(1));
const path = points => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

function steps(max) {
  const p = 10 ** Math.floor(Math.log10(max / 5)), step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => max / s <= 5);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

const figures = new Map();
function figure(key) {
  if (figures.has(key)) return figures.get(key);
  const root = html('figure', 'card'), legend = html('figcaption', 'legend'), plot = html('div', 'plot');
  root.id = `figure-${key}`;
  root.append(legend, plot);
  $('results').append(root);
  const f = { legend, plot, pointer: null };
  plot.addEventListener('pointermove', e => { f.pointer = e.clientX - plot.getBoundingClientRect().left; f.redraw?.(); });
  plot.addEventListener('pointerleave', () => { f.pointer = null; f.redraw?.(); });
  figures.set(key, f);
  return f;
}
for (const key of [...FIGURES.map(f => f.key), 'alpha', 'drift', 'regret']) figure(key);

function frame(place, x, y, words, top = 10) {
  const W = place.clientWidth, L = x.left || 80, R = x.bars ? 12 : 18, B = 44;
  const at = (axis, v) => (axis.log ? Math.log10(Math.max(v, axis.from) / axis.from) / Math.log10(axis.to / axis.from) : (v - axis.from) / (axis.to - axis.from));
  const px = v => L + at(x, v) * (W - L - R), py = v => H - B - at(y, v) * (H - top - B);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': words });
  for (const v of y.ticks) root.append(svg('line', { class: 'grid', x1: L, x2: W - R, y1: py(v), y2: py(v) }), svg('line', { class: 'axis', x1: L - 5, x2: L, y1: py(v), y2: py(v) }), svg('text', { x: L - 9, y: py(v) + 4.5, 'text-anchor': 'end' }, y.text(v)));
  for (const v of x.ticks) root.append(x.bars ? '' : svg('line', { class: 'grid', x1: px(v), x2: px(v), y1: top, y2: H - B }), svg('line', { class: 'axis', x1: px(v), x2: px(v), y1: H - B, y2: H - B + 5 }), svg('text', { x: px(v), y: H - B + 19, 'text-anchor': 'middle' }, x.text(v)));
  const inside = svg('g', {});
  root.append(inside, svg('rect', { class: 'frame', x: L, y: top, width: W - L - R, height: H - top - B }));
  root.append(svg('text', { class: 'name', x: (L + W - R) / 2, y: H - 5, 'text-anchor': 'middle' }, x.label));
  root.append(svg('text', { class: 'name', transform: `translate(11 ${(top + H - B) / 2}) rotate(-90)`, 'text-anchor': 'middle' }, y.label));
  return { root, inside, px, py, L, R: W - R, T: top, B: H - B, W };
}

function legend(place, items) {
  place.replaceChildren(...items.map(i => {
    const item = html('span'), sample = html('i', i.kind);
    sample.style.color = i.colour;
    item.append(sample, i.text);
    if (i.value) item.append(html('b', '', i.value));
    return item;
  }));
}

export function drawResults(scenarios) {
  const last = scenarios.at(-1)?.number || 0;
  for (const spec of FIGURES) {
    const f = figure(spec.key);
    const lines = spec.series.map((s, i) => {
      const all = scenarios.filter(x => x.result).map(x => ({ number: x.number, value: x.result[s.key] * s.factor }));
      let sum = 0;
      all.forEach((p, k) => { sum += p.value; if (k >= AVERAGE) sum -= all[k - AVERAGE].value; p.average = sum / Math.min(k + 1, AVERAGE); });
      return { ...s, colour: COLOURS[i], points: all.filter(p => p.number > last - SHOWN) };
    });
    const now = p => (p?.number === last ? plain(p.value) : 'none'), average = p => (p ? plain(p.average) : 'none');
    legend(f.legend, lines.length === 1
      ? [{ kind: 'line', colour: lines[0].colour, text: 'Each scenario', value: now(lines[0].points.at(-1)) }, { kind: 'thick', colour: lines[0].colour, text: `Average of ${AVERAGE}`, value: average(lines[0].points.at(-1)) }]
      : lines.map(l => ({ kind: 'thick', colour: l.colour, text: l.name, value: `${now(l.points.at(-1))}, average ${average(l.points.at(-1))}` })));
    f.redraw = () => drawLines(f, spec, lines, last);
    f.redraw();
  }
}

function drawLines(f, spec, lines, last) {
  const values = lines.flatMap(l => l.points.map(p => p.value));
  if (!values.length) values.push(...spec.empty);
  const low = Math.min(...values), high = Math.max(...values);
  let y;
  if (spec.log) {
    const from = Math.floor(Math.log10(Math.max(low, 0.01))), to = Math.max(Math.ceil(Math.log10(high)), from + 1);
    y = { log: true, from: 10 ** from, to: 10 ** to, ticks: Array.from({ length: to - from + 1 }, (_, i) => 10 ** (from + i)), text: v => (v < 1 ? String(+v.toPrecision(1)) : Math.round(v).toLocaleString('en')) };
  } else if (spec.percent) {
    const from = Math.min(80, Math.floor(low / 10) * 10), step = from >= 80 ? 5 : from >= 50 ? 10 : 20, start = Math.floor(from / step) * step;
    y = { from: start, to: 100, ticks: Array.from({ length: (100 - start) / step + 1 }, (_, i) => start + i * step), text: String };
  } else {
    const ticks = steps(high || 1);
    y = { from: 0, to: ticks.at(-1), ticks, text: v => v.toLocaleString('en') };
  }
  const from = Math.max(1, last - SHOWN + 1), to = from + SHOWN - 1, ticks = [];
  const every = f.plot.clientWidth < 420 ? 20 : 10;
  for (let n = Math.ceil(from / every) * every; n <= to; n += every) ticks.push(n);
  const p = frame(f.plot, { from: from - 0.5, to: to + 0.5, ticks, text: number, label: 'Scenario number' }, { ...y, label: spec.label }, `${spec.label} of the last ${SHOWN} scenarios`);
  for (const l of lines) {
    if (lines.length === 1) {
      const raw = svg('path', { class: 'raw', d: path(l.points.map(q => [p.px(q.number), p.py(q.value)])) });
      raw.style.stroke = l.colour;
      p.inside.append(raw);
    }
    for (const q of l.points) { const dot = svg('circle', { class: 'dot', cx: p.px(q.number), cy: p.py(q.value), r: 2.5 }); dot.style.fill = l.colour; p.inside.append(dot); }
  }
  for (const l of lines) { const line = svg('path', { class: 'average', d: path(l.points.map(q => [p.px(q.number), p.py(q.average)])) }); line.style.stroke = l.colour; p.inside.append(line); }
  const parts = [p.root];
  if (f.pointer != null && last) {
    const n = Math.max(from, Math.min(last, Math.round(from - 0.5 + (f.pointer - p.L) / (p.R - p.L) * SHOWN)));
    p.inside.append(svg('line', { class: 'cross', x1: p.px(n), x2: p.px(n), y1: p.T, y2: p.B }));
    const tip = html('div', 'tip');
    tip.append(html('b', '', `Scenario ${number(n)}`));
    for (const l of lines) { const q = l.points.find(o => o.number === n); tip.append(html('div', '', `${l.name ? `${l.name}: ` : ''}${q ? `${plain(q.value)}, average ${plain(q.average)}` : 'no placement'}`)); }
    if (p.px(n) < p.W / 2) tip.style.left = `${p.px(n) + 10}px`; else tip.style.right = `${p.W - p.px(n) + 10}px`;
    parts.push(tip);
  }
  f.plot.replaceChildren(...parts);
}

const ALPHAS = Array.from({ length: 11 }, (_, i) => i / 10);
export function drawAlpha(scenarios, choices, pool) {
  const f = figure('alpha'), last = scenarios.at(-1);
  const chosen = scenarios.filter(s => pool.includes(s.chosen)).slice(-500);
  legend(f.legend, [...pool.map(name => ({ kind: 'swatch', colour: colour(name), text: name })), ...(last ? [{ kind: 'point', colour: 'inherit', text: 'Now', value: `α ${last.alpha}, ${last.chosen || 'none'}` }] : [])]);
  const p = frame(f.plot, { from: 0, to: 1, ticks: ALPHAS, text: v => (f.plot.clientWidth < 420 && Math.round(v * 10) % 2 ? '' : String(v)), bars: true, left: 56, label: 'α (0 = runtime, 1 = quality)' },
    { from: 0, to: 100, ticks: [0, 25, 50, 75, 100], text: String, label: 'Choices (%)' }, `Share of each algorithm in the last ${chosen.length} choices, by alpha`, 40);
  const bar = (x1, x2, y1, y2, name, words) => {
    const r = svg('rect', { x: x1 + 1, width: Math.max(1, x2 - x1 - 2), y: y1 + 0.5, height: Math.max(0, y2 - y1 - 1) });
    r.style.fill = colour(name);
    r.append(svg('title', {}, words));
    p.inside.append(r);
  };
  for (const [i, alpha] of ALPHAS.slice(0, -1).entries()) {
    const next = ALPHAS[i + 1], group = chosen.filter(s => s.alpha >= alpha && (s.alpha < next || next === 1));
    let base = 0;
    for (const name of pool) {
      const share = group.length ? group.filter(s => s.chosen === name).length / group.length * 100 : 0;
      if (share) bar(p.px(alpha), p.px(next), p.py(base + share), p.py(base), name, `α ${alpha} to ${next}: ${name} ${Math.round(share)}% of ${group.length} choices`);
      base += share;
    }
  }
  if (choices && last) {
    const runs = [];
    choices.algorithms.forEach((name, i) => (runs.at(-1)?.name === name ? runs.at(-1).to = i : runs.push({ name, from: i, to: i })));
    for (const r of runs) bar(p.px(choices.alphas[r.from]), p.px(choices.alphas[r.to + 1] ?? 1), 16, 30, r.name, `This scenario: ${r.name} for α from ${choices.alphas[r.from]} to ${choices.alphas[r.to]}`);
    p.root.append(svg('text', { x: p.L - 9, y: 27.5, 'text-anchor': 'end' }, 'Now'));
    p.root.append(svg('path', { class: 'point', d: `M${p.px(last.alpha) - 6} 4h12l-6 9z` }));
  }
  f.plot.replaceChildren(p.root);
}

export function drawDrift(history, since) {
  const step = (history.end - history.start) / 180, start = Math.max(history.start, since || 0), end = Math.max(history.end, start + 300);
  const level = history.level.filter(([t]) => t >= start), events = history.events.filter(e => e.time >= start);
  const f = figure('drift'), now = level.at(-1)?.[1];
  const kinds = [['promoted', 'var(--good)', 'New model live'], ['rejected', 'var(--kept)', 'New model rejected']].filter(([kind]) => events.some(e => e.kind === kind));
  legend(f.legend, [{ kind: 'thick', colour: COLOURS[0], text: 'Drift level', value: now === undefined ? 'none' : now.toFixed(2) }, ...kinds.map(([, c, text]) => ({ kind: 'round', colour: c, text }))]);
  const ticks = [];
  const every = [60, 120, 300, 600].find(s => (end - start) / s <= (f.plot.clientWidth < 420 ? 4 : 7)) || 600;
  for (let t = Math.ceil(start / every) * every; t <= end; t += every) ticks.push(t);
  const p = frame(f.plot, { from: start, to: end, ticks, text: clock, label: 'Time' }, { from: 0, to: 1.05, ticks: [0, 0.2, 0.4, 0.6, 0.8, 1], text: v => v.toFixed(1), label: 'Drift level' }, 'Drift level of this run, at most the last 30 minutes, from 0 (same as the training data) to 1 (completely new)');
  const gap = step * 3;
  const line = svg('path', { class: 'average', d: level.map(([t, v], i) => `${i && t - level[i - 1][0] <= gap ? 'L' : 'M'}${p.px(t).toFixed(1)} ${p.py(v).toFixed(1)}`).join('') });
  line.style.stroke = COLOURS[0];
  p.inside.append(line);
  for (const e of events) {
    const good = e.kind === 'promoted', near = level.reduce((a, b) => (Math.abs(b[0] - e.time) < Math.abs(a[0] - e.time) ? b : a), level[0] || [0, 0]);
    const sign = svg('g', { class: `sign ${e.kind}`, transform: `translate(${p.px(e.time).toFixed(1)} ${p.py(near[1]).toFixed(1)})` });
    sign.append(svg('title', {}, `${good ? 'New model went live' : 'New model rejected'}, ${clock(e.time)}`), svg('circle', { r: 7 }), svg('path', { d: good ? 'M-3 0L-1 2.5L3.5-2.5' : 'M-2.5-2.5L2.5 2.5M2.5-2.5L-2.5 2.5' }));
    p.root.append(sign);
  }
  f.plot.replaceChildren(p.root);
}

export function drawRegret(events) {
  const f = figure('regret'), test = events.findLast(e => e.new_regret != null && e.live_regret != null);
  const good = test?.kind === 'promoted', text = v => v.toFixed(4);
  const bars = test ? [
    { name: 'Old model', value: test.live_regret, colour: COLOURS[0] },
    { name: 'New model', value: test.new_regret, colour: good ? 'var(--good)' : 'var(--kept)' }
  ] : [];
  legend(f.legend, test ? [{ kind: 'swatch', colour: bars[0].colour, text: 'Old model', value: text(bars[0].value) }, { kind: 'swatch', colour: bars[1].colour, text: `New model v${test.version}, ${good ? 'accepted' : 'rejected'}`, value: text(bars[1].value) }]
    : [{ kind: 'swatch', colour: COLOURS[0], text: 'No test yet' }]);
  const ticks = steps(Math.max(...bars.map(b => b.value), 0) || 0.01);
  const p = frame(f.plot, { from: 0, to: 2, ticks: [0.5, 1.5], text: v => (v < 1 ? 'Old model' : 'New model'), bars: true, label: `Last test${test ? `, ${clock(test.at)}` : ''}` },
    { from: 0, to: ticks.at(-1), ticks, text: v => String(+v.toPrecision(3)), label: 'Regret (lower is better)' }, test ? `Regret in the last test: old model ${text(test.live_regret)}, new model ${text(test.new_regret)}` : 'No model has been tested yet');
  bars.forEach((b, i) => {
    const r = svg('rect', { x: p.px(i + 0.25), width: p.px(0.5) - p.px(0), y: p.py(b.value), height: p.B - p.py(b.value) });
    r.style.fill = b.colour;
    r.append(svg('title', {}, `${b.name}: ${text(b.value)}`));
    p.inside.append(r);
  });
  f.plot.replaceChildren(p.root);
}

export function drawTable(scenarios) {
  const share = key => s => (s.result ? `${(s.result[key] * 100).toFixed(1)}%` : '–');
  const COLUMNS = [['Scenario', s => number(s.number)], ['Users', s => s.users], ['α', s => s.alpha], ['Algorithm', s => (s.used === s.chosen ? s.used : `${s.used} (backup)`), 'word'],
    ['Response time', s => (s.result ? `${Math.round(s.result.responseTime * 1000).toLocaleString('en')} ms` : '–')], ['Algorithm runtime', s => (s.result ? time(s.result.runtimeMs) : '–')],
    ['Software reliability', share('softwareReliability')], ['Hardware reliability', share('hardwareReliability')]];
  const head = html('tr');
  for (const [name, , kind] of COLUMNS) head.append(html('th', kind, name));
  $('table').replaceChildren(head, ...scenarios.slice(-10).reverse().map(s => { const row = html('tr'); for (const [, value, kind] of COLUMNS) row.append(html('td', kind, value(s))); return row; }));
}
