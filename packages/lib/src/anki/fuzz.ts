/**
 * Anki v3 Continuous Cumulative Fuzzing & Deterministic PRNG
 * Parity with `rslib/src/scheduler/states/fuzz.rs` and `answering/learning.rs`.
 */

export interface FuzzRange {
  readonly start: number;
  readonly end: number;
  readonly factor: number;
}

export const FUZZ_RANGES: ReadonlyArray<FuzzRange> = [
  { start: 2.5, end: 7.0, factor: 0.15 },
  { start: 7.0, end: 20.0, factor: 0.1 },
  { start: 20.0, end: Infinity, factor: 0.05 },
] as const;

const FNV_OFFSET_BASIS_64 = BigInt("0xcbf29ce484222325");
const FNV_PRIME_64 = BigInt("0x100000001b3");
const MASK_64 = BigInt("0xffffffffffffffff");
const MASK_32 = BigInt("0xffffffff");
const TWO_POW_32 = BigInt("0x100000000");
const PCG_MUL = BigInt("0x5851f42d4c957f2d");
const PCG_INC = BigInt("0xa17654e46fbe17f3");
const SHIFT_18 = BigInt(18);
const SHIFT_27 = BigInt(27);
const SHIFT_32 = BigInt(32);
const SHIFT_59 = BigInt(59);
const ZERO_BI = BigInt(0);
const TWO_POW_23 = 8388608; // 2^23 (f32 mantissa precision)

const CHACHA_CONSTANTS = [
  0x61707865, 0x3320646e, 0x79622d32, 0x6b206574,
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function hashStringToUint64(input: string): bigint {
  let hash = FNV_OFFSET_BASIS_64;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    // Encode UTF-16 code units deterministically into bytes
    if (code < 0x80) {
      hash ^= BigInt(code);
      hash = (hash * FNV_PRIME_64) & MASK_64;
    } else if (code < 0x800) {
      hash ^= BigInt(0xc0 | (code >> 6));
      hash = (hash * FNV_PRIME_64) & MASK_64;
      hash ^= BigInt(0x80 | (code & 0x3f));
      hash = (hash * FNV_PRIME_64) & MASK_64;
    } else {
      hash ^= BigInt(0xe0 | (code >> 12));
      hash = (hash * FNV_PRIME_64) & MASK_64;
      hash ^= BigInt(0x80 | ((code >> 6) & 0x3f));
      hash = (hash * FNV_PRIME_64) & MASK_64;
      hash ^= BigInt(0x80 | (code & 0x3f));
      hash = (hash * FNV_PRIME_64) & MASK_64;
    }
  }
  return hash;
}

function seedToUint64(seed: bigint | number | string): bigint {
  if (typeof seed === "bigint") {
    return seed & MASK_64;
  }
  if (typeof seed === "number") {
    if (!Number.isFinite(seed)) return ZERO_BI;
    return BigInt(Math.trunc(seed)) & MASK_64;
  }
  return hashStringToUint64(seed);
}

