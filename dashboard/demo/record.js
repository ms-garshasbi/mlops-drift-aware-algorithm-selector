'use strict';
const fs = require('fs');
const path = require('path');

const [file, minutes = 10] = process.argv.slice(2);
if (!file) { console.error('Usage: node demo/record.js <file> [minutes]'); process.exit(1); }
const URL_BASE = process.env.DASHBOARD_URL || 'http://127.0.0.1:3000';
const get = async route => { const r = await fetch(`${URL_BASE}/api/${route}`); if (!r.ok) throw new Error(`${route}: ${r.status}`); return r.json(); };
const pause = ms => new Promise(done => setTimeout(done, ms));
const save = (kind, data) => fs.appendFileSync(path.resolve(file), `${JSON.stringify({ t: Date.now() / 1000, kind, data })}\n`);

(async () => {
  const end = Date.now() + minutes * 60_000;
  save('scenarios', await get('scenarios?last=500'));
  for (let n = 0; Date.now() < end; n++) {
    try {
      save('state', await get('state'));
      if (n % 10 === 0) { save('history', await get('history')); save('settings', await get('settings')); }
    } catch (error) { console.error(error.message); }
    await pause(1000);
  }
  console.log(`Saved in ${path.resolve(file)}`);
})().catch(error => { console.error(error.message); process.exit(1); });
