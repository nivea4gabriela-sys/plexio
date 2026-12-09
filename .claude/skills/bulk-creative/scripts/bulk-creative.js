#!/usr/bin/env node
'use strict';
// /bulk-creative — generate N ad creative variations from one brief.
//
//   node bulk-creative.js --brief="Collagen supplement, 30% off, female 28-45, problem-aware" \
//        --variations=100 --formats="1:1,9:16"
//
// Options
//   --brief            (required) product, offer, audience, awareness level
//   --variations       total PNGs to produce (default 50, max 500)
//   --formats          comma list of 1:1, 9:16, 1.91:1 (default 1:1)
//   --output-dir       where template, manifest and PNGs go (default ./creatives/)
//   --seed-headlines   CSV of headlines: headline[,type[,subheadline]]
//   --axes             JSON file with hand-written axes (headlines/ctas/colors/...)
//   --assets-dir       product images + logo (default ./assets/)
//   --campaigns-dir    where bulk-creative-manifest.json goes (default ./campaigns/)
//   --seed             shuffle seed for combination sampling (default 42)
//   --no-render        write template + manifests only, skip Puppeteer

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildAxes, slug } = require('./lib/brief');

const MAX_VARIATIONS = 500;
const FORMATS = {
  '1:1': { slug: '1x1', w: 1080, h: 1080 },
  '9:16': { slug: '9x16', w: 1080, h: 1920 },
  '1.91:1': { slug: '191x1', w: 1200, h: 628 },
};
const HEADLINE_TYPES = ['problem', 'benefit', 'social-proof', 'offer', 'curiosity'];

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    if (eq > -1) a[t.slice(2, eq)] = t.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) a[t.slice(2)] = argv[++i];
    else a[t.slice(2)] = true;
  }
  return a;
}

function warn(msg) { console.warn(`⚠ ${msg}`); }

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((s) => s.trim())).filter((r) => r.some(Boolean));
}

function loadSeedHeadlines(file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  if (!rows.length) return [];
  let cols = { headline: 0, type: 1, sub: 2 };
  if (rows[0].some((c) => /^headline$/i.test(c))) {
    const hdr = rows.shift().map((c) => c.toLowerCase());
    cols = {
      headline: hdr.indexOf('headline'),
      type: hdr.findIndex((c) => ['type', 'headline_type', 'angle'].includes(c)),
      sub: hdr.findIndex((c) => ['subheadline', 'sub', 'body'].includes(c)),
    };
  }
  return rows.filter((r) => r[cols.headline]).map((r, i) => {
    const type = slug((cols.type > -1 && r[cols.type]) || HEADLINE_TYPES[i % HEADLINE_TYPES.length]);
    return { type, text: r[cols.headline], sub: (cols.sub > -1 && r[cols.sub]) || '' };
  });
}

// mulberry32
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pick `n` unique (headline, cta, color, position) combos, balancing how often
// each axis value is used so small runs still cover every headline/CTA/colour.
function pickCombos(axes, n, seed) {
  const all = [];
  axes.headlines.forEach((_, h) => axes.ctas.forEach((_, c) => axes.colors.forEach((_, k) =>
    axes.image_positions.forEach((_, p) => all.push([h, c, k, p])))));
  const rand = rng(seed);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  const use = [new Map(), new Map(), new Map(), new Map()];
  const score = (cmb) => cmb.reduce((s, v, ax) => s + (use[ax].get(v) || 0), 0);
  const picked = [];
  const pool = all.slice();
  while (picked.length < n && pool.length) {
    let best = 0, bestScore = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const sc = score(pool[i]);
      if (sc < bestScore) { bestScore = sc; best = i; if (sc === 0) break; }
    }
    const [cmb] = pool.splice(best, 1);
    cmb.forEach((v, ax) => use[ax].set(v, (use[ax].get(v) || 0) + 1));
    picked.push(cmb);
  }
  return { picked, max: all.length };
}

function imageSize(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.slice(1, 4).toString() === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let o = 2;
      while (o < b.length) {
        if (b[o] !== 0xff) { o++; continue; }
        const m = b[o + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: b.readUInt16BE(o + 7), h: b.readUInt16BE(o + 5) };
        o += 2 + b.readUInt16BE(o + 2);
      }
    }
  } catch (_) { /* unknown */ }
  return null;
}

function findFirst(dir, re) {
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((n) => re.test(n)).sort()[0];
  return f ? path.join(dir, f) : null;
}

function linkOrCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.linkSync(src, dest); } catch (_) { fs.copyFileSync(src, dest); }
}

function rel(from, to) { return path.relative(from, to).split(path.sep).join('/'); }

