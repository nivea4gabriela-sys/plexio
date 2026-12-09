#!/usr/bin/env node
'use strict';
// Renders every entry of variations.json to PNG with Puppeteer.
//   node render.js [path/to/variations.json]
// Copied next to template.html by bulk-creative.js and executed from there.
// Each variation is loaded as template.html?<query>, the viewport is set to the
// exact format size, and the page is screenshotted once window.__READY__ is true.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createRequire } = require('module');

const DELAY_MS = 200;
const FORMATS = { '1:1': [1080, 1080], '9:16': [1080, 1920], '1.91:1': [1200, 628] };

function loadPuppeteer() {
  const bases = [process.cwd(), __dirname, ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)];
  for (const base of bases) {
    try {
      return createRequire(path.join(base, 'noop.js'))('puppeteer');
    } catch (_) { /* try next */ }
  }
  return null;
}

function executablePath() {
  for (const p of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH]) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined; // let Puppeteer use its own downloaded browser
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function render(manifestPath) {
  const puppeteer = loadPuppeteer();
  if (!puppeteer) {
    console.error('✖ Puppeteer is not installed. Run this in your project root, then re-run:\n\n    npm install puppeteer\n');
    process.exitCode = 2;
    return null;
  }

  const baseDir = path.dirname(path.resolve(manifestPath));
  const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const templateUrl = pathToFileURL(path.join(baseDir, data.template || 'template.html')).href;

  const browser = await puppeteer.launch({
    headless: true,
    executablePath: executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files', '--font-render-hinting=none'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.warn(`  page error: ${e.message}`));

  let ok = 0;
  let failed = 0;
  const total = data.variations.length;
  for (let i = 0; i < total; i++) {
    const v = data.variations[i];
    try {
      if (!FORMATS[v.format]) throw new Error(`unknown format "${v.format}"`);
      const [w, h] = FORMATS[v.format];
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      const url = `${templateUrl}?${new URLSearchParams(v.params).toString()}`;
      await page.goto(url, { waitUntil: 'load', timeout: 30000 });
      await page.waitForFunction('window.__READY__ === true', { timeout: 15000 });
      const err = await page.evaluate('window.__ERROR__');
      if (err) throw new Error(err);
      const out = path.resolve(baseDir, v.file_path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      await page.screenshot({ path: out, type: 'png', clip: { x: 0, y: 0, width: w, height: h } });
      v.status = 'rendered';
      delete v.error;
      ok++;
      if ((i + 1) % 10 === 0 || i + 1 === total) process.stdout.write(`  rendered ${i + 1}/${total}\n`);
    } catch (e) {
      v.status = 'failed';
      v.error = String(e && e.message || e);
      failed++;
      console.error(`  ✖ ${v.id} (${v.filename}) skipped: ${v.error}`);
    }
    if (i + 1 < total) await sleep(DELAY_MS);
  }
  await browser.close();

  fs.writeFileSync(manifestPath, JSON.stringify(data, null, 2));
  return { ok, failed, total };
}

module.exports = { render };

if (require.main === module) {
  const manifest = process.argv[2] || path.join(__dirname, 'variations.json');
  render(manifest).then((r) => {
    if (r) console.log(`Rendered ${r.ok}/${r.total} (${r.failed} failed)`);
  }).catch((e) => { console.error(e); process.exit(1); });
}
