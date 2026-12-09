# ruff: noqa: E501
import importlib.util
import json
import sys
import urllib.parse
from datetime import date
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    'spy', Path(__file__).parents[1] / 'scripts' / 'spy.py'
)
spy = importlib.util.module_from_spec(_spec)
sys.modules['spy'] = spy
_spec.loader.exec_module(spy)

TODAY = date(2026, 12, 9)


def ad(ad_id, page_id, page_name, body, start, title=''):
    return {
        'id': ad_id,
        'page_id': page_id,
        'page_name': page_name,
        'ad_creative_bodies': [body],
        'ad_creative_link_titles': [title] if title else [],
        'ad_delivery_start_time': start,
        'ad_snapshot_url': f'https://www.facebook.com/ads/archive/render_ad/?id={ad_id}',
    }


class FakeGraph:
    """Routes Graph URLs to canned responses."""

    def __init__(self, pages, handles=None, throttle_first=0):
        self.pages = pages  # page_id -> list of ads, or Exception
        self.handles = handles or {}
        self.throttle_left = throttle_first
        self.calls = []

    def __call__(self, url):
        self.calls.append(url)
        parsed = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qs(parsed.query)
        if self.throttle_left:
            self.throttle_left -= 1
            raise spy.GraphError(429, None, 'rate limited')
        if parsed.path.endswith('/ads_archive'):
            assert query['ad_type'] == ['ALL']
            assert query['ad_active_status'] == ['ACTIVE']
            page_id = query['search_page_ids'][0]
            ads = self.pages.get(page_id, [])
            if isinstance(ads, Exception):
                raise ads
            offset = int(query.get('after', ['0'])[0])
            chunk = ads[offset : offset + 2]
            out = {'data': chunk}
            if offset + 2 < len(ads):
                next_q = dict(query, after=[str(offset + 2)])
                out['paging'] = {
                    'next': f'{parsed.scheme}://{parsed.netloc}{parsed.path}?{urllib.parse.urlencode(next_q, doseq=True)}'
                }
            return out
        handle = parsed.path.rsplit('/', 1)[-1]
        if handle in self.handles:
            return {'id': self.handles[handle], 'name': handle}
        raise spy.GraphError(400, 803, f'Unknown handle {handle}')


def make_client(fake):
    sleeps = []
    client = spy.GraphClient('tok', fetch=fake, sleep=sleeps.append, log=lambda m: None)
    return client, sleeps


def sample_pages():
    return {
        '111': [
            ad(
                'a1',
                '111',
                'Acme',
                'Tired of dull skin? Our serum fixes it. Shop now',
                '2026-12-05',
            ),
            ad(
                'a2',
                '111',
                'Acme',
                '30% off everything today only! Shop now',
                '2026-11-25',
            ),
            ad(
                'a3',
                '111',
                'Acme',
                'Join 50,000+ happy customers. Learn more',
                '2026-09-01',
            ),
        ],
        '222': [
            ad(
                'b1',
                '222',
                'Beta',
                'Save $20 on your first order. Order now',
                '2026-12-08',
            ),
        ],
        '333': [],
    }


def test_classification_heuristics():
    a = spy.classify(
        ad(
            'x',
            '1',
            'P',
            'Tired of dull skin? Our serum fixes it. Shop now',
            '2026-12-05',
        ),
        TODAY,
    )
    assert a['hook'] == 'Tired of dull skin?'
    assert a['cta'] == 'Shop Now'
    assert a['offer_type'] == 'Problem-solution'
    assert a['angle'] == 'Problem-aware'
    assert a['running'] == 'New 0-7d'
    assert spy.classify_offer('Get 30% off today') == 'Discount'
    assert spy.classify_offer('Free shipping on all orders') == 'Free shipping'
    assert spy.classify_offer('Start your 14-day trial') == 'Free trial'
    assert spy.classify_offer('Rated 4.8 stars by 10k+ customers') == 'Social proof'
    assert spy.classify_offer('Join 50,000+ happy customers') == 'Social proof'
    assert (
        spy.classify_angle('Still thinking about it? Your cart is waiting')
        == 'Retargeting'
    )
    assert spy.run_length('2026-11-20T08:00:00+0000', TODAY) == ('Testing 8-30d', 19)
    assert spy.run_length('2026-10-01', TODAY)[0] == 'Winner 30d+'


def test_first_run_paginates_resolves_and_saves_baseline(tmp_path):
    pages = sample_pages()
    pages['999'] = spy.GraphError(400, 100, 'Invalid parameter')
    fake = FakeGraph(pages, handles={'betaBrand': '222'}, throttle_first=1)
    client, sleeps = make_client(fake)

    rc = spy.main(
        [
            '--competitors',
            '111,@betaBrand,333,999',
            '--reports-dir',
            str(tmp_path),
            '--save-baseline',
            '--output',
            'json',
        ],
        client=client,
        today=TODAY,
    )
    assert rc == 0
    assert sleeps == [60]  # one 429, waited and retried

    md = (tmp_path / 'spy-2026-12-09.md').read_text()
    assert 'First run — no diff available' in md
    assert '`999`: invalid page ID (API error 100); skipped.' in md
    assert '`333`: 0 active ads in US.' in md
    assert '| Acme |' in md and '| Beta |' in md
    assert '✅ Market Trend' in md  # Discount used by Acme and Beta

    report = json.loads((tmp_path / 'spy-2026-12-09.json').read_text())
    assert report['summary']['new_ads'] == 4
    assert report['trends']['Discount']['market_trend'] is True

    baseline = json.loads((tmp_path / 'spy-last.json').read_text())
    assert sorted(baseline['ads']) == ['a1', 'a2', 'a3', 'b1']


def test_diff_against_baseline(tmp_path):
    fake = FakeGraph(sample_pages())
    client, _ = make_client(fake)
    spy.main(
        ['--competitors', '111,222', '--reports-dir', str(tmp_path), '--save-baseline'],
        client=client,
        today=TODAY,
    )

    week2 = sample_pages()
    week2['111'] = [a for a in week2['111'] if a['id'] != 'a2'] + [
        ad('a4', '111', 'Acme', 'Watch how it works in 30 seconds', '2026-12-14'),
    ]
    client, _ = make_client(FakeGraph(week2))
    spy.main(
        ['--competitors', '111,222', '--reports-dir', str(tmp_path)],
        client=client,
        today=date(2026, 12, 16),
    )

    md = (tmp_path / 'spy-2026-12-16.md').read_text()
    assert 'First run' not in md
    assert 'New ads since last pull:** 1' in md
    assert 'Watch how it works in 30 seconds' in md
    assert 'Product demo' in md
    assert '## Stopped Ads\n\n- **Acme**: 30% off everything today only!' in md
    # Baseline not overwritten without --save-baseline
    assert 'a4' not in json.loads((tmp_path / 'spy-last.json').read_text())['ads']


def test_rate_limit_gives_up_after_three_retries():
    fake = FakeGraph({'111': []}, throttle_first=10)
    client, sleeps = make_client(fake)
    with pytest.raises(spy.GraphError):
        client.active_ads('111', 'US')
    assert sleeps == [60, 60, 60]
