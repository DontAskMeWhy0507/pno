import {
  FSRS6_DEFAULT_PARAMETERS,
  type FsrsMemoryState,
  getFsrsDecay,
  memoryStateFromSm2,
  nextStates,
  resolveFsrsWeights,
} from "./fsrs";
import {
  deterministicFuzzFactor,
  learningIvlWithFuzz,
  minimumReviewFuzzInterval,
  withReviewFuzz,
} from "./fuzz";
import { MAX_LOAD_BALANCE_INTERVAL, rescheduleInterval } from "./load-balancer";

export type AnkiRating = 1 | 2 | 3 | 4; // 1: Again, 2: Hard, 3: Good, 4: Easy
export type AnkiQueue =
  | "New"
  | "Learning"
  | "Review"
  | "DayLearn"
  | "Suspended"
  | "UserBuried"
  | "SchedBuried"
  | "PreviewRepeat";
export type AnkiCardType = "New" | "Learning" | "Review" | "Relearning";
export type AnkiReviewKind =
  | "Learning"
  | "Review"
  | "Relearning"
  | "Filtered"
  | "Manual"
  | "Rescheduled";

export type AnkiNewGatherOrder =
  | "deck"
  | "deck_random_notes"
  | "lowest_position"
  | "highest_position"
  | "random_notes"
  | "random_cards"
  | "sequential"
  | "random";

export type AnkiNewSortOrder =
  | "gather"
  | "card_type"
  | "card_type_random"
  | "random_note_card_type"
  | "random";

export type AnkiNewInsertionOrder = "sequential" | "random";

export type AnkiReviewMix = "mix" | "after_reviews" | "before_reviews";

export type AnkiReviewSortOrder =
  | "due_asc"
  | "day_then_deck"
  | "deck_then_day"
  | "interval_asc"
  | "interval_desc"
  | "ease_asc"
  | "ease_desc"
  | "retrievability_asc"
  | "retrievability_desc"
  | "relative_overdueness"
  | "random"
  | "added"
  | "reverse_added";

export type AnkiLeechAction = "suspend" | "tag_only";
export type AnkiSchedulerAlgorithm = "sm2" | "fsrs";

export interface AnkiTodayLimitOverride {
  dayKey: string;
  newCardsPerDay?: number;
  maxReviewsPerDay?: number;
}

export interface AnkiDeckOptions {
  // Daily Limits
  newCardsPerDay: number;
  maxReviewsPerDay: number;
  todayOverride?: AnkiTodayLimitOverride | null;
  newCardsIgnoreReviewLimit: boolean;
  applyAllParentLimits: boolean;
  // New Cards
  learningStepsMinutes: number[];
  graduatingIntervalDays: number;
  easyIntervalDays: number;
  newCardGatherOrder: AnkiNewGatherOrder;
  newCardSortOrder: AnkiNewSortOrder;
  newCardInsertionOrder: AnkiNewInsertionOrder;
  // Lapses
  relearningStepsMinutes: number[];
  minimumLapseIntervalDays: number;
  leechThreshold: number;
  leechAction: AnkiLeechAction;
  // Display Order
  newMix: AnkiReviewMix;
  interdayLearnMix: AnkiReviewMix;
  reviewSortOrder: AnkiReviewSortOrder;
  // Burying
  buryNew: boolean;
  buryReviews: boolean;
  buryInterdayLearning: boolean;
  // Timer & Audio
  showTimer: boolean;
  capAnswerTimeSecs: number;
  disableAutoplay: boolean;
  // Advanced SM-2 & Scheduling
  maxIntervalDays: number;
  startingEaseFactor: number;
  easyIntervalBonus: number;
  intervalModifier: number;
  hardIntervalMultiplier: number;
  lapseNewIntervalMultiplier: number;
  rolloverHour: number;
  learnAheadMinutes: number;
  // FSRS & Load Balancer
  schedulerAlgorithm: AnkiSchedulerAlgorithm;
  fsrsWeights: number[];
  fsrsDesiredRetention: number;
  fsrsHistoricalRetention: number;
  fsrsEnableShortTermWithSteps: boolean;
  fsrsIgnoreRevlogsBefore: string | null;
  enableLoadBalancer: boolean;
  easyDaysPercentages: number[];
}

export interface CardScheduleState {
  queue: AnkiQueue;
  cardType?: AnkiCardType;
  step: number;        // Step index in learning/relearning steps
  interval: number;    // Days (0 if initial learning; >= 1 if Review or Relearning post-lapse interval)
  easeFactor: number;  // 2500 = 250%
  reps: number;
  lapses: number;
  due: Date;
  lastReviewedAt: Date | null;
  leeched?: boolean;
  reviewKind?: AnkiReviewKind;
  stability?: number | null;
  difficulty?: number | null;
  desiredRetention?: number | null;
  decay?: number | null;
}

export interface ScheduleConfig {
  learningStepsMinutes: number[];     // default: [1, 10]
  relearningStepsMinutes: number[];   // default: [10]
  graduatingIntervalDays: number;     // default: 1
  easyIntervalDays: number;           // default: 4
  startingEaseFactor: number;         // default: 2500
  minimumEaseFactor: number;          // default: 1300
  hardIntervalMultiplier: number;     // default: 1.2
  easyIntervalBonus: number;          // default: 1.3
  intervalModifier: number;           // default: 1.0 (Anki interval_multiplier)
  lapseNewIntervalMultiplier: number; // default: 0 (reset to minimumLapseIntervalDays, Anki default)
  minimumLapseIntervalDays: number;   // default: 1
  leechThreshold: number;             // default: 8 lapses
  leechAction: AnkiLeechAction;       // default: "suspend"
  maxIntervalDays: number;            // default: 36500 (100 years)
  newCardsPerDay: number;             // default: 20
  maxReviewsPerDay: number;           // default: 200
  learnAheadMinutes: number;          // default: 20 (Anki learn_ahead_secs = 1200)
  rolloverHour: number;               // default: 4 (4:00 AM next day cutoff)
  enableFuzz: boolean;                // default: true
  skipLearningFuzz?: boolean;         // internal: omit intraday fuzz for button labels / revlogs
  timezoneOffsetMinutes?: number;     // JS Date.getTimezoneOffset() (UTC - local, in minutes)
  fuzzFactor?: number | null;
  fuzzSeed?: bigint | number | string | null;
  schedulerAlgorithm?: AnkiSchedulerAlgorithm;
  fsrsWeights?: number[];
  fsrsDesiredRetention?: number;
  fsrsHistoricalRetention?: number;
  fsrsEnableShortTermWithSteps?: boolean;
  enableLoadBalancer?: boolean;
  easyDaysPercentages?: number[];
  loadBalancerDueCounts?: ReadonlyMap<number, number> | Record<number, number>;
  loadBalancerSiblingDays?: ReadonlySet<number> | readonly number[];
  loadBalancerTodayWeekday?: number;
  loadBalancerTodayDayIndex?: number;
  loadBalancerDueToday?: number;
  loadBalancerReviewedToday?: number;
}

export const DEFAULT_SCHEDULE_CONFIG: ScheduleConfig = {
  learningStepsMinutes: [1, 10],
  relearningStepsMinutes: [10],
  graduatingIntervalDays: 1,
  easyIntervalDays: 4,
  startingEaseFactor: 2500,
  minimumEaseFactor: 1300,
  hardIntervalMultiplier: 1.2,
  easyIntervalBonus: 1.3,
  intervalModifier: 1.0,
  lapseNewIntervalMultiplier: 0,
  minimumLapseIntervalDays: 1,
  leechThreshold: 8,
  leechAction: "suspend",
  maxIntervalDays: 36500,
  newCardsPerDay: 20,
  maxReviewsPerDay: 200,
  learnAheadMinutes: 20,
  rolloverHour: 4,
  enableFuzz: true,
  schedulerAlgorithm: "sm2",
  fsrsWeights: [],
  fsrsDesiredRetention: 0.9,
  fsrsHistoricalRetention: 0.9,
  fsrsEnableShortTermWithSteps: false,
  enableLoadBalancer: false,
  easyDaysPercentages: [1, 1, 1, 1, 1, 1, 1],
};

