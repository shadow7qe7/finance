/* Older settings use the same indicator for both sides. */
globalThis.BacktestConditions = (() => {
  const fields=['kind','method','timeframe','trigger','fast','slow','period','rsi_period','lower','upper'];
  function sell(s) {
    if (!s.sell_kind) return s;
    return Object.fromEntries(fields.map(k=>[k,s['sell_'+k] ?? s[k]]));
  }
  function parameters(s) {
    function keys(kind,side) {
      if(kind==='ma_cross') return ['fast','slow'];
      if(kind==='price_ma') return ['period'];
      if(kind==='rsi') return ['rsi_period',...(side==='buy'?['lower']:side==='sell'?['upper']:['lower','upper'])];
      return [];
    }
    return s.sell_kind ? [...keys(s.kind,'buy'),...keys(s.sell_kind,'sell').map(k=>'sell_'+k)] : keys(s.kind);
  }
  return {fields,sell,parameters};
})();
