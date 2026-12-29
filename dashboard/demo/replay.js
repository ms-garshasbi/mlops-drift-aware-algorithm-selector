'use strict';
(() => {
  const SPEED = 3;
  let film, position = 0, mark = null, index = -1, state = {};
  const byNumber = new Map();
  const real = window.fetch.bind(window);

  const time = () => Math.min(film.end, position + (mark === null ? 0 : (performance.now() - mark) / 1000 * SPEED));
  const hold = () => { if (mark !== null) { position = time(); mark = null; } };
  const go = () => { if (mark === null) mark = performance.now(); };

  const loaded = real('recording.json').then(r => r.json()).then(data => {
    film = data;
    position = film.start;
    for (const s of film.scenarios) byNumber.set(s.number, s);
    Date.now = () => time() * 1000;
    document.getElementById('demo-date').textContent = new Date(film.start * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    document.getElementById('demo-speed').textContent = SPEED;
    if (!document.hidden) go();
  });

  let paused = false;
  document.addEventListener('visibilitychange', () => { if (film) { if (document.hidden) hold(); else if (!paused) go(); } });

  function advance() {
    const t = time();
    while (index + 1 < film.frames.length && film.frames[index + 1].t <= t) {
      const { t: _, simulator, monitor, ...rest } = film.frames[++index];
      state = { ...state, ...rest, simulator: { ...state.simulator, ...simulator }, monitor: { ...state.monitor, ...monitor } };
    }
    if (t >= film.end) location.reload();
  }
  const latest = count => {
    const list = [];
    for (let n = state.newest; list.length < count && byNumber.has(n); n--) list.push(byNumber.get(n));
    return list;
  };
  const simulator = () => (paused ? { ...state.simulator, running: false } : state.simulator);
  const choices = () => state.choices && { alphas: film.alphas, algorithms: state.choices.flatMap(([name, count]) => Array(count).fill(name)) };
  function history() {
    const end = Math.floor(time() / 10) * 10, start = end - 1800;
    return { start, end, level: film.level.filter(([t]) => t >= start && t <= end), events: film.events.filter(e => e.time >= start && e.time <= end) };
  }

  function press(name, body) {
    if (name === 'run' && body.restart) location.reload();
    if (name !== 'running') throw new Error('this is a recording');
    paused = !body.running;
    if (paused) hold(); else go();
    return simulator();
  }

  function answer(url, options) {
    const { pathname, searchParams } = new URL(url, 'http://demo');
    const name = pathname.slice(5);
    if (options?.method === 'POST') return press(name, JSON.parse(options.body));
    advance();
    if (name === 'state') return { simulator: simulator(), monitor: state.monitor, api: state.api, scenarios: latest(5), choices: choices() };
    if (name === 'scenarios') return { scenarios: latest(Number(searchParams.get('last'))) };
    if (name === 'settings') return film.settings;
    if (name === 'history') return history();
    throw new Error('not found');
  }

  window.fetch = async (url, options) => {
    if (typeof url !== 'string' || !url.startsWith('/api/')) return real(url, options);
    await loaded;
    let status = 200, body;
    try { body = answer(url, options); } catch (error) { status = 400; body = { error: error.message }; }
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };

  const site = location.hostname.match(/^([\w-]+)\.github\.io$/), folder = location.pathname.split('/')[1];
  if (site && folder) { const link = document.getElementById('demo-link'); link.href = `https://github.com/${site[1]}/${folder}`; link.hidden = false; }
})();