export const DEFAULT_DECK_OPTIONS: AnkiDeckOptions = {
  newCardsPerDay: DEFAULT_SCHEDULE_CONFIG.newCardsPerDay,
  maxReviewsPerDay: DEFAULT_SCHEDULE_CONFIG.maxReviewsPerDay,
  todayOverride: null,
  newCardsIgnoreReviewLimit: false,
  applyAllParentLimits: false,
  learningStepsMinutes: [...DEFAULT_SCHEDULE_CONFIG.learningStepsMinutes],
  graduatingIntervalDays: DEFAULT_SCHEDULE_CONFIG.graduatingIntervalDays,
  easyIntervalDays: DEFAULT_SCHEDULE_CONFIG.easyIntervalDays,
  newCardGatherOrder: "sequential",
  newCardSortOrder: "gather",
  newCardInsertionOrder: "sequential",
  relearningStepsMinutes: [...DEFAULT_SCHEDULE_CONFIG.relearningStepsMinutes],
  minimumLapseIntervalDays: DEFAULT_SCHEDULE_CONFIG.minimumLapseIntervalDays,
  leechThreshold: DEFAULT_SCHEDULE_CONFIG.leechThreshold,
  leechAction: DEFAULT_SCHEDULE_CONFIG.leechAction,
  newMix: "after_reviews",
  interdayLearnMix: "mix",
  reviewSortOrder: "due_asc",
  buryNew: false,
  buryReviews: false,
  buryInterdayLearning: false,
  showTimer: false,
  capAnswerTimeSecs: 60,
  disableAutoplay: false,
  maxIntervalDays: DEFAULT_SCHEDULE_CONFIG.maxIntervalDays,
  startingEaseFactor: DEFAULT_SCHEDULE_CONFIG.startingEaseFactor,
  easyIntervalBonus: DEFAULT_SCHEDULE_CONFIG.easyIntervalBonus,
  intervalModifier: DEFAULT_SCHEDULE_CONFIG.intervalModifier,
  hardIntervalMultiplier: DEFAULT_SCHEDULE_CONFIG.hardIntervalMultiplier,
  lapseNewIntervalMultiplier: DEFAULT_SCHEDULE_CONFIG.lapseNewIntervalMultiplier,
  rolloverHour: DEFAULT_SCHEDULE_CONFIG.rolloverHour,
  learnAheadMinutes: DEFAULT_SCHEDULE_CONFIG.learnAheadMinutes,
  schedulerAlgorithm: "sm2",
  fsrsWeights: [],
  fsrsDesiredRetention: 0.9,
  fsrsHistoricalRetention: 0.9,
  fsrsEnableShortTermWithSteps: false,
  fsrsIgnoreRevlogsBefore: null,
  enableLoadBalancer: false,
  easyDaysPercentages: [1, 1, 1, 1, 1, 1, 1],
};

const VALID_NEW_GATHER_ORDERS = new Set<string>([
  "deck",
  "deck_random_notes",
  "lowest_position",
  "highest_position",
  "random_notes",
  "random_cards",
  "sequential",
  "random",
]);

const VALID_NEW_SORT_ORDERS = new Set<string>([
  "gather",
  "card_type",
  "card_type_random",
  "random_note_card_type",
  "random",
]);

const VALID_REVIEW_SORT_ORDERS = new Set<string>([
  "due_asc",
  "day_then_deck",
  "deck_then_day",
  "interval_asc",
  "interval_desc",
  "ease_asc",
  "ease_desc",
  "retrievability_asc",
  "retrievability_desc",
  "relative_overdueness",
  "random",
  "added",
  "reverse_added",
]);

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function clampFloat(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function normalizeSteps(raw: unknown, fallback: number[]): number[] {
  if (!Array.isArray(raw)) return [...fallback];
  // Explicitly preserve empty [] steps (Anki v3 allows empty learning/relearning steps)
  if (raw.length === 0) return [];
  const valid = raw
    .filter(
      (n): n is number =>
        typeof n === "number" && Number.isFinite(n) && n >= 1 / 60 - 1e-9,
    )
    .map((n) => Math.max(1 / 60, Math.min(525600, n)))
    .slice(0, 12);
  return valid.length > 0 ? valid : [...fallback];
}

function normalizeFsrsWeights(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  if (raw.length !== 17 && raw.length !== 19 && raw.length !== 21) return [];
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isFinite(item)) {
      return [];
    }
    out.push(item);
  }
  return out;
}

function normalizeEasyDaysPercentages(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length !== 7) {
    return [1, 1, 1, 1, 1, 1, 1];
  }
  return raw.map((v) => clampFloat(v, 0, 1, 1));
}

