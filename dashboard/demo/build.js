'use strict';
const fs = require('fs');
const path = require('path');
const { compact } = require('./compact');

const PUBLIC = path.join(__dirname, '..', 'public');
const SITE = path.join(__dirname, '..', '..', 'docs');
const COPIED = ['page.js', 'diagram.js', 'charts.js', 'settings.js', 'page.css'];

const BANNER = `<p class="demo"><b>Demo.</b> This page replays a real run from <span id="demo-date">…</span>, <span id="demo-speed"></span> times faster. The settings are switched off. <a id="demo-link" hidden>Run the real system yourself</a></p>`;

function replace(text, before, after) {
  if (text.split(before).length !== 2) throw new Error(`index.html must contain this once: ${before}`);
  return text.replace(before, () => after);
}

function page() {
  let html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  html = replace(html, '<link rel="stylesheet" href="/page.css">', '<link rel="stylesheet" href="page.css">\n<link rel="stylesheet" href="demo.css">');
  html = replace(html, '<script type="module" src="/page.js"></script>', '<script src="replay.js"></script>\n<script type="module" src="page.js"></script>');
  html = replace(html, '</header>', `</header>\n${BANNER}`);
  html = replace(html, '<aside>', '<aside inert>');
  return html.replaceAll('<div class="single">\n      <label for="length">', '<div class="single" inert>\n      <label for="length">')
    .replaceAll('<div class="single">\n      <label for="speed">', '<div class="single" inert>\n      <label for="speed">');
}

function files() {
  return {
    'index.html': page(), '.nojekyll': '',
    ...Object.fromEntries(COPIED.map(f => [f, fs.readFileSync(path.join(PUBLIC, f), 'utf8')])),
    ...Object.fromEntries(['replay.js', 'demo.css'].map(f => [f, fs.readFileSync(path.join(__dirname, f), 'utf8')]))
  };
}

if (require.main === module) {
  fs.mkdirSync(SITE, { recursive: true });
  for (const [name, text] of Object.entries(files())) fs.writeFileSync(path.join(SITE, name), text);
  const [raw, from, to] = process.argv.slice(2);
  if (raw) {
    const records = fs.readFileSync(raw, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    fs.writeFileSync(path.join(SITE, 'recording.json'), JSON.stringify(compact(records, { from: Number(from) || undefined, to: Number(to) || undefined })));
  }
  console.log(`The demo is in ${SITE}`);
}

module.exports = { files, SITE };
