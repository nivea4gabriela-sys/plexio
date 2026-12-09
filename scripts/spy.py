#!/usr/bin/env python3
# ruff: noqa: E501 -- long regex tables and report strings
"""Competitor ad intelligence scraper backing the /spy command.

Pulls active ads for a list of competitor Facebook pages from the Meta Ad
Library API, diffs them against the previous baseline, classifies new
creative with keyword heuristics and writes a markdown (and optionally JSON)
report to ./reports/spy-YYYY-MM-DD.md.

Standard library only, so it runs anywhere Python 3.11+ is installed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

GRAPH = 'https://graph.facebook.com/v21.0'
AD_FIELDS = ','.join(
    [
        'id',
        'page_id',
        'page_name',
        'ad_creative_bodies',
        'ad_creative_link_captions',
        'ad_creative_link_descriptions',
        'ad_creative_link_titles',
        'ad_delivery_start_time',
        'ad_delivery_stop_time',
        'ad_snapshot_url',
        'publisher_platforms',
        'spend',
        'impressions',
        'currency',
    ]
)
RATE_LIMIT_WAIT = 60
RATE_LIMIT_RETRIES = 3

OFFER_TYPES = [
    'Discount',
    'Free shipping',
    'Free trial',
    'Social proof',
    'Problem-solution',
    'Product demo',
    'Testimonial',
    'Urgency',
    'Other',
]
ANGLES = [
    'Problem-aware',
    'Solution-aware',
    'Product-aware',
    'Brand awareness',
    'Retargeting',
]

# Order matters: the first matching offer type wins.
OFFER_PATTERNS: list[tuple[str, str]] = [
    ('Free shipping', r'free (shipping|delivery)|ships free'),
    ('Free trial', r'free trial|try (it )?(for )?free|\d+[- ]day trial|risk[- ]free'),
    (
        'Discount',
        r'\d+\s?% off|save \$?\d+|\$\d+ off|discount|promo code|coupon|\bsale\b|bogo|buy one',
    ),
    (
        'Urgency',
        r'today only|ends (tonight|today|soon|sunday|midnight)|last chance|limited (time|stock|edition)|hurry|while supplies last|only \d+ left|final hours',
    ),
    (
        'Testimonial',
        r'["“].{10,}["”]\s*[-–—]|\bi (was|used to|never|finally)\b|changed my life|my (skin|life|routine|business)',
    ),
    (
        'Social proof',
        r'[\d,.]+\s?k?\+?\s?(?:happy |satisfied )?(customers|reviews|users|people|members|sold)|\d(\.\d)?\s?(stars?|★)|best[- ]?sell|#1\b|award[- ]winning|as seen (on|in)|rated',
    ),
    (
        'Product demo',
        r'watch (how|it)|see (how|it in action)|how it works|in action|demo|step[- ]by[- ]step|unbox',
    ),
    (
        'Problem-solution',
        r'tired of|struggl|say goodbye|no more|stop (wasting|struggling)|fix(es)?\b|solve|the solution|finally',
    ),
]

ANGLE_PATTERNS: list[tuple[str, str]] = [
    (
        'Retargeting',
        r'still thinking|come back|forgot something|left (something|it) in|your cart|welcome back|complete your (order|purchase)|still available',
    ),
    (
        'Problem-aware',
        r'tired of|struggl|frustrat|sick of|why (do|does|is|are) (you|your)|do you (ever|still)|the problem|hate when',
    ),
    (
        'Solution-aware',
        r'how to|the (secret|best way|solution)|a better way|finally|without|instead of|here.s why|\d+ (ways|tips|reasons)',
    ),
    (
        'Product-aware',
        r'\d+\s?% off|\$\d|shop now|buy now|order now|new (arrival|collection|flavor|drop)|in stock|back in stock|price|free shipping|code\b',
    ),
]

CTA_PATTERNS = [
    'shop now',
    'buy now',
    'order now',
    'learn more',
    'sign up',
    'get started',
    'start (your )?free trial',
    'try (it )?(for )?free',
    'book (now|a call|a demo|today)',
    'get (yours|it now|the deal|offer|\\d+% off)',
    'claim (your|offer|now)',
    'download( now)?',
    'subscribe( now)?',
    'join (now|today|free)',
    'apply now',
    'get quote',
    'contact us',
    'watch (now|more)',
    'see (more|how)',
    'discover more',
    'install now',
]


class GraphError(Exception):
    def __init__(self, status: int, code: int | None, message: str):
        super().__init__(f'HTTP {status} (code {code}): {message}')
        self.status = status
        self.code = code
        self.message = message


@dataclass
class PullResult:
    ads: dict[str, dict[str, Any]] = field(default_factory=dict)
    page_names: dict[str, str] = field(default_factory=dict)
    queried_pages: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


# --------------------------------------------------------------------------- HTTP


def http_get_json(url: str) -> Any:
    request = urllib.request.Request(url, headers={'User-Agent': 'spy-report/1.0'})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode('utf-8', 'replace')
        code = None
        message = body[:500]
        try:
            err = json.loads(body).get('error', {})
            code = err.get('code')
            message = err.get('message', message)
        except (ValueError, AttributeError):
            pass
        raise GraphError(exc.code, code, message) from None


class GraphClient:
    def __init__(
        self,
        token: str,
        fetch: Callable[[str], Any] = http_get_json,
        sleep: Callable[[float], None] = time.sleep,
        log: Callable[[str], None] = lambda msg: print(msg, file=sys.stderr),
    ):
        self.token = token
        self.fetch = fetch
        self.sleep = sleep
        self.log = log

    def get(self, url: str) -> Any:
        """GET with the 429 policy: wait 60s, retry up to 3 times."""
        attempt = 0
        while True:
            try:
                return self.fetch(url)
            except GraphError as exc:
                # Meta also signals throttling with codes 4/17/32/613 on HTTP 400/403.
                throttled = exc.status == 429 or exc.code in (4, 17, 32, 613)
                if throttled and attempt < RATE_LIMIT_RETRIES:
                    attempt += 1
                    self.log(
                        f'Rate limited; waiting {RATE_LIMIT_WAIT}s (retry {attempt}/{RATE_LIMIT_RETRIES})'
                    )
                    self.sleep(RATE_LIMIT_WAIT)
                    continue
                raise

    def url(self, path: str, **params: str) -> str:
        params['access_token'] = self.token
        return f'{GRAPH}/{path}?{urllib.parse.urlencode(params)}'

    def resolve_page(self, handle: str) -> tuple[str, str | None]:
        data = self.get(self.url(urllib.parse.quote(handle), fields='id,name'))
        return str(data['id']), data.get('name')

    def active_ads(self, page_id: str, country: str) -> list[dict[str, Any]]:
        url: str | None = self.url(
            'ads_archive',
            fields=AD_FIELDS,
            search_page_ids=page_id,
            ad_reached_countries=json.dumps([country]),
            ad_active_status='ACTIVE',
            # Without ad_type=ALL the archive only returns political/issue ads.
            ad_type='ALL',
            limit='100',
        )
        ads: list[dict[str, Any]] = []
        while url:
            data = self.get(url)
            ads.extend(data.get('data', []))
            url = data.get('paging', {}).get('next')
        return ads


# ------------------------------------------------------------------- pulling


def parse_competitors(raw: str) -> list[str]:
    return [c.strip() for c in raw.split(',') if c.strip()]


def pull(client: GraphClient, competitors: list[str], country: str) -> PullResult:
    result = PullResult()
    for competitor in competitors:
        page_id = competitor
        if competitor.startswith('@') or not competitor.isdigit():
            handle = competitor.lstrip('@')
            try:
                page_id, name = client.resolve_page(handle)
                if name:
                    result.page_names[page_id] = name
                client.log(f'Resolved {competitor} -> {page_id}')
            except GraphError as exc:
                result.notes.append(
                    f'`{competitor}`: could not resolve handle to a page ID ({exc.message}); skipped.'
                )
                continue
        try:
            ads = client.active_ads(page_id, country)
        except GraphError as exc:
            if exc.code == 100:
                result.notes.append(
                    f'`{competitor}`: invalid page ID (API error 100); skipped.'
                )
            else:
                result.notes.append(f'`{competitor}`: API error — {exc}; skipped.')
            continue
        result.queried_pages.append(page_id)
        if not ads:
            client.log(f'{competitor}: 0 active ads')
            result.notes.append(f'`{competitor}`: 0 active ads in {country}.')
        for ad in ads:
            ad.setdefault('page_id', page_id)
            if ad.get('page_name'):
                result.page_names.setdefault(page_id, ad['page_name'])
            result.ads[str(ad['id'])] = ad
    return result


# ------------------------------------------------------------- classification


def _first(ad: dict[str, Any], plural: str, singular: str) -> str:
    value = ad.get(plural) or ad.get(singular) or ''
    if isinstance(value, list):
        value = next((v for v in value if v), '')
    return str(value).strip()


def ad_text(ad: dict[str, Any]) -> dict[str, str]:
    return {
        'body': _first(ad, 'ad_creative_bodies', 'ad_creative_body'),
        'title': _first(ad, 'ad_creative_link_titles', 'ad_creative_link_title'),
        'description': _first(
            ad, 'ad_creative_link_descriptions', 'ad_creative_link_description'
        ),
        'caption': _first(ad, 'ad_creative_link_captions', 'ad_creative_link_caption'),
    }


def extract_hook(text: dict[str, str]) -> str:
    body = text['body']
    if body:
        first_line = next(
            (line.strip() for line in body.splitlines() if line.strip()), ''
        )
        sentence = re.split(r'(?<=[.!?])\s', first_line, maxsplit=1)[0]
        hook = sentence or first_line
    else:
        hook = text['title'] or text['description']
    hook = re.sub(r'\s+', ' ', hook).strip()
    return hook[:117] + '…' if len(hook) > 120 else hook or '—'


def extract_cta(text: dict[str, str]) -> str:
    blob = ' '.join([text['body'], text['title'], text['description']]).lower()
    for pattern in CTA_PATTERNS:
        match = re.search(rf'\b{pattern}\b', blob)
        if match:
            return match.group(0).title()
    return '—'


def classify_offer(blob: str) -> str:
    for offer, pattern in OFFER_PATTERNS:
        if re.search(pattern, blob, re.I):
            return offer
    return 'Other'


def classify_angle(blob: str) -> str:
    for angle, pattern in ANGLE_PATTERNS:
        if re.search(pattern, blob, re.I):
            return angle
    return 'Brand awareness'


def run_length(start: str | None, today: date) -> tuple[str, int | None]:
    if not start:
        return 'Unknown', None
    try:
        started = datetime.fromisoformat(start.replace('Z', '+00:00')).date()
    except ValueError:
        try:
            started = date.fromisoformat(start[:10])
        except ValueError:
            return 'Unknown', None
    days = max((today - started).days, 0)
    if days <= 7:
        return 'New 0-7d', days
    if days <= 30:
        return 'Testing 8-30d', days
    return 'Winner 30d+', days


def classify(ad: dict[str, Any], today: date) -> dict[str, Any]:
    text = ad_text(ad)
    blob = ' '.join(text.values())
    status, days = run_length(ad.get('ad_delivery_start_time'), today)
    return {
        'id': str(ad['id']),
        'page_id': str(ad.get('page_id', '')),
        'page_name': ad.get('page_name') or str(ad.get('page_id', '')),
        'hook': extract_hook(text),
        'cta': extract_cta(text),
        'offer_type': classify_offer(blob),
        'angle': classify_angle(blob),
        'running': status,
        'days_running': days,
        'snapshot_url': ad.get('ad_snapshot_url'),
    }


# ---------------------------------------------------------------- analysis


def diff(
    current: PullResult, baseline: dict[str, Any] | None
) -> tuple[list[str], list[dict[str, Any]]]:
    if baseline is None:
        return sorted(current.ads), []
    old_ads: dict[str, dict[str, Any]] = baseline.get('ads', {})
    new_ids = sorted(set(current.ads) - set(old_ads))
    queried = set(current.queried_pages)
    stopped = [
        ad
        for ad_id, ad in old_ads.items()
        if ad_id not in current.ads and str(ad.get('page_id', '')) in queried
    ]
    return new_ids, stopped


def market_trends(classified: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    pages_by_offer: dict[str, set[str]] = defaultdict(set)
    counts: Counter[str] = Counter()
    for ad in classified:
        counts[ad['offer_type']] += 1
        pages_by_offer[ad['offer_type']].add(ad['page_name'])
    return {
        offer: {
            'ads': counts[offer],
            'competitors': sorted(pages_by_offer[offer]),
            'market_trend': len(pages_by_offer[offer]) >= 2 and offer != 'Other',
        }
        for offer in sorted(counts, key=lambda o: (-counts[o], o))
    }


def recommendations(
    new_ads: list[dict[str, Any]],
    all_ads: list[dict[str, Any]],
    trends: dict[str, dict[str, Any]],
) -> list[str]:
    recs: list[str] = []
    for offer, info in trends.items():
        if info['market_trend']:
            recs.append(
                f'**{offer}** is a market trend ({len(info["competitors"])} competitors, {info["ads"]} new ads). '
                'Test your own version so you are not the only brand missing it — and differentiate the hook.'
            )
    winners = [a for a in all_ads if a['running'] == 'Winner 30d+']
    if winners:
        winner_offers = Counter(a['offer_type'] for a in winners).most_common(2)
        winner_angles = Counter(a['angle'] for a in winners).most_common(2)
        recs.append(
            'Proven long-runners (30d+) lean on '
            + ', '.join(f'{o} ({n})' for o, n in winner_offers)
            + ' with a '
            + ' / '.join(f'{a} ({n})' for a, n in winner_angles)
            + ' angle — strong candidates to iterate on.'
        )
    used_angles = {a['angle'] for a in all_ads}
    gaps = [a for a in ANGLES if a not in used_angles and a != 'Retargeting']
    if gaps:
        recs.append(
            f'White space: no competitor is running a {", ".join(gaps)} angle right now — an opening to stand out.'
        )
    used_offers = {a['offer_type'] for a in all_ads}
    offer_gaps = [
        o for o in ('Testimonial', 'Product demo', 'Free trial') if o not in used_offers
    ]
    if offer_gaps:
        recs.append(
            f'Under-used formats: {", ".join(offer_gaps)} — low competition for attention.'
        )
    if not new_ads:
        recs.append(
            'No new creative this week — competitors are holding steady; a good window to launch fresh tests.'
        )
    return recs


# ----------------------------------------------------------------- output


def md_cell(value: Any) -> str:
    return str(value).replace('|', '\\|').replace('\n', ' ')


def render_new_ads(report: dict[str, Any]) -> list[str]:
    lines = ['## New Ads', '']
    if not report['new_ads']:
        return lines + ['_No new ads since the last pull._', '']
    lines += [
        '| Page | Hook | CTA | Offer Type | Angle | Running |',
        '|---|---|---|---|---|---|',
    ]
    for ad in report['new_ads']:
        hook = md_cell(ad['hook'])
        if ad.get('snapshot_url'):
            hook = f'[{hook}]({ad["snapshot_url"]})'
        days = f' ({ad["days_running"]}d)' if ad['days_running'] is not None else ''
        lines.append(
            f'| {md_cell(ad["page_name"])} | {hook} | {md_cell(ad["cta"])} | '
            f'{ad["offer_type"]} | {ad["angle"]} | {ad["running"]}{days} |'
        )
    return lines + ['']


def render_trends(report: dict[str, Any]) -> list[str]:
    lines = ['## Market Trends', '']
    if not report['trends']:
        return lines + ['_Nothing to compare._', '']
    lines += [
        '| Offer Type | New Ads | Competitors | Market Trend |',
        '|---|---|---|---|',
    ]
    for offer, info in report['trends'].items():
        flag = '✅ Market Trend' if info['market_trend'] else ''
        competitors = md_cell(', '.join(info['competitors']))
        lines.append(f'| {offer} | {info["ads"]} | {competitors} | {flag} |')
    return lines + ['']


def render_stopped(report: dict[str, Any]) -> list[str]:
    lines = ['## Stopped Ads', '']
    if report['first_run']:
        return lines + ['_First run — no diff available._', '']
    if not report['stopped_ads']:
        return lines + ['_No ads stopped since the last pull._', '']
    for ad in report['stopped_ads']:
        link = f' — [snapshot]({ad["snapshot_url"]})' if ad.get('snapshot_url') else ''
        lines.append(
            f'- **{md_cell(ad["page_name"])}**: {md_cell(ad["hook"])} (`{ad["id"]}`){link}'
        )
    return lines + ['']


def render_markdown(report: dict[str, Any]) -> str:
    lines = [f'# Competitor Ad Intelligence — {report["date"]}', '']
    s = report['summary']
    lines += [
        '## Summary',
        '',
        f'- **Country:** {report["country"]}',
        f'- **Competitors queried:** {s["competitors_queried"]} ({", ".join(s["competitor_names"]) or "—"})',
        f'- **Active ads found:** {s["active_ads"]}',
        f'- **New ads since last pull:** {s["new_ads"]}',
        f'- **Stopped ads:** {s["stopped_ads"]}',
    ]
    if report['first_run']:
        lines.append(
            '- **First run — no diff available.** All active ads are listed as new.'
        )
    else:
        lines.append(f'- **Baseline:** {report["baseline_date"]}')
    if report['trends']:
        top = ', '.join(
            f'{o} ({i["ads"]})' for o, i in list(report['trends'].items())[:3]
        )
        lines.append(f'- **Top offer types in new creative:** {top}')
    lines.append('')

    if report['notes']:
        lines += ['### Notes', ''] + [f'- {n}' for n in report['notes']] + ['']

    lines += render_new_ads(report)
    lines += render_trends(report)
    lines += render_stopped(report)

    lines += ['## Recommended Creative Angles to Test', '']
    lines += [f'{i}. {r}' for i, r in enumerate(report['recommendations'], 1)] or [
        '_No recommendations._'
    ]
    lines += [
        '',
        '---',
        '_Classifications are keyword heuristics on ad copy; video/image content is not analysed. '
        'Open the snapshot links to review creative._',
        '',
    ]
    return '\n'.join(lines)


def build_report(
    current: PullResult,
    baseline: dict[str, Any] | None,
    country: str,
    today: date,
) -> dict[str, Any]:
    new_ids, stopped_raw = diff(current, baseline)
    for ad in current.ads.values():
        ad.setdefault(
            'page_name',
            current.page_names.get(str(ad.get('page_id')), ad.get('page_id')),
        )
    all_classified = [classify(ad, today) for ad in current.ads.values()]
    by_id = {a['id']: a for a in all_classified}
    new_ads = sorted(
        (by_id[i] for i in new_ids),
        key=lambda a: (a['page_name'], a['days_running'] or 0),
    )
    stopped = [classify(ad, today) for ad in stopped_raw]
    trends = market_trends(new_ads)
    return {
        'date': today.isoformat(),
        'country': country,
        'first_run': baseline is None,
        'baseline_date': (baseline or {}).get('pulled_at'),
        'summary': {
            'competitors_queried': len(current.queried_pages),
            'competitor_names': [
                current.page_names.get(p, p) for p in current.queried_pages
            ],
            'active_ads': len(current.ads),
            'new_ads': len(new_ads),
            'stopped_ads': len(stopped),
        },
        'notes': current.notes,
        'new_ads': new_ads,
        'stopped_ads': stopped,
        'trends': trends,
        'recommendations': recommendations(new_ads, all_classified, trends),
    }


def load_baseline(path: Path) -> dict[str, Any] | None:
    if not path.exists() or path.stat().st_size == 0:
        return None
    data = json.loads(path.read_text())
    return data if data.get('ads') is not None else None


def main(
    argv: list[str] | None = None,
    client: GraphClient | None = None,
    today: date | None = None,
) -> int:
    parser = argparse.ArgumentParser(
        description='Competitor ad intelligence from the Meta Ad Library.'
    )
    parser.add_argument(
        '--competitors', required=True, help='Comma-separated page IDs or @handles'
    )
    parser.add_argument('--country', default='US')
    parser.add_argument('--output', choices=['report', 'json'], default='report')
    parser.add_argument('--save-baseline', action='store_true')
    parser.add_argument('--reports-dir', default='reports')
    args = parser.parse_args(argv)

    if client is None:
        token = os.environ.get('META_ACCESS_TOKEN')
        if not token:
            print('META_ACCESS_TOKEN is not set.', file=sys.stderr)
            return 2
        client = GraphClient(token)
    today = today or datetime.now(timezone.utc).date()
    country = args.country.upper()
    reports = Path(args.reports_dir)
    reports.mkdir(parents=True, exist_ok=True)
    baseline_path = reports / 'spy-last.json'

    current = pull(client, parse_competitors(args.competitors), country)
    baseline = load_baseline(baseline_path)
    report = build_report(current, baseline, country, today)

    md_path = reports / f'spy-{today.isoformat()}.md'
    md_path.write_text(render_markdown(report))
    print(f'Wrote {md_path}')
    if args.output == 'json':
        json_path = reports / f'spy-{today.isoformat()}.json'
        json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False))
        print(f'Wrote {json_path}')
    if args.save_baseline:
        baseline_path.write_text(
            json.dumps(
                {
                    'pulled_at': today.isoformat(),
                    'country': country,
                    'ads': current.ads,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        print(f'Saved baseline {baseline_path} ({len(current.ads)} ads)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
