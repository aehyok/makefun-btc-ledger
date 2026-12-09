// ETH against BTC, one decision per candle. Buy the whole book on the first ETH candle whose
// order can fill, then hold. The trail is still 4%: sell 100% when a close is strictly under
// 96% of the peak close. SOL and RAY are never bought; a position in either is flattened.
//
// Peak tracking: the peak is the highest close while the ETH position is held, starting with
// the fill candle (the signal candle that sent the buy is not included, because the position
// did not exist yet). Each held candle raises the peak to this close first, then tests the
// trail, so a new high cannot stop out on the same bar. A filled sell clears the peak.
// There is no second ETH entry after the buy fills.
//
// Fills follow the house rule, as the momentum baseline tracks them: an order sent on a line
// fills only when that asset's next line closes exactly 15 minutes later. A later line means
// the order was rejected and the position did not change.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line each way, nothing else.
// Lines are split on "\n" alone. Every line is answered, an empty or unreadable one with hold.

const STEP_MS = 15 * 60_000;
/** 4% trail, kept as 96/100 so the comparison stays exact. */
const TRAIL_KEEP_NUM = 96n;
const TRAIL_KEEP_DEN = 100n;
const HOLD = { action: 'hold' } as const;
const PRICE = /^(0|[1-9][0-9]{0,19})$/;
const ASSET = /^(?!BTC$)[A-Z0-9]{1,20}$/;

/** One asset: position, the order still waiting to fill, and (ETH) the peak close since the fill. */
interface AssetView {
  held: boolean;
  entered: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  peak: bigint;
}

interface Candle {
  asset: string;
  t: number;
  close: string;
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

/**
 * A candle the bot can act on, or null when the line must be answered hold with no state change.
 * Rejects non-objects (including arrays), a non-asset name, a price that is not a canonical
 * integer string, and a timestamp whose next step would leave the safe-integer range: the fill
 * check is `t + 15 minutes`, and a rounded sum could mark a fill that did not happen.
 */
function readCandle(line: string): Candle | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rec = parsed as { asset?: unknown; t?: unknown; close?: unknown };
  const { asset, t, close } = rec;
  if (typeof asset !== 'string' || !ASSET.test(asset)) return null;
  if (!Number.isSafeInteger(t) || (t as number) > Number.MAX_SAFE_INTEGER - STEP_MS) return null;
  if (typeof close !== 'string' || !PRICE.test(close)) return null;
  return { asset, t: t as number, close };
}

/**
 * Raise the peak to this close, then report whether the 4% trail is broken.
 * `close * 100 < peak * 96` is `close < peak * 0.96` with no float on the price.
 */
function trailBroken(v: AssetView, close: string): boolean {
  const k = BigInt(close);
  if (k > v.peak) v.peak = k;
  return v.peak > 0n && k * TRAIL_KEEP_DEN < v.peak * TRAIL_KEEP_NUM;
}

function decide(line: string): { action: 'hold' } | { action: 'buy'; pct: number } | { action: 'sell'; pct: number } {
  const candle = readCandle(line);
  if (candle === null) return HOLD;
  const { asset, t, close } = candle;

  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = { held: false, entered: false, pending: null, peak: 0n }));

  // Previous line's order filled at this open only when this candle is the very next step.
  if (v.pending !== null && t === v.pending.t + STEP_MS) {
    v.held = v.pending.side === 'buy';
    if (v.pending.side === 'buy') v.entered = true;
    else v.peak = 0n;
  }
  v.pending = null;

  if (asset !== 'ETH') {
    if (v.held) {
      v.pending = { side: 'sell', t };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Still flat: keep bidding all-in until one buy actually fills. A rejected buy (no next candle) is retried.
  if (!v.entered) {
    v.pending = { side: 'buy', t };
    return { action: 'buy', pct: 100 };
  }

  if (v.held && trailBroken(v, close)) {
    v.pending = { side: 'sell', t };
    return { action: 'sell', pct: 100 };
  }

  return HOLD;
}

for await (const line of stdinLines()) {
  let out: string;
  try {
    out = JSON.stringify(decide(line));
  } catch {
    // A thrown decision would desync the lockstep and fail the run. Hold, and leave state as decide left it.
    out = '{"action":"hold"}';
  }
  if (!process.stdout.write(`${out}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
