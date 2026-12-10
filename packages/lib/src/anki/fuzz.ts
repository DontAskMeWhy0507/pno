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
const SPLITMIX_GAMMA = BigInt("0x9e3779b97f4a7c15");
const SPLITMIX_M1 = BigInt("0xbf58476d1ce4e5b9");
const SPLITMIX_M2 = BigInt("0x94d049bb133111eb");
const SHIFT_11 = BigInt(11);
const SHIFT_27 = BigInt(27);
const SHIFT_30 = BigInt(30);
const SHIFT_31 = BigInt(31);
const ZERO_BI = BigInt(0);
const TWO_POW_53 = 9007199254740992; // 2^53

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

function splitMix64(state: bigint): bigint {
  let z = (state + SPLITMIX_GAMMA) & MASK_64;
  z = ((z ^ (z >> SHIFT_30)) * SPLITMIX_M1) & MASK_64;
  z = ((z ^ (z >> SHIFT_27)) * SPLITMIX_M2) & MASK_64;
  return (z ^ (z >> SHIFT_31)) & MASK_64;
}

/**
 * Produces a deterministic uniform float in [0, 1) from an arbitrary seed.
 */
export function deterministicFuzzFactor(seed: bigint | number | string): number {
  const mixed = splitMix64(seedToUint64(seed));
  return Number(mixed >> SHIFT_11) / TWO_POW_53;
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
 * Applies bounded deterministic intraday learning fuzz matching `answering/learning.rs`.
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
  const factor = deterministicFuzzFactor(seed);
  return secs + Math.floor(factor * maxExtra);
}
