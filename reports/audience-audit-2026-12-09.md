# Audience Architecture Audit — 2026-12-09

**Ad account:** `435344523880605` (BRL, ACTIVE) 
**Data source:** Facebook Ads connector (the `META_ACCESS_TOKEN` / `META_ACCOUNT_ID` env vars were not set, so the Graph API was not called directly)
**Scope:** custom audiences, lookalikes, ad set targeting. Read-only: nothing in the account was changed.

---

## 1. Executive summary

The account has **one custom audience, no lookalikes, and one active ad set**. There is not enough here for a real overlap analysis, but the audit does show where the architecture is thin.

| Finding | Detail |
|---|---|
| Audiences | 1 custom audience: *Interagiram com @gabyeeezy - 365d* (Instagram engagement, 17,000–20,000 people, ACTIVE) |
| Lookalikes | None |
| Active ad sets | 1: *Homens e Mulheres 18-30 - Nova Serrana - IG Stories - Direct* (objective: Conversations) |
| Audience in use? | **No.** The engagement audience is attached to **0 ad sets**. |
| Overlap pairs | **None possible.** Only one ad set is running. |
| Biggest gap | The engagement audience says it is *"used to exclude from the new-customer audience"*, but the active prospecting ad set has **no exclusions configured**. Existing IG engagers can still be targeted as cold traffic. |
| Second gap | No customer / past-client audience exists, so buyers cannot be excluded or retargeted. |
| Performance data | Not enough to judge. The active ad set has spent R$13.63 in the last 90 days, and the trend and peer-benchmark calls returned no data. |

**Top 3 actions**

1. Add the engagement audience as an exclusion on the prospecting ad set (a one-field change).
2. Create a customer / past-client audience (upload in Ads Manager) and exclude it from prospecting as well.
3. Create a 1% lookalike from the engagement audience, so there is a scalable prospecting layer once the ad set has delivery data.

---

## 2. Current architecture (as-is)

```mermaid
flowchart TB
    subgraph TOFU["TOFU - cold"]
        AS1["Ad set: Homens e Mulheres 18-30<br/>Nova Serrana - IG Stories - Direct<br/>Goal: Conversations - ACTIVE"]
    end
    subgraph WARM["WARM - unused"]
        CA1["Custom audience: IG engagers 365d<br/>17k-20k - used in 0 ad sets"]
    end
    ARCH["Archived ad set: Promovendo Page<br/>spend R$0"]
    CA1 -. "NO exclusion applied" .-> AS1
    CUST["Customer list: DOES NOT EXIST"]
    CUST -. "cannot exclude" .-> AS1
    LAL["Lookalikes: NONE"]

    classDef problem fill:#fde2e2,stroke:#d00,stroke-width:2px,color:#900;
    class CUST,LAL problem;
    linkStyle 0 stroke:#d00,stroke-width:2px;
    linkStyle 1 stroke:#d00,stroke-width:2px;
```

Red = problem: a missing exclusion or a missing audience.

---

## 3. Funnel stage mapping

| Object | Type | Funnel stage | Size | Notes |
|---|---|---|---|---|
| Ad set *Homens e Mulheres 18-30 - Nova Serrana - IG Stories - Direct* | Targeting: city radius 20 km, ages 18–30, all genders, Advantage+ Audience **off**, IG Stories only | **TOFU** (no custom audience, no interests) | n/a | Excludes Bom Despacho, Divinópolis, Perdigão, Pará de Minas and São Gonçalo. |
| *Interagiram com @gabyeeezy - 365d* | Custom audience (Instagram engagement, `ig_business_profile_all`, 365-day retention) | **MOFU** (warm) | 17,000–20,000 | Created 2026-12-04. Delivery ACTIVE. `operation_status_code` is 441. I could not confirm what that code means, so check it in Ads Manager. |
| *[29/05/2026] Promovendo "www.fb.com/…"* | Archived ad set (Page / profile engagement, Advantage+ Audience on, Brazil, Facebook only) | Not in use | n/a | Spend R$0. Excluded from the analysis because it is archived. |
| BOFU audiences | none | **Gap** | n/a | No cart, checkout, or messaging-conversation audiences. |
| RETENTION audiences | none | **Gap** | n/a | No customer list. |
| Lookalikes | none | **Gap** | n/a | |

---

## 4. Overlap analysis

| Ad Set Pair | Overlap Risk | Missing Exclusion | Priority |
|---|---|---|---|
| n/a (only 1 active ad set) | none | n/a | n/a |

No pair of ad sets is both active and in the same geo, so there is nothing to compare. The only candidate pair would be the archived ad set (Brazil-wide, Facebook placements) against the active one. The archived ad set is not delivering, so it carries no risk.

