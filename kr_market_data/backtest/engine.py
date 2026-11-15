"""Fractional synthetic units on stored price basis; no dividends invented."""
from datetime import date
import math
import numpy as np
from .indicators import signals
from .schema import VERSION


class Cancelled(Exception):
    pass


def check_cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise Cancelled('사용자가 실행을 취소했습니다.')


def simulate(data, settings, cancel=None, detail=True):
    lo, hi = data.interval(settings['start'], settings['end'])
    s = settings['strategy']
    signal, ready = signals(data, s)
    if not ready[lo]:
        raise ValueError('시작일 이전 지표 준비 자료가 부족합니다. 시작일을 늦추거나 지표 기간을 줄이세요.')
    costs = {k:v/100 for k,v in settings['costs'].items()}
    cash, units = settings['initial'], 0.0
    peak, mdd, total_cost, exposure = cash, 0.0, 0.0, 0
    curve, trades, orders, closed, fingerprint = [], [], [], [], []
    pending, entry = None, None
    dates, opens, closes, tradable = data.dates, data.open, data.close, data.tradable
    monthly, month_start, last_month = {}, cash, None
    for i in range(lo, hi):
        if (i-lo) % 128 == 0:
            check_cancel(cancel)
        day = dates[i]
        if not math.isfinite(closes[i]) or closes[i] <= 0:
            raise ValueError(f'{day}: 유효한 평가 가격이 없어 성과를 계산할 수 없습니다.')
        if pending:
            side, signal_date = pending
            if not tradable[i] or not math.isfinite(opens[i]) or opens[i] <= 0:
                orders.append(dict(date=day, signal_date=signal_date, side=side, status='cancelled', reason='체결 가능한 시가·거래량 없음'))
            else:
                price = opens[i] * (1 + costs['slippage'] if side == 'buy' else 1 - costs['slippage'])
                if side == 'buy':
                    before = cash
                    units = cash / (price * (1 + costs['buy_fee']))
                    fee = units * price * costs['buy_fee']
                    slip = units * abs(price-opens[i])
                    cash = 0.0
                    entry = dict(date=day, invested=before, price=price)
                    quantity = units
                else:
                    quantity = units
                    fee = units * price * (costs['sell_fee'] + costs['sell_tax'])
                    slip = units * abs(price-opens[i])
                    cash += units*price-fee
                    closed.append(dict(entry_date=entry['date'], exit_date=day, pnl=cash-entry['invested'], return_pct=(cash/entry['invested']-1)*100))
                    units, entry = 0.0, None
                total_cost += fee + slip
                trades.append(dict(date=day, signal_date=signal_date, side=side, price=price, open=float(opens[i]), units=quantity, fee=fee, slippage=slip, reason='단순 보유' if s['kind']=='hold' else '설정 조건 교차'))
                fingerprint.append(f'{day}:{side}')
            pending = None
        equity = cash + units*closes[i]
        if not math.isfinite(equity) or equity <= 0:
            raise ValueError(f'{day}: 자산 계산 범위를 벗어났습니다.')
        peak = max(peak, equity)
        dd = (equity/peak-1)*100
        mdd = max(mdd, -dd)
        exposure += int(units > 0)
        month = day[:7]
        if month != last_month:
            month_start = settings['initial'] if not curve else curve[-1]['equity']
            last_month = month
        monthly[month] = (equity/month_start-1)*100
        curve.append(dict(date=day, equity=float(equity), drawdown=float(dd), close=float(closes[i])))
        if s['kind'] == 'hold':
            if i == lo:
                pending = ('buy', day)
        elif ready[i]:
            if signal[i] == 1 and units == 0:
                pending = ('buy', day)
            elif signal[i] == -1 and units > 0:
                pending = ('sell', day)
    if pending:
        orders.append(dict(date=dates[hi-1], signal_date=pending[1], side=pending[0], status='unfilled', reason='기간 종료: 다음 거래일 없음'))
    final = curve[-1]['equity']
    days = (date.fromisoformat(dates[hi-1])-date.fromisoformat(dates[lo])).days
    annual = None
    if days >= 365:
        exponent = math.log(final/settings['initial'])*365.25/days
        if exponent < 700:
            annual = math.expm1(exponent)*100
    metrics = dict(initial=settings['initial'], final=final, return_pct=(final/settings['initial']-1)*100,
        cagr_pct=annual, mdd_pct=mdd, trades=len(trades), closed_trades=len(closed),
        win_rate_pct=100*sum(x['pnl']>0 for x in closed)/len(closed) if closed else None,
        exposure_pct=exposure/(hi-lo)*100, total_cost=total_cost, open_position=bool(units > 0))
    result = dict(version=VERSION, settings=settings, data=data.metadata, start=dates[lo], end=dates[hi-1], metrics=metrics,
                  fingerprint='|'.join(fingerprint), assumptions=['저장 가격 기준·가상 소수 보유량', '종가 신호 → 다음 거래일 시가', '배당·분배금 별도 가산 없음; 총수익률 의미 미검증', '현재 수집 종목 기준·회고적 수정주가', '진행 중 주봉 미사용', '비용 미반영' if not any(costs.values()) else '사용자 입력 비용·실제 세제 자동 적용 아님'])
    if detail:
        result.update(curve=curve, trades=trades, closed=closed, orders=orders,
                      monthly=[dict(month=k, return_pct=v) for k,v in monthly.items()],
                      position=dict(units=units, cash=cash, entry=entry))
    return result


def run(data, settings, cancel=None):
    result = simulate(data, settings, cancel)
    baseline = simulate(data, {**settings, 'strategy': {**settings['strategy'], 'kind':'hold'}}, cancel)
    result['benchmark'] = dict(metrics=baseline['metrics'], curve=baseline['curve'])
    return result
