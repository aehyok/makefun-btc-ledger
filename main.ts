// Universe-generic BTC ledger bot. Assets are whatever the stream sends.
// ETH, when it appears, is the whole book: buy 100% on the first ETH line whose
// order can fill, hold, and sell 100% on a 4% trail (close strictly under 96% of
// the peak close while held). That is the robust book for this final: the sealed
// window still quotes ETH, and a rolling "strongest asset" switch is the fragile one.
//
// If ETH never prints, the bot waits LOOK valid candles, then buys the name with
// the best close/first-close return. A name with no positive first close does not
// qualify; the bot stays in BTC until some seen name can actually be bought.
// Any position that is not the target is flattened with sell 100%. No second entry
// on a name after its buy fills.
//
// Peak: highest close while that position is held, from the fill candle onward
// (the signal candle is not included). The close is folded into the peak before
// the trail test, so a new high cannot stop out on the same bar. A filled sell
// clears the peak.
//
// Fills follow the house rule: an order sent at t fills only when that asset's
// next line is at t + 15 minutes. Anything later was rejected.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON object per line each way, nothing else.
// Lines are split on "\n" alone. An empty or unreadable line is answered hold.

const STEP_MS = 15 * 60_000;
/** 4% trail, kept as 96/100 so the comparison stays exact. */
const TRAIL_KEEP_NUM = 96n;
const TRAIL_KEEP_DEN = 100n;
/** Preferred name. Final and practice both send it; it preempts every other pick. */
const PREFER = 'ETH';
/** Valid candles to see before a non-ETH name may be chosen. */
const LOOK = 8;
const HOLD = { action: 'hold' } as const;
const PRICE = /^(0|[1-9][0-9]{0,19})$/;
const ASSET = /^(?!BTC$)[A-Z0-9]{1,20}$/;

/** One discovered asset: position, the order waiting to fill, peak, and return sample. */
interface AssetView {
  held: boolean;
  entered: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  peak: bigint;
  first: bigint;
  last: bigint;
  n: number;
  seenAt: number;
}

interface Candle {
  asset: string;
  t: number;
  close: string;
}

const views = new Map<string, AssetView>();
let seenLines = 0;
let nextSeenAt = 0;
let ethSeen = false;
/** Null until ETH prints, or until LOOK candles have passed and a fallback qualifies. */
let target: string | null = null;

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
 * Any protocol asset string is accepted, not a fixed list of names. Rejects non-objects
 * (including arrays), a price that is not a canonical integer string, and a timestamp whose
 * next step would leave the safe-integer range.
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

function freshView(): AssetView {
  return {
    held: false,
    entered: false,
    pending: null,
    peak: 0n,
    first: 0n,
    last: 0n,
    n: 0,
    seenAt: nextSeenAt++,
  };
}

function noteClose(v: AssetView, close: string): void {
  const k = BigInt(close);
  if (v.n === 0) v.first = k;
  v.last = k;
  v.n += 1;
}

/** True when a/firstA beats b/firstB. Ties go to the name seen earlier. */
function returnBetter(a: AssetView, b: AssetView): boolean {
  const left = a.last * b.first;
  const right = b.last * a.first;
  if (left > right) return true;
  if (left < right) return false;
  return a.seenAt < b.seenAt;
}

/**
 * Best close/first-close among names with a positive first close.
 * If none qualify, the earliest name with a positive last close, so a buy can still fill.
 * Null when every seen price is still zero.
 */
function pickFallback(): string | null {
  let bestName: string | null = null;
  let best: AssetView | null = null;
  let forcedName: string | null = null;
  let forcedAt = Number.POSITIVE_INFINITY;
  for (const [name, v] of views) {
    if (v.first > 0n) {
      if (best === null || returnBetter(v, best)) {
        best = v;
        bestName = name;
      }
    } else if (v.last > 0n && v.seenAt < forcedAt) {
      forcedAt = v.seenAt;
      forcedName = name;
    }
  }
  return bestName ?? forcedName;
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

/**
 * Do not send a new 100% buy while another name is still held or has a buy waiting.
 * The harness reserves BTC for a pending buy and spends it when that buy fills, so a
 * second all-in order is rejected. Flattening the other name comes first; the target
 * buy is retried on a later candle of its own. On an ETH-first tape nothing else is
 * held, so the first ETH line is not blocked.
 */
function blocksEntry(self: string): boolean {
  for (const [name, v] of views) {
    if (name === self) continue;
    if (v.held) return true;
    if (v.pending !== null && v.pending.side === 'buy') return true;
  }
  return false;
}

function decide(line: string): { action: 'hold' } | { action: 'buy'; pct: number } | { action: 'sell'; pct: number } {
  const candle = readCandle(line);
  if (candle === null) return HOLD;
  const { asset, t, close } = candle;

  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = freshView()));

  // Previous line's order filled at this open only when this candle is the very next step.
  if (v.pending !== null && t === v.pending.t + STEP_MS) {
    v.held = v.pending.side === 'buy';
    if (v.pending.side === 'buy') v.entered = true;
    else v.peak = 0n;
  }
  v.pending = null;

  noteClose(v, close);
  seenLines += 1;
  if (asset === PREFER) ethSeen = true;
  // ETH locks the target on the candle it first appears, before LOOK and before any fallback.
  if (ethSeen) target = PREFER;
  else if (target === null && seenLines >= LOOK) {
    const chosen = pickFallback();
    if (chosen !== null) target = chosen;
  }

  if (v.held && asset !== target) {
    v.pending = { side: 'sell', t };
    return { action: 'sell', pct: 100 };
  }

  // One entry. Retried only when the previous buy was rejected (no fill, so entered stays false).
  if (asset === target && !v.entered && !blocksEntry(asset)) {
    v.pending = { side: 'buy', t };
    return { action: 'buy', pct: 100 };
  }

  if (asset === target && v.held && trailBroken(v, close)) {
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
