# Strategy

The bot buys ETH once, with the whole book, and holds it unless ETH gives back 4% from its peak close. It never opens SOL or RAY.

## Why this, and not a schedule

Practice-board scores near 1.43 BTC come from paths fitted to the practice candles (scheduled buys and sells, dynamic programming over that window). Those paths will not exist in the sealed final window, which is recorded after entries close. The bot does not store timestamps, target prices, or a trade list from the practice set.

The robust claim is smaller. Quoted in BTC, ETH is the asset/BTC cross. When BTC is soft in dollar terms, that cross often grinds up rather than mean-reverting inside a few days. One entry and, if needed, one exit keep the 0.3% fee from eating the move. SOL and RAY are noisier crosses against BTC here and are left alone.

## Decisions

Each input line is one closed 15-minute candle for ETH, SOL, or RAY. Exactly one decision is written for that line.

- **ETH, no fill yet.** `{"action":"buy","pct":100}` on the first ETH candle. The order fills at the next ETH open, and only if that candle closes exactly 15 minutes later. If it does not (the order is rejected), the same buy is sent again on the next ETH candle until one fill lands. After a buy fills, ETH is never bought again.
- **ETH, in position.** Hold. The peak is the highest close seen while the position is held. If `close < peak * 0.96` (compared as integers: `close * 100 < peak * 96`), sell 100% of holdings, which closes the position. The sell fills on the same next-candle rule. A rejected sell is retried on a later ETH candle while the stop is still true.
- **SOL and RAY.** Hold. If a position were somehow open, sell 100% and do not buy it back.
- **Unreadable line.** `{"action":"hold"}`, and no state change, so the bot stays in lockstep.

Pending orders are tracked per asset the way the house momentum baseline tracks them: the order decided at time `t` is treated as filled only when the next line for that asset is at `t + 15 minutes`. A buy fill sets the position on; a 100% sell fill sets it off. Nothing is marked to market with floats. Prices stay decimal integer strings and are compared with `BigInt`.

There is no randomness and no network. The same candles always produce the same decisions.

## What the practice window is for

The local practice grade is a sanity check that the bot trades once, speaks the protocol, and is above the do-nothing book. It is not a target to optimize. A tighter stop, a second asset, or a timed exit would be fit to this window.
