/* Signed position and cash ledger. A closing order never reverses a position. */
export class Account {
  constructor(initial,mode,costs) {
    this.cash=initial;
    this.units=0;
    this.entry=null;
    this.mode=mode;
    this.buyFee=costs.buy_fee/100;
    this.sellFee=costs.sell_fee/100+costs.sell_tax/100;
    this.slip=costs.slippage/100;
  }
  execute(side,percent,open,date) {
    const buy=side==='buy', fraction=percent/100;
    const price=open*(buy ? 1+this.slip : 1-this.slip);
    const rate=buy ? this.buyFee : this.sellFee;
    const closing=buy ? this.units<0 : this.units>0;
    let quantity, action;
    if(closing) {
      quantity=Math.abs(this.units)*fraction;
      action=buy ? 'cover' : 'sell';
    } else if(buy) {
      quantity=this.cash*fraction/(price*(1+rate));
      action='buy';
    } else if(this.mode==='short') {
      const equity=this.cash+this.units*open;
      const capacity=Math.max(0,equity-Math.abs(this.units)*open);
      quantity=capacity*fraction/(open+(open-price)+price*rate);
      action='short';
    } else {
      return this.mode==='signal' ? {status:'signal',reason:'무보유 매도 신호'} :
        {status:'rejected',reason:'매도할 보유 수량 없음'};
    }
    if(this.mode==='spot') quantity=Math.floor(quantity);
    if(!(quantity>0)) return {status:'rejected',reason:this.mode==='spot'?'주문 가능 수량 1주 미만':'주문 가능 금액 없음'};
    const value=quantity*price, fee=value*rate, slippage=quantity*Math.abs(price-open);
    const full=closing && quantity===Math.abs(this.units);
    const cashBefore=this.cash;
    this.cash+=buy ? -(value+fee) : value-fee;
    if(buy && !closing && fraction===1 && this.mode!=='spot') this.cash=0;
    this.units+=buy ? quantity : -quantity;
    let closed=null;
    if(!closing) {
      const committed=buy && fraction===1 && this.mode!=='spot' ? cashBefore : buy ? value+fee : value;
      if(!this.entry) this.entry={date,price,invested:0,direction:buy?'long':'short',cash_before:cashBefore};
      this.entry.invested+=committed;
    } else if(full) {
      const pnl=this.cash-this.entry.cash_before;
      closed={entry_date:this.entry.date,exit_date:date,pnl,return_pct:pnl/this.entry.invested*100,direction:this.entry.direction};
      this.entry=null;
    }
    return {status:'filled',action,price,units:quantity,fee,slippage,closed};
  }
}