export function resolveDeckOptions(
  raw?: Partial<AnkiDeckOptions> | Record<string, unknown> | null,
): AnkiDeckOptions {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_DECK_OPTIONS,
      learningStepsMinutes: [...DEFAULT_DECK_OPTIONS.learningStepsMinutes],
      relearningStepsMinutes: [...DEFAULT_DECK_OPTIONS.relearningStepsMinutes],
      fsrsWeights: [],
      easyDaysPercentages: [...DEFAULT_DECK_OPTIONS.easyDaysPercentages],
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawOverride = obj.todayOverride as Record<string, unknown> | null | undefined;
  const todayOverride: AnkiTodayLimitOverride | null =
    rawOverride &&
    typeof rawOverride === "object" &&
    typeof rawOverride.dayKey === "string" &&
    rawOverride.dayKey.length > 0
      ? {
          dayKey: rawOverride.dayKey,
          ...(typeof rawOverride.newCardsPerDay === "number"
            ? { newCardsPerDay: clampInt(rawOverride.newCardsPerDay, 0, 9999, 20) }
            : {}),
          ...(typeof rawOverride.maxReviewsPerDay === "number"
            ? { maxReviewsPerDay: clampInt(rawOverride.maxReviewsPerDay, 0, 9999, 200) }
            : {}),
        }
      : null;

  const newCardGatherOrder: AnkiNewGatherOrder =
    typeof obj.newCardGatherOrder === "string" &&
    VALID_NEW_GATHER_ORDERS.has(obj.newCardGatherOrder)
      ? (obj.newCardGatherOrder as AnkiNewGatherOrder)
      : DEFAULT_DECK_OPTIONS.newCardGatherOrder;

  const newCardSortOrder: AnkiNewSortOrder =
    typeof obj.newCardSortOrder === "string" &&
    VALID_NEW_SORT_ORDERS.has(obj.newCardSortOrder)
      ? (obj.newCardSortOrder as AnkiNewSortOrder)
      : DEFAULT_DECK_OPTIONS.newCardSortOrder;

  const newCardInsertionOrder: AnkiNewInsertionOrder =
    obj.newCardInsertionOrder === "random" ? "random" : "sequential";

  const reviewSortOrder: AnkiReviewSortOrder =
    typeof obj.reviewSortOrder === "string" &&
    VALID_REVIEW_SORT_ORDERS.has(obj.reviewSortOrder)
      ? (obj.reviewSortOrder as AnkiReviewSortOrder)
      : DEFAULT_DECK_OPTIONS.reviewSortOrder;

  const fsrsIgnoreRevlogsBefore =
    typeof obj.fsrsIgnoreRevlogsBefore === "string" &&
    obj.fsrsIgnoreRevlogsBefore.trim().length > 0
      ? obj.fsrsIgnoreRevlogsBefore.trim()
      : null;

  return {
    newCardsPerDay: clampInt(obj.newCardsPerDay, 0, 9999, DEFAULT_DECK_OPTIONS.newCardsPerDay),
    maxReviewsPerDay: clampInt(obj.maxReviewsPerDay, 0, 9999, DEFAULT_DECK_OPTIONS.maxReviewsPerDay),
    todayOverride,
    newCardsIgnoreReviewLimit: Boolean(obj.newCardsIgnoreReviewLimit),
    applyAllParentLimits: Boolean(obj.applyAllParentLimits),
    learningStepsMinutes: normalizeSteps(
      obj.learningStepsMinutes,
      DEFAULT_DECK_OPTIONS.learningStepsMinutes,
    ),
    graduatingIntervalDays: clampInt(
      obj.graduatingIntervalDays,
      1,
      36500,
      DEFAULT_DECK_OPTIONS.graduatingIntervalDays,
    ),
    easyIntervalDays: clampInt(
      obj.easyIntervalDays,
      1,
      36500,
      DEFAULT_DECK_OPTIONS.easyIntervalDays,
    ),
    newCardGatherOrder,
    newCardSortOrder,
    newCardInsertionOrder,
    relearningStepsMinutes: normalizeSteps(
      obj.relearningStepsMinutes,
      DEFAULT_DECK_OPTIONS.relearningStepsMinutes,
    ),
    minimumLapseIntervalDays: clampInt(
      obj.minimumLapseIntervalDays,
      1,
      36500,
      DEFAULT_DECK_OPTIONS.minimumLapseIntervalDays,
    ),
    leechThreshold: clampInt(obj.leechThreshold, 0, 999, DEFAULT_DECK_OPTIONS.leechThreshold),
    leechAction: obj.leechAction === "tag_only" ? "tag_only" : "suspend",
    newMix:
      obj.newMix === "mix" || obj.newMix === "before_reviews"
        ? obj.newMix
        : "after_reviews",
    interdayLearnMix:
      obj.interdayLearnMix === "after_reviews" ||
      obj.interdayLearnMix === "before_reviews"
        ? obj.interdayLearnMix
        : "mix",
    reviewSortOrder,
    buryNew: Boolean(obj.buryNew),
    buryReviews: Boolean(obj.buryReviews),
    buryInterdayLearning: Boolean(obj.buryInterdayLearning),
    showTimer: Boolean(obj.showTimer),
    capAnswerTimeSecs: clampInt(
      obj.capAnswerTimeSecs,
      5,
      3600,
      DEFAULT_DECK_OPTIONS.capAnswerTimeSecs,
    ),
    disableAutoplay: Boolean(obj.disableAutoplay),
    maxIntervalDays: clampInt(
      obj.maxIntervalDays,
      1,
      36500,
      DEFAULT_DECK_OPTIONS.maxIntervalDays,
    ),
    startingEaseFactor: clampInt(
      obj.startingEaseFactor,
      1300,
      5000,
      DEFAULT_DECK_OPTIONS.startingEaseFactor,
    ),
    easyIntervalBonus: clampFloat(
      obj.easyIntervalBonus,
      1.0,
      5.0,
      DEFAULT_DECK_OPTIONS.easyIntervalBonus,
    ),
    intervalModifier: clampFloat(
      obj.intervalModifier,
      0.05,
      10.0,
      DEFAULT_DECK_OPTIONS.intervalModifier,
    ),
    hardIntervalMultiplier: clampFloat(
      obj.hardIntervalMultiplier,
      0.05,
      2.5,
      DEFAULT_DECK_OPTIONS.hardIntervalMultiplier,
    ),
    lapseNewIntervalMultiplier: clampFloat(
      obj.lapseNewIntervalMultiplier,
      0,
      1.0,
      DEFAULT_DECK_OPTIONS.lapseNewIntervalMultiplier,
    ),
    rolloverHour: clampInt(obj.rolloverHour, 0, 23, DEFAULT_DECK_OPTIONS.rolloverHour),
    learnAheadMinutes: clampInt(
      obj.learnAheadMinutes,
      0,
      180,
      DEFAULT_DECK_OPTIONS.learnAheadMinutes,
    ),
    schedulerAlgorithm: obj.schedulerAlgorithm === "fsrs" ? "fsrs" : "sm2",
    fsrsWeights: normalizeFsrsWeights(obj.fsrsWeights),
    fsrsDesiredRetention: clampFloat(
      obj.fsrsDesiredRetention,
      0.7,
      0.99,
      DEFAULT_DECK_OPTIONS.fsrsDesiredRetention,
    ),
    fsrsHistoricalRetention: clampFloat(
      obj.fsrsHistoricalRetention,
      0.7,
      0.99,
      DEFAULT_DECK_OPTIONS.fsrsHistoricalRetention,
    ),
    fsrsEnableShortTermWithSteps: Boolean(obj.fsrsEnableShortTermWithSteps),
    fsrsIgnoreRevlogsBefore,
    enableLoadBalancer: Boolean(obj.enableLoadBalancer),
    easyDaysPercentages: normalizeEasyDaysPercentages(obj.easyDaysPercentages),
  };
}

export function deckOptionsToScheduleConfig(
  options: AnkiDeckOptions,
  timezoneOffsetMinutes?: number,
  enableFuzz = true,
): Partial<ScheduleConfig> {
  return {
    learningStepsMinutes: options.learningStepsMinutes,
    relearningStepsMinutes: options.relearningStepsMinutes,
    graduatingIntervalDays: options.graduatingIntervalDays,
    easyIntervalDays: options.easyIntervalDays,
    startingEaseFactor: options.startingEaseFactor,
    hardIntervalMultiplier: options.hardIntervalMultiplier,
    easyIntervalBonus: options.easyIntervalBonus,
    intervalModifier: options.intervalModifier,
    lapseNewIntervalMultiplier: options.lapseNewIntervalMultiplier,
    minimumLapseIntervalDays: options.minimumLapseIntervalDays,
    leechThreshold: options.leechThreshold,
    leechAction: options.leechAction,
    maxIntervalDays: options.maxIntervalDays,
    newCardsPerDay: options.newCardsPerDay,
    maxReviewsPerDay: options.maxReviewsPerDay,
    learnAheadMinutes: options.learnAheadMinutes,
    rolloverHour: options.rolloverHour,
    enableFuzz,
    timezoneOffsetMinutes,
    schedulerAlgorithm: options.schedulerAlgorithm,
    fsrsWeights: options.fsrsWeights,
    fsrsDesiredRetention: options.fsrsDesiredRetention,
    fsrsHistoricalRetention: options.fsrsHistoricalRetention,
    fsrsEnableShortTermWithSteps: options.fsrsEnableShortTermWithSteps,
    enableLoadBalancer: options.enableLoadBalancer,
    easyDaysPercentages: options.easyDaysPercentages,
  };
}

/**
 * Parses an Anki steps string like "15s 30s 1m 10m 1d" or "1 10 1440" into minutes.
 * Preserves sub-minute float steps (>= 1s = 1/60m) and empty string -> [].
 */
export function parseStepsString(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  const result: number[] = [];
  for (const part of parts) {
    const m = /^(\d+(?:\.\d+)?)\s*([smhd])?$/i.exec(part);
    if (!m) continue;
    const num = Number(m[1]);
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = (m[2] ?? "m").toLowerCase();
    let minutes = num;
    if (unit === "s") minutes = num / 60;
    else if (unit === "h") minutes = num * 60;
    else if (unit === "d") minutes = num * 1440;
    result.push(Math.max(1 / 60, Math.min(525600, minutes)));
  }
  return result;
}

