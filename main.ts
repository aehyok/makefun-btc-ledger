// ETH against BTC, one decision per candle. Buy the whole book on the first ETH candle whose
// order can fill, then hold. Sell 100% if a later close is under 96% of the peak close seen
// while that position is held. SOL and RAY are never bought; a position in either is flattened.
//
// Fills follow the house rule, as the momentum baseline tracks them: an order sent on a line
// fills only when that asset's next line closes exactly 15 minutes later. A later line means
// the order was rejected and the position did not change. No second ETH entry after a fill.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line each way, nothing else.
// Lines are split on "\n" alone. Every line is answered, an empty or unreadable one with hold.

const STEP_MS = 15 * 60_000;
const STOP_NUM = 96n;
const STOP_DEN = 100n;
const HOLD = { action: 'hold' } as const;
const PRICE = /^(0|[1-9][0-9]{0,19})$/;

/** One asset: position, the order still waiting to fill, and (ETH) the peak close since entry. */
interface AssetView {
  held: boolean;
  entered: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  peak: bigint;
}

const views = new Map<string, AssetView>();

/** Stdin split on "\n" only. A trailing "\r" stays in the line. A last line with no newline is yielded too. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): { action: 'hold' } | { action: 'buy'; pct: number } | { action: 'sell'; pct: number } {
  let c: { asset?: unknown; t?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof close !== 'string' || !PRICE.test(close)) return HOLD;

  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = { held: false, entered: false, pending: null, peak: 0n }));

  // Previous line's order filled at this open only when this candle is the very next step.
  if (v.pending !== null && (t as number) === v.pending.t + STEP_MS) {
    v.held = v.pending.side === 'buy';
    if (v.pending.side === 'buy') v.entered = true;
    else v.peak = 0n;
  }
  v.pending = null;

  if (asset !== 'ETH') {
    if (v.held) {
      v.pending = { side: 'sell', t: t as number };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Still flat: keep bidding all-in until one buy actually fills. A rejected buy (no next candle) is retried.
  if (!v.entered) {
    v.pending = { side: 'buy', t: t as number };
    return { action: 'buy', pct: 100 };
  }

  if (v.held) {
    const k = BigInt(close);
    if (k > v.peak) v.peak = k;
    // close < peak * 0.96, compared in integers so no float touches a price.
    if (v.peak > 0n && k * STOP_DEN < v.peak * STOP_NUM) {
      v.pending = { side: 'sell', t: t as number };
      return { action: 'sell', pct: 100 };
    }
  }

  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
