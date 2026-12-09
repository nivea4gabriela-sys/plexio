---
description: Budget Reallocation Engine — shift Meta ad set budget from ROAS underperformers to top performers (dry run by default)
argument-hint: "[--roas-floor=0.85] [--max-shift-pct=30] [--min-spend=100] [--lookback=7] [--dry-run | --execute]"
---

# /rebalance — Budget Reallocation Engine

Arguments passed: `$ARGUMENTS`

## Description
Pull current ROAS, spend, and conversion data for all active ad sets. Calculate account-average ROAS. Flag ad sets performing more than `--roas-floor` below account average. Generate a budget reallocation plan shifting budget from underperformers to top performers. Optionally execute the changes via API.

## Parameters
- `--roas-floor` (default: 0.85): Fraction of account-average ROAS below which an ad set is flagged
- `--max-shift-pct` (default: 30): Maximum % of an ad set's budget that can be reallocated in a single run
- `--min-spend` (default: 100): Minimum spend in the window to include an ad set in analysis
- `--min-daily-budget` (default: 10): Floor (account currency) no ad set is reduced below
- `--lookback` (default: 7): Days of data for the ROAS calculation
- `--dry-run` (default: on): Show the plan without executing
- `--execute` (flag): Apply budget changes via API

Parse `$ARGUMENTS` for these flags. Without `--execute`, never write to the API.

## Prerequisites
- `$META_ACCESS_TOKEN` with `ads_management` permission (`ads_read` is enough for a dry run)
- `$META_ACCOUNT_ID` set (format `act_<id>`)
- Ad sets using ad set–level budgets (not CBO / Advantage campaign budget) for direct budget edits

If a variable is missing, stop and tell the user which one to set. Never print the token or write it to the report.

## Execution Steps

1. **Pull active ad sets with performance data**
   ```
   GET https://graph.facebook.com/v21.0/{account_id}/adsets
     ?fields=id,name,status,daily_budget,lifetime_budget,campaign_id,campaign{name,daily_budget,lifetime_budget},
             insights.date_preset(last_{lookback}d){spend,actions,action_values,purchase_roas,cost_per_action_type,impressions,clicks,cpc}
     &filtering=[{"field":"adset.effective_status","operator":"IN","value":["ACTIVE"]}]
     &limit=100
     &access_token=$META_ACCESS_TOKEN
   ```
   `date_preset` supports `last_7d`, `last_14d`, `last_30d`, `last_90d`; for any other lookback use `time_range={"since":…,"until":…}`. Follow `paging.next`.

   An ad set whose campaign has its own `daily_budget`/`lifetime_budget` is on CBO: analyze it but don't edit it.

2. **Calculate metrics** per ad set: `total_spend`; `purchases` = `actions` where `action_type="purchase"` (fall back to `offsite_conversion.fb_pixel_purchase`); `purchase_value` = `action_values` with the same type; `roas = purchase_value / total_spend`. Skip if spend < `--min-spend`. Budgets from the API are in the currency's minor units (cents) — convert for display.

3. **Calculate account benchmarks**
   - `account_avg_roas = sum(purchase_value) / sum(spend)` (spend-weighted, across included ad sets)
   - `roas_floor_value = account_avg_roas × --roas-floor`
   - `top_performer_threshold = account_avg_roas × 1.15`

4. **Classify ad sets**
   - **UNDERPERFORMER**: `roas < roas_floor_value`
   - **TOP PERFORMER**: `roas > top_performer_threshold`
   - **MID PERFORMER**: between the thresholds (unchanged)

5. **Calculate the reallocation** (daily budgets only; lifetime-budget ad sets are reported, not changed)
   - For each underperformer: `reduction = min(current_budget × max_shift_pct / 100, current_budget − min_daily_budget)`, never below 0.
   - `available_budget = sum(reductions)`.
   - Distribute `available_budget` to top performers in proportion to their ROAS, capping any single increase at 30% of that ad set's current budget. Redistribute any capped remainder to the other top performers; whatever still can't be placed is left unallocated and reported (total daily spend must not rise).
   - Round to whole minor units.

6. **Generate the reallocation table**: `Ad Set | Current Budget | Proposed Budget | Change | Current ROAS | Reasoning`.

7. **Execute only if `--execute` is set**
   - Refuse to execute if fewer than 3 ad sets have data, or if every ad set is on CBO.
   - Show the table and get the user's explicit confirmation before the first write.
   - For each changed ad set:
     ```
     POST https://graph.facebook.com/v21.0/{adset_id}
       daily_budget={new_budget_in_minor_units}
       access_token=$META_ACCESS_TOKEN
     ```
     Wait 0.5 s between updates. Record old value, new value and the API response for each.

8. **Write `./reports/rebalance-{YYYY-MM-DD}.md`** (create `./reports/` if needed) with: account ROAS benchmarks, the reallocation table, projected weekly impact (assuming each ad set holds its current ROAS: Σ change × ROAS × 7, labelled as an estimate), and the execution log (or "dry run — no changes made").

## Error Handling
- All ad sets on CBO: output an analysis-only report and note that budget edits are disabled
- Ad set budget update fails: log the error, skip it, continue with the rest
- No purchases in the window: use CPC as a proxy metric (lower is better) and say so in the report; do not execute on the proxy without explicit confirmation
- Only 1–2 ad sets with data: flag insufficient sample, do not execute
- API error (expired token, missing permission, rate limit): report the code and message; on rate limit (codes 4, 17, 613) back off and retry up to 3 times

## Example Invocation
```
/rebalance --roas-floor=0.85 --max-shift-pct=25 --lookback=7 --dry-run
/rebalance --roas-floor=0.85 --max-shift-pct=25 --execute
```
