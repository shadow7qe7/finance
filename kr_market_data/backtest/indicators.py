"""Causal indicators matching the browser's SMA seeded EMA / Wilder RSI."""
import numpy as np
import pandas as pd
from .schema import sell_condition


def average(values, n, method='sma'):
    out = np.full(len(values), np.nan)
    history, total, mean = [], 0.0, None
    alpha = 1/n if method == 'rma' else 2/(n+1)
    for i, v in enumerate(values):
        if not np.isfinite(v):
            history, total, mean = [], 0.0, None
            continue
        history.append(v)
        if method == 'sma':
            total += v
            if len(history) > n:
                total -= history[-n-1]
            if len(history) >= n:
                out[i] = total/n
        elif len(history) <= n:
            total += v
            if len(history) == n:
                mean = total/n
                out[i] = mean
        else:
            mean = alpha*v + (1-alpha)*mean
            out[i] = mean
    return out


def series(data, kind, period, method='sma', timeframe='daily'):
    key = (kind, period, method, timeframe)
    if key in data.cache:
        return data.cache[key]
    close = data.close.copy()
    close[close <= 0] = np.nan
    if kind == 'rsi':
        delta = np.r_[np.nan, np.diff(close)]
        gains = average(np.maximum(delta, 0), period, 'rma')
        losses = average(np.maximum(-delta, 0), period, 'rma')
        with np.errstate(divide='ignore', invalid='ignore'):
            result = 100-100/(1+gains/losses)
        result[(gains == 0) & (losses == 0)] = 50
        result[(gains > 0) & (losses == 0)] = 100
    elif timeframe == 'weekly':
        # Friday is the completion boundary. A holiday-shortened week becomes
        # visible at the next observed session, never at an earlier Thursday.
        dates = pd.DatetimeIndex(data.frame.date)
        labels = dates.to_period('W-FRI').end_time.normalize()
        grouped = pd.Series(close, index=labels).groupby(level=0).agg(lambda values: values.iloc[-1] if np.isfinite(values).all() else np.nan)
        weekly = average(grouped.to_numpy(), period, method)
        indices = grouped.index.searchsorted(dates, side='right') - 1
        result = np.array([weekly[j] if j >= 0 else np.nan for j in indices])
    else:
        result = average(close, period, method)
    if len(data.cache) >= 128:
        data.cache.pop(next(iter(data.cache)))
    data.cache[key] = result
    return result


def side_signal(data, condition, side, rule, lo):
    kind = condition['kind']
    buy = side == 'buy'
    due = np.zeros(len(data.dates), dtype=bool)
    if kind == 'hold':
        due[lo] = buy
        return due, np.ones(len(due), dtype=bool)

    level = kind == 'price_level' or condition.get('trigger') == 'level'
    limit = rule.get('value', 0) if level else 0
    if kind == 'price_level':
        values = data.close
    elif kind == 'rsi':
        values = series(data, 'rsi', condition['rsi_period'])
        limit = condition['lower' if buy else 'upper']
    else:
        def ma(key):
            return series(data, 'ma', condition[key], condition['method'], condition['timeframe'])
        cross = kind == 'ma_cross'
        a = ma('fast') if cross else data.close
        b = ma('slow' if cross else 'period')
        values = (a / b - 1) * 100 if level else a - b

    ready = np.isfinite(values)
    if not level:
        previous = np.r_[np.nan, values[:-1]]
        ready &= np.isfinite(previous)
        crossed = ((previous <= limit) & (values > limit) if buy
                   else (previous >= limit) & (values < limit))
        return ready & crossed, ready

    low = (kind in ('rsi', 'price_level')) == buy if rule['op'] == 'auto' else rule['op'] == 'le'
    rounding = np.finfo(float).eps*4*max(100, abs(limit)) if kind in ('ma_cross','price_ma') else 0
    matches = ready & ((values <= limit+rounding) if low else (values >= limit-rounding))
    count = 0
    for i in range(lo, len(values)):
        count = count + 1 if matches[i] else 0
        if rule['split']:
            due[i] = count >= rule['days'] and (rule['repeat'] == 'daily' or count % rule['days'] == 0)
        else:
            due[i] = count == 1
    return due, ready


def signals(data, s, lo=0):
    buy, buy_ready = side_signal(data, s, 'buy', s.get('buyRule', {}), lo)
    sell, sell_ready = side_signal(data, sell_condition(s), 'sell', s.get('sellRule', {}), lo)
    # Both indicators need history at the start. Later gaps suppress only the affected signal.
    ready = buy_ready | sell_ready
    ready[lo] = buy_ready[lo] and sell_ready[lo]
    return np.select([buy & sell, buy, sell], [2, 1, -1], 0), ready
