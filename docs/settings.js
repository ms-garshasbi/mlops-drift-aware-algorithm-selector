const $ = id => document.getElementById(id);
const NAMES = {
  normal: 'Normal', 'more-users': 'More users', 'shifted-demand': 'More data, less reliable', 'cpu-heavy': 'More CPU demand', 'memory-heavy': 'More memory demand', custom: 'Own settings'
};
export const trafficName = p => NAMES[p] || p;
const UNITS = { '% of capacity': '%', '× standard': '×' };
const STEPS = 1000;
const TIMES = [
  { users: 30, parts: 200, each: 'less than a second', label: 'about a minute' },
  { users: 120, parts: 600, each: 'up to about 3 seconds', label: 'about 5 minutes' },
  { users: 300, parts: 1500, each: 'up to about 20 seconds', label: 'about 30 minutes' },
  { users: 500, parts: 2500, each: 'up to about 40 seconds', label: 'about an hour', slow: true },
  { users: 1000, parts: 5000, each: 'up to several minutes', label: 'many hours', slow: true },
  { users: Infinity, parts: Infinity, each: 'many minutes', label: 'far too long to wait for', slow: true }
];

let info = null, draft = null, target = null;
const rows = new Map();
const el = (tag, attributes = {}, text) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const toPosition = (c, v) => Math.round(STEPS * (c.log ? Math.log(v / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min)));
function toValue(c, position) {
  const part = position / STEPS;
  return tidy(c, c.log ? c.min * (c.max / c.min) ** part : c.min + part * (c.max - c.min));
}
function tidy(c, value) {
  const v = Math.min(c.max, Math.max(c.min, Math.round(value / c.step) * c.step));
  return Number(v.toFixed(3));
}

function build() {
  const groups = new Map();
  for (const c of info.controls) {
    if (!groups.has(c.group)) { const g = el('details'); g.open = !groups.size; g.append(el('summary', {}, c.group)); groups.set(c.group, g); }
    const row = el('div', { class: 'range' }), track = el('div', { class: 'track' }), fill = el('i');
    const title = el('div', { class: 'range-name' }, c.name);
    if (c.unit) title.append(el('span', {}, ` ${UNITS[c.unit] || c.unit}`));
    const parts = ['lowest', 'highest'].map((word, i) => {
      const slider = el('input', { type: 'range', min: 0, max: STEPS, 'aria-label': `${c.name}, ${word}` });
      const box = el('input', { type: 'number', min: c.min, max: c.max, step: c.step, 'aria-label': `${c.name}, ${word}, as a number` });
      slider.addEventListener('input', () => change(c, i, toValue(c, Number(slider.value))));
      slider.addEventListener('keydown', e => {
        const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (by) { e.preventDefault(); change(c, i, tidy(c, draft[c.key][i] + by * c.step)); }
      });
      box.addEventListener('change', () => change(c, i, tidy(c, box.value === '' ? draft[c.key][i] : Number(box.value))));
      return { slider, box };
    });
    track.append(fill, parts[0].slider, parts[1].slider);
    row.append(title, parts[0].box, el('b', {}, '–'), parts[1].box, track);
    groups.get(c.group).append(row);
    rows.set(c.key, { c, parts, fill });
  }
  $('sliders').replaceChildren(...groups.values());
  $('preset').replaceChildren(...Object.keys(info.presets).map(p => new Option(trafficName(p), p)), new Option(NAMES.custom, 'custom'));
  $('preset').lastChild.disabled = true;
}

function change(c, i, value) {
  const range = [...draft[c.key]];
  range[i] = value;
  if (range[0] > range[1]) range[1 - i] = value;
  draft = { ...draft, [c.key]: range };
  draw();
}

function draw() {
  for (const { c, parts, fill } of rows.values()) {
    const at = draft[c.key].map(v => toPosition(c, v));
    parts.forEach(({ slider, box }, i) => { slider.value = at[i]; slider.setAttribute('aria-valuetext', draft[c.key][i]); box.value = draft[c.key][i]; });
    parts[0].slider.style.zIndex = at[0] > STEPS / 2 ? 2 : 1; parts[1].slider.style.zIndex = at[0] > STEPS / 2 ? 1 : 2;
    fill.style.left = `${at[0] / STEPS * 100}%`; fill.style.right = `${100 - at[1] / STEPS * 100}%`;
  }
  $('preset').value = Object.keys(info.presets).find(p => same(info.presets[p], draft)) || 'custom';
  const parts = draft.users[1] * draft.components[1];
  const time = TIMES.find(t => draft.users[1] <= t.users && parts <= t.parts);
  const tooLarge = parts > info.maxParts;
  $('estimate').textContent = tooLarge
    ? `Too large: users × components may be at most ${info.maxParts.toLocaleString('en')}, but this can reach ${parts.toLocaleString('en')}. Lower one of them.`
    : `Time per scenario: ${time.each}. Labelling after a drift: ${time.label}.`;
  $('estimate').hidden = !tooLarge && !time.slow;
  $('estimate').classList.toggle('warn', tooLarge || Boolean(time.slow));
  const over = Number($('over').value);
  $('over-text').textContent = over ? `${over} scenarios` : 'at once';
  $('apply').disabled = tooLarge || same(draft, target);
  $('undo').hidden = same(draft, target);
}

export function setup(fetchJson, apply) {
  $('preset').addEventListener('change', e => { draft = structuredClone(info.presets[e.target.value]); draw(); });
  $('over').addEventListener('input', () => info && draw());
  $('undo').addEventListener('click', () => { draft = target; draw(); });
  $('apply').addEventListener('click', async () => {
    const values = draft;
    if (await apply({ values, over: Number($('over').value) })) { target = values; draw(); }
  });
  return async function refresh() {
    const next = await fetchJson('/api/settings');
    const first = !info, untouched = first || same(draft, target);
    info = next;
    if (first) { build(); $('over').value = info.over; $('settings').hidden = false; }
    if (!same(target, next.values)) { target = next.values; if (untouched) draft = target; draw(); }
  };
}