**Not measured:** Meta's Audience Overlap tool is not exposed by the connector, so there are no audience-to-audience overlap percentages. Once a second ad set or lookalike exists, check overlap in Ads Manager > Audiences > Compare.

---

## 5. Missing exclusions (ranked by estimated impact)

| # | Priority | Gap | Why it matters | Fix |
|---|---|---|---|---|
| 1 | **HIGH** | No customer / past-client audience exists, so buyers are not excluded from prospecting. | Existing clients can be served new-customer ads and waste budget. I rank this HIGH because it is the spec's top-impact exclusion. The objective is Conversations rather than Purchase, so how much it matters depends on how often past clients re-enter your DMs. | Upload a customer list in Ads Manager (the connector cannot add members), then exclude it from the prospecting ad set. |
| 2 | **MEDIUM** | The engagement audience (17k–20k warm users) is **not excluded** from the prospecting ad set. | It was created to exclude warm users from new-customer targeting, but it is attached to 0 ad sets. Ages 18–30 in a 20 km radius is a small pool, so the 17k–20k engaged users can make up a large share of the reachable audience. I could not measure overlap, so the size of the effect is unknown. | Add `excluded_custom_audiences` = `120255902392440260` to the ad set. |
| 3 | **LOW** | No exclusions between future interest, lookalike and broad layers. | These layers don't exist yet, so this is a design rule for later. | Apply the exclusion rules in section 6 when the layers are built. |

**Targeting note:** the exclusion cities use a 25-**mile** radius while the included city uses 20 **km**. This may be intentional, but check it, because the units differ.

---

## 6. Recommended architecture

Sizes are marked *to be measured* because Meta populates them after creation. I have not estimated them.

### Layers

| Layer | Audience | Status | Size | Exclude from this layer |
|---|---|---|---|---|
| **TOFU** | Broad (location + age) or interests; **LAL 3–10%** of the engagement audience | Broad ad set exists. LAL is new. | to be measured | IG engagers 365d, customer list |
| **MOFU** | IG engagers 365d, plus a tighter 30–90d window; **LAL 1–2%** of IG engagers; video viewers and page engagers once there is content | Only the 365d audience exists | 17k–20k (365d) | Customer list |
| **BOFU** | People who messaged you or started a conversation, and anyone who clicked your WhatsApp or DM CTA. The connector cannot confirm which messaging audiences Meta supports, so check in Ads Manager. | Gap | to be measured | Customer list |
| **RETENTION** | Past clients / buyers (180d customer list), and a lookalike of this list | Gap | to be measured | none |

### LAL seed recommendation

The account has no purchase signal (ROAS is null, and the optimization goal is Conversations with no pixel), so there is no performance-based "best seed" yet. Use what exists:

1. **LAL 1% of the IG engagement audience.** The seed is large enough (17k–20k) to model from. This is the easiest one to create now.
2. **LAL 1% of the customer list**, once uploaded. This is usually the strongest seed because it models real buyers.
3. Widen to 2–5% only after the 1% layer shows delivery and cost data.

### Recommended structure

```mermaid
flowchart TB
    subgraph TOFU["TOFU - cold"]
        T1["Broad: 18-30, Nova Serrana"]
        T2["LAL 3-10% of IG engagers"]
    end
    subgraph MOFU["MOFU - warm"]
        M1["IG engagers 365d - 17k-20k"]
        M2["LAL 1-2% of IG engagers"]
    end
    subgraph BOFU["BOFU - hot"]
        B1["Messaged / conversation starters"]
    end
    subgraph RET["RETENTION"]
        R1["Customer list 180d"]
    end
    M1 -- exclude --> T1
    M1 -- exclude --> T2
    R1 -- exclude --> T1
    R1 -- exclude --> T2
    R1 -- exclude --> M1
    B1 -- exclude --> M1
    T1 --> M1 --> B1 --> R1
```

Arrows labelled "exclude" point from the audience being excluded to the layer that excludes it. The unlabelled chain at the bottom is the funnel flow.

---

## 7. Limitations of this audit

- **Env vars not set.** I used the Facebook Ads connector, not the Graph API with `$META_ACCESS_TOKEN`. The connector did not return `lookalike_spec`, `rule` for every audience, or per-ad-set audience overlap.
- **Second ad account not audited.** Account `5120867561303068` ("gabriele teste", business "Gabriela") is UNSETTLED and not queryable ("Unknown error"). If that is the account you meant, resolve its billing status and re-run.
- **Thin data.** The active ad set has spent R$13.63 in 90 days. The trend and peer-benchmark calls returned no data, so there is no performance comparison here.
- **`--include-inactive` was not set.** The one archived ad set came back anyway. I treated it as not in use.
- **No changes were made.** Every recommendation above is a proposal for you to approve.
