/**
 * Anki v3 Load Balancer, Easy Days, Sibling Dispersal & Rescheduler
 * Parity with `rslib/src/scheduler/fsrs/{load_balancer.rs, rescheduler.rs}`.
 */

import { constrainedFuzzBounds, deterministicFuzzFactor, withReviewFuzz } from "./fuzz";

export const MAX_LOAD_BALANCE_INTERVAL = 90;
export const MINIMUM_EASY_DAY_MODIFIER = 0.0001;

// Offsets [-5, -4, -3, -2, -1, 0, +1, +2, +3, +4, +5]
const SIBLING_DISPERSAL_WEIGHTS: readonly number[] = [
  1.0, 0.8, 0.6, 0.4, 0.2, 1e-6, 0.2, 0.4, 0.6, 0.8, 1.0,
] as const;

export interface LoadBalancerInterval {
  targetInterval: number;
  reviewCount: number;
  siblingModifier?: number;
  easyDaysModifier?: number;
}

export interface RescheduleIntervalParams {
  interval: number;
  minimumInterval: number;
  maximumInterval: number;
  daysElapsed: number;
  today: number;
  dueCountsByDay: ReadonlyMap<number, number> | Record<number, number>;
  dueToday?: number;
  reviewedToday?: number;
  easyDaysPercentages?: readonly number[];
  todayWeekday?: number;
  siblingDays?: ReadonlySet<number> | readonly number[];
  fuzzSeed: bigint | number | null | undefined;
}

/**
 * Selects a target interval from candidate days using inverse-load weighting,
 * sibling dispersal, Easy Days modifiers, and deterministic seed sampling.
 * Parity with `load_balancer.rs::select_weighted_interval`.
 */
export function selectWeightedInterval(
  intervals: readonly LoadBalancerInterval[],
  fuzzSeed: bigint | number | null | undefined,
): number | null {
  if (fuzzSeed == null || intervals.length === 0) {
    return null;
  }

  const weights = new Array<number>(intervals.length);
  let totalWeight = 0;

  for (let i = 0; i < intervals.length; i++) {
    const item = intervals[i]!;
    const siblingMod = item.siblingModifier ?? 1.0;
    const easyDaysMod = item.easyDaysModifier ?? 1.0;

    const baseWeight =
      item.reviewCount <= 0
        ? 1.0
        : Math.pow(1 / item.reviewCount, 2.15) *
          Math.pow(1 / Math.max(1, item.targetInterval), 3);

    const w = Math.max(0, baseWeight * siblingMod * easyDaysMod);
    weights[i] = w;
    totalWeight += w;
  }

  const u = deterministicFuzzFactor(fuzzSeed);

  if (totalWeight <= 0 || !Number.isFinite(totalWeight)) {
    const idx = Math.min(intervals.length - 1, Math.floor(u * intervals.length));
    return intervals[idx]!.targetInterval;
  }

  const target = u * totalWeight;
  let cumulative = 0;
  for (let i = 0; i < intervals.length; i++) {
    cumulative += weights[i]!;
    if (cumulative >= target) {
      return intervals[i]!.targetInterval;
    }
  }

  return intervals[intervals.length - 1]!.targetInterval;
}

/**
 * Computes Easy Days load-balancer modifiers for a list of candidate days.
 * `easyDaysPercentages` is a 7-element Mon..Sun array (0 = Minimum, 0.5 = Reduced, 1 = Normal).
 * Parity with `load_balancer.rs::calculate_easy_days_modifiers`.
 */
export function calculateEasyDaysModifiers(
  easyDaysPercentages: readonly number[],
  weekdays: readonly number[],
  reviewCounts: readonly number[],
): number[] {
  const n = Math.min(weekdays.length, reviewCounts.length);
  if (n === 0) return [];

  const pcts = new Array<number>(n);
  let totalCounts = 0;
  let totalPercents = 0;

  for (let i = 0; i < n; i++) {
    const wd = ((weekdays[i]! % 7) + 7) % 7;
    const rawPct = easyDaysPercentages[wd] ?? 1.0;
    const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(1, rawPct)) : 1.0;
    pcts[i] = pct;
    totalCounts += Math.max(0, reviewCounts[i]!);
    totalPercents += pct <= 0 ? MINIMUM_EASY_DAY_MODIFIER : pct;
  }

  const modifiers = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const pct = pcts[i]!;
    const count = Math.max(0, reviewCounts[i]!);

    if (pct <= 0) {
      modifiers[i] = MINIMUM_EASY_DAY_MODIFIER;
    } else if (pct >= 1) {
      modifiers[i] = 1.0;
    } else {
      const otherPercents = totalPercents - pct;
      const otherCounts = totalCounts - count;
      if (otherPercents > 0 && count / pct > otherCounts / otherPercents) {
        modifiers[i] = MINIMUM_EASY_DAY_MODIFIER;
      } else {
        modifiers[i] = 1.0;
      }
    }
  }

  return modifiers;
}

