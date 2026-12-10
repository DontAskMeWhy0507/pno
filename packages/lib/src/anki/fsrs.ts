/**
 * FSRS-6 Core Scheduler Math & Revlog Replay
 * Parity with Anki v3 (`fsrs = "6.6.2"` and `rslib/src/scheduler/fsrs/memory_state.rs`).
 */

export const FSRS6_DEFAULT_PARAMETERS: readonly number[] = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
  0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658,
  0.1542,
] as const;

export const FSRS6_DEFAULT_DECAY = 0.1542;
export const FSRS5_DEFAULT_DECAY = 0.5;
export const FSRS_S_MIN = 0.001;

export interface FsrsMemoryState {
  stability: number;
  difficulty: number;
}

export interface FsrsItemState {
  memory: FsrsMemoryState;
  interval: number;
}

export interface FsrsNextStates {
  again: FsrsItemState;
  hard: FsrsItemState;
  good: FsrsItemState;
  easy: FsrsItemState;
}

export type FsrsRevlogKind =
  | "Learning"
  | "Review"
  | "Relearning"
  | "Filtered"
  | "Manual"
  | "Rescheduled"
  | "Reset";

export interface FsrsRevlogEntry {
  rating: 1 | 2 | 3 | 4;
  kind: FsrsRevlogKind;
  reviewedAt: Date;
  interval: number;
  easeFactor: number;
}

