---
description: Competitor ad intelligence — pull active Meta Ad Library ads for competitor pages, diff against last week, and write a markdown report
argument-hint: --competitors="123,@brand" [--country=US] [--output=report|json] [--save-baseline]
allowed-tools: Bash(python3 scripts/spy.py:*), Read, Edit
---

# /spy — Competitor Ad Intelligence Scraper

Arguments: `$ARGUMENTS`

## Steps

1. If `--competitors` is missing from the arguments, ask for the competitor page IDs or @handles and stop.
2. If `$META_ACCESS_TOKEN` is not set, say so and stop. The token needs Ad Library API access
   (an identity-verified account at facebook.com/ads/library/api).
3. Run the scraper, passing the arguments through unchanged:

   ```bash
   python3 scripts/spy.py $ARGUMENTS
   ```

   It resolves @handles to page IDs, pages through `ads_archive` (active ads, `ad_type=ALL`),
   retries HTTP 429 three times with a 60s wait, skips invalid page IDs (error 100), diffs against
   `reports/spy-last.json`, classifies new ads and writes `reports/spy-YYYY-MM-DD.md`
   (plus `.json` with `--output=json`; overwrites the baseline with `--save-baseline`).
4. Read the generated report. The script's Hook / CTA / Offer Type / Angle labels are keyword
   heuristics on ad copy. Review each New Ads row and correct labels that are clearly wrong, using
   only these values:
   - Offer type: Discount, Free shipping, Free trial, Social proof, Problem-solution, Product demo, Testimonial, Urgency, Other
   - Angle: Problem-aware, Solution-aware, Product-aware, Brand awareness, Retargeting
   If you change offer types, recount the Market Trends table (2+ competitors = Market Trend).
5. Rewrite **Recommended Creative Angles to Test** into 3–5 concrete test ideas, each with a
   sample hook, grounded in the trends and in the long-running (Winner 30d+) ads.
6. Reply with a short summary: counts, market trends, top 3 test ideas, and the report path.
   List any competitors that were skipped or returned 0 ads.

## Notes

- Meta's Ad Library API returns non-political ads only for ads delivered in the EU/UK. For a US
  query, commercial ads usually come back empty. If every competitor returns 0 ads, say this and
  suggest re-running with an EU country (e.g. `--country=DE`) or checking the competitors there.
- `spend` and `impressions` are only populated for political/issue ads.
- The baseline lives in `reports/spy-last.json`. In a cloud session it must be committed to
  survive until next week's run.
