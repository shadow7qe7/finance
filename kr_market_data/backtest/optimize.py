"""TPE searches training only. Freeze candidates before evaluating the holdout."""
import bisect
from .engine import run, simulate, check_cancel
from .schema import strategy, VERSION


def optimize(data, spec, cancel=None, progress=None):
    try:
        import optuna
    except ImportError:
        raise ValueError('Optuna가 없습니다. uv pip install --python .venv/Scripts/python.exe optuna==4.5.0 을 실행하세요.') from None
    optuna.logging.set_verbosity(optuna.logging.WARNING)
    base = spec['targets'][0]['settings']
    opt = spec['optimization']
    lo, hi = data.interval(base['start'], base['end'])
    train, test = dict(base), None
    if opt['split'] == 'holdout':
        cut = bisect.bisect_right(data.dates, opt['cutoff']) if opt['cutoff'] else lo+int((hi-lo)*.7)
        if cut-lo < 2 or hi-cut < 2:
            raise ValueError('탐색·평가 구간에 각각 최소 2거래일이 필요합니다.')
        train['end'] = data.dates[cut-1]
        test = {**base, 'start':data.dates[cut]}
    study = optuna.create_study(direction='maximize', sampler=optuna.samplers.TPESampler(seed=opt['seed']))
    check_cancel(cancel)
    pool, failures = [], {}
    completed_metrics, tried_settings = [], set()
    fields = {'ma_cross':['fast','slow'], 'price_ma':['period'], 'rsi':['rsi_period','lower','upper']}[base['strategy']['kind']]

    def objective(trial):
        check_cancel(cancel)
        params = {**base['strategy'], **{k:trial.suggest_int(k, *opt['ranges'][k]) for k in fields}}
        tried_settings.add(tuple(params[k] for k in fields))
        try:
            result = simulate(data, {**train, 'strategy':strategy(params)}, cancel, detail=False)
            m = result['metrics']
            completed_metrics.append(m)
            if m['closed_trades'] < opt['min_trades']:
                raise ValueError('최소 청산 거래 수 미달')
            if m['mdd_pct'] > opt['max_mdd']:
                raise ValueError('최대 낙폭 한도 초과')
            pool.append(dict(strategy=params, score=m['return_pct'], metrics=m, fingerprint=result['fingerprint']))
            return m['return_pct']
        except ValueError as exc:
            reason = str(exc)
            failures[reason] = failures.get(reason, 0)+1
            raise optuna.TrialPruned(reason)

    def report(study, trial):
        if progress:
            best = sorted(pool, key=lambda x:x['score'], reverse=True)[:opt['count']]
            progress(dict(stage='과거 맞춤 탐색', done=len(study.trials), total=opt['trials'],
                          accepted=len(pool), preview=[dict(strategy=p['strategy'], score=p['score']) for p in best]))
    study.optimize(objective, n_trials=opt['trials'], callbacks=[report])
    selected, keys, sets = [], set(), []
    for item in sorted(pool, key=lambda x:x['score'], reverse=True):
        trades = set(item['fingerprint'].split('|')) - {''}
        if item['fingerprint'] in keys:
            continue
        # Diversify by training executions only, never by holdout outcomes.
        if any(len(trades & other)/max(1,len(trades | other)) >= .95 for other in sets):
            continue
        selected.append(item); keys.add(item['fingerprint']); sets.append(trades)
        if len(selected) == opt['count']:
            break
    candidates = []
    for i, item in enumerate(selected):
        check_cancel(cancel)
        setting = {**base, 'strategy':item['strategy']}
        training = run(data, {**train, 'strategy':item['strategy']}, cancel)
        evaluation = None
        if test:
            try:
                evaluation = run(data, {**test, 'strategy':item['strategy']}, cancel)
            except ValueError as exc:
                evaluation = dict(error=str(exc))
        sensitivity = []
        for delta in [-1, 1]:
            key = fields[0]
            neighbor = {**item['strategy'], key:item['strategy'][key]+delta}
            try:
                checked = strategy(neighbor)
                neighbor_result = simulate(data, {**train, 'strategy':checked}, cancel, detail=False)
                sensitivity.append(dict(parameter=key, value=checked[key], metrics=neighbor_result['metrics']))
            except ValueError:
                pass
        candidates.append(dict(rank=i+1, settings=setting, training=training, evaluation=evaluation, sensitivity=sensitivity))
        if progress:
            progress(dict(stage='선정 후보 평가', done=i+1, total=len(selected)))
    try:
        default_training = run(data, train, cancel)
    except ValueError as exc:
        default_training = dict(error=str(exc))
    default_evaluation = None
    if test:
        try:
            default_evaluation = run(data, test, cancel)
        except ValueError as exc:
            default_evaluation = dict(error=str(exc))
    benchmarks = {}
    for label, interval in [('training', train), ('evaluation', test)]:
        if interval is None:
            benchmarks[label] = None
            continue
        try:
            benchmarks[label] = simulate(data, {**interval, 'strategy':{**base['strategy'], 'kind':'hold'}}, cancel, detail=False)
        except ValueError as exc:
            benchmarks[label] = dict(error=str(exc))
    closed = [m['closed_trades'] for m in completed_metrics]
    diagnostics = dict(simulated=len(completed_metrics), unique_settings=len(tried_settings),
        zero_trade_trials=sum(m['trades'] == 0 for m in completed_metrics),
        closed_trades_min=min(closed) if closed else None, closed_trades_max=max(closed) if closed else None,
        training_sessions=(cut if test else hi)-lo,
        evaluation_sessions=hi-cut if test else 0)
    return dict(mode='optimize', version=VERSION, optimizer='Optuna TPE '+optuna.__version__, request=spec,
        data=data.metadata, split=dict(training=[train['start'], train['end']], evaluation=[test['start'],test['end']] if test else None),
        trials=opt['trials'], accepted=len(pool), failures=failures, candidates=candidates, default_training=default_training,
        default_evaluation=default_evaluation, benchmarks=benchmarks, diagnostics=diagnostics,
        note='탐색 구간 성과로 순위를 확정했습니다. 평가 결과로 재선정하지 않았습니다.' if test else '전체 기간 적합 실험: 별도 미사용 구간이 없습니다.')