function rotl32(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

function quarterRound(
  state: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
): void {
  state[a] = (state[a]! + state[b]!) >>> 0;
  state[d] = rotl32((state[d]! ^ state[a]!) >>> 0, 16);

  state[c] = (state[c]! + state[d]!) >>> 0;
  state[b] = rotl32((state[b]! ^ state[c]!) >>> 0, 12);

  state[a] = (state[a]! + state[b]!) >>> 0;
  state[d] = rotl32((state[d]! ^ state[a]!) >>> 0, 8);

  state[c] = (state[c]! + state[d]!) >>> 0;
  state[b] = rotl32((state[b]! ^ state[c]!) >>> 0, 7);
}

/**
 * Generates the first block (16 u32 words) of `rand::rngs::StdRng::seed_from_u64(seed)`
 * matching `rand = "0.10.x"` / `chacha20 = "0.10.2"` / `rand_core = "0.10.1"` used in Anki v3.
 */
function stdRngChaCha12Block0(seed: bigint | number | string): Uint32Array {
  let pcgState = seedToUint64(seed);
  const initial = new Uint32Array(16);
  initial[0] = CHACHA_CONSTANTS[0];
  initial[1] = CHACHA_CONSTANTS[1];
  initial[2] = CHACHA_CONSTANTS[2];
  initial[3] = CHACHA_CONSTANTS[3];

  // rand_core 0.10.1 SeedableRng::seed_from_u64 (pcg32 expansion, LE bytes)
  for (let i = 0; i < 8; i++) {
    pcgState = (pcgState * PCG_MUL + PCG_INC) & MASK_64;
    const xorshifted =
      Number((((pcgState >> SHIFT_18) ^ pcgState) >> SHIFT_27) & MASK_32) >>> 0;
    const rot = Number(pcgState >> SHIFT_59) & 31;
    initial[4 + i] =
      rot === 0
        ? xorshifted
        : ((xorshifted >>> rot) | (xorshifted << (32 - rot))) >>> 0;
  }
  // counter = 0, nonce/stream = 0 (indices 12..15 are already 0)

  const work = new Uint32Array(initial);
  // ChaCha12 = 6 double-rounds
  for (let r = 0; r < 6; r++) {
    quarterRound(work, 0, 4, 8, 12);
    quarterRound(work, 1, 5, 9, 13);
    quarterRound(work, 2, 6, 10, 14);
    quarterRound(work, 3, 7, 11, 15);

    quarterRound(work, 0, 5, 10, 15);
    quarterRound(work, 1, 6, 11, 12);
    quarterRound(work, 2, 7, 8, 13);
    quarterRound(work, 3, 4, 9, 14);
  }

  for (let i = 0; i < 16; i++) {
    work[i] = (work[i]! + initial[i]!) >>> 0;
  }
  return work;
}

/**
 * Produces the exact `f32` uniform float in `[0, 1)` returned by Anki's
 * `StdRng::seed_from_u64(seed).random_range(0.0_f32..1.0_f32)`.
 */
export function deterministicFuzzFactor(seed: bigint | number | string): number {
  const block0 = stdRngChaCha12Block0(seed);
  return (block0[0]! >>> 9) / TWO_POW_23;
}

/**
 * Computes Anki v3 continuous cumulative fuzz delta for an interval (in days).
 */
export function fuzzDelta(interval: number): number {
  if (interval < 2.5) {
    return 0;
  }
  let delta = 1.0;
  for (const range of FUZZ_RANGES) {
    delta += range.factor * Math.max(0, Math.min(interval, range.end) - range.start);
  }
  return delta;
}

/**
 * Unconstrained rounded [lower, upper] fuzz bounds for an interval (in days).
 */
export function fuzzBounds(interval: number): [number, number] {
  const delta = fuzzDelta(interval);
  return [Math.round(interval - delta), Math.round(interval + delta)];
}

/**
 * Returns constrained inclusive [lower, upper] fuzz bounds matching
 * `rslib/src/scheduler/states/fuzz.rs::constrained_fuzz_bounds`.
 */
export function constrainedFuzzBounds(
  interval: number,
  minimum: number,
  maximum: number,
): [number, number] {
  const minBound = Math.min(minimum, maximum);
  const clampedInterval = clamp(interval, minBound, maximum);
  const [rawLo, rawHi] = fuzzBounds(clampedInterval);
  const lo = clamp(rawLo, minBound, maximum);
  let hi = clamp(rawHi, minBound, maximum);

  // Ensure a fuzz range of at least 2 days when upper > 2 and room remains below max
  if (hi === lo && hi > 2 && hi < maximum) {
    hi = lo + 1;
  }

  return [lo, hi];
}

/**
 * Applies Anki v3 review interval fuzzing matching `with_review_fuzz`.
 * When `fuzzFactor` is null/undefined, returns the clamped rounded interval without fuzz.
 */
export function withReviewFuzz(
  fuzzFactor: number | null | undefined,
  interval: number,
  minimum: number,
  maximum: number,
): number {
  const minBound = Math.min(minimum, maximum);
  if (fuzzFactor == null || !Number.isFinite(fuzzFactor)) {
    return clamp(Math.round(interval), minBound, maximum);
  }

  const [lo, hi] = constrainedFuzzBounds(interval, minimum, maximum);
  const factor = Math.max(0, Math.min(1 - Number.EPSILON, fuzzFactor));
  const fuzzed = Math.floor(lo + factor * (hi - lo + 1));
  return clamp(fuzzed, lo, hi);
}

/**
 * Computes minimum review fuzz interval matching `fuzz.rs::minimum_review_fuzz_interval`.
 * Used by FSRS review scheduling and rescheduling to avoid collapsing intervals.
 */
export function minimumReviewFuzzInterval(
  interval: number,
  previousInterval: number,
  maximumInterval: number,
): number {
  const rounded = Math.round(interval);
  const [, upper] = constrainedFuzzBounds(interval, 1, maximumInterval);
  if (rounded > previousInterval) {
    return previousInterval + 1;
  }
  if (previousInterval <= upper) {
    return previousInterval;
  }
  return 0;
}

/**
 * Applies bounded deterministic intraday learning fuzz matching `answering/learning.rs`
 * and `rand 0.10.x` `UniformInt<u32>::sample_single_inclusive` (Canon's method).
 * Adds an integer offset in [0, floor(min(secs * 0.25, 300))) seconds.
 */
export function learningIvlWithFuzz(
  seed: bigint | number | null | undefined,
  secs: number,
): number {
  if (seed == null) {
    return secs;
  }
  const maxExtra = Math.floor(Math.min(secs * 0.25, 300));
  if (maxExtra <= 0) {
    return secs;
  }
  const block0 = stdRngChaCha12Block0(seed);
  const range = BigInt(maxExtra);
  const prod = BigInt(block0[0]!) * range;
  let result = Number(prod >> SHIFT_32);
  const lo = prod & MASK_32;
  const negRange = (TWO_POW_32 - range) & MASK_32;
  if (lo > negRange) {
    const prod2 = BigInt(block0[1]!) * range;
    const hi2 = prod2 >> SHIFT_32;
    if (lo + hi2 >= TWO_POW_32) {
      result += 1;
    }
  }
  return secs + result;
}