export function formatStepsString(steps: number[]): string {
  return steps
    .map((m) => {
      if (m < 1) return `${Math.max(1, Math.round(m * 60))}s`;
      if (m >= 1440 && m % 1440 === 0) return `${m / 1440}d`;
      if (m >= 60 && m % 60 === 0) return `${m / 60}h`;
      return `${m}m`;
    })
    .join(" ");
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SEC_MS = 1000;
const DAY_SECS = 86400;

/**
 * Computes the timestamp of the start of the current Anki day (default 04:00 local time).
 */
export function getAnkiDayStart(
  now: Date,
  rolloverHour = DEFAULT_SCHEDULE_CONFIG.rolloverHour,
  timezoneOffsetMinutes?: number,
): Date {
  const offsetMin =
    typeof timezoneOffsetMinutes === "number" && Number.isFinite(timezoneOffsetMinutes)
      ? timezoneOffsetMinutes
      : now.getTimezoneOffset();
  const offsetMs = offsetMin * MINUTE_MS;

  const shifted = new Date(now.getTime() - offsetMs);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();

  const startLocalUtcMs = Date.UTC(year, month, day, rolloverHour, 0, 0, 0);
  const adjustedLocalUtcMs =
    hour < rolloverHour ? startLocalUtcMs - DAY_MS : startLocalUtcMs;

  return new Date(adjustedLocalUtcMs + offsetMs);
}

/**
 * Returns the YYYY-MM-DD key for the current Anki day (respecting rolloverHour & timezone).
 */
export function getAnkiDayKey(
  now: Date = new Date(),
  rolloverHour = DEFAULT_SCHEDULE_CONFIG.rolloverHour,
  timezoneOffsetMinutes?: number,
): string {
  const offsetMin =
    typeof timezoneOffsetMinutes === "number" && Number.isFinite(timezoneOffsetMinutes)
      ? timezoneOffsetMinutes
      : now.getTimezoneOffset();
  const dayStart = getAnkiDayStart(now, rolloverHour, offsetMin);
  const shifted = new Date(dayStart.getTime() - offsetMin * MINUTE_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Schedules a day-based due timestamp anchored to the Anki day boundary (rolloverHour).
 */
export function scheduleAnkiDaysDue(
  now: Date,
  intervalDays: number,
  rolloverHour = DEFAULT_SCHEDULE_CONFIG.rolloverHour,
  timezoneOffsetMinutes?: number,
): Date {
  const safeDays = Math.max(1, Math.round(intervalDays));
  const dayStart = getAnkiDayStart(now, rolloverHour, timezoneOffsetMinutes);
  return new Date(dayStart.getTime() + safeDays * DAY_MS);
}

/**
 * Resolves explicit or legacy-inferred AnkiCardType from a CardScheduleState.
 */
export function resolveCardType(state: CardScheduleState): AnkiCardType {
  if (state.cardType) return state.cardType;
  if (state.queue === "New") return "New";
  if (state.queue === "Review") return "Review";
  if (state.queue === "Learning" || state.queue === "DayLearn") {
    return state.interval >= 1 ? "Relearning" : "Learning";
  }
  if (state.interval >= 1) return "Review";
  return state.reps > 0 ? "Learning" : "New";
}

/**
 * Returns true if the card is currently in Relearning (lapsed from Review)
 * rather than initial Learning (from New).
 */
export function isRelearningCard(state: CardScheduleState): boolean {
  if (state.cardType) {
    return state.cardType === "Relearning";
  }
  return (
    (state.queue === "Learning" || state.queue === "DayLearn") &&
    state.interval >= 1
  );
}

function toStepSecs(minutes: number): number {
  return Math.max(1, Math.trunc(minutes * 60));
}

function maybeRoundInDays(secs: number): number {
  return secs > DAY_SECS ? Math.round(secs / DAY_SECS) * DAY_SECS : secs;
}

function calculateLearningHardSecs(steps: number[], stepIndex: number): number {
  const currentSecs = toStepSecs(steps[stepIndex] ?? steps[0] ?? 1);
  if (steps.length <= 1) {
    return maybeRoundInDays(
      Math.min(Math.floor((currentSecs * 3) / 2), currentSecs + DAY_SECS),
    );
  }
  if (stepIndex === 0) {
    const nextSecs = toStepSecs(steps[1] ?? steps[0] ?? 1);
    return maybeRoundInDays(Math.floor((currentSecs + nextSecs) / 2));
  }
  return currentSecs;
}

/**
 * Backwards-compatible wrapper around Anki v3 continuous review fuzzing (`withReviewFuzz`).
 */
export function applyAnkiFuzz(
  intervalDays: number,
  maxIntervalDays: number,
  minBound = 2,
  randomFn: () => number = Math.random,
): number {
  return withReviewFuzz(randomFn(), intervalDays, minBound, maxIntervalDays);
}

function resolveFuzzFactor(config: ScheduleConfig): number | null {
  if (!config.enableFuzz) return null;
  if (typeof config.fuzzFactor === "number" && Number.isFinite(config.fuzzFactor)) {
    return config.fuzzFactor;
  }
  if (config.fuzzFactor === null) return null;
  if (config.fuzzSeed != null) {
    return deterministicFuzzFactor(config.fuzzSeed);
  }
  return Math.random();
}

function normalizeNumericSeed(
  seed: bigint | number | string | null | undefined,
): bigint | number | null {
  if (seed == null) return null;
  if (typeof seed === "bigint" || typeof seed === "number") return seed;
  return BigInt(Math.floor(deterministicFuzzFactor(seed) * 1e12));
}

function scheduleStepTargetSecs(
  secs: number,
  now: Date,
  config: ScheduleConfig,
): { queue: "Learning" | "DayLearn"; due: Date } {
  const safeSecs = Math.max(1, Math.trunc(secs));
  const dayStart = getAnkiDayStart(
    now,
    config.rolloverHour,
    config.timezoneOffsetMinutes,
  );
  const nextCutoffMs = dayStart.getTime() + DAY_MS;
  const secsUntilRollover = Math.max(
    0,
    Math.floor((nextCutoffMs - now.getTime()) / SEC_MS),
  );

  if (safeSecs >= secsUntilRollover) {
    const days = Math.floor((safeSecs - secsUntilRollover) / DAY_SECS) + 1;
    return {
      queue: "DayLearn",
      due: new Date(dayStart.getTime() + days * DAY_MS),
    };
  }

  const numericSeed =
    config.enableFuzz && !config.skipLearningFuzz
      ? normalizeNumericSeed(config.fuzzSeed)
      : null;
  const fuzzedSecs =
    numericSeed != null ? learningIvlWithFuzz(numericSeed, safeSecs) : safeSecs;

  return {
    queue: "Learning",
    due: new Date(now.getTime() + fuzzedSecs * SEC_MS),
  };
}

function isLeechTrigger(nextLapses: number, leechThreshold: number): boolean {
  if (leechThreshold <= 0 || nextLapses < leechThreshold) {
    return false;
  }
  const half = Math.max(1, Math.ceil(leechThreshold / 2));
  return (nextLapses - leechThreshold) % half === 0;
}

function constrainPassingInterval(
  raw: number,
  minimum: number,
  maximum: number,
  intervalModifier: number,
  fuzzFactor: number | null,
  config?: ScheduleConfig,
): number {
  const adjusted = raw * intervalModifier;
  const effMin = Math.max(1, minimum);
  const effMax = Math.max(1, maximum);
  if (config && fuzzFactor != null) {
    return finalizeReviewIntervalWithLoadBalancer(
      adjusted,
      effMin,
      effMax,
      config,
      fuzzFactor,
    );
  }
  return withReviewFuzz(fuzzFactor, adjusted, effMin, effMax);
}

function finalizeReviewIntervalWithLoadBalancer(
  rawInterval: number,
  minimum: number,
  maximum: number,
  config: ScheduleConfig,
  fuzzFactor: number | null,
): number {
  const effMin = Math.max(1, minimum);
  const effMax = Math.max(1, maximum);
  const numericSeed = normalizeNumericSeed(config.fuzzSeed);

  if (
    config.enableFuzz &&
    config.enableLoadBalancer &&
    config.loadBalancerDueCounts &&
    numericSeed != null &&
    rawInterval <= MAX_LOAD_BALANCE_INTERVAL &&
    effMin <= MAX_LOAD_BALANCE_INTERVAL
  ) {
    const balanced = rescheduleInterval({
      interval: rawInterval,
      minimumInterval: effMin,
      maximumInterval: effMax,
      daysElapsed: 0,
      today: config.loadBalancerTodayDayIndex ?? 0,
      dueCountsByDay: config.loadBalancerDueCounts,
      dueToday: config.loadBalancerDueToday,
      reviewedToday: config.loadBalancerReviewedToday,
      easyDaysPercentages: config.easyDaysPercentages,
      todayWeekday: config.loadBalancerTodayWeekday,
      siblingDays: config.loadBalancerSiblingDays,
      fuzzSeed: numericSeed,
    });
    if (balanced != null) {
      return balanced;
    }
  }

  return withReviewFuzz(fuzzFactor, rawInterval, effMin, effMax);
}

function calculateFsrsSchedule(
  current: CardScheduleState,
  cardType: AnkiCardType,
  rating: AnkiRating,
  now: Date,
  config: ScheduleConfig,
  fuzzFactor: number | null,
): CardScheduleState {
  const reps = current.reps + 1;
  const rawWeights = config.fsrsWeights;
  const weights = resolveFsrsWeights(rawWeights);
  const decay = getFsrsDecay(rawWeights);
  const desiredRetention = config.fsrsDesiredRetention ?? 0.9;
  const historicalRetention = config.fsrsHistoricalRetention ?? 0.9;

  const fsrsAllowShortTerm =
    !rawWeights ||
    rawWeights.length === 0 ||
    (rawWeights.length >= 19 && rawWeights[17]! > 0 && rawWeights[18]! > 0);

  const todayStart = getAnkiDayStart(
    now,
    config.rolloverHour,
    config.timezoneOffsetMinutes,
  );
  const dueDayStart = getAnkiDayStart(
    current.due,
    config.rolloverHour,
    config.timezoneOffsetMinutes,
  );
  const daysLate = Math.round(
    (todayStart.getTime() - dueDayStart.getTime()) / DAY_MS,
  );
  const scheduledDays = Math.max(1, current.interval);

  let memoryState: FsrsMemoryState | null = null;
  if (
    current.stability != null &&
    current.difficulty != null &&
    Number.isFinite(current.stability) &&
    current.stability > 0 &&
    Number.isFinite(current.difficulty)
  ) {
    memoryState = {
      stability: current.stability,
      difficulty: current.difficulty,
    };
  } else if (cardType === "Review" || cardType === "Relearning") {
    memoryState = memoryStateFromSm2(
      Math.max(1.3, current.easeFactor / 1000),
      scheduledDays,
      historicalRetention,
      weights,
    );
  }

  let elapsedDays = 0;
  if (memoryState != null) {
    if (current.lastReviewedAt != null) {
      const lastDayStart = getAnkiDayStart(
        current.lastReviewedAt,
        config.rolloverHour,
        config.timezoneOffsetMinutes,
      );
      elapsedDays = Math.max(
        0,
        Math.round((todayStart.getTime() - lastDayStart.getTime()) / DAY_MS),
      );
    } else if (cardType === "Review") {
      elapsedDays = Math.max(0, scheduledDays + daysLate);
    }
  }

  const states = nextStates(memoryState, desiredRetention, elapsedDays, weights);
  const pickState = (r: AnkiRating) =>
    r === 1
      ? states.again
      : r === 2
        ? states.hard
        : r === 3
          ? states.good
          : states.easy;

  const isLearningOrRelearning =
    cardType === "New" || cardType === "Learning" || cardType === "Relearning";

  if (isLearningOrRelearning) {
    const relearning = cardType === "Relearning";
    const steps = relearning
      ? config.relearningStepsMinutes
      : config.learningStepsMinutes;
    const reviewKind: AnkiReviewKind = relearning ? "Relearning" : "Learning";
    const chosen = pickState(rating);
    const fsrsFields = {
      stability: chosen.memory.stability,
      difficulty: chosen.memory.difficulty,
      desiredRetention,
      decay,
    };

    // Determine whether a configured learning/relearning step delay applies
    let stepDelaySecs: number | null = null;
    let nextStep = 0;

    if (steps.length > 0) {
      if (rating === 1) {
        stepDelaySecs = toStepSecs(steps[0]!);
        nextStep = 0;
      } else if (rating === 2) {
        const clampedStep = Math.min(current.step, steps.length - 1);
        stepDelaySecs = calculateLearningHardSecs(steps, clampedStep);
        nextStep = clampedStep;
      } else if (rating === 3 && current.step + 1 < steps.length) {
        nextStep = current.step + 1;
        stepDelaySecs = toStepSecs(steps[nextStep]!);
      }
    }

    const shortTermAllowed =
      fsrsAllowShortTerm &&
      (Boolean(config.fsrsEnableShortTermWithSteps) || steps.length === 0);

    if (stepDelaySecs != null) {
      const target = scheduleStepTargetSecs(stepDelaySecs, now, config);
      const nextIntervalDays = relearning
        ? rating === 1
          ? Math.max(
              1,
              Math.min(config.maxIntervalDays, Math.round(chosen.interval)),
            )
          : Math.max(1, current.interval)
        : 0;
      return {
        queue: target.queue,
        cardType: relearning ? "Relearning" : "Learning",
        step: nextStep,
        interval: nextIntervalDays,
        easeFactor: current.easeFactor,
        reps,
        lapses: current.lapses,
        due: target.due,
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
        ...fsrsFields,
      };
    }

    // No configured step applies: FSRS short-term scheduling (< 0.5 days) for Again/Hard/Good
    // Parity with rslib/src/scheduler/states/{learning,relearning}.rs
    if (rating !== 4 && shortTermAllowed && chosen.interval < 0.5) {
      const scheduledSecs = Math.max(1, Math.trunc(chosen.interval * DAY_SECS));
      const target = scheduleStepTargetSecs(scheduledSecs, now, config);
      const nextIntervalDays = relearning
        ? finalizeReviewIntervalWithLoadBalancer(
            Math.max(1, Math.round(chosen.interval)),
            1,
            config.maxIntervalDays,
            config,
            fuzzFactor,
          )
        : 0;
      return {
        queue: target.queue,
        cardType: relearning ? "Relearning" : "Learning",
        step: 0,
        interval: nextIntervalDays,
        easeFactor: current.easeFactor,
        reps,
        lapses: current.lapses,
        due: target.due,
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
        ...fsrsFields,
      };
    }

    // Graduate / exit to Review (Easy enforces minimum = good + 1)
    const roundedChosen = Math.max(1, Math.round(chosen.interval));
    let minimum = 1;
    if (rating === 4) {
      const goodIvl = finalizeReviewIntervalWithLoadBalancer(
        states.good.interval,
        1,
        config.maxIntervalDays,
        config,
        fuzzFactor,
      );
      minimum = goodIvl + 1;
    }
    const interval = finalizeReviewIntervalWithLoadBalancer(
      roundedChosen,
      minimum,
      config.maxIntervalDays,
      config,
      fuzzFactor,
    );
    return {
      queue: "Review",
      cardType: "Review",
      step: 0,
      interval,
      easeFactor: current.easeFactor,
      reps,
      lapses: current.lapses,
      due: scheduleAnkiDaysDue(
        now,
        interval,
        config.rolloverHour,
        config.timezoneOffsetMinutes,
      ),
      lastReviewedAt: now,
      leeched: false,
      reviewKind,
      ...fsrsFields,
    };
  }

  // FSRS Review card
  const reviewKind: AnkiReviewKind = daysLate < 0 ? "Filtered" : "Review";

  if (rating === 1) {
    const chosen = states.again;
    const nextLapses = current.lapses + 1;
    const leeched = isLeechTrigger(nextLapses, config.leechThreshold);
    const steps = config.relearningStepsMinutes;
    const fsrsFields = {
      stability: chosen.memory.stability,
      difficulty: chosen.memory.difficulty,
      desiredRetention,
      decay,
    };

    if (steps.length > 0) {
      const postLapseInterval = Math.max(
        1,
        Math.min(config.maxIntervalDays, Math.round(chosen.interval)),
      );
      if (leeched && config.leechAction === "suspend") {
        return {
          queue: "Suspended",
          cardType: "Relearning",
          step: 0,
          interval: postLapseInterval,
          easeFactor: current.easeFactor,
          reps,
          lapses: nextLapses,
          due: now,
          lastReviewedAt: now,
          leeched: true,
          reviewKind,
          ...fsrsFields,
        };
      }
      const target = scheduleStepTargetSecs(toStepSecs(steps[0]!), now, config);
      return {
        queue: target.queue,
        cardType: "Relearning",
        step: 0,
        interval: postLapseInterval,
        easeFactor: current.easeFactor,
        reps,
        lapses: nextLapses,
        due: target.due,
        lastReviewedAt: now,
        leeched,
        reviewKind,
        ...fsrsFields,
      };
    }

    // Empty relearning steps: check FSRS short-term (< 0.5d)
    if (
      fsrsAllowShortTerm &&
      (Boolean(config.fsrsEnableShortTermWithSteps) || steps.length === 0) &&
      chosen.interval < 0.5
    ) {
      const scheduledSecs = Math.max(1, Math.trunc(chosen.interval * DAY_SECS));
      if (leeched && config.leechAction === "suspend") {
        return {
          queue: "Suspended",
          cardType: "Relearning",
          step: 0,
          interval: 1,
          easeFactor: current.easeFactor,
          reps,
          lapses: nextLapses,
          due: now,
          lastReviewedAt: now,
          leeched: true,
          reviewKind,
          ...fsrsFields,
        };
      }
      const target = scheduleStepTargetSecs(scheduledSecs, now, config);
      return {
        queue: target.queue,
        cardType: "Relearning",
        step: 0,
        interval: 1,
        easeFactor: current.easeFactor,
        reps,
        lapses: nextLapses,
        due: target.due,
        lastReviewedAt: now,
        leeched,
        reviewKind,
        ...fsrsFields,
      };
    }

    const interval = finalizeReviewIntervalWithLoadBalancer(
      chosen.interval,
      1,
      config.maxIntervalDays,
      config,
      fuzzFactor,
    );
    return {
      queue: leeched && config.leechAction === "suspend" ? "Suspended" : "Review",
      cardType: "Review",
      step: 0,
      interval,
      easeFactor: current.easeFactor,
      reps,
      lapses: nextLapses,
      due:
        leeched && config.leechAction === "suspend"
          ? now
          : scheduleAnkiDaysDue(
              now,
              interval,
              config.rolloverHour,
              config.timezoneOffsetMinutes,
            ),
      lastReviewedAt: now,
      leeched,
      reviewKind,
      ...fsrsFields,
    };
  }

  // FSRS Review passing ratings (Hard=2, Good=3, Easy=4)
  // Parity with rslib/src/scheduler/states/review.rs:179-218
  const hardMin = Math.max(
    1,
    minimumReviewFuzzInterval(
      states.hard.interval,
      scheduledDays,
      config.maxIntervalDays,
    ),
  );
  const hardIvl = finalizeReviewIntervalWithLoadBalancer(
    states.hard.interval,
    hardMin,
    config.maxIntervalDays,
    config,
    fuzzFactor,
  );

  const goodMinBase = minimumReviewFuzzInterval(
    states.good.interval,
    scheduledDays,
    config.maxIntervalDays,
  );
  const goodMin = Math.max(goodMinBase, hardIvl + 1);
  const goodIvl = finalizeReviewIntervalWithLoadBalancer(
    states.good.interval,
    goodMin,
    config.maxIntervalDays,
    config,
    fuzzFactor,
  );

  const easyMinBase = minimumReviewFuzzInterval(
    states.easy.interval,
    scheduledDays,
    config.maxIntervalDays,
  );
  const easyMin = Math.max(easyMinBase, goodIvl + 1);
  const easyIvl = finalizeReviewIntervalWithLoadBalancer(
    states.easy.interval,
    easyMin,
    config.maxIntervalDays,
    config,
    fuzzFactor,
  );

  const chosen = pickState(rating);
  const chosenIvl = rating === 2 ? hardIvl : rating === 3 ? goodIvl : easyIvl;

  return {
    queue: "Review",
    cardType: "Review",
    step: 0,
    interval: chosenIvl,
    easeFactor: current.easeFactor,
    reps,
    lapses: current.lapses,
    due: scheduleAnkiDaysDue(
      now,
      chosenIvl,
      config.rolloverHour,
      config.timezoneOffsetMinutes,
    ),
    lastReviewedAt: now,
    leeched: false,
    reviewKind,
    stability: chosen.memory.stability,
    difficulty: chosen.memory.difficulty,
    desiredRetention,
    decay,
  };
}

export function calculateNextSchedule(
  current: CardScheduleState,
  rating: AnkiRating,
  now: Date = new Date(),
  customConfig?: Partial<ScheduleConfig>,
): CardScheduleState {
  if (current.queue === "Suspended") {
    return current;
  }

  const config: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, ...customConfig };
  const cardType = resolveCardType(current);
  const fuzzFactor = resolveFuzzFactor(config);

  if (config.schedulerAlgorithm === "fsrs") {
    return calculateFsrsSchedule(current, cardType, rating, now, config, fuzzFactor);
  }

  const reps = current.reps + 1;
  const isLearningOrRelearning =
    cardType === "New" || cardType === "Learning" || cardType === "Relearning";

  if (isLearningOrRelearning) {
    const relearning = cardType === "Relearning";
    const steps = relearning
      ? config.relearningStepsMinutes
      : config.learningStepsMinutes;
    const reviewKind: AnkiReviewKind = relearning ? "Relearning" : "Learning";
    const preservedInterval = relearning ? Math.max(1, current.interval) : 0;

    if (relearning) {
      switch (rating) {
        case 1: {
          // Relearning Again (relearning.rs): re-apply lapseNewIntervalMultiplier
          // WITHOUT incrementing lapses or reducing easeFactor again.
          const nextIvl = withReviewFuzz(
            fuzzFactor,
            preservedInterval * config.lapseNewIntervalMultiplier,
            config.minimumLapseIntervalDays,
            config.maxIntervalDays,
          );
          if (steps.length === 0) {
            return {
              queue: "Review",
              cardType: "Review",
              step: 0,
              interval: nextIvl,
              easeFactor: current.easeFactor,
              reps,
              lapses: current.lapses,
              due: scheduleAnkiDaysDue(
                now,
                nextIvl,
                config.rolloverHour,
                config.timezoneOffsetMinutes,
              ),
              lastReviewedAt: now,
              leeched: false,
              reviewKind,
            };
          }
          const target = scheduleStepTargetSecs(toStepSecs(steps[0]!), now, config);
          return {
            queue: target.queue,
            cardType: "Relearning",
            step: 0,
            interval: nextIvl,
            easeFactor: current.easeFactor,
            reps,
            lapses: current.lapses,
            due: target.due,
            lastReviewedAt: now,
            leeched: false,
            reviewKind,
          };
        }
        case 2: {
          if (steps.length === 0) {
            const ivl = Math.max(1, Math.min(config.maxIntervalDays, preservedInterval));
            return {
              queue: "Review",
              cardType: "Review",
              step: 0,
              interval: ivl,
              easeFactor: current.easeFactor,
              reps,
              lapses: current.lapses,
              due: scheduleAnkiDaysDue(
                now,
                ivl,
                config.rolloverHour,
                config.timezoneOffsetMinutes,
              ),
              lastReviewedAt: now,
              leeched: false,
              reviewKind,
            };
          }
          const clampedStep = Math.min(current.step, steps.length - 1);
          const secs = calculateLearningHardSecs(steps, clampedStep);
          const target = scheduleStepTargetSecs(secs, now, config);
          return {
            queue: target.queue,
            cardType: "Relearning",
            step: clampedStep,
            interval: preservedInterval,
            easeFactor: current.easeFactor,
            reps,
            lapses: current.lapses,
            due: target.due,
            lastReviewedAt: now,
            leeched: false,
            reviewKind,
          };
        }
        case 3: {
          const nextStep = current.step + 1;
          if (nextStep < steps.length) {
            const target = scheduleStepTargetSecs(
              toStepSecs(steps[nextStep]!),
              now,
              config,
            );
            return {
              queue: target.queue,
              cardType: "Relearning",
              step: nextStep,
              interval: preservedInterval,
              easeFactor: current.easeFactor,
              reps,
              lapses: current.lapses,
              due: target.due,
              lastReviewedAt: now,
              leeched: false,
              reviewKind,
            };
          }
          // Relearning Good on last step (SM-2): exit to Review WITHOUT double-fuzzing
          const interval = Math.max(
            1,
            Math.min(config.maxIntervalDays, preservedInterval),
          );
          return {
            queue: "Review",
            cardType: "Review",
            step: 0,
            interval,
            easeFactor: current.easeFactor,
            reps,
            lapses: current.lapses,
            due: scheduleAnkiDaysDue(
              now,
              interval,
              config.rolloverHour,
              config.timezoneOffsetMinutes,
            ),
            lastReviewedAt: now,
            leeched: false,
            reviewKind,
          };
        }
        case 4: {
          // Relearning Easy (SM-2): interval = clamp(current.interval + 1, 1, maxIvl), NO fuzz, NO easyIntervalDays floor
          const interval = Math.max(
            1,
            Math.min(config.maxIntervalDays, preservedInterval + 1),
          );
          return {
            queue: "Review",
            cardType: "Review",
            step: 0,
            interval,
            easeFactor: current.easeFactor,
            reps,
            lapses: current.lapses,
            due: scheduleAnkiDaysDue(
              now,
              interval,
              config.rolloverHour,
              config.timezoneOffsetMinutes,
            ),
            lastReviewedAt: now,
            leeched: false,
            reviewKind,
          };
        }
      }
    }

    // Initial New / Learning (SM-2)
    if (steps.length === 0) {
      // Empty learningStepsMinutes: Again/Hard/Good graduate with graduatingIntervalDays; Easy with easyIntervalDays
      const baseInterval =
        rating === 4 ? config.easyIntervalDays : config.graduatingIntervalDays;
      const interval = finalizeReviewIntervalWithLoadBalancer(
        baseInterval,
        1,
        config.maxIntervalDays,
        config,
        fuzzFactor,
      );
      return {
        queue: "Review",
        cardType: "Review",
        step: 0,
        interval,
        easeFactor: current.easeFactor,
        reps,
        lapses: current.lapses,
        due: scheduleAnkiDaysDue(
          now,
          interval,
          config.rolloverHour,
          config.timezoneOffsetMinutes,
        ),
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
      };
    }

    switch (rating) {
      case 1: {
        const target = scheduleStepTargetSecs(toStepSecs(steps[0]!), now, config);
        return {
          queue: target.queue,
          cardType: "Learning",
          step: 0,
          interval: 0,
          easeFactor: current.easeFactor,
          reps,
          lapses: current.lapses,
          due: target.due,
          lastReviewedAt: now,
          leeched: false,
          reviewKind,
        };
      }
      case 2: {
        const clampedStep = Math.min(current.step, steps.length - 1);
        const secs = calculateLearningHardSecs(steps, clampedStep);
        const target = scheduleStepTargetSecs(secs, now, config);
        return {
          queue: target.queue,
          cardType: "Learning",
          step: clampedStep,
          interval: 0,
          easeFactor: current.easeFactor,
          reps,
          lapses: current.lapses,
          due: target.due,
          lastReviewedAt: now,
          leeched: false,
          reviewKind,
        };
      }
      case 3: {
        const nextStep = current.step + 1;
        if (nextStep < steps.length) {
          const target = scheduleStepTargetSecs(
            toStepSecs(steps[nextStep]!),
            now,
            config,
          );
          return {
            queue: target.queue,
            cardType: "Learning",
            step: nextStep,
            interval: 0,
            easeFactor: current.easeFactor,
            reps,
            lapses: current.lapses,
            due: target.due,
            lastReviewedAt: now,
            leeched: false,
            reviewKind,
          };
        }

        const interval = finalizeReviewIntervalWithLoadBalancer(
          config.graduatingIntervalDays,
          1,
          config.maxIntervalDays,
          config,
          fuzzFactor,
        );
        return {
          queue: "Review",
          cardType: "Review",
          step: 0,
          interval,
          easeFactor: current.easeFactor,
          reps,
          lapses: current.lapses,
          due: scheduleAnkiDaysDue(
            now,
            interval,
            config.rolloverHour,
            config.timezoneOffsetMinutes,
          ),
          lastReviewedAt: now,
          leeched: false,
          reviewKind,
        };
      }
      case 4: {
        const interval = finalizeReviewIntervalWithLoadBalancer(
          config.easyIntervalDays,
          1,
          config.maxIntervalDays,
          config,
          fuzzFactor,
        );
        return {
          queue: "Review",
          cardType: "Review",
          step: 0,
          interval,
          easeFactor: current.easeFactor,
          reps,
          lapses: current.lapses,
          due: scheduleAnkiDaysDue(
            now,
            interval,
            config.rolloverHour,
            config.timezoneOffsetMinutes,
          ),
          lastReviewedAt: now,
          leeched: false,
          reviewKind,
        };
      }
    }
  }

  // Card is in Review queue (SM-2 v3 parity with rslib/src/scheduler/states/review.rs)
  const scheduledDays = Math.max(1, current.interval);
  const todayStart = getAnkiDayStart(
    now,
    config.rolloverHour,
    config.timezoneOffsetMinutes,
  );
  const dueDayStart = getAnkiDayStart(
    current.due,
    config.rolloverHour,
    config.timezoneOffsetMinutes,
  );
  const daysLate = Math.round(
    (todayStart.getTime() - dueDayStart.getTime()) / DAY_MS,
  );
  const elapsedDays = Math.max(0, scheduledDays + daysLate);
  const isEarly = daysLate < 0;
  const reviewKind: AnkiReviewKind = isEarly ? "Filtered" : "Review";
  const ivlMod = config.intervalModifier;
  const ease = current.easeFactor / 1000;

  if (rating === 1) {
    const nextLapses = current.lapses + 1;
    const nextEase = Math.max(
      config.minimumEaseFactor,
      current.easeFactor - 200,
    );
    const postLapseInterval = withReviewFuzz(
      fuzzFactor,
      scheduledDays * config.lapseNewIntervalMultiplier,
      config.minimumLapseIntervalDays,
      config.maxIntervalDays,
    );
    const leeched = isLeechTrigger(nextLapses, config.leechThreshold);
    const relearnSteps = config.relearningStepsMinutes;

    if (relearnSteps.length === 0) {
      return {
        queue: leeched && config.leechAction === "suspend" ? "Suspended" : "Review",
        cardType: "Review",
        step: 0,
        interval: postLapseInterval,
        easeFactor: nextEase,
        reps,
        lapses: nextLapses,
        due:
          leeched && config.leechAction === "suspend"
            ? now
            : scheduleAnkiDaysDue(
                now,
                postLapseInterval,
                config.rolloverHour,
                config.timezoneOffsetMinutes,
              ),
        lastReviewedAt: now,
        leeched,
        reviewKind,
      };
    }

    if (leeched && config.leechAction === "suspend") {
      return {
        queue: "Suspended",
        cardType: "Relearning",
        step: 0,
        interval: postLapseInterval,
        easeFactor: nextEase,
        reps,
        lapses: nextLapses,
        due: now,
        lastReviewedAt: now,
        leeched: true,
        reviewKind,
      };
    }

    const target = scheduleStepTargetSecs(toStepSecs(relearnSteps[0]!), now, config);
    return {
      queue: target.queue,
      cardType: "Relearning",
      step: 0,
      interval: postLapseInterval,
      easeFactor: nextEase,
      reps,
      lapses: nextLapses,
      due: target.due,
      lastReviewedAt: now,
      leeched,
      reviewKind,
    };
  }

  let hardInterval: number;
  let goodInterval: number;
  let easyInterval: number;

  if (isEarly) {
    // Early Reviews (daysLate < 0): NO fuzzing, reviewKind = Filtered
    const hardRaw = Math.max(
      elapsedDays * config.hardIntervalMultiplier,
      scheduledDays * (config.hardIntervalMultiplier / 2),
    );
    const goodRaw = Math.max(elapsedDays * ease, scheduledDays);
    const reducedBonus =
      config.easyIntervalBonus - (config.easyIntervalBonus - 1) / 2;
    const easyRaw = goodRaw * reducedBonus;

    hardInterval = constrainPassingInterval(
      hardRaw,
      0,
      config.maxIntervalDays,
      ivlMod,
      null,
    );
    goodInterval = constrainPassingInterval(
      goodRaw,
      0,
      config.maxIntervalDays,
      ivlMod,
      null,
    );
    easyInterval = constrainPassingInterval(
      easyRaw,
      0,
      config.maxIntervalDays,
      ivlMod,
      null,
    );
  } else {
    // Normal / Overdue Reviews (daysLate >= 0):
    // Hard gets NO overdue bonus; hardMult <= 1.0 uses floor 0 (clamped >= 1) and guards Good >= scheduledDays + 1
    const hardRaw = scheduledDays * config.hardIntervalMultiplier;
    const hardMin = config.hardIntervalMultiplier <= 1.0 ? 0 : scheduledDays + 1;
    hardInterval = constrainPassingInterval(
      hardRaw,
      hardMin,
      config.maxIntervalDays,
      ivlMod,
      fuzzFactor,
      config,
    );

    const goodRaw = (scheduledDays + daysLate / 2) * ease;
    const goodMin =
      config.hardIntervalMultiplier <= 1.0
        ? scheduledDays + 1
        : hardInterval + 1;
    goodInterval = constrainPassingInterval(
      goodRaw,
      goodMin,
      config.maxIntervalDays,
      ivlMod,
      fuzzFactor,
      config,
    );

    const easyRaw =
      (scheduledDays + daysLate) * ease * config.easyIntervalBonus;
    const easyMin = goodInterval + 1;
    easyInterval = constrainPassingInterval(
      easyRaw,
      easyMin,
      config.maxIntervalDays,
      ivlMod,
      fuzzFactor,
      config,
    );
  }

  switch (rating) {
    case 2: {
      const easeFactor = Math.max(
        config.minimumEaseFactor,
        current.easeFactor - 150,
      );
      return {
        queue: "Review",
        cardType: "Review",
        step: 0,
        interval: hardInterval,
        easeFactor,
        reps,
        lapses: current.lapses,
        due: scheduleAnkiDaysDue(
          now,
          hardInterval,
          config.rolloverHour,
          config.timezoneOffsetMinutes,
        ),
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
      };
    }
    case 3: {
      return {
        queue: "Review",
        cardType: "Review",
        step: 0,
        interval: goodInterval,
        easeFactor: current.easeFactor,
        reps,
        lapses: current.lapses,
        due: scheduleAnkiDaysDue(
          now,
          goodInterval,
          config.rolloverHour,
          config.timezoneOffsetMinutes,
        ),
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
      };
    }
    case 4: {
      return {
        queue: "Review",
        cardType: "Review",
        step: 0,
        interval: easyInterval,
        easeFactor: current.easeFactor + 150,
        reps,
        lapses: current.lapses,
        due: scheduleAnkiDaysDue(
          now,
          easyInterval,
          config.rolloverHour,
          config.timezoneOffsetMinutes,
        ),
        lastReviewedAt: now,
        leeched: false,
        reviewKind,
      };
    }
  }
}

const HOUR_SECS = 60 * 60;
const YEAR_SECS = 365 * DAY_SECS;
const MONTH_SECS = YEAR_SECS / 12;

function formatOneDecimal(value: number): string {
  return (Math.round(value * 10) / 10).toString();
}

/**
 * Formats a button interval (in seconds) matching Anki v3
 * `rslib/src/scheduler/timespan.rs::answer_button_time_collapsible`.
 */
export function formatAnkiButtonTime(
  seconds: number,
  collapseSecs = 0,
): string {
  const safeSecs = Math.max(0, seconds);
  if (safeSecs === 0) {
    return "End";
  }
  let label: string;
  if (safeSecs < 60) {
    label = `${Math.round(safeSecs)}s`;
  } else if (safeSecs < HOUR_SECS) {
    label = `${Math.round(safeSecs / 60)}m`;
  } else if (safeSecs < DAY_SECS) {
    label = `${formatOneDecimal(safeSecs / HOUR_SECS)}h`;
  } else if (safeSecs < MONTH_SECS) {
    label = `${Math.round(safeSecs / DAY_SECS)}d`;
  } else if (safeSecs < YEAR_SECS) {
    label = `${formatOneDecimal(safeSecs / MONTH_SECS)}mo`;
  } else {
    label = `${formatOneDecimal(safeSecs / YEAR_SECS)}y`;
  }
  return safeSecs < collapseSecs ? `<${label}` : label;
}

/**
 * Returns the un-fuzzed delay (in seconds) of the card's current Learning/Relearning step,
 * matching `rslib/src/scheduler/answering/current.rs` and `revlog.rs`.
 */
export function getCurrentStepDelaySecs(
  state: CardScheduleState,
  customConfig?: Partial<ScheduleConfig>,
): number | null {
  const cardType = resolveCardType(state);
  if (cardType !== "Learning" && cardType !== "Relearning") {
    return null;
  }
  const config: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, ...customConfig };
  const steps =
    cardType === "Relearning"
      ? config.relearningStepsMinutes
      : config.learningStepsMinutes;
  if (steps.length === 0) {
    return null;
  }
  const idx = Math.min(Math.max(0, state.step), steps.length - 1);
  return toStepSecs(steps[idx]!);
}

export function getIntervalEstimateLabel(
  current: CardScheduleState,
  rating: AnkiRating,
  now: Date = new Date(),
  customConfig?: Partial<ScheduleConfig>,
): string {
  const config: ScheduleConfig = { ...DEFAULT_SCHEDULE_CONFIG, ...customConfig };
  const hasDeterministicSeed = customConfig?.fuzzSeed != null;
  const next = calculateNextSchedule(current, rating, now, {
    ...customConfig,
    enableFuzz: hasDeterministicSeed ? (customConfig?.enableFuzz ?? true) : false,
    skipLearningFuzz: true,
  });

  if (next.queue === "Suspended") {
    return "Leech";
  }

  const collapseSecs = Math.max(0, config.learnAheadMinutes) * 60;
  if (next.queue === "Review" || next.queue === "DayLearn") {
    const dayStart = getAnkiDayStart(
      now,
      config.rolloverHour,
      config.timezoneOffsetMinutes,
    );
    const days =
      next.queue === "DayLearn"
        ? Math.max(1, Math.round((next.due.getTime() - dayStart.getTime()) / DAY_MS))
        : Math.max(1, next.interval);
    return formatAnkiButtonTime(days * DAY_SECS, collapseSecs);
  }

  const diffSecs = Math.max(1, (next.due.getTime() - now.getTime()) / SEC_MS);
  return formatAnkiButtonTime(diffSecs, collapseSecs);
}

// Re-export FSRS6_DEFAULT_PARAMETERS reference for convenience if needed by callers
export { FSRS6_DEFAULT_PARAMETERS };
