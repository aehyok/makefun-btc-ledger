# BTC Ledger

Paper bot for the make.fun BTC ledger. It reads one 15-minute candle per line on stdin and writes one decision per line on stdout: buy ETH once, hold, and sell only if ETH closes more than 4% under its peak close. SOL and RAY are not opened.

## Run

Node 22.18 or later (TypeScript runs as-is):

```sh
node main.ts
```

The process speaks only JSON lines. It writes nothing else, uses no network, and exits when stdin closes.

## Grade locally

From the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/this/directory --driver process --worktree
```
