# One-Ride Trend — tokenized-stock race bot

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/sholaah/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/sholaah/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/c/stocks-race-24h-20261202-0400)

A bot that trades four tokenized US stocks and ETFs on Solana (NVDAx, QQQx,
SPYx and TSLAx) against USDC, minute by minute, in a replay of their
on-chain prices — for the [make.fun](https://make.fun/c/stocks-race-24h-20261202-0400)
competition **stocks-race-24h-20261202-0400** ("Race a tokenized stock trading
bot live for 24 hours").

It starts with 1,000 USDC of paper money, long only, and is ranked by net PnL
on the 24-hour race window. Strategy: few, high-conviction trend rides with
tight drawdown control — enter only on a confirmed trend with a wide
enough move to clear the ~42 bps round-trip cost, exit on trend exhaustion or
a trailing stop, and keep trading often enough to clear the 20-trade
guardrail.

## Layout

- `main.ts` — the bot (Node 22, `agent-fun/bars-replay/v1`, stdlib only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim

## Run locally

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

Simulation only: nothing is traded for real.