export interface ReplayRevlogOptions {
  weights?: readonly number[];
  historicalRetention?: number;
  rolloverHour?: number;
  timezoneOffsetMinutes?: number;
  ignoreRevlogsBefore?: Date | string | null;
  fallbackCard?: {
    interval: number;
    easeFactor: number;
    cardType: "New" | "Learning" | "Review" | "Relearning";
  } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Resolves 0, 17 (FSRS-4.5), 19 (FSRS-5), or 21 (FSRS-6) weights into a 21-element vector.
 */
export function resolveFsrsWeights(weights?: readonly number[]): readonly number[] {
  if (!weights || weights.length === 0) {
    return FSRS6_DEFAULT_PARAMETERS;
  }
  if (weights.length >= 21) {
    return weights;
  }
  if (weights.length === 19) {
    return [...weights, 0, FSRS5_DEFAULT_DECAY];
  }
  if (weights.length === 17) {
    return [...weights, 0, 0, 0, FSRS5_DEFAULT_DECAY];
  }
  return FSRS6_DEFAULT_PARAMETERS;
}

export function getFsrsDecay(weights?: readonly number[]): number {
  if (!weights || weights.length === 0) {
    return FSRS6_DEFAULT_DECAY;
  }
  if (weights.length < 21) {
    return FSRS5_DEFAULT_DECAY;
  }
  const decay = weights[20];
  return typeof decay === "number" && Number.isFinite(decay) && decay > 0
    ? decay
    : FSRS6_DEFAULT_DECAY;
}

export function computeFsrsFactor(decay: number): number {
  return Math.pow(0.9, -1 / decay) - 1;
}

/**
 * FSRS-6 power-law forgetting curve R(t, S) = (1 + factor * t / S)^(-decay).
 * Satisfies R(0, S) = 1.0 and R(S, S) = 0.9.
 */
export function forgettingCurve(
  elapsedDays: number,
  stability: number,
  decay: number = FSRS6_DEFAULT_DECAY,
): number {
  const safeS = Math.max(FSRS_S_MIN, stability);
  const safeT = Math.max(0, elapsedDays);
  const factor = computeFsrsFactor(decay);
  return Math.pow(1 + (factor * safeT) / safeS, -decay);
}

/**
 * Inverse forgetting curve: computes exact floating-point interval (in days)
 * where retrievability equals `desiredRetention`.
 */
export function nextInterval(
  stability: number,
  desiredRetention: number,
  decay: number = FSRS6_DEFAULT_DECAY,
): number {
  const safeS = Math.max(FSRS_S_MIN, stability);
  const safeR = clamp(desiredRetention, 0.01, 0.9999);
  const factor = computeFsrsFactor(decay);
  return (safeS / factor) * (Math.pow(safeR, -1 / decay) - 1);
}

function initStability(rating: 1 | 2 | 3 | 4, w: readonly number[]): number {
  return Math.max(FSRS_S_MIN, w[rating - 1]!);
}

function initDifficulty(rating: 1 | 2 | 3 | 4, w: readonly number[]): number {
  return clamp(w[4]! - Math.exp(w[5]! * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(
  difficulty: number,
  rating: 1 | 2 | 3 | 4,
  w: readonly number[],
): number {
  const deltaD = -w[6]! * (rating - 3);
  const dNext = difficulty + deltaD * ((10 - difficulty) / 9);
  const d0Easy = initDifficulty(4, w);
  return clamp(w[7]! * d0Easy + (1 - w[7]!) * dNext, 1, 10);
}

function shortTermStability(
  stability: number,
  rating: 1 | 2 | 3 | 4,
  w: readonly number[],
): number {
  const safeS = Math.max(FSRS_S_MIN, stability);
  let sInc = Math.exp(w[17]! * (rating - 3 + w[18]!)) * Math.pow(safeS, -w[19]!);
  if (rating >= 3) {
    sInc = Math.max(1.0, sInc);
  }
  return Math.max(FSRS_S_MIN, safeS * sInc);
}

function nextRecallStability(
  difficulty: number,
  stability: number,
  retrievability: number,
  rating: 2 | 3 | 4,
  w: readonly number[],
): number {
  const safeS = Math.max(FSRS_S_MIN, stability);
  const hardPenalty = rating === 2 ? w[15]! : 1;
  const easyBonus = rating === 4 ? w[16]! : 1;
  const sNew =
    safeS *
    (1 +
      Math.exp(w[8]!) *
        (11 - difficulty) *
        Math.pow(safeS, -w[9]!) *
        (Math.exp(w[10]! * (1 - retrievability)) - 1) *
        hardPenalty *
        easyBonus);
  return Math.max(FSRS_S_MIN, sNew);
}

function nextForgetStability(
  difficulty: number,
  stability: number,
  retrievability: number,
  w: readonly number[],
): number {
  const safeS = Math.max(FSRS_S_MIN, stability);
  const sFail =
    w[11]! *
    Math.pow(difficulty, -w[12]!) *
    (Math.pow(safeS + 1, w[13]!) - 1) *
    Math.exp(w[14]! * (1 - retrievability));
  const sMax = safeS / Math.exp(w[17]! * w[18]!);
  return Math.max(FSRS_S_MIN, Math.min(sFail, sMax));
}

/**
 * Computes next FSRS-6 memory states and intervals for all 4 ratings.
 */
export function nextStates(
  memoryState: FsrsMemoryState | null,
  desiredRetention: number,
  elapsedDays: number,
  weights?: readonly number[],
): FsrsNextStates {
  const w = resolveFsrsWeights(weights);
  const decay = getFsrsDecay(weights);

  const buildItem = (stability: number, difficulty: number): FsrsItemState => ({
    memory: { stability, difficulty },
    interval: nextInterval(stability, desiredRetention, decay),
  });

  if (memoryState == null) {
    return {
      again: buildItem(initStability(1, w), initDifficulty(1, w)),
      hard: buildItem(initStability(2, w), initDifficulty(2, w)),
      good: buildItem(initStability(3, w), initDifficulty(3, w)),
      easy: buildItem(initStability(4, w), initDifficulty(4, w)),
    };
  }

  const s = Math.max(FSRS_S_MIN, memoryState.stability);
  const d = clamp(memoryState.difficulty, 1, 10);

  if (elapsedDays <= 0) {
    return {
      again: buildItem(shortTermStability(s, 1, w), nextDifficulty(d, 1, w)),
      hard: buildItem(shortTermStability(s, 2, w), nextDifficulty(d, 2, w)),
      good: buildItem(shortTermStability(s, 3, w), nextDifficulty(d, 3, w)),
      easy: buildItem(shortTermStability(s, 4, w), nextDifficulty(d, 4, w)),
    };
  }

  const r = forgettingCurve(elapsedDays, s, decay);
  return {
    again: buildItem(nextForgetStability(d, s, r, w), nextDifficulty(d, 1, w)),
    hard: buildItem(nextRecallStability(d, s, r, 2, w), nextDifficulty(d, 2, w)),
    good: buildItem(nextRecallStability(d, s, r, 3, w), nextDifficulty(d, 3, w)),
    easy: buildItem(nextRecallStability(d, s, r, 4, w), nextDifficulty(d, 4, w)),
  };
}

/**
 * Infers an FSRS memory state from SM-2 ease factor (float, e.g. 2.5 or 1.3),
 * scheduled interval (in days), and assumed historical retention.
 * Parity with `rslib/src/scheduler/fsrs/memory_state.rs::memory_state_from_sm2`.
 */
export function memoryStateFromSm2(
  easeFactor: number,
  interval: number,
  historicalRetention: number,
  weights?: readonly number[],
): FsrsMemoryState {
  const w = resolveFsrsWeights(weights);
  const decay = getFsrsDecay(weights);
  const factor = computeFsrsFactor(decay);
  const safeR = clamp(historicalRetention, 0.01, 0.9999);
  const safeIvl = Math.max(interval, FSRS_S_MIN);

  const stability = Math.max(
    FSRS_S_MIN,
    (safeIvl * factor) / (Math.pow(safeR, -1 / decay) - 1),
  );

  const denom =
    Math.exp(w[8]!) *
    Math.pow(stability, -w[9]!) *
    (Math.exp((1 - safeR) * w[10]!) - 1);

  const rawDifficulty =
    denom > 0 ? 11 - (easeFactor - 1) / denom : initDifficulty(3, w);
  const difficulty = clamp(rawDifficulty, 1, 10);

  return { stability, difficulty };
}

/**
 * Encodes FSRS difficulty (1..10) into Anki's revlog easeFactor range (100..1100).
 */
export function encodeFsrsDifficultyToEaseFactor(difficulty: number): number {
  const d = clamp(difficulty, 1, 10);
  return Math.round((((d - 1) / 9) + 0.1) * 1000);
}

/**
 * Decodes Anki's revlog easeFactor (100..1100) back to FSRS difficulty (1..10).
 */
export function decodeFsrsDifficultyFromEaseFactor(easeFactor: number): number {
  return clamp(((easeFactor / 1000) - 0.1) * 9 + 1, 1, 10);
}

function getLocalAnkiDayIndex(
  date: Date,
  rolloverHour: number,
  timezoneOffsetMinutes?: number,
): number {
  const offsetMin =
    typeof timezoneOffsetMinutes === "number" && Number.isFinite(timezoneOffsetMinutes)
      ? timezoneOffsetMinutes
      : date.getTimezoneOffset();
  const offsetMs = offsetMin * MINUTE_MS;
  const shifted = new Date(date.getTime() - offsetMs);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();

  const startLocalUtcMs = Date.UTC(year, month, day, rolloverHour, 0, 0, 0);
  const adjustedLocalUtcMs =
    hour < rolloverHour ? startLocalUtcMs - DAY_MS : startLocalUtcMs;

  return Math.floor(adjustedLocalUtcMs / DAY_MS);
}

function parseIgnoreBeforeMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function pickRatingState(
  states: FsrsNextStates,
  rating: 1 | 2 | 3 | 4,
): FsrsItemState {
  switch (rating) {
    case 1:
      return states.again;
    case 2:
      return states.hard;
    case 3:
      return states.good;
    case 4:
      return states.easy;
  }
}

/**
 * Replays chronological review logs to reconstruct a card's current FSRS-6 memory state.
 * Skips Filtered, Manual, and Rescheduled entries; respects Reset and ignoreRevlogsBefore.
 */
export function replayRevlogToMemoryState(
  revlogs: readonly FsrsRevlogEntry[],
  options?: ReplayRevlogOptions,
): FsrsMemoryState | null {
  const weights = options?.weights;
  const resolvedWeights = resolveFsrsWeights(weights);
  const decay = getFsrsDecay(weights);
  const historicalRetention = clamp(options?.historicalRetention ?? 0.9, 0.01, 0.9999);
  const rolloverHour = options?.rolloverHour ?? 4;
  const tzOffset = options?.timezoneOffsetMinutes;
  const ignoreBeforeMs = parseIgnoreBeforeMs(options?.ignoreRevlogsBefore);

  // Copy and sort chronologically
  const sorted = [...revlogs].sort(
    (a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime(),
  );

  // Filter out logs prior to ignoreRevlogsBefore
  const filtered =
    ignoreBeforeMs != null
      ? sorted.filter((entry) => entry.reviewedAt.getTime() >= ignoreBeforeMs)
      : sorted;

  // Find the last Reset boundary
  let startIdx = 0;
  for (let i = filtered.length - 1; i >= 0; i--) {
    if (filtered[i]!.kind === "Reset") {
      startIdx = i + 1;
      break;
    }
  }

  // Keep only scheduling review kinds (skip Filtered, Manual, Rescheduled)
  const schedulingLogs: FsrsRevlogEntry[] = [];
  for (let i = startIdx; i < filtered.length; i++) {
    const entry = filtered[i]!;
    if (
      entry.kind === "Learning" ||
      entry.kind === "Review" ||
      entry.kind === "Relearning"
    ) {
      schedulingLogs.push(entry);
    }
  }

  if (schedulingLogs.length === 0) {
    const fb = options?.fallbackCard;
    if (
      fb &&
      (fb.cardType === "Review" || fb.cardType === "Relearning") &&
      fb.interval > 0
    ) {
      const easeFloat = fb.easeFactor > 10 ? fb.easeFactor / 1000 : fb.easeFactor;
      return memoryStateFromSm2(
        Math.max(1.3, easeFloat),
        fb.interval,
        historicalRetention,
        resolvedWeights,
      );
    }
    return null;
  }

  let state: FsrsMemoryState | null = null;
  let prevDayIndex: number | null = null;
  let replayStart = 0;

  // If history is truncated (starts with Review/Relearning instead of Learning),
  // infer starting memory state from the first entry's interval/easeFactor.
  const first = schedulingLogs[0]!;
  if (first.kind === "Review" || first.kind === "Relearning") {
    const safeIvl = Math.max(1, first.interval);
    if (first.easeFactor >= 100 && first.easeFactor <= 1100) {
      const factor = computeFsrsFactor(decay);
      const stability = Math.max(
        FSRS_S_MIN,
        (safeIvl * factor) / (Math.pow(historicalRetention, -1 / decay) - 1),
      );
      const difficulty = decodeFsrsDifficultyFromEaseFactor(first.easeFactor);
      state = { stability, difficulty };
    } else {
      const easeFloat =
        first.easeFactor > 10 ? first.easeFactor / 1000 : first.easeFactor;
      state = memoryStateFromSm2(
        Math.max(1.3, easeFloat),
        safeIvl,
        historicalRetention,
        resolvedWeights,
      );
    }
    prevDayIndex = getLocalAnkiDayIndex(first.reviewedAt, rolloverHour, tzOffset);
    replayStart = 1;
  }

  for (let i = replayStart; i < schedulingLogs.length; i++) {
    const entry = schedulingLogs[i]!;
    const dayIdx = getLocalAnkiDayIndex(entry.reviewedAt, rolloverHour, tzOffset);
    const deltaT = prevDayIndex == null ? 0 : Math.max(0, dayIdx - prevDayIndex);
    const states = nextStates(state, historicalRetention, deltaT, resolvedWeights);
    state = pickRatingState(states, entry.rating).memory;
    prevDayIndex = dayIdx;
  }

  return state;
}
