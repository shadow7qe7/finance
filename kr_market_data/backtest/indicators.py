"""Causal indicators matching the browser's SMA seeded EMA / Wilder RSI."""
import numpy as np
import pandas as pd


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


def signals(data, s):
    n = len(data.dates)
    if s['kind'] == 'hold':
        return np.zeros(n, dtype=int), np.ones(n, dtype=bool)
    if s['kind'] == 'rsi':
        a = series(data, 'rsi', s['rsi_period'])
        ready = np.isfinite(a) & np.r_[False, np.isfinite(a[:-1])]
        buy = (a > s['lower']) & np.r_[False, a[:-1] <= s['lower']]
        sell = (a < s['upper']) & np.r_[False, a[:-1] >= s['upper']]
    else:
        b = series(data, 'ma', s['slow'] if s['kind'] == 'ma_cross' else s['period'], s['method'], s['timeframe'])
        a = series(data, 'ma', s['fast'], s['method'], s['timeframe']) if s['kind'] == 'ma_cross' else data.close
        diff = a-b
        ready = np.isfinite(diff) & np.r_[False, np.isfinite(diff[:-1])]
        buy = (diff > 0) & np.r_[False, diff[:-1] <= 0]
        sell = (diff < 0) & np.r_[False, diff[:-1] >= 0]
    return np.where(ready & buy, 1, np.where(ready & sell, -1, 0)), ready
