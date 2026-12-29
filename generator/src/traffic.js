'use strict';
const { resolveProfile } = require('./settings');
const { CONTROLS, split, separate, toControls, fromControls } = require('./controls');

const WHOLE = new Set(['users', 'computingNodes', 'components', 'versions']);
const OWN = 'custom';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function blend(from, to, t) {
  if (t >= 1) return to;
  const move = (start, end, whole) => start.map((v, i) => { const x = v + (end[i] - v) * t; return whole ? Math.round(x) : x; });
  const { tierNodes: before, ...start } = separate(from), { tierNodes: after, ...end } = separate(to);
  const out = {};
  if (before || after) {
    const [a, b] = [before || split(start.computingNodes), after || split(end.computingNodes)];
    out.tierNodes = Object.fromEntries(Object.keys(b).map(tier => [tier, move(a[tier], b[tier], true)]));
    delete end.computingNodes;
  }
  for (const key of Object.keys(end)) out[key] = move(start[key], end[key], WHOLE.has(key));
  return out;
}

class Traffic {
  constructor(config, profile) {
    this.config = config;
    this.presets = Object.fromEntries(Object.keys(config.profiles).map(p => [p, toControls(resolveProfile(config, p))]));
    this.profile = profile;
    this.from = this.to = resolveProfile(config, profile);
    this.values = this.presets[profile];
    this.steps = this.step = 0;
  }
  moveTo(profile, scenarios) { this.go(profile, resolveProfile(this.config, profile), this.presets[profile], scenarios); }
  moveToValues(values, scenarios) {
    const own = fromControls(values);
    const ordered = this.ordered(values);
    const name = Object.keys(this.presets).find(p => same(this.presets[p], ordered));
    if (name) this.moveTo(name, scenarios); else this.go(OWN, own, ordered, scenarios);
  }
  go(profile, to, values, scenarios) {
    if (!Number.isInteger(scenarios) || scenarios < 0) throw new Error('over must be a whole number of scenarios, 0 or more');
    Object.assign(this, { from: this.current(), to, profile, values, steps: scenarios, step: 0 });
  }
  save() { const { profile, from, to, values, steps, step } = this; return { profile, from, to, values, steps, step }; }
  restore(saved) {
    if (saved.profile !== OWN && !this.presets[saved.profile]) return;
    Object.assign(this, saved);
    const { computers, ...rest } = saved.values;
    if (computers) this.values = this.ordered({ ...rest, ...split(computers) });
  }
  ordered(values) { return Object.fromEntries(CONTROLS.map(({ key }) => [key, values[key]])); }
  get progress() { return this.steps ? this.step / this.steps : 1; }
  current() { return blend(this.from, this.to, this.progress); }
  next() {
    if (this.step < this.steps) this.step++;
    return this.current();
  }
}

module.exports = { Traffic, blend, OWN };