/**
 * Computes sibling dispersal modifiers across inclusive day range `[beforeDays, afterDays]`.
 * Suppresses exact sibling day to 1e-6 and tapers linearly across +/-5 days.
 */
export function calculateSiblingModifiers(
  siblingDays: ReadonlySet<number> | readonly number[],
  beforeDays: number,
  afterDays: number,
): number[] {
  if (afterDays < beforeDays) return [];

  const siblings: number[] = Array.isArray(siblingDays)
    ? siblingDays
    : Array.from(siblingDays);
  const len = afterDays - beforeDays + 1;
  const modifiers = new Array<number>(len).fill(1.0);

  if (siblings.length === 0) {
    return modifiers;
  }

  for (let i = 0; i < len; i++) {
    const day = beforeDays + i;
    let mod = 1.0;
    for (let s = 0; s < siblings.length; s++) {
      const offset = day - siblings[s]!;
      if (offset >= -5 && offset <= 5) {
        mod *= SIBLING_DISPERSAL_WEIGHTS[offset + 5]!;
      }
    }
    modifiers[i] = mod;
  }

  return modifiers;
}

function getDueCount(
  dueCountsByDay: ReadonlyMap<number, number> | Record<number, number>,
  day: number,
): number {
  if (dueCountsByDay instanceof Map) {
    return dueCountsByDay.get(day) ?? 0;
  }
  const record = dueCountsByDay as Record<number, number>;
  const val = record[day];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

/**
 * Computes a load-balanced rescheduled interval within Anki v3 fuzz bounds.
 * Returns `null` if the card is already overdue (`afterDays < daysElapsed`).
 * Never schedules into the past (`ivl >= daysElapsed`).
 * Parity with `rescheduler.rs`.
 */
export function rescheduleInterval(params: RescheduleIntervalParams): number | null {
  const [beforeDays, afterDays] = constrainedFuzzBounds(
    params.interval,
    params.minimumInterval,
    params.maximumInterval,
  );

  // Never reschedule overdue cards
  if (afterDays < params.daysElapsed) {
    return null;
  }

  // Never move a card into the past
  const effectiveBefore = Math.max(beforeDays, params.daysElapsed);
  if (effectiveBefore > afterDays) {
    return null;
  }

  if (params.fuzzSeed == null) {
    return withReviewFuzz(null, params.interval, effectiveBefore, afterDays);
  }

  if (effectiveBefore === afterDays) {
    return effectiveBefore;
  }

  const count = afterDays - effectiveBefore + 1;
  const reviewCounts = new Array<number>(count);
  const weekdays = new Array<number>(count);
  const todayWeekday = params.todayWeekday ?? 0;

  for (let i = 0; i < count; i++) {
    const ivl = effectiveBefore + i;
    const dayOffset = ivl - params.daysElapsed;
    const targetDay = params.today + dayOffset;

    let rc = getDueCount(params.dueCountsByDay, targetDay);
    if (dayOffset === 0 && (params.dueToday != null || params.reviewedToday != null)) {
      rc = (params.dueToday ?? rc) + (params.reviewedToday ?? 0);
    }
    reviewCounts[i] = Math.max(0, rc);
    weekdays[i] = (((todayWeekday + dayOffset) % 7) + 7) % 7;
  }

  const easyDaysMods =
    params.easyDaysPercentages && params.easyDaysPercentages.length === 7
      ? calculateEasyDaysModifiers(params.easyDaysPercentages, weekdays, reviewCounts)
      : null;

  const firstTargetDay = params.today + (effectiveBefore - params.daysElapsed);
  const lastTargetDay = params.today + (afterDays - params.daysElapsed);
  const siblingMods = params.siblingDays
    ? calculateSiblingModifiers(params.siblingDays, firstTargetDay, lastTargetDay)
    : null;

  const candidates: LoadBalancerInterval[] = new Array(count);
  for (let i = 0; i < count; i++) {
    candidates[i] = {
      targetInterval: effectiveBefore + i,
      reviewCount: reviewCounts[i]!,
      easyDaysModifier: easyDaysMods ? easyDaysMods[i]! : 1.0,
      siblingModifier: siblingMods ? siblingMods[i]! : 1.0,
    };
  }

  return selectWeightedInterval(candidates, params.fuzzSeed);
}
