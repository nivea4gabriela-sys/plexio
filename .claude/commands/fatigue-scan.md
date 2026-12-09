---
description: Creative Fatigue Monitor — flag Meta ad creatives with declining hook rate, CTR, CPM or rising frequency, and write replacement briefs
argument-hint: "[--lookback=14] [--hook-rate-floor=0.25] [--ctr-decline-threshold=0.15] [--frequency-cap=4.0] [--min-spend=100] [--output=./reports/fatigue-report.md]"
---

# /fatigue-scan — Creative Fatigue Monitor

Arguments passed: `$ARGUMENTS`

## Description
Pull time-series performance data for all active ad creatives. Calculate trend direction for hook rate, CTR, CPM, and frequency over a rolling window. Flag creatives with statistically significant performance decline or threshold breaches. Generate replacement briefs for high-risk creatives.

Creative fatigue kills ROAS silently. Most teams don't catch it until CPM has already climbed and CTR has collapsed. This command is a 7–14 day early-warning system.

## Parameters
- `--lookback` (default: 14): Number of days of data to analyze
- `--hook-rate-floor` (default: 0.25): Minimum acceptable hook rate
- `--ctr-decline-threshold` (default: 0.15): Flag if CTR drops more than this fraction week-over-week
- `--frequency-cap` (default: 4.0): Flag if frequency exceeds this value
- `--output` (default: `./reports/fatigue-report-{YYYY-MM-DD}.md`): Output file path
- `--min-spend` (default: 100): Minimum lifetime spend to include a creative in analysis

Parse `$ARGUMENTS` for these flags; use the defaults for anything not given.

## Prerequisites
- `$META_ACCESS_TOKEN` with `ads_read` permission
- `$META_ACCOUNT_ID` (format `act_<id>`)
- A creative must have at least `--min-spend` lifetime spend and 7+ days active

If either variable is missing, stop and tell the user which one to set. Never print the token or write it to the report.

## Execution Steps

1. **Get all active ads with lifetime insights**
   ```
   GET https://graph.facebook.com/v21.0/{account_id}/ads
     ?fields=id,name,created_time,creative{id,name,title,body,object_type,video_id,thumbnail_url},adset_id,campaign_id,
             insights.date_preset(maximum){spend,impressions,clicks,actions,video_thruplay_watched_actions,frequency,cpm,cpc,ctr}
     &filtering=[{"field":"ad.effective_status","operator":"IN","value":["ACTIVE"]}]
     &limit=100
     &access_token=$META_ACCESS_TOKEN
   ```
   Follow `paging.next` until exhausted. Drop ads with lifetime spend < `--min-spend`.

2. **Pull the daily time-series for each ad**
   ```
   GET https://graph.facebook.com/v21.0/{ad_id}/insights
     ?fields=spend,impressions,clicks,actions,video_thruplay_watched_actions,frequency,cpm,ctr,date_start
     &time_range={"since":"{today-lookback}","until":"{today}"}
     &time_increment=1
     &access_token=$META_ACCESS_TOKEN
   ```
   For many ads, prefer one account-level call with `level=ad` and `time_increment=1` to stay under rate limits.

3. **Calculate metrics per day**
   - `hook_rate` (video) = 3-second video views (`actions` where `action_type="video_view"`) / impressions
   - `hold_rate` (video, informational) = ThruPlays (`video_thruplay_watched_actions`) / impressions
   - `hook_rate` (static) = link clicks (`actions` where `action_type="link_click"`) / impressions
   - `ctr` = clicks / impressions
   - `cpm` = spend / impressions × 1000
   - `frequency` from the API

   Aggregate into two windows, impression-weighted (sum numerators and denominators, then divide — don't average daily ratios):
   - Week 1 = the older half of the lookback (days 1–7 for the default 14)
   - Week 2 = the most recent half (days 8–14)

   WoW change = (week2 − week1) / week1.

4. **Classify fatigue risk**
   - **HIGH RISK** (any of): `hook_rate_week2 < --hook-rate-floor`; CTR WoW decline > `--ctr-decline-threshold`; frequency > `--frequency-cap`; CPM WoW increase > 30%.
   - **MEDIUM RISK** (any of, and not HIGH): hook rate within 20% above the floor (`floor ≤ hook_rate < floor × 1.2`); CTR decline between 10% and the threshold; frequency between 3.0 and the cap.
   - **LOW RISK**: all metrics stable or improving.

   With small daily volumes, note when week-2 impressions are under ~1,000, as the change may be noise rather than fatigue.

5. **Generate replacement briefs for HIGH RISK creatives** — analyze the original hook structure (from the creative's title/body and format), visual treatment and emotional driver. Output:

   > This creative **[original hook]** is showing **[metric decline]**. Test a new variation with the same **[angle]** but using **[new treatment]**. Suggested hooks: 1. … 2. … 3. …

6. **Write the report** to `--output` (create `./reports/` if needed) with:
   - **Account Summary** — date range, number of ads analyzed / skipped, counts by risk level
   - **High Risk** table: `Creative Name | Hook Rate | CTR Trend | Frequency | CPM Trend | Recommended Action`, followed by the replacement briefs
   - **Medium Risk** table (same columns)
   - **Low Risk** list
   - **Skipped** list with the reason for each

## Output Format
Markdown report at the `--output` path. Finish by telling the user the path and the HIGH-risk count.

## Error Handling
- Creative has < 7 days of data: skip and note "insufficient data"
- Video metrics unavailable (static ad): skip video hook rate, use link-click rate and CTR
- API returns no time-series: fall back to lifetime insights and mark the row "lifetime only — no trend"
- API error (expired token, missing permission, rate limit): report the error code and message; on rate limit (codes 4, 17, 613) back off and retry up to 3 times

## Example Invocation
```
/fatigue-scan --lookback=14 --hook-rate-floor=0.25 --frequency-cap=4.0 --output=./reports/fatigue-report.md
```
