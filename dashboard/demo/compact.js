'use strict';

const round = v => (typeof v === 'number' ? Number(v.toPrecision(5)) : v);
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function changes(before, now) {
  if (!before || !now) return now;
  return Object.fromEntries(Object.entries(now).filter(([k, v]) => !same(v, before[k])));
}

function runs(list) {
  const out = [];
  for (const name of list) (out.at(-1)?.[0] === name ? out.at(-1)[1]++ : out.push([name, 1]));
  return out;
}

const SCENARIO = ['number', 'at', 'users', 'computers', 'components', 'alpha', 'chosen', 'used', 'placement'];
function scenario(s) {
  return { ...pick(s, SCENARIO), result: s.result && Object.fromEntries(Object.entries(pick(s.result, ['responseTime', 'runtimeMs', 'softwareReliability', 'hardwareReliability'])).map(([k, v]) => [k, round(v)])) };
}

function compact(records, { from = -Infinity, to = Infinity } = {}) {
  const inside = records.filter(r => r.t <= to);
  const states = inside.filter(r => r.kind === 'state' && r.t >= from && r.data.simulator && r.data.monitor && r.data.api && r.data.scenarios.length);
  if (!states.length) throw new Error('The recording contains no usable state');
  const scenarios = new Map(), level = new Map(), events = new Map();
  let settings;
  for (const { kind, data } of inside) {
    if (kind === 'scenarios' || kind === 'state') for (const s of data.scenarios) scenarios.set(s.number, { ...scenarios.get(s.number), ...scenario(s) });
    if (kind === 'history') {
      for (const [time, value] of data.level) level.set(time, round(value));
      for (const e of data.events) events.set(`${e.kind} ${e.time}`, e);
    }
    if (kind === 'settings') settings = data;
  }
  let last = {}, alphas;
  const frames = states.map(({ t, data }) => {
    const { simulator, monitor, api } = data;
    alphas ||= data.choices?.alphas;
    const now = { simulator, monitor, api, newest: data.scenarios[0].number, choices: data.choices && runs(data.choices.algorithms) };
    const frame = { t, simulator: changes(last.simulator, simulator), monitor: changes(last.monitor, monitor) };
    for (const k of ['api', 'newest', 'choices']) if (!same(now[k], last[k])) frame[k] = now[k];
    last = now;
    return frame;
  });
  const newest = last.newest, first = frames[0].newest - 500;
  return {
    start: frames[0].t, end: frames.at(-1).t, settings, alphas, frames,
    scenarios: [...scenarios.values()].filter(s => s.number > first && s.number <= newest).sort((a, b) => a.number - b.number),
    level: [...level].sort((a, b) => a[0] - b[0]), events: [...events.values()].sort((a, b) => a.time - b.time)
  };
}

module.exports = { compact };
