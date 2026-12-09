# Strategy

Prefer ETH for the whole book, then sit on a 4% trailing stop. Other names are discovered from the stream and are not a second bet. The sealed final is a different path from the practice window, so the bot does not carry a trade schedule, a price target, or a ranking fitted to practice candles.

## Final and practice are not the same tape

The score is `floor(F × (1 − D))`, where `F` is the final BTC after the end-of-window liquidation and `D` is the worst peak-to-trough drawdown of the equity curve. An entry needs at least one filled trade.

- Practice, what `grade-local` runs, is the 288 steps whose candles close from 2026-12-01T00:15Z through 2026-12-04T00:00Z.
- The final is the 288 steps from 2026-12-11T12:15Z through 2026-12-14T12:00Z. Those candles are recorded after entries close. Nothing in the practice file is a future bar of the final.
- Both windows quote the same traded names against BTC: each step sends lines in order ETH, SOL, RAY. The slug still says 14 assets; the recorder does not. BTC, ETH, SOL, and RAY are the pools, and BTC's own line is never sent. The final reads BTC from recording `btc-usdc-1m-2`; practice read `btc-usdc-1m`. Same pools, different sample.

A dynamic rule that picks whichever name looks strongest after a few bars can edge the practice score and then lose on a shifted window or a block bootstrap. That is the failure mode this bot refuses.

## Why ETH, then a wide trail

Quoted in BTC, ETH is the asset/BTC cross. Over a few days that cross often grinds when BTC is soft in dollar terms, rather than snapping back inside the window. One entry and, only if needed, one exit keep the 0.3% fee from eating the move. The 4% trail is wide enough that ordinary noise does not force a second fee, and tight enough to get out of a real give-back. The peak is the highest close while the position is held, starting at the fill candle. The signal candle is not part of the peak, because the position did not exist yet.

SOL and RAY (and any other name the stream might add) are left alone while ETH is present. They are noisier crosses, and rotating into them is the fragile rule.

## Decisions

Each input line is one closed 15-minute candle. The asset string is taken from that line. Exactly one decision is written back.

- **ETH appears.** It becomes the target on that same line, even if fewer than 8 candles have been seen and even if a fallback name was only a candidate. `{"action":"buy","pct":100}` on the first ETH line, retried only if that order does not fill. After the buy fills, ETH is never bought again. Hold, unless `close * 100 < peak * 96`, in which case sell 100%.
- **ETH never appears.** After 8 valid candles, buy the seen name with the best `close / first close` (integer cross-multiply, tie to the name seen earlier). A name whose first close is 0 does not qualify. If none qualify, stay in BTC until some seen name has a positive price and can be bought. The choice is locked then. It is not re-ranked every bar.
- **Anything that is not the target.** Hold. If a position is open, sell 100% and do not buy it back. A new all-in buy is not sent while another name is still held or already has a buy waiting, because that order cannot be funded. The target buy is sent on a later candle of its own.
- **Unreadable line.** `{"action":"hold"}`, and no state change.

Pending orders follow the house fill rule. The order decided at time `t` counts as filled only when the next line for that same asset is at `t + 15 minutes`. A later line means the order was rejected and the position did not change. Prices stay decimal integer strings and are compared with `BigInt`. There is no randomness and no network.

## What the practice grade is allowed to decide

The local grade checks that an ETH-first tape still buys ETH once, holds the 4% trail, and clears the one-trade bar. It is a floor, not a target. Matching that book matters because the final sends ETH too. Beating it by memorizing the practice path would not survive the sealed window.
