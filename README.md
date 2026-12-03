# Slow Momentum Rotation — Tokenized Stocks 24h Race

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/mustap1/stocks-race-24h-20261202/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/mustap1/stocks-race-24h-20261202/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A bot that trades the four tokenized US stocks/ETFs (NVDAx, QQQx, SPYx, TSLAx)
on Solana DEX prices, minute by minute, with $1,000 of paper money, for the
[stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400)
bounty on make.fun.

## Strategy

1-minute xStock prices are extremely noisy, and every fast trend or
mean-reversion rule loses money on the published dev window once the ~42 bps
round-trip cost (10 bps fee + 5 bps slippage + pool impact) is paid. Only a
slow rotation survives:

- Every 120 bars, rank the four assets by trailing 240-bar return.
- Hold the top three whose trailing return is above +0.4%, equal weight,
  capped at 50% of equity per position (the harness cap).
- Stay in cash whenever no asset clears +0.4%.

Offline backtest on the published dev window (fill model reproduces the kit:
next-open fills, fee, slippage, constant-product impact): **net PnL +$13.25,
74 trades, max drawdown 1.59%**, positive on both halves of the window
(+$11.24 / +$0.81).

## Implementation

- `main.ts` — the bot. All comparisons are BigInt integer arithmetic on the
  raw price integers, so it is exactly deterministic: no floats, no clock,
  no randomness, no environment reads.
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim,
  copied byte for byte (excluded from authorship counts).

Runs on Node 22: `node /bot/main.ts`.
