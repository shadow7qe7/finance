from .schema import request
from .data import snapshots, load
from .engine import run, check_cancel, Cancelled


def execute(root, value, cancel=None, progress=None):
    spec = request(value)
    frozen = snapshots(root, spec['targets'])
    if spec['mode'] == 'optimize':
        from .optimize import optimize
        return optimize(load(frozen, spec['targets'][0]), spec, cancel, progress)
    items, prepared = [], []
    for target in spec['targets']:
        check_cancel(cancel)
        try:
            data = load(frozen, target)
            lo, hi = data.interval(target['settings']['start'], target['settings']['end'])
            prepared.append((data, (data.dates[lo], data.dates[hi-1]), None))
        except (ValueError, OSError) as exc:
            prepared.append((None, None, str(exc)))
    spans = [span for _,span,error in prepared if not error]
    common = (min(s[0] for s in spans), max(s[1] for s in spans)) if spans else None
    for i, target in enumerate(spec['targets']):
        check_cancel(cancel)
        try:
            data, span, error = prepared[i]
            if error:
                raise ValueError(error)
            if span != common:
                raise ValueError(f'다른 종목과 실제 평가 기간이 다릅니다 ({span[0]} ~ {span[1]}). 공통 수집 기간을 지정하세요.')
            result = run(data, target['settings'], cancel)
            items.append(dict(ticker=target['ticker'], market=target['market'], result=result))
        except (ValueError, OSError) as exc:
            items.append(dict(ticker=target['ticker'], market=target['market'], error=str(exc)))
        if progress:
            progress(dict(done=i+1, total=len(spec['targets']), stage='종목 계산'))
    return dict(mode='backtest', request=spec, items=items)