function main() {
  const started = Date.now();
  const args = parseArgs(process.argv.slice(2));
  if (!args.brief || args.brief === true) {
    console.error('✖ --brief is required, e.g. --brief="Collagen supplement, 30% off, female 28-45, problem-aware"');
    process.exit(1);
  }

  let total = parseInt(args.variations || '50', 10);
  if (!Number.isFinite(total) || total < 1) total = 50;
  if (total > MAX_VARIATIONS) { warn(`--variations=${total} exceeds ${MAX_VARIATIONS}; capping at ${MAX_VARIATIONS}.`); total = MAX_VARIATIONS; }

  const formats = String(args.formats || '1:1').split(',').map((s) => s.trim()).filter(Boolean);
  const bad = formats.filter((f) => !FORMATS[f]);
  if (bad.length) { console.error(`✖ Unknown format(s): ${bad.join(', ')}. Use 1:1, 9:16, 1.91:1.`); process.exit(1); }

  const cwd = process.cwd();
  const outDir = path.resolve(cwd, args['output-dir'] || './creatives/');
  const assetsDir = path.resolve(cwd, args['assets-dir'] || './assets/');
  const campaignsDir = path.resolve(cwd, args['campaigns-dir'] || './campaigns/');
  fs.mkdirSync(outDir, { recursive: true });

  // 1–2. Brief -> variation axes
  let seed = null;
  if (args['seed-headlines']) {
    const f = path.resolve(cwd, args['seed-headlines']);
    if (!fs.existsSync(f)) { console.error(`✖ --seed-headlines file not found: ${f}`); process.exit(1); }
    seed = loadSeedHeadlines(f);
    if (!seed.length) warn('seed headlines CSV is empty; generating headlines from the brief instead.');
  }
  const axes = buildAxes(args.brief, { seedHeadlines: seed });
  if (args.axes) {
    const custom = JSON.parse(fs.readFileSync(path.resolve(cwd, args.axes), 'utf8'));
    for (const k of ['brand', 'badge', 'headlines', 'ctas', 'colors', 'image_positions']) {
      if (custom[k] !== undefined && !(k === 'headlines' && seed && seed.length)) axes[k] = custom[k];
    }
    if (custom.brief) Object.assign(axes.brief, custom.brief);
  }
  axes.colors = axes.colors.map((c, i) => (typeof c === 'string' ? { name: `c${i + 1}`, bg: c, accent: '#111111' } : c));

  // Assets
  const assetOut = path.join(outDir, 'assets');
  fs.mkdirSync(assetOut, { recursive: true });
  let imgParam = '';
  const img = findFirst(path.join(assetsDir, 'images'), /\.(png|jpe?g)$/i);
  if (!img) {
    warn(`No product image in ${rel(cwd, path.join(assetsDir, 'images'))}/ — using a placeholder.`);
  } else {
    const sz = imageSize(img);
    if (sz && (sz.w < 1080 || sz.h < 1080)) warn(`${path.basename(img)} is ${sz.w}x${sz.h}; 1080x1080 or larger is recommended.`);
    const dest = path.join(assetOut, `product${path.extname(img).toLowerCase()}`);
    fs.copyFileSync(img, dest);
    imgParam = rel(outDir, dest);
  }
  let logoParam = '';
  const logo = findFirst(assetsDir, /^logo\.(svg|png|jpe?g)$/i) || findFirst(path.join(assetsDir, 'images'), /^logo\.(svg|png|jpe?g)$/i);
  if (logo) {
    const dest = path.join(assetOut, `logo${path.extname(logo).toLowerCase()}`);
    fs.copyFileSync(logo, dest);
    logoParam = rel(outDir, dest);
  }

  // 3. Template + renderer
  fs.copyFileSync(path.join(__dirname, 'template.html'), path.join(outDir, 'template.html'));
  fs.copyFileSync(path.join(__dirname, 'render.js'), path.join(outDir, 'render.js'));

  // 4. Variation manifest
  const conceptsNeeded = Math.ceil(total / formats.length);
  const { picked, max } = pickCombos(axes, conceptsNeeded, parseInt(args.seed || '42', 10));
  if (picked.length < conceptsNeeded) {
    warn(`Only ${max} unique headline×CTA×colour×position combinations exist; producing ${Math.min(total, max * formats.length)} variations.`);
  }
  const variations = [];
  outer:
  for (const [h, c, k, p] of picked) {
    for (const fmt of formats) {
      if (variations.length >= total) break outer;
      const n = variations.length + 1;
      const H = axes.headlines[h];
      const cta = axes.ctas[c];
      const col = axes.colors[k];
      const pos = axes.image_positions[p];
      const fslug = FORMATS[fmt].slug;
      const htype = slug(H.type || 'headline');
      const filename = `v${String(n).padStart(3, '0')}_${fslug}_${htype}_${slug(cta)}.png`;
      variations.push({
        id: `v${String(n).padStart(3, '0')}`,
        concept_id: `c${String(picked.findIndex((x) => x[0] === h && x[1] === c && x[2] === k && x[3] === p) + 1).padStart(3, '0')}`,
        headline: H.text,
        headline_type: htype,
        subheadline: H.sub || '',
        cta,
        bg_color: col.bg,
        accent_color: col.accent,
        color_name: col.name,
        img_position: pos,
        format: fmt,
        width: FORMATS[fmt].w,
        height: FORMATS[fmt].h,
        filename,
        file_path: filename,
        status: 'pending',
        params: {
          h: H.text, s: H.sub || '', cta,
          bg: col.bg.replace('#', ''), accent: col.accent.replace('#', ''),
          pos, fmt: fslug, img: imgParam, logo: logoParam,
          brand: axes.brand || '', badge: axes.badge || '',
        },
      });
    }
  }

  // Clear PNGs from a previous run so folders only reflect this one.
  for (const f of fs.readdirSync(outDir)) if (/^v\d{3}_.*\.png$/.test(f)) fs.unlinkSync(path.join(outDir, f));
  for (const d of ['headline-variants', 'cta-variants', 'color-variants']) fs.rmSync(path.join(outDir, d), { recursive: true, force: true });

  const variationsPath = path.join(outDir, 'variations.json');
  const doc = {
    generated_at: new Date().toISOString(),
    brief: axes.brief,
    template: 'template.html',
    formats,
    axes: {
      headlines: axes.headlines,
      ctas: axes.ctas,
      colors: axes.colors,
      image_positions: axes.image_positions,
      brand: axes.brand,
      badge: axes.badge,
    },
    product_image: imgParam || null,
    variations,
  };
  fs.writeFileSync(variationsPath, JSON.stringify(doc, null, 2));
  console.log(`Wrote ${rel(cwd, variationsPath)} (${variations.length} variations: ${axes.headlines.length} headlines × ${axes.ctas.length} CTAs × ${axes.colors.length} colours × ${axes.image_positions.length} positions, ${formats.length} format(s))`);

  // 5. Render
  if (args['no-render']) {
    console.log('--no-render: skipping Puppeteer. Run later with: node ' + rel(cwd, path.join(outDir, 'render.js')) + ' ' + rel(cwd, variationsPath));
  } else {
    const r = spawnSync(process.execPath, [path.join(outDir, 'render.js'), variationsPath], { stdio: 'inherit', cwd });
    if (r.status === 2) process.exit(2); // Puppeteer missing: install hint already printed
    if (r.status !== 0) { console.error('✖ Renderer crashed; see output above.'); process.exit(r.status || 1); }
  }
  const final = JSON.parse(fs.readFileSync(variationsPath, 'utf8'));
  const rendered = final.variations.filter((v) => v.status === 'rendered');

  // 6. Organise into sub-folders (hard links, so no extra disk)
  for (const v of rendered) {
    const src = path.join(outDir, v.file_path);
    linkOrCopy(src, path.join(outDir, 'headline-variants', v.headline_type, v.filename));
    linkOrCopy(src, path.join(outDir, 'cta-variants', slug(v.cta), v.filename));
    linkOrCopy(src, path.join(outDir, 'color-variants', `${slug(v.color_name)}-${v.bg_color.replace('#', '').toLowerCase()}`, v.filename));
  }

  // 7. /deploy-ads manifest
  fs.mkdirSync(campaignsDir, { recursive: true });
  const deployPath = path.join(campaignsDir, 'bulk-creative-manifest.json');
  const deploy = (args['no-render'] ? final.variations : rendered).map((v) => ({
    creative_name: v.filename.replace(/\.png$/, ''),
    image_path: rel(cwd, path.join(outDir, v.file_path)),
    headline: v.headline,
    body: v.subheadline,
    cta: v.cta,
    format: v.format,
  }));
  fs.writeFileSync(deployPath, JSON.stringify(deploy, null, 2));
  console.log(`Wrote ${rel(cwd, deployPath)} (${deploy.length} creatives)`);

  const failed = final.variations.filter((v) => v.status === 'failed').length;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const n = args['no-render'] ? 0 : rendered.length;
  console.log(`\nGenerated ${n} variations across ${formats.length} format${formats.length > 1 ? 's' : ''} in ${secs}s${failed ? ` (${failed} failed, see variations.json)` : ''}`);
}

main();
