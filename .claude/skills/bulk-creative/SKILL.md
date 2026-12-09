---
name: bulk-creative
description: Generate N static ad creative variations (PNG) from one creative brief — headlines, CTAs, background colours and image positions combined into a template and rendered with Puppeteer in 1:1, 9:16 and 1.91:1. Writes variations.json and a /deploy-ads compatible manifest. Use when the user runs /bulk-creative or asks for bulk ad creatives / creative variations from a brief.
argument-hint: --brief="<product, offer, audience, awareness>" [--variations=50] [--formats="1:1"] [--output-dir=./creatives/] [--seed-headlines=path.csv]
---

# /bulk-creative — Bulk Creative Generator

Turn one brief into up to 500 named, organised PNG ad creatives plus the
manifests `/deploy-ads` expects. The deterministic work (combinations, template,
rendering, folders, manifests) is done by `scripts/bulk-creative.js`; your job
is the part that needs judgement: **writing the copy**.

## Parameters

| Flag | Default | Notes |
|---|---|---|
| `--brief` | required | Product, offer, audience, awareness level (and any tone cues) |
| `--variations` | `50` | Total PNGs. Capped at 500 with a warning |
| `--formats` | `1:1` | Comma list: `1:1` (1080x1080), `9:16` (1080x1920), `1.91:1` (1200x628) |
| `--output-dir` | `./creatives/` | Template, `render.js`, `variations.json`, PNGs |
| `--seed-headlines` | — | CSV `headline[,type[,subheadline]]` (header row optional). Replaces generated headlines |

Extra script flags: `--axes=<json>` (your hand-written axes), `--assets-dir`
(default `./assets/`), `--campaigns-dir` (default `./campaigns/`), `--seed`
(sampling seed), `--no-render` (manifests only).

## Steps

`SKILL_DIR` below is the directory containing this file
(`.claude/skills/bulk-creative`). Run everything from the user's project root.

1. **Check prerequisites.** `node -v` must be ≥ 18. Check Puppeteer resolves:
   `node -e "require.resolve('puppeteer')"`. If it doesn't, tell the user to run
   `npm install puppeteer` in the project root and **stop**. To use an existing
   Chrome/Chromium instead of Puppeteer's download, set
   `PUPPETEER_EXECUTABLE_PATH` (or `CHROME_PATH`) to its binary.

2. **Parse the brief** into: product name, key benefit, primary offer, target
   audience, awareness level (unaware → most-aware), tone cues. State your
   reading back to the user in one or two lines.

3. **Write the variation axes** to `<output-dir>/axes.json` yourself — this is
   where creative quality comes from, so write real copy for this product and
   audience instead of relying on the script's generic fallback:

   Shape (comments are for you — the real file must be plain JSON):

   ```jsonc
   {
     "brand": "LUMA",                       // wordmark if no ./assets/logo.*
     "badge": "30% Off",                    // offer pill, or null
     "headlines": [                          // 5–10, spread across the 5 types
       {"type": "problem",      "text": "Tired of fine lines?",        "sub": "One scoop a day for firmer skin."},
       {"type": "benefit",      "text": "...", "sub": "..."},
       {"type": "social-proof", "text": "...", "sub": "..."},
       {"type": "offer",        "text": "...", "sub": "..."},
       {"type": "curiosity",    "text": "...", "sub": "..."}
     ],
     "ctas": ["Get 30% Off", "Shop Now", "Learn More", "Start Today"],   // 3–5
     "colors": [                                                          // 3–5
       {"name": "blush", "bg": "#F6E1DA", "accent": "#B23A48"}
     ],
     "image_positions": ["center", "left", "right"]
   }
   ```

   Rules: headlines ≤ ~60 characters (they auto-shrink, but short wins);
   match the awareness level (problem/curiosity first for cold audiences,
   offer/social-proof first for warm ones); never invent specific claims
   (numbers of customers, star ratings, clinical results) the brief doesn't
   support — if you use a proof-style placeholder, flag it to the user;
   pick `accent` with strong contrast against `bg`.
   If `--seed-headlines` was given, omit `headlines` (the CSV wins).

4. **Run the generator** (writes the template, the manifest, renders, organises):

   ```bash
   node "$SKILL_DIR/scripts/bulk-creative.js" \
     --brief="<brief>" --variations=<N> --formats="<formats>" \
     --output-dir=<dir> --axes=<dir>/axes.json [--seed-headlines=<csv>]
   ```

   What it does, matching the spec:
   - copies `template.html` into the output dir — a self-contained page whose
     axes are CSS variables (`--headline`, `--subheadline`, `--cta`,
     `--bg-color`, `--accent`, `--img-position`) set from URL query params, sized
     exactly per format, with text auto-fit and 9:16 Stories safe zones;
   - picks unique headline × CTA × colour × position combinations, balanced so
     every value appears, and renders each concept in every requested format;
   - writes `variations.json` (id, headline, cta, bg_color, img_position,
     format, filename, status …) with filenames
     `v{NNN}_{format}_{headline-type}_{cta-slug}.png`;
   - copies and executes `render.js` (Puppeteer: query-string URL, exact
     viewport, screenshot, 200 ms between renders). A failed render is logged,
     marked `"status": "failed"` and skipped;
   - hard-links PNGs into `headline-variants/<type>/`, `cta-variants/<cta>/`,
     `color-variants/<name-hex>/`;
   - writes `campaigns/bulk-creative-manifest.json` as
     `[{creative_name, image_path, headline, body, cta, format}]` for `/deploy-ads`.

5. **Review before reporting.** Open 3–4 PNGs (one per format, one per
   position) and look for clipped text, weak contrast or awkward breaks. If
   something is off, fix `axes.json` (shorter copy, different colours) and re-run;
   re-runs clear the previous PNGs and folders.

6. **Report** the script's console summary
   (`Generated N variations across X formats in Ys`), any warnings, and the paths
   of `variations.json` and the deploy manifest.

## Error handling (built into the script)

- Puppeteer missing → prints `npm install puppeteer`, exits with code 2.
- `--variations` > 500 → capped at 500 with a warning; fewer unique
  combinations than requested → warns and produces what exists.
- No image in `./assets/images/` → drawn placeholder product + warning; images
  under 1080 px → warning. The first JPG/PNG (alphabetical) is used; a
  `logo.svg|png|jpg` in `./assets/` replaces the wordmark.
- Render failure → logged, skipped, recorded in `variations.json`.

## Example

```
/bulk-creative --brief="Collagen supplement, 30% off, female 28-45, problem-aware" --variations=100 --formats="1:1,9:16"
```
→ 100 PNGs (50 concepts × 2 formats) in `./creatives/`, about 35 s.
