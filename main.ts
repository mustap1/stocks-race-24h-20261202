// Slow momentum rotation bot for the tokenized-stocks 24h race.
//
// Idea (validated on the published dev window with an offline backtest that
// reproduces the kit's fill model: next-open fills, 10 bps fee, 5 bps
// slippage, constant-product impact against the bar's pool depth):
//   - 1-minute xStock prices are extremely noisy and every fast trend or
//     mean-reversion rule loses money on dev once the ~42 bps round-trip
//     cost is paid. Only a slow rotation survives.
//   - Every 120 bars, rank the four assets by their trailing 240-bar
//     return and hold the top three whose return is above +0.4%, equal
//     weight, capped at 50% of equity per position (the harness cap).
//   - Offline dev result: net PnL +$13.25, 74 trades, max drawdown 1.59%,
//     positive on both halves of the dev window (+$11.24 / +$0.81).
//   - The bot stays in cash whenever no asset's 240-bar return clears
//     +0.4%, so flat stretches cost nothing but the odd rebalance.
//
// All comparisons are BigInt integer arithmetic on the raw price integers,
// so the bot is exactly deterministic: no floats, no clock, no randomness,
// no environment reads. Returns are compared by cross-multiplication and
// the +0.4% threshold by 1000 * now > 1004 * then.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof SYMBOLS)[number];

// Strategy parameters (chosen on the dev window; see README).
const LOOKBACK_BARS = 240;
const REBALANCE_BARS = 120;
const TOP_K = 3;
// Minimum trailing return to hold anything: +0.4%  <=>  1000 * now > 1004 * then.
const MIN_RET_NUM = 1004n;
const MIN_RET_DEN = 1000n;
// Ignore target-vs-current differences below $1 (the harness minimum).
const MIN_NOTIONAL = 1_000_000n;
// Orders are rejected when the fill would move more than this from the
// latest close. The largest 1-minute open-vs-previous-close move on the
// dev window was 0.35% (NVDAX), so 100 bps is ample headroom.
const MAX_SLIPPAGE_BPS = 100;

// Close history per symbol, raw price integers, oldest first.
const closes = new Map<Symbol, bigint[]>();
for (const s of SYMBOLS) closes.set(s, []);

// Assets currently held (by target), recomputed on rebalance bars.
let chosen: Symbol[] = [];

function trailingReturnCmp(a: Symbol, b: Symbol): number {
  // Compare ret(a) vs ret(b) where ret = now / then - 1, by cross-multiplying
  // raw closes: aNow * bThen vs bNow * aThen. Ties keep SYMBOLS order
  // (Array.sort is stable), so the ranking is fully deterministic.
  const ha = closes.get(a)!;
  const hb = closes.get(b)!;
  const aNow = ha[ha.length - 1]!;
  const aThen = ha[ha.length - 1 - LOOKBACK_BARS]!;
  const bNow = hb[hb.length - 1]!;
  const bThen = hb[hb.length - 1 - LOOKBACK_BARS]!;
  const left = aNow * bThen;
  const right = bNow * aThen;
  if (left > right) return -1; // a ranks first (higher return)
  if (left < right) return 1;
  return 0;
}

function clearsThreshold(s: Symbol): boolean {
  const h = closes.get(s)!;
  const now = h[h.length - 1]!;
  const then = h[h.length - 1 - LOOKBACK_BARS]!;
  return now * MIN_RET_DEN > then * MIN_RET_NUM;
}

function rebalance(state: BarsState): void {
  // Every symbol needs a full lookback of closes first.
  for (const s of SYMBOLS) {
    if (closes.get(s)!.length <= LOOKBACK_BARS) return;
  }
  const ranked = [...SYMBOLS].sort(trailingReturnCmp);
  chosen = ranked.filter(clearsThreshold).slice(0, TOP_K);
}

await runBars({
  onBatch(state) {
    // Record this batch's closes first (warm-up bars count as history).
    for (const s of SYMBOLS) {
      const c = state.close(s);
      if (c !== null) closes.get(s)!.push(c);
    }
    if (state.warmingUp) return [];

    // Window-bar index: 0-based position inside the scored window.
    const idx = state.seq - state.warmupBars;
    if (idx >= LOOKBACK_BARS && (idx - LOOKBACK_BARS) % REBALANCE_BARS === 0) {
      rebalance(state);
    }

    const orders: OrderInput[] = [];
    const n = chosen.length;
    if (n === 0) {
      // No asset clears the threshold: flatten anything still held.
      for (const s of SYMBOLS) {
        const pos = state.positions.get(s);
        if (pos && pos.qty > 0n) {
          orders.push({ side: 'sell', symbol: s, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      return orders;
    }

    let cashLeft = state.cash;
    const equity = state.equity;
    for (const s of SYMBOLS) {
      const pos = state.positions.get(s);
      const qty = pos ? pos.qty : 0n;
      const cur = state.value(s, qty);
      // Equal weight across the chosen assets, capped at 50% of equity
      // (the harness max_weight_bps cap; weightRoom enforces it too).
      let target = equity / BigInt(n);
      const cap = equity / 2n;
      if (target > cap) target = cap;
      if (!chosen.includes(s)) target = 0n;

      if (target > cur + MIN_NOTIONAL) {
        const spend = target - cur <= cashLeft ? target - cur : cashLeft;
        if (spend >= MIN_NOTIONAL) {
          orders.push({ side: 'buy', symbol: s, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cashLeft -= spend;
        }
      } else if (cur > target + MIN_NOTIONAL) {
        if (target === 0n) {
          orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else {
          // Sell the fraction that brings the position down to target.
          const sellQty = (qty * (cur - target)) / cur;
          if (sellQty > 0n && state.value(s, sellQty) >= MIN_NOTIONAL) {
            orders.push({ side: 'sell', symbol: s, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
    }
    return orders;
  },
});
