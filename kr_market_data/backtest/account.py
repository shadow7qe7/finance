"""Cash and signed synthetic inventory for next-open execution."""
import math


class Account:
    def __init__(self, initial, mode, costs):
        self.cash, self.units, self.entry = initial, 0.0, None
        self.mode = mode
        self.buy_fee = costs['buy_fee']/100
        self.sell_fee = costs['sell_fee']/100 + costs['sell_tax']/100
        self.slip = costs['slippage']/100

    def execute(self, side, percent, opening, date):
        buy = side == 'buy'
        fraction = percent/100
        price = opening*(1+self.slip if buy else 1-self.slip)
        rate = self.buy_fee if buy else self.sell_fee
        closing = self.units < 0 if buy else self.units > 0
        if closing:
            quantity = abs(self.units)*fraction
            action = 'cover' if buy else 'sell'
        elif buy:
            quantity = self.cash*fraction/(price*(1+rate))
            action = 'buy'
        elif self.mode == 'short':
            equity = self.cash+self.units*opening
            capacity = max(0, equity-abs(self.units)*opening)
            quantity = capacity*fraction/(opening+(opening-price)+price*rate)
            action = 'short'
        else:
            return dict(status='signal',reason='무보유 매도 신호') if self.mode=='signal' else dict(status='rejected',reason='매도할 보유 수량 없음')
        if self.mode == 'spot':
            quantity = math.floor(quantity)
        if quantity <= 0:
            return dict(status='rejected',reason='주문 가능 수량 1주 미만' if self.mode=='spot' else '주문 가능 금액 없음')
        value = quantity*price
        fee, slippage = value*rate, quantity*abs(price-opening)
        full = closing and quantity == abs(self.units)
        before = self.cash
        self.cash += -(value+fee) if buy else value-fee
        spent_all = buy and not closing and fraction == 1 and self.mode != 'spot'
        if spent_all:
            self.cash = 0.0
        self.units += quantity if buy else -quantity
        closed = None
        if not closing:
            if self.entry is None:
                self.entry = dict(date=date,price=price,invested=0,direction='long' if buy else 'short',cash_before=before)
            self.entry['invested'] += before if spent_all else value+fee if buy else value
        elif full:
            pnl = self.cash-self.entry['cash_before']
            closed = dict(entry_date=self.entry['date'],exit_date=date,pnl=pnl,
                          return_pct=pnl/self.entry['invested']*100,direction=self.entry['direction'])
            self.entry = None
        return dict(status='filled',action=action,price=price,units=quantity,fee=fee,slippage=slippage,closed=closed)
