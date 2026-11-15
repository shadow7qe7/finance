"""Explicit JSON contract. Strategy code is never evaluated."""
from datetime import date
import math
import re

VERSION = '1.0'
DEFAULT_STRATEGY = dict(kind='ma_cross', method='sma', timeframe='daily', fast=20, slow=60, period=20, rsi_period=14, lower=30, upper=70)
DEFAULT_COSTS = dict(buy_fee=0, sell_fee=0, sell_tax=0, slippage=0)
DEFAULT_RANGES = dict(fast=[3, 15], slow=[20, 60], period=[5, 60], rsi_period=[5, 30], lower=[15, 40], upper=[60, 85])


def obj(value, label):
    if not isinstance(value, dict):
        raise ValueError(label + ' 형식이 올바르지 않습니다.')
    return value


def number(value, lo, hi, label, integer=False):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not lo <= value <= hi or (integer and int(value) != value):
        raise ValueError(f'{label}: {lo}~{hi}' + (' 사이 정수' if integer else ' 범위의 숫자') + '를 입력하세요.')
    return int(value) if integer else float(value)


def choice(value, allowed, label):
    if value not in allowed:
        raise ValueError(label + ' 값이 올바르지 않습니다.')
    return value


def day(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('날짜는 YYYY-MM-DD 형식이어야 합니다.')
    try:
        date.fromisoformat(value)
    except ValueError:
        raise ValueError('존재하지 않는 날짜입니다.') from None
    return value


def strategy(value):
    s = {**DEFAULT_STRATEGY, **obj(value, '전략')}
    out = {k: choice(s[k], values, k) for k, values in [('kind', ['hold', 'price_ma', 'ma_cross', 'rsi']), ('method', ['sma', 'ema']), ('timeframe', ['daily', 'weekly'])]}
    for k, lo, hi in [('fast',1,2000), ('slow',2,2000), ('period',1,2000), ('rsi_period',2,100), ('lower',1,98), ('upper',2,99)]:
        out[k] = number(s[k], lo, hi, k, True)
    if out['kind'] == 'ma_cross' and out['fast'] >= out['slow']:
        raise ValueError('단기 이평 기간은 장기보다 작아야 합니다.')
    if out['lower'] >= out['upper']:
        raise ValueError('RSI 하단 기준은 상단보다 작아야 합니다.')
    if out['kind'] == 'rsi' and out['timeframe'] != 'daily':
        raise ValueError('RSI 전략은 일간 기준을 사용하세요.')
    return out


def settings(value):
    value = obj(value, '실행 설정')
    start, end = day(value.get('start')), day(value.get('end'))
    if start >= end or (date.fromisoformat(end) - date.fromisoformat(start)).days > 18300:
        raise ValueError('시작일은 종료일보다 이전이어야 하며 최대 50년까지 조회할 수 있습니다.')
    costs = {**DEFAULT_COSTS, **obj(value.get('costs', {}), '비용')}
    return dict(start=start, end=end, initial=number(value.get('initial', 10000000), 1, 1e12, '초기 자금'),
                strategy=strategy(value.get('strategy', {})), costs={k:number(costs[k], 0, 10, k) for k in DEFAULT_COSTS})


def request(value):
    value = obj(value, '요청')
    mode = choice(value.get('mode', 'backtest'), ['backtest', 'optimize'], '실행 모드')
    base = settings(value.get('settings', {}))
    targets = value.get('targets')
    if not isinstance(targets, list) or not 1 <= len(targets) <= (1 if mode == 'optimize' else 10):
        raise ValueError('백테스트는 1~10개 종목, 자동 탐색은 한 종목씩 실행하세요.')
    clean = []
    for target in targets:
        target = obj(target, '종목')
        ticker = target.get('ticker', '')
        if not isinstance(ticker, str) or not re.fullmatch('[0-9A-Z]{6}', ticker):
            raise ValueError('올바른 6자리 종목 코드를 선택하세요.')
        market = choice(target.get('market'), ['KOSPI', 'KOSDAQ', 'ETF'], '시장')
        custom = settings({**base, **obj(target.get('settings', {}), '개별 설정')})
        if (custom['start'], custom['end']) != (base['start'], base['end']):
            raise ValueError('비교 종목의 시작일·종료일은 동일해야 합니다.')
        clean.append(dict(ticker=ticker, market=market, settings=custom))
    out = dict(version=VERSION, mode=mode, settings=base, targets=clean)
    if mode == 'optimize':
        opt = obj(value.get('optimization', {}), '탐색 설정')
        ranges = {**DEFAULT_RANGES, **obj(opt.get('ranges', {}), '탐색 범위')}
        normalized = {}
        for k, bounds in ranges.items():
            if k not in DEFAULT_RANGES or not isinstance(bounds, list) or len(bounds) != 2:
                raise ValueError('지원하지 않는 탐색 범위입니다.')
            hi = 100 if k == 'rsi_period' else 98 if k == 'lower' else 99 if k == 'upper' else 2000
            lo = 2 if k in ['rsi_period', 'upper', 'slow'] else 1
            a, b = [number(x, lo, hi, k, True) for x in bounds]
            if a > b:
                raise ValueError('탐색 최솟값은 최댓값 이하여야 합니다.')
            normalized[k] = [a, b]
        if normalized['fast'][1] >= normalized['slow'][0] or normalized['lower'][1] >= normalized['upper'][0]:
            raise ValueError('탐색 범위는 단기 < 장기, RSI 하단 < 상단으로 겹치지 않게 지정하세요.')
        split = choice(opt.get('split', 'holdout'), ['holdout', 'full'], '기간 분리')
        cutoff = opt.get('cutoff') or None
        if cutoff and not base['start'] < day(cutoff) < base['end']:
            raise ValueError('탐색 종료일은 전체 시작일과 종료일 사이여야 합니다.')
        out['optimization'] = dict(split=split, cutoff=cutoff, ranges=normalized,
            trials=number(opt.get('trials', 200), 50, 1000, '시도 횟수', True),
            count=number(opt.get('count', 5), 3, 10, '후보 수', True),
            seed=number(opt.get('seed', 42), 0, 2147483647, '난수 시드', True),
            min_trades=number(opt.get('min_trades', 5), 0, 1000, '최소 청산 거래 수', True),
            max_mdd=number(opt.get('max_mdd', 100), 0, 100, '최대 낙폭 한도'))
        if clean[0]['settings']['strategy']['kind'] == 'hold':
            raise ValueError('단순 보유에는 탐색할 매개변수가 없습니다.')
    return out
