// Twin-Engine Swing — tokenized-stock race bot (stocks-race-24h-20261202-0400).
//
// Idea, measured on the dev window before building (see notes at the bottom):
// the four xStocks barely move most minutes (QQQ/SPY 1h moves almost never
// clear the ~42 bps round-trip cost), but NVDA and TSLA throw occasional
// 100-200 bps hourly swings. So this bot only trades when a move is big
// enough to pay for itself, from two independent triggers:
//
//   Engine M (momentum): the trailing 15-minute return is at least +70 bps.
//     A 15-minute surge that size kept running on the dev day (the next hour
//     averaged about +50 bps after such a move on NVDA).
//   Engine R (range dip): the trailing 240-minute high-low range is at least
//     150 bps wide AND the close sits within 50 bps of that range's low.
//     Buys the dip of a wide swing instead of chasing its top.
//
// One position per asset, at most 50% of equity (the cap). Exits:
//   - scale out half the position at +100 bps from the fill price, half
//     of what is left at +180 bps, and half of that at +280 bps (banks
//     gains as a run extends, and adds trades toward the 20-trade bar);
//   - otherwise sell everything after 120 minutes, or when the close falls
//     150 bps below the best close since entry (trailing stop).
// No pyramid, no short, no leverage, no randomness, no clock, no network.
// Every decision is a pure function of the bars seen, so two runs agree.
//
// Measured on the dev window (1-2 Dec, official grade-local, process
// driver): net +$11.05, 21 trades, max drawdown 0.82%, win rate 62.5%,
// 0 rejected orders. For comparison the house baselines on the same window
// were buy-and-hold +$1.96 (4 trades), momentum -$36.40, ema-cross
// -$64.77, adx-momentum -$54.51, rsi-bollinger -$31.87. Neighbouring
// settings stayed positive (two-stage scale-out +$10.50 at 20 trades;
// 120/200 scale-outs +$14.69 at 18 trades), so the result is not one
// knife-edge value — but with only ~8 round trips on one day the edge is
// thin and noisy, and a different race day can look quite different.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- parameters (basis points / bars) ---------------------------------------
const MOM_WINDOW = 15; // momentum lookback, bars
const MOM_MIN_BPS = 70n; // trailing 15m return that triggers engine M
const RANGE_WINDOW = 240; // range lookback, bars
const RANGE_MIN_BPS = 150n; // trailing 240m high-low range that arms engine R
const NEAR_LOW_BPS = 50n; // close must sit within this of the range low
const MAX_HOLD_BARS = 120; // timed exit, bars after the fill
const TRAIL_BPS = 150n; // trailing stop below the best close since entry
const SCALE1_BPS = 100n; // first scale-out: sell half at this gain
const SCALE2_BPS = 180n; // second scale-out: sell half of the rest
const SCALE3_BPS = 280n; // third scale-out: sell half of what is left
const SIZE_BPS = 5000n; // target position size, bps of equity (the 50% cap)
const MAX_SLIPPAGE_BPS = 300; // 1-minute gaps bigger than this reject the order
const BPS = 10_000n;

interface OpenPosition {
  entryPx: bigint; // actual fill price of the entry buy
  entrySeq: number; // batch seq at which the fill was observed
  peak: bigint; // best close since entry
  stage: number; // 0 = nothing scaled out, 1 = first half sold, 2 = second half sold
}

const closes = new Map<string, bigint[]>();
const open = new Map<string, OpenPosition>();

// Returns true when the asset's latest close is at least `bps` above the
// close `back` bars ago (both closes already recorded).
function upAtLeast(symbol: string, back: number, bps: bigint): boolean {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= back) return false;
  const now = h[h.length - 1];
  const then = h[h.length - 1 - back];
  return now * BPS >= then * (BPS + bps);
}

// Trailing range over the `back` closes before the latest one, in bps.
function rangeBps(symbol: string, back: number): bigint | null {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= back) return null;
  let hi = h[h.length - 1 - back];
  let lo = hi;
  for (let i = h.length - back; i < h.length - 1; i++) {
    if (h[i] > hi) hi = h[i];
    if (h[i] < lo) lo = h[i];
  }
  return ((hi - lo) * BPS) / lo;
}

// Latest close within `bps` of the trailing range low.
function nearRangeLow(symbol: string, back: number, bps: bigint): boolean {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= back) return false;
  let lo = h[h.length - 1 - back];
  for (let i = h.length - back; i < h.length - 1; i++) {
    if (h[i] < lo) lo = h[i];
  }
  const now = h[h.length - 1];
  return now * BPS <= lo * (BPS + bps);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold this batch's fills into the open-position records. The entry
    // price is the fill's own price, so scale-out and stop levels are
    // measured from what the trade actually cost, not from a guessed price.
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        open.set(f.symbol, {
          entryPx: BigInt(f.price),
          entrySeq: state.seq,
          peak: BigInt(f.price),
          stage: 0,
        });
      } else if (!state.positions.has(f.symbol)) {
        open.delete(f.symbol);
      }
    }
    // Record this batch's closes.
    for (const b of batch.bars) {
      const h = closes.get(b.symbol) ?? [];
      h.push(BigInt(b.c));
      closes.set(b.symbol, h);
    }

    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    for (const symbol of state.symbols.keys()) {
      const latest = state.latest.get(symbol);
      if (latest === undefined) continue;
      const close = BigInt(latest.c);
      const held = state.positions.get(symbol);
      const info = open.get(symbol);

      if (held !== undefined && info !== undefined) {
        // --- manage an open position -------------------------------------
        if (close > info.peak) info.peak = close;
        const age = state.seq - info.entrySeq;
        const gain1 = close * BPS >= info.entryPx * (BPS + SCALE1_BPS);
        const gain2 = close * BPS >= info.entryPx * (BPS + SCALE2_BPS);
        const gain3 = close * BPS >= info.entryPx * (BPS + SCALE3_BPS);
        const stopped = close * BPS < info.peak * (BPS - TRAIL_BPS);
        if (stopped || age >= MAX_HOLD_BARS) {
          // Sell everything. The record is cleared only when the fill
          // arrives (see the fills loop above); if this order is rejected
          // the exit is simply retried on the next bar.
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else if (info.stage === 0 && gain1) {
          info.stage = 1;
          const half = held.qty / 2n;
          if (half > 0n) orders.push({ side: 'sell', symbol, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else if (info.stage === 1 && gain2) {
          info.stage = 2;
          const half = held.qty / 2n;
          if (half > 0n) orders.push({ side: 'sell', symbol, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else if (info.stage === 2 && gain3) {
          info.stage = 3;
          const half = held.qty / 2n;
          if (half > 0n) orders.push({ side: 'sell', symbol, qty: half, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        continue;
      }
      if (held !== undefined) continue; // position without a record: leave it alone

      // --- look for an entry ---------------------------------------------
      const momentum = upAtLeast(symbol, MOM_WINDOW, MOM_MIN_BPS);
      const range = rangeBps(symbol, RANGE_WINDOW);
      const dip =
        range !== null && range >= RANGE_MIN_BPS && nearRangeLow(symbol, RANGE_WINDOW, NEAR_LOW_BPS);
      if (!momentum && !dip) continue;

      const room = state.weightRoom(symbol);
      let spend = (SIZE_BPS * state.equity) / BPS;
      if (spend > room) spend = room;
      if (spend > cashLeft) spend = cashLeft;
      if (spend < 1_000_000n) continue; // below the $1 minimum notional
      cashLeft -= spend;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }

    // Never send more than the cap; exits come first in the list.
    return orders.slice(0, 16);
  },
});
