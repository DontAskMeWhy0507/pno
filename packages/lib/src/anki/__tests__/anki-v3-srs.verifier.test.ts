import {
  constrainedFuzzBounds,
  deterministicFuzzFactor,
  FUZZ_RANGES,
  learningIvlWithFuzz,
  minimumReviewFuzzInterval,
  withReviewFuzz,
} from "../fuzz";
import {
  FSRS5_DEFAULT_DECAY,
  FSRS6_DEFAULT_DECAY,
  FSRS6_DEFAULT_PARAMETERS,
  forgettingCurve,
  memoryStateFromSm2,
  nextInterval,
  nextStates,
  replayRevlogToMemoryState,
  type FsrsRevlogEntry,
} from "../fsrs";
import {
  evaluateFsrsParameters,
  optimizeFsrsParameters,
  type FsrsOptimizerItem,
} from "../fsrs-optimizer";
import {
  calculateEasyDaysModifiers,
  calculateSiblingModifiers,
  rescheduleInterval,
  selectWeightedInterval,
  type LoadBalancerInterval,
} from "../load-balancer";
import {
  calculateNextSchedule,
  formatAnkiButtonTime,
  getAnkiDayStart,
  getCurrentStepDelaySecs,
  getIntervalEstimateLabel,
  parseStepsString,
  resolveDeckOptions,
  type CardScheduleState,
  type ScheduleConfig,
} from "../srs";

const DAY_MS = 24 * 60 * 60 * 1000;
const SEC_MS = 1000;

// Fixed UTC anchor at 12:00 UTC (well past 04:00 rollover when tzOffset = 0)
const BASE_NOW = new Date("2026-06-15T12:00:00.000Z");

function makeBaseConfig(overrides?: Partial<ScheduleConfig>): Partial<ScheduleConfig> {
  return {
    rolloverHour: 4,
    timezoneOffsetMinutes: 0,
    enableFuzz: false,
    ...overrides,
  };
}

function makeReviewCard(
  overrides?: Partial<CardScheduleState>,
): CardScheduleState {
  return {
    queue: "Review",
    cardType: "Review",
    step: 0,
    interval: 10,
    easeFactor: 2500,
    reps: 5,
    lapses: 0,
    due: new Date("2026-06-15T04:00:00.000Z"), // due today (daysLate = 0)
    lastReviewedAt: new Date("2026-06-05T12:00:00.000Z"),
    ...overrides,
  };
}

describe("Anki v3 Fuzzing Contract (fuzz.ts — parity with rslib/scheduler/states/fuzz.rs)", () => {
  it("exports the 3 continuous cumulative FUZZ_RANGES tiers", () => {
    expect(FUZZ_RANGES).toHaveLength(3);
    expect(FUZZ_RANGES[0]).toEqual({ start: 2.5, end: 7.0, factor: 0.15 });
    expect(FUZZ_RANGES[1]).toEqual({ start: 7.0, end: 20.0, factor: 0.1 });
    expect(FUZZ_RANGES[2]?.start).toBe(20.0);
    expect(FUZZ_RANGES[2]?.factor).toBe(0.05);
    expect(FUZZ_RANGES[2]?.end).toBeGreaterThan(1e9);
  });

  it("matches fuzz.rs:147-196 with_review_fuzz exact lower/middle/upper bounds", () => {
    // No fuzz (fuzzFactor = null)
    expect(withReviewFuzz(null, 1.5, 1, 100)).toBe(2);
    expect(withReviewFuzz(null, 0.1, 1, 100)).toBe(1);
    expect(withReviewFuzz(null, 101.0, 1, 100)).toBe(100);

    const assertLowerMiddleUpper = (
      interval: number,
      minimum: number,
      maximum: number,
      lower: number,
      middle: number,
      upper: number,
    ) => {
      expect(withReviewFuzz(0.0, interval, minimum, maximum)).toBe(lower);
      expect(withReviewFuzz(0.5, interval, minimum, maximum)).toBe(middle);
      expect(withReviewFuzz(0.99, interval, minimum, maximum)).toBe(upper);
    };

    // No fuzzing for intervals 1.0 - 2.49
    assertLowerMiddleUpper(1.0, 1, 1000, 1, 1, 1);
    assertLowerMiddleUpper(2.49, 1, 1000, 2, 2, 2);

    // 1 day for intervals >= 2.5
    assertLowerMiddleUpper(2.5, 1, 1000, 2, 3, 4);
    // + 0.15/day in 2.5..7
    assertLowerMiddleUpper(7.0, 1, 1000, 5, 7, 9);
    // + 0.10/day in 7..20
    assertLowerMiddleUpper(17.0, 1, 1000, 14, 17, 20);
    // + 0.05/day above 20
    assertLowerMiddleUpper(37.0, 1, 1000, 33, 37, 41);

    // Ensure fuzz range of at least 2 when upper > 2 and upper < max
    assertLowerMiddleUpper(2.0, 2, 1000, 2, 2, 2);
    assertLowerMiddleUpper(2.0, 3, 1000, 3, 4, 4);
    assertLowerMiddleUpper(2.0, 3, 3, 3, 3, 3);

    // Fuzz range transitions
    assertLowerMiddleUpper(6.9, 3, 1000, 5, 7, 9);
    assertLowerMiddleUpper(7.0, 3, 1000, 5, 7, 9);
    assertLowerMiddleUpper(7.1, 3, 1000, 5, 7, 9);
    assertLowerMiddleUpper(19.9, 3, 1000, 17, 20, 23);
    assertLowerMiddleUpper(20.0, 3, 1000, 17, 20, 23);
    assertLowerMiddleUpper(20.1, 3, 1000, 17, 20, 23);

    // Respect limits and preserve uniform distribution of valid intervals
    assertLowerMiddleUpper(100.0, 101, 1000, 101, 105, 108);
    assertLowerMiddleUpper(100.0, 1, 99, 92, 96, 99);
    assertLowerMiddleUpper(100.0, 97, 103, 97, 100, 103);
  });

  it("handles inverted min > max in constrainedFuzzBounds without throwing (fuzz.rs:199)", () => {
    expect(() => constrainedFuzzBounds(1.0, 3, 2)).not.toThrow();
    expect(constrainedFuzzBounds(1.0, 3, 2)).toEqual([2, 2]);
  });

  it("matches fuzz.rs:204-208 minimumReviewFuzzInterval", () => {
    expect(minimumReviewFuzzInterval(2.7269483, 4, 36500)).toBe(4);
    expect(minimumReviewFuzzInterval(2.7269483, 5, 36500)).toBe(0);
    expect(minimumReviewFuzzInterval(4.591988, 4, 36500)).toBe(5);
  });

  it("applies bounded deterministic intraday learning fuzz via learningIvlWithFuzz", () => {
    expect(learningIvlWithFuzz(null, 600)).toBe(600);
    expect(learningIvlWithFuzz(undefined, 600)).toBe(600);
    // Too small to have any integer extra fuzz (floor(1 * 0.25) = 0)
    expect(learningIvlWithFuzz(BigInt(42), 1)).toBe(1);

    // 60s -> up to +25% = +15s, exclusive upper bound 75
    for (let seed = 0; seed < 50; seed++) {
      const fuzzed = learningIvlWithFuzz(BigInt(seed), 60);
      expect(Number.isInteger(fuzzed)).toBe(true);
      expect(fuzzed).toBeGreaterThanOrEqual(60);
      expect(fuzzed).toBeLessThan(75);
    }

    // 3600s -> 25% is 900s, capped at +300s (5 min), exclusive upper bound 3900
    for (let seed = 0; seed < 50; seed++) {
      const fuzzed = learningIvlWithFuzz(BigInt(seed), 3600);
      expect(fuzzed).toBeGreaterThanOrEqual(3600);
      expect(fuzzed).toBeLessThan(3900);
    }

    // Deterministic for the same seed
    expect(learningIvlWithFuzz(BigInt(123456), 600)).toBe(
      learningIvlWithFuzz(BigInt(123456), 600),
    );
  });

  it("produces deterministic uniform factors in [0, 1) from deterministicFuzzFactor", () => {
    const a1 = deterministicFuzzFactor("user-1:term-1:3");
    const a2 = deterministicFuzzFactor("user-1:term-1:3");
    const b = deterministicFuzzFactor("user-1:term-1:4");

    expect(a1).toBe(a2);
    expect(a1).toBeGreaterThanOrEqual(0);
    expect(a1).toBeLessThan(1);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThan(1);
    expect(a1).not.toBe(b);

    const samples = new Set<number>();
    for (let i = 0; i < 30; i++) {
      const f = deterministicFuzzFactor(BigInt(i + 1));
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThan(1);
      samples.add(f);
    }
    expect(samples.size).toBeGreaterThan(25);
  });
});

describe("Anki v3 SM-2 Fixes (srs.ts — parity with review.rs, relearning.rs, steps.rs)", () => {
  describe("Review Hard (no overdue bonus, hardMult <= 1.0 floor, Good guard)", () => {
    it("gives Review Hard NO overdue bonus when daysLate > 0", () => {
      const card = makeReviewCard({
        interval: 10,
        due: new Date(BASE_NOW.getTime() - 20 * DAY_MS), // 20 days late
      });
      const next = calculateNextSchedule(
        card,
        2,
        BASE_NOW,
        makeBaseConfig({ hardIntervalMultiplier: 1.2, intervalModifier: 1.0 }),
      );
      // Anki v3: round(10 * 1.2) = 12, NOT round((10 + 20/4) * 1.2) = 18
      expect(next.interval).toBe(12);
      expect(next.queue).toBe("Review");
      expect(next.cardType).toBe("Review");
      expect(next.reviewKind).toBe("Review");
    });

    it("matches review.rs:385 low_hard_multiplier_does_not_pull_good_down", () => {
      const card = makeReviewCard({
        interval: 2,
        easeFactor: 1300,
        due: new Date("2026-06-15T04:00:00.000Z"),
      });
      const cfg = makeBaseConfig({
        hardIntervalMultiplier: 0.1,
        enableFuzz: true,
        fuzzFactor: 0.0,
      });

      const hard = calculateNextSchedule(card, 2, BASE_NOW, cfg);
      const good = calculateNextSchedule(card, 3, BASE_NOW, cfg);
      const easy = calculateNextSchedule(card, 4, BASE_NOW, cfg);

      expect([hard.interval, good.interval, easy.interval]).toEqual([1, 3, 4]);
    });

    it("matches review.rs:357 extreme_multiplier_fuzz", () => {
      const card = makeReviewCard({
        interval: 1,
        easeFactor: 1300,
        due: new Date("2026-06-15T04:00:00.000Z"),
      });

      const run = (overrides: Partial<ScheduleConfig>) => [
        calculateNextSchedule(card, 2, BASE_NOW, makeBaseConfig(overrides))
          .interval,
        calculateNextSchedule(card, 3, BASE_NOW, makeBaseConfig(overrides))
          .interval,
        calculateNextSchedule(card, 4, BASE_NOW, makeBaseConfig(overrides))
          .interval,
      ];

      expect(run({ enableFuzz: true, fuzzFactor: 0.0 })).toEqual([2, 3, 4]);
      expect(
        run({ intervalModifier: 0.1, enableFuzz: true, fuzzFactor: 0.0 }),
      ).toEqual([2, 3, 4]);
      expect(
        run({ intervalModifier: 0.1, enableFuzz: true, fuzzFactor: 0.99 }),
      ).toEqual([2, 4, 6]);
      expect(
        run({
          intervalModifier: 10.0,
          maxIntervalDays: 5,
          enableFuzz: true,
          fuzzFactor: 0.99,
        }),
      ).toEqual([5, 5, 5]);
    });

    it("allows hardIntervalMultiplier down to 0.05 in resolveDeckOptions", () => {
      const resolved = resolveDeckOptions({ hardIntervalMultiplier: 0.1 });
      expect(resolved.hardIntervalMultiplier).toBeCloseTo(0.1, 5);
      expect(
        resolveDeckOptions({ hardIntervalMultiplier: 0.01 })
          .hardIntervalMultiplier,
      ).toBeCloseTo(0.05, 5);
    });
  });

  describe("Early Reviews (daysLate < 0)", () => {
    it("computes early Hard/Good/Easy without fuzz and marks reviewKind as Filtered", () => {
      // Scheduled 10d, due 6 days in the future => daysLate = -6, elapsedDays = 4
      const card = makeReviewCard({
        interval: 10,
        easeFactor: 2500,
        due: new Date("2026-06-21T04:00:00.000Z"),
      });
      const cfg = makeBaseConfig({
        hardIntervalMultiplier: 1.2,
        easyIntervalBonus: 1.3,
        intervalModifier: 1.0,
        enableFuzz: true,
        fuzzFactor: 0.99, // Must be ignored for early reviews!
      });

      const hard = calculateNextSchedule(card, 2, BASE_NOW, cfg);
      const good = calculateNextSchedule(card, 3, BASE_NOW, cfg);
      const easy = calculateNextSchedule(card, 4, BASE_NOW, cfg);

      // Hard: max(4 * 1.2, 10 * 0.6) = 6
      expect(hard.interval).toBe(6);
      expect(hard.reviewKind).toBe("Filtered");
      // Good: max(4 * 2.5, 10) = 10
      expect(good.interval).toBe(10);
      expect(good.reviewKind).toBe("Filtered");
      // Easy: reducedBonus = 1.3 - (1.3 - 1)/2 = 1.15; round(10 * 1.15) = 12
      expect(easy.interval).toBe(12);
      expect(easy.reviewKind).toBe("Filtered");
    });
  });

  describe("Relearning (relearning.rs parity)", () => {
    const makeRelearningCard = (
      overrides?: Partial<CardScheduleState>,
    ): CardScheduleState => ({
      queue: "Learning",
      cardType: "Relearning",
      step: 0,
      interval: 3,
      easeFactor: 2500,
      reps: 6,
      lapses: 1,
      due: BASE_NOW,
      lastReviewedAt: new Date(BASE_NOW.getTime() - 10 * 60 * 1000),
      ...overrides,
    });

    it("Again in Relearning re-applies lapseNewIntervalMultiplier without incrementing lapses or reducing ease", () => {
      const card = makeRelearningCard({ interval: 3, lapses: 1, easeFactor: 2500 });
      const next = calculateNextSchedule(
        card,
        1,
        BASE_NOW,
        makeBaseConfig({
          relearningStepsMinutes: [10],
          lapseNewIntervalMultiplier: 0.0,
          minimumLapseIntervalDays: 1,
        }),
      );
      expect(next.cardType).toBe("Relearning");
      expect(next.queue).toBe("Learning");
      expect(next.step).toBe(0);
      expect(next.interval).toBe(1);
      expect(next.lapses).toBe(1);
      expect(next.easeFactor).toBe(2500);
    });

    it("Good on last Relearning step exits to Review WITHOUT double-fuzzing", () => {
      const card = makeRelearningCard({ interval: 10 });
      const next = calculateNextSchedule(
        card,
        3,
        BASE_NOW,
        makeBaseConfig({
          relearningStepsMinutes: [10],
          enableFuzz: true,
          fuzzFactor: 0.99,
        }),
      );
      expect(next.queue).toBe("Review");
      expect(next.cardType).toBe("Review");
      expect(next.interval).toBe(10);
    });

    it("Easy in Relearning exits to Review with interval = current.interval + 1 (not easyIntervalDays, no fuzz)", () => {
      const card = makeRelearningCard({ interval: 3 });
      const next = calculateNextSchedule(
        card,
        4,
        BASE_NOW,
        makeBaseConfig({
          relearningStepsMinutes: [10],
          easyIntervalDays: 15,
          enableFuzz: true,
          fuzzFactor: 0.99,
        }),
      );
      expect(next.queue).toBe("Review");
      expect(next.cardType).toBe("Review");
      expect(next.interval).toBe(4);
    });

    it("multi-step Relearning [5, 10]: Again resets to step 0, Hard keeps step, Good advances then graduates", () => {
      const cfg = makeBaseConfig({ relearningStepsMinutes: [5, 10] });
      const atStep0 = makeRelearningCard({ step: 0, interval: 10 });
      const goodStep1 = calculateNextSchedule(atStep0, 3, BASE_NOW, cfg);
      expect(goodStep1.cardType).toBe("Relearning");
      expect(goodStep1.step).toBe(1);

      const hardAtStep1 = calculateNextSchedule(goodStep1, 2, BASE_NOW, cfg);
      expect(hardAtStep1.cardType).toBe("Relearning");
      expect(hardAtStep1.step).toBe(1);

      const againAtStep1 = calculateNextSchedule(goodStep1, 1, BASE_NOW, cfg);
      expect(againAtStep1.cardType).toBe("Relearning");
      expect(againAtStep1.step).toBe(0);

      const grad = calculateNextSchedule(goodStep1, 3, BASE_NOW, cfg);
      expect(grad.queue).toBe("Review");
      expect(grad.cardType).toBe("Review");
    });
  });

  describe("Empty [] and Sub-Minute Steps (steps.rs parity)", () => {
    it("preserves empty [] and sub-minute steps in resolveDeckOptions and parseStepsString", () => {
      const emptyOpts = resolveDeckOptions({
        learningStepsMinutes: [],
        relearningStepsMinutes: [],
      });
      expect(emptyOpts.learningStepsMinutes).toEqual([]);
      expect(emptyOpts.relearningStepsMinutes).toEqual([]);

      const subMinOpts = resolveDeckOptions({
        learningStepsMinutes: [0.25, 0.5],
        relearningStepsMinutes: [0.5],
      });
      expect(subMinOpts.learningStepsMinutes).toEqual([0.25, 0.5]);
      expect(subMinOpts.relearningStepsMinutes).toEqual([0.5]);

      expect(parseStepsString("15s 30s 1m 10m 1d")).toEqual([
        0.25, 0.5, 1, 10, 1440,
      ]);
      expect(parseStepsString("")).toEqual([]);
    });

    it("graduates New cards immediately when learningStepsMinutes is []", () => {
      const newCard: CardScheduleState = {
        queue: "New",
        cardType: "New",
        step: 0,
        interval: 0,
        easeFactor: 2500,
        reps: 0,
        lapses: 0,
        due: BASE_NOW,
        lastReviewedAt: null,
      };
      const cfg = makeBaseConfig({
        learningStepsMinutes: [],
        graduatingIntervalDays: 2,
        easyIntervalDays: 5,
      });

      for (const rating of [1, 2, 3] as const) {
        const next = calculateNextSchedule(newCard, rating, BASE_NOW, cfg);
        expect(next.queue).toBe("Review");
        expect(next.cardType).toBe("Review");
        expect(next.interval).toBe(2);
      }
      const easy = calculateNextSchedule(newCard, 4, BASE_NOW, cfg);
      expect(easy.queue).toBe("Review");
      expect(easy.cardType).toBe("Review");
      expect(easy.interval).toBe(5);
    });

    it("exits Review lapse directly to Review when relearningStepsMinutes is []", () => {
      const card = makeReviewCard({ interval: 20, lapses: 0, easeFactor: 2500 });
      const next = calculateNextSchedule(
        card,
        1,
        BASE_NOW,
        makeBaseConfig({
          relearningStepsMinutes: [],
          lapseNewIntervalMultiplier: 0.5,
          minimumLapseIntervalDays: 1,
        }),
      );
      expect(next.queue).toBe("Review");
      expect(next.cardType).toBe("Review");
      expect(next.interval).toBe(10);
      expect(next.lapses).toBe(1);
      expect(next.easeFactor).toBe(2300);
    });

    it("computes exact sub-minute delays (15s, 30s -> Hard=22s, Good=30s) and single-step 3d -> Hard=4d", () => {
      const newCard: CardScheduleState = {
        queue: "New",
        cardType: "New",
        step: 0,
        interval: 0,
        easeFactor: 2500,
        reps: 0,
        lapses: 0,
        due: BASE_NOW,
        lastReviewedAt: null,
      };

      const subCfg = makeBaseConfig({ learningStepsMinutes: [0.25, 0.5] });
      const again = calculateNextSchedule(newCard, 1, BASE_NOW, subCfg);
      const hard = calculateNextSchedule(newCard, 2, BASE_NOW, subCfg);
      const good = calculateNextSchedule(newCard, 3, BASE_NOW, subCfg);

      expect(again.queue).toBe("Learning");
      expect(again.cardType).toBe("Learning");
      expect(again.due.getTime() - BASE_NOW.getTime()).toBe(15 * SEC_MS);
      expect(hard.due.getTime() - BASE_NOW.getTime()).toBe(22 * SEC_MS);
      expect(good.due.getTime() - BASE_NOW.getTime()).toBe(30 * SEC_MS);

      // Single-step 3d (4320m) -> Hard = min(4.5d, 3d + 1d) = 4d (DayLearn)
      const dayCfg = makeBaseConfig({ learningStepsMinutes: [3 * 1440] });
      const hard3d = calculateNextSchedule(newCard, 2, BASE_NOW, dayCfg);
      expect(hard3d.queue).toBe("DayLearn");
      expect(hard3d.cardType).toBe("Learning");
      const dayStart = new Date("2026-06-15T04:00:00.000Z");
      expect(hard3d.due.getTime() - dayStart.getTime()).toBe(4 * DAY_MS);
    });
  });

  describe("Leech Threshold Math.ceil(threshold / 2) and leeched flag", () => {
    it("matches review.rs:328-354 for odd (3), even (8), 1, and 0 thresholds", () => {
      const checkLeech = (priorLapses: number, threshold: number) => {
        const card = makeReviewCard({ lapses: priorLapses });
        return calculateNextSchedule(
          card,
          1,
          BASE_NOW,
          makeBaseConfig({ leechThreshold: threshold, leechAction: "tag_only" }),
        ).leeched;
      };

      // threshold = 3 -> half = ceil(1.5) = 2 -> triggers at nextLapses 3, 5, 7 (NOT 4, 6)
      expect(checkLeech(0, 3)).toBe(false); // nextLapses = 1
      expect(checkLeech(1, 3)).toBe(false); // nextLapses = 2
      expect(checkLeech(2, 3)).toBe(true); // nextLapses = 3
      expect(checkLeech(3, 3)).toBe(false); // nextLapses = 4
      expect(checkLeech(4, 3)).toBe(true); // nextLapses = 5
      expect(checkLeech(5, 3)).toBe(false); // nextLapses = 6
      expect(checkLeech(6, 3)).toBe(true); // nextLapses = 7

      // threshold = 8 -> half = 4 -> triggers at nextLapses 8, 12
      expect(checkLeech(6, 8)).toBe(false); // 7
      expect(checkLeech(7, 8)).toBe(true); // 8
      expect(checkLeech(8, 8)).toBe(false); // 9
      expect(checkLeech(10, 8)).toBe(false); // 11
      expect(checkLeech(11, 8)).toBe(true); // 12

      // threshold = 1 -> triggers on every lapse 1, 2, 3
      expect(checkLeech(0, 1)).toBe(true);
      expect(checkLeech(1, 1)).toBe(true);
      expect(checkLeech(2, 1)).toBe(true);

      // threshold = 0 -> disabled
      expect(checkLeech(0, 0)).toBe(false);
      expect(checkLeech(9, 0)).toBe(false);
    });

    it("returns leeched: true for both suspend and tag_only actions and preserves cardType on suspend", () => {
      const card = makeReviewCard({ lapses: 7 });

      const suspended = calculateNextSchedule(
        card,
        1,
        BASE_NOW,
        makeBaseConfig({
          leechThreshold: 8,
          leechAction: "suspend",
          relearningStepsMinutes: [10],
        }),
      );
      expect(suspended.leeched).toBe(true);
      expect(suspended.queue).toBe("Suspended");
      expect(suspended.cardType).toBe("Relearning");

      const taggedOnly = calculateNextSchedule(
        card,
        1,
        BASE_NOW,
        makeBaseConfig({
          leechThreshold: 8,
          leechAction: "tag_only",
          relearningStepsMinutes: [10],
        }),
      );
      expect(taggedOnly.leeched).toBe(true);
      expect(taggedOnly.queue).toBe("Learning");
      expect(taggedOnly.cardType).toBe("Relearning");
    });
  });
});

describe("FSRS-6 Core Contract (fsrs.ts — parity with rslib/scheduler/fsrs)", () => {
  it("exports 21 FSRS-6 default parameters matching Anki fsrs 6.6.2", () => {
    expect(FSRS6_DEFAULT_PARAMETERS).toHaveLength(21);
    expect(FSRS6_DEFAULT_DECAY).toBeCloseTo(0.1542, 4);
    expect(FSRS5_DEFAULT_DECAY).toBeCloseTo(0.5, 4);
    expect(FSRS6_DEFAULT_PARAMETERS[0]).toBeCloseTo(0.212, 4);
    expect(FSRS6_DEFAULT_PARAMETERS[20]).toBeCloseTo(0.1542, 4);
  });

  it("satisfies R(S, S) ≈ 0.9 and nextInterval(S, 0.9) ≈ S for both FSRS-6 and FSRS-5", () => {
    for (const decay of [FSRS6_DEFAULT_DECAY, FSRS5_DEFAULT_DECAY]) {
      for (const stability of [0.5, 5, 30, 100, 365]) {
        expect(forgettingCurve(stability, stability, decay)).toBeCloseTo(0.9, 6);
        expect(forgettingCurve(0, stability, decay)).toBeCloseTo(1.0, 6);
        expect(nextInterval(stability, 0.9, decay)).toBeCloseTo(stability, 4);
      }
      // Higher desired retention -> shorter interval; lower retention -> longer interval
      expect(nextInterval(20, 0.95, decay)).toBeLessThan(20);
      expect(nextInterval(20, 0.8, decay)).toBeGreaterThan(20);
    }
  });

  it("computes valid nextStates for New, Same-day (elapsed=0), and Review (elapsed>0)", () => {
    // New card (memoryState = null)
    const initial = nextStates(null, 0.9, 0, FSRS6_DEFAULT_PARAMETERS);
    expect(initial.again.memory.stability).toBeCloseTo(
      FSRS6_DEFAULT_PARAMETERS[0]!,
      4,
    );
    expect(initial.hard.memory.stability).toBeGreaterThan(
      initial.again.memory.stability,
    );
    expect(initial.good.memory.stability).toBeGreaterThan(
      initial.hard.memory.stability,
    );
    expect(initial.easy.memory.stability).toBeGreaterThan(
      initial.good.memory.stability,
    );
    expect(initial.again.memory.difficulty).toBeGreaterThanOrEqual(
      initial.easy.memory.difficulty,
    );

    // Same-day review (elapsedDays = 0)
    const sameDay = nextStates(
      initial.good.memory,
      0.9,
      0,
      FSRS6_DEFAULT_PARAMETERS,
    );
    expect(sameDay.good.memory.stability).toBeGreaterThanOrEqual(
      initial.good.memory.stability,
    );
    expect(sameDay.again.memory.stability).toBeLessThanOrEqual(
      sameDay.good.memory.stability,
    );

    // Inter-day review (elapsedDays = 10 on stability = 10)
    const rev = nextStates(
      { stability: 10, difficulty: 5 },
      0.9,
      10,
      FSRS6_DEFAULT_PARAMETERS,
    );
    expect(rev.again.memory.stability).toBeLessThan(10);
    expect(rev.good.memory.stability).toBeGreaterThan(10);
    expect(rev.easy.memory.stability).toBeGreaterThan(rev.good.memory.stability);
    expect(rev.hard.interval).toBeLessThan(rev.good.interval);
    expect(rev.good.interval).toBeLessThan(rev.easy.interval);
    expect(rev.again.memory.difficulty).toBeGreaterThan(5);
    expect(rev.easy.memory.difficulty).toBeLessThan(5);
  });

  it("supports FSRS short-term (< 0.5d) scheduling in calculateNextSchedule when steps are empty", () => {
    const newCard: CardScheduleState = {
      queue: "New",
      cardType: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: BASE_NOW,
      lastReviewedAt: null,
    };
    const fsrsCfg = makeBaseConfig({
      schedulerAlgorithm: "fsrs",
      learningStepsMinutes: [],
      relearningStepsMinutes: [],
      fsrsDesiredRetention: 0.9,
      fsrsWeights: [...FSRS6_DEFAULT_PARAMETERS],
    });

    // Again on New: w[0] = 0.212d < 0.5d => stays in Learning with ~18316s delay
    const againNew = calculateNextSchedule(newCard, 1, BASE_NOW, fsrsCfg);
    expect(againNew.queue).toBe("Learning");
    expect(againNew.cardType).toBe("Learning");
    expect(againNew.stability).toBeCloseTo(0.212, 3);
    const delaySecs = Math.round(
      (againNew.due.getTime() - BASE_NOW.getTime()) / SEC_MS,
    );
    expect(delaySecs).toBeGreaterThan(18000);
    expect(delaySecs).toBeLessThan(18600);

    // Good on New: w[2] = 2.3065d >= 0.5d => graduates to Review
    const goodNew = calculateNextSchedule(newCard, 3, BASE_NOW, fsrsCfg);
    expect(goodNew.queue).toBe("Review");
    expect(goodNew.cardType).toBe("Review");
    expect(goodNew.interval).toBeGreaterThanOrEqual(2);
    expect(goodNew.stability).toBeCloseTo(2.3065, 3);
  });

  it("matches memory_state.rs:615,675 for memoryStateFromSm2", () => {
    const mid = memoryStateFromSm2(2.5, 100, 0.9, FSRS6_DEFAULT_PARAMETERS);
    expect(Math.round(mid.stability)).toBe(100);
    expect(mid.difficulty).toBeCloseTo(5.0, 1);

    const hard = memoryStateFromSm2(1.3, 100, 0.9, FSRS6_DEFAULT_PARAMETERS);
    expect(Math.round(hard.stability)).toBe(100);
    expect(Math.round(hard.difficulty)).toBe(10);
    expect(hard.difficulty).toBeGreaterThanOrEqual(9.5);
    expect(hard.difficulty).toBeLessThanOrEqual(10.0);
  });

  it("replays revlogs while skipping Filtered/Manual and respecting ignoreRevlogsBefore", () => {
    const day0 = new Date("2026-01-01T12:00:00.000Z");
    const day3 = new Date("2026-01-04T12:00:00.000Z");
    const day10 = new Date("2026-01-11T12:00:00.000Z");
    const day25 = new Date("2026-01-26T12:00:00.000Z");

    const cleanLogs: FsrsRevlogEntry[] = [
      { rating: 3, kind: "Learning", reviewedAt: day0, interval: 1, easeFactor: 2500 },
      { rating: 3, kind: "Review", reviewedAt: day3, interval: 6, easeFactor: 2500 },
      { rating: 3, kind: "Review", reviewedAt: day10, interval: 15, easeFactor: 2500 },
    ];
    const noisyLogs: FsrsRevlogEntry[] = [
      cleanLogs[0]!,
      // Filtered & Manual reviews MUST be skipped
      { rating: 1, kind: "Filtered", reviewedAt: new Date("2026-01-02T12:00:00.000Z"), interval: 1, easeFactor: 2500 },
      { rating: 1, kind: "Manual", reviewedAt: new Date("2026-01-03T12:00:00.000Z"), interval: 1, easeFactor: 2500 },
      cleanLogs[1]!,
      cleanLogs[2]!,
    ];

    const stateClean = replayRevlogToMemoryState(cleanLogs, {
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
    });
    const stateNoisy = replayRevlogToMemoryState(noisyLogs, {
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
    });

    expect(stateClean).not.toBeNull();
    expect(stateNoisy).not.toBeNull();
    expect(stateNoisy!.stability).toBeCloseTo(stateClean!.stability, 5);
    expect(stateNoisy!.difficulty).toBeCloseTo(stateClean!.difficulty, 5);

    // ignoreRevlogsBefore excludes logs before cutoff
    const logsWithReset: FsrsRevlogEntry[] = [
      ...cleanLogs,
      { rating: 3, kind: "Learning", reviewedAt: day25, interval: 1, easeFactor: 2500 },
    ];
    const ignored = replayRevlogToMemoryState(logsWithReset, {
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
      ignoreRevlogsBefore: new Date("2026-01-20T00:00:00.000Z"),
    });
    expect(ignored).not.toBeNull();
    expect(ignored!.stability).toBeCloseTo(FSRS6_DEFAULT_PARAMETERS[2]!, 3);
  });
});

describe("FSRS-6 Optimizer Contract (fsrs-optimizer.ts)", () => {
  // Deterministic Mulberry32 PRNG for reproducible synthetic review logs
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildSyntheticDataset(
    cardCount: number,
    reviewsPerCard: number,
  ): FsrsOptimizerItem[] {
    const rng = mulberry32(20260615);
    // True student has slightly stronger retention than defaults so optimizer can improve logLoss
    const trueWeights = [...FSRS6_DEFAULT_PARAMETERS];
    trueWeights[0] = 0.5;
    trueWeights[2] = 4.2;
    trueWeights[8] = 2.25;
    const decay = trueWeights[20]!;

    const items: FsrsOptimizerItem[] = [];
    for (let c = 0; c < cardCount; c++) {
      const reviews: Array<{ rating: 1 | 2 | 3 | 4; deltaT: number }> = [];
      const firstRating: 1 | 2 | 3 | 4 =
        rng() < 0.2 ? 1 : rng() < 0.4 ? 2 : rng() < 0.85 ? 3 : 4;
      reviews.push({ rating: firstRating, deltaT: 0 });

      let state = nextStates(null, 0.9, 0, trueWeights);
      let mem =
        firstRating === 1
          ? state.again.memory
          : firstRating === 2
            ? state.hard.memory
            : firstRating === 3
              ? state.good.memory
              : state.easy.memory;

      for (let r = 1; r < reviewsPerCard; r++) {
        const scheduled = Math.max(1, Math.round(nextInterval(mem.stability, 0.85, decay)));
        const deltaT = Math.max(
          1,
          Math.min(365, Math.round(scheduled * (0.6 + rng() * 1.1))),
        );
        const probRecall = forgettingCurve(deltaT, mem.stability, decay);
        const u = rng();
        const rating: 1 | 2 | 3 | 4 =
          u > probRecall ? 1 : u < probRecall * 0.15 ? 4 : u < probRecall * 0.35 ? 2 : 3;
        reviews.push({ rating, deltaT });

        state = nextStates(mem, 0.9, deltaT, trueWeights);
        mem =
          rating === 1
            ? state.again.memory
            : rating === 2
              ? state.hard.memory
              : rating === 3
                ? state.good.memory
                : state.easy.memory;
      }
      items.push({ reviews });
    }
    return items;
  }

  it("evaluates parameters via evaluateFsrsParameters returning finite { logLoss, rmseBins }", () => {
    const items = buildSyntheticDataset(30, 6);
    const metrics = evaluateFsrsParameters(items, FSRS6_DEFAULT_PARAMETERS);

    expect(Number.isFinite(metrics.logLoss)).toBe(true);
    expect(metrics.logLoss).toBeGreaterThan(0);
    expect(metrics.logLoss).toBeLessThan(2);
    expect(Number.isFinite(metrics.rmseBins)).toBe(true);
    expect(metrics.rmseBins).toBeGreaterThanOrEqual(0);
    expect(metrics.rmseBins).toBeLessThanOrEqual(1);
  });

  it("optimizes 21 finite bounded FSRS-6 weights with logLoss <= defaultLogLoss in < 5s", () => {
    const items = buildSyntheticDataset(50, 7); // 350 total reviews (300 evaluable)
    const start = Date.now();
    const result = optimizeFsrsParameters(items);
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(5000);
    expect(result.weights).toHaveLength(21);
    for (const w of result.weights) {
      expect(Number.isFinite(w)).toBe(true);
      expect(w).toBeGreaterThanOrEqual(0);
      expect(w).toBeLessThanOrEqual(100);
    }

    expect(Number.isFinite(result.logLoss)).toBe(true);
    expect(Number.isFinite(result.defaultLogLoss)).toBe(true);
    expect(result.logLoss).toBeLessThanOrEqual(result.defaultLogLoss + 1e-6);
    expect(result.rmseBins).toBeGreaterThanOrEqual(0);
    expect(result.rmseBins).toBeLessThanOrEqual(1);
    expect(result.defaultRmseBins).toBeGreaterThanOrEqual(0);
    expect(result.defaultRmseBins).toBeLessThanOrEqual(1);
    expect(result.cardCount).toBe(50);
    expect(result.reviewCount).toBeGreaterThanOrEqual(300);
  });
});

describe("Anki v3 Load Balancer Contract (load-balancer.ts — parity with rescheduler.rs & load_balancer.rs)", () => {
  it("selectWeightedInterval prefers lower-load day, respects Easy Days, and is deterministic per seed", () => {
    // Low load (day 6: 1 card) vs high load (day 5: 100 cards)
    const candidates: LoadBalancerInterval[] = [
      { targetInterval: 5, reviewCount: 100, siblingModifier: 1.0, easyDaysModifier: 1.0 },
      { targetInterval: 6, reviewCount: 1, siblingModifier: 1.0, easyDaysModifier: 1.0 },
    ];

    let day5 = 0;
    let day6 = 0;
    for (let seed = 0; seed < 100; seed++) {
      const picked = selectWeightedInterval(candidates, BigInt(seed));
      if (picked === 5) day5++;
      else if (picked === 6) day6++;
      else throw new Error(`Unexpected interval ${picked}`);
    }
    expect(day6).toBeGreaterThan(day5);

    // Deterministic per seed
    const first = selectWeightedInterval(candidates, BigInt(99));
    for (let i = 0; i < 10; i++) {
      expect(selectWeightedInterval(candidates, BigInt(99))).toBe(first);
    }

    // Respects Easy Days Minimum modifier (0.0001)
    const easyDayCandidates: LoadBalancerInterval[] = [
      { targetInterval: 5, reviewCount: 1, siblingModifier: 1.0, easyDaysModifier: 0.0001 },
      { targetInterval: 6, reviewCount: 1, siblingModifier: 1.0, easyDaysModifier: 1.0 },
    ];
    let preferred = 0;
    for (let seed = 0; seed < 100; seed++) {
      if (selectWeightedInterval(easyDayCandidates, BigInt(seed)) === 6) {
        preferred++;
      }
    }
    expect(preferred).toBeGreaterThanOrEqual(98);

    // Null seed returns null
    expect(selectWeightedInterval(candidates, null)).toBeNull();
  });

  it("calculateEasyDaysModifiers returns 0.0001 for Minimum and penalizes overloaded Reduced days", () => {
    // Mon=Normal(1), Tue=Minimum(0), Wed=Reduced(0.5), Thu..Sun=Normal(1)
    const easyDays = [1, 0, 0.5, 1, 1, 1, 1];
    // Candidate days: Mon (10), Tue (10), Wed (20 -> normalized 40 > (20)/(1+0.0001) = 20 -> Minimum!)
    const mods = calculateEasyDaysModifiers(easyDays, [0, 1, 2], [10, 10, 20]);
    expect(mods).toHaveLength(3);
    expect(mods[0]).toBeCloseTo(1.0, 4);
    expect(mods[1]).toBeCloseTo(0.0001, 6);
    expect(mods[2]).toBeCloseTo(0.0001, 6);
  });

  it("calculateSiblingModifiers suppresses the sibling day and tapers across +/-5 days", () => {
    const mods = calculateSiblingModifiers(new Set([5]), 3, 7); // days [3,4,5,6,7]
    expect(mods).toHaveLength(5);
    expect(mods[2]).toBeLessThan(1e-4); // day 5 (exact sibling day = 1e-6)
    expect(mods[1]).toBeCloseTo(0.2, 4); // day 4 (-1)
    expect(mods[3]).toBeCloseTo(0.2, 4); // day 6 (+1)
    expect(mods[0]).toBeCloseTo(0.4, 4); // day 3 (-2)
    expect(mods[4]).toBeCloseTo(0.4, 4); // day 7 (+2)
  });

  it("rescheduleInterval never reschedules overdue cards, never moves to past, and avoids Minimum easy days", () => {
    const dueCounts = new Map<number, number>([
      [5, 100],
      [6, 1],
    ]);

    // Overdue (afterDays < daysElapsed) => null (rescheduler.rs:231)
    expect(
      rescheduleInterval({
        interval: 10,
        minimumInterval: 1,
        maximumInterval: 10,
        daysElapsed: 20,
        today: 0,
        dueCountsByDay: dueCounts,
        fuzzSeed: BigInt(1),
      }),
    ).toBeNull();

    // Never moves into the past and stays within [min(lo,hi), hi]
    for (let seed = 0; seed < 30; seed++) {
      const ivl = rescheduleInterval({
        interval: 10,
        minimumInterval: 1,
        maximumInterval: 11,
        daysElapsed: 5,
        today: 0,
        dueCountsByDay: dueCounts,
        fuzzSeed: BigInt(seed),
      });
      expect(ivl).not.toBeNull();
      expect(ivl!).toBeGreaterThanOrEqual(5);
      expect(ivl!).toBeLessThanOrEqual(11);
    }

    // Avoids 0% easy day when another day is available (rescheduler.rs:382)
    // todayWeekday = 0 (Monday), daysElapsed = 0 => ivl 5 is Saturday (5), ivl 6 is Sunday (6)
    const easyDays = [1, 1, 1, 1, 1, 0, 1]; // Saturday = Minimum
    let pickedSun = 0;
    for (let seed = 0; seed < 50; seed++) {
      const ivl = rescheduleInterval({
        interval: 5.5,
        minimumInterval: 5,
        maximumInterval: 6,
        daysElapsed: 0,
        today: 0,
        todayWeekday: 0,
        dueCountsByDay: new Map([
          [5, 1],
          [6, 1],
        ]),
        easyDaysPercentages: easyDays,
        fuzzSeed: BigInt(seed),
      });
      if (ivl === 6) pickedSun++;
    }
    expect(pickedSun).toBeGreaterThanOrEqual(49);
  });
});

describe("Anki v3 Parity Fixes (srs.ts — FSRS short-term steps guard, SM-2 Load Balancer, Leech cadence)", () => {
  const NOW = new Date("2026-06-15T12:00:00.000Z");

  it("matches Anki learning/relearning FSRS short-term-with-steps behavior (Good stays short-term, Easy always graduates)", () => {
    const cfg = {
      schedulerAlgorithm: "fsrs" as const,
      learningStepsMinutes: [1, 10],
      relearningStepsMinutes: [10],
      fsrsEnableShortTermWithSteps: true,
      fsrsDesiredRetention: 0.99, // forces short chosen.interval (< 0.5d)
      enableFuzz: false,
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
    };

    const newCard: CardScheduleState = {
      queue: "New",
      cardType: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: NOW,
      lastReviewedAt: null,
    };

    const easyRes = calculateNextSchedule(newCard, 4, NOW, cfg);
    expect(easyRes.queue).toBe("Review");
    expect(easyRes.cardType).toBe("Review");
    expect(easyRes.interval).toBeGreaterThanOrEqual(1);

    const lastStepCard: CardScheduleState = {
      ...newCard,
      queue: "Learning",
      cardType: "Learning",
      step: 1,
      reps: 1,
      lastReviewedAt: new Date(NOW.getTime() - 60_000),
    };
    const goodRes = calculateNextSchedule(lastStepCard, 3, NOW, cfg);
    expect(goodRes.queue).toBe("Learning");
    expect(goodRes.cardType).toBe("Learning");
    expect(goodRes.due.getTime()).toBeGreaterThan(NOW.getTime());

    const disabledRes = calculateNextSchedule(lastStepCard, 3, NOW, {
      ...cfg,
      fsrsEnableShortTermWithSteps: false,
    });
    expect(disabledRes.queue).toBe("Review");
    expect(disabledRes.cardType).toBe("Review");
  });

  it("matches Anki button labels (no learning fuzz leak, timespan.rs units/rounding, DayLearn rollover)", () => {
    const reviewCard: CardScheduleState = {
      queue: "Review",
      cardType: "Review",
      step: 0,
      interval: 117,
      easeFactor: 2500,
      reps: 8,
      lapses: 0,
      due: NOW,
      lastReviewedAt: new Date(NOW.getTime() - 117 * 86_400_000),
    };

    // Never leaks intraday learningIvlWithFuzz onto Again button even with fuzzSeed
    for (let seed = 0; seed < 50; seed++) {
      expect(
        getIntervalEstimateLabel(reviewCard, 1, NOW, {
          relearningStepsMinutes: [10],
          learnAheadMinutes: 20,
          enableFuzz: true,
          fuzzSeed: BigInt(seed),
          rolloverHour: 4,
          timezoneOffsetMinutes: 0,
        }),
      ).toBe("<10m");
    }

    // timespan.rs parity
    expect(formatAnkiButtonTime(0, 1200)).toBe("End");
    expect(formatAnkiButtonTime(59.6, 1200)).toBe("<60s");
    expect(formatAnkiButtonTime(600, 1200)).toBe("<10m");
    expect(formatAnkiButtonTime(1200, 1200)).toBe("20m");
    expect(formatAnkiButtonTime(1800, 1200)).toBe("30m");
    expect(formatAnkiButtonTime(5400, 1200)).toBe("1.5h");
    expect(formatAnkiButtonTime(3600, 1200)).toBe("1h");
    expect(formatAnkiButtonTime(45 * 86_400, 1200)).toBe("1.5mo");
    expect(formatAnkiButtonTime(117 * 86_400, 1200)).toBe("3.8mo");
    expect(formatAnkiButtonTime(365 * 86_400, 1200)).toBe("1y");

    // interval_kind.rs: 1.5d (36h) at 12:00 with 4:00 rollover (16h left) -> floor((36-16)/24)+1 = 1d
    const dayStepCard: CardScheduleState = {
      queue: "New",
      cardType: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: NOW,
      lastReviewedAt: null,
    };
    const oneHalfDay = calculateNextSchedule(dayStepCard, 1, NOW, {
      learningStepsMinutes: [36 * 60],
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
      enableFuzz: false,
    });
    expect(oneHalfDay.queue).toBe("DayLearn");
    const dayStart = getAnkiDayStart(NOW, 4, 0);
    expect((oneHalfDay.due.getTime() - dayStart.getTime()) / 86_400_000).toBe(1);

    // DayLearn 2d label at 23:00 (5h before 4:00 rollover) must still show 2d, not 1d
    const lateNight = new Date("2026-06-15T23:00:00.000Z");
    expect(
      getIntervalEstimateLabel(dayStepCard, 1, lateNight, {
        learningStepsMinutes: [2 * 1440],
        rolloverHour: 4,
        timezoneOffsetMinutes: 0,
        enableFuzz: false,
      }),
    ).toBe("2d");

    // Un-fuzzed step delay helper for revlog.lastInterval
    expect(
      getCurrentStepDelaySecs(
        { ...dayStepCard, queue: "Learning", cardType: "Learning", step: 1 },
        { learningStepsMinutes: [1, 10] },
      ),
    ).toBe(600);
    expect(
      getCurrentStepDelaySecs(
        { ...dayStepCard, queue: "Learning", cardType: "Relearning", step: 0, interval: 14 },
        { relearningStepsMinutes: [10] },
      ),
    ).toBe(600);
    expect(getCurrentStepDelaySecs(reviewCard, {})).toBeNull();
  });

  it("enforces Easy >= Good + 1 on FSRS New/Learning/Relearning and updates Relearning post-lapse interval on Again", () => {
    const newCard: CardScheduleState = {
      queue: "New",
      cardType: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: NOW,
      lastReviewedAt: null,
    };
    const fsrsCfg = {
      schedulerAlgorithm: "fsrs" as const,
      fsrsDesiredRetention: 0.9,
      learningStepsMinutes: [],
      relearningStepsMinutes: [10],
      enableFuzz: true,
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
    };
    for (let seed = 0; seed < 30; seed++) {
      const cfg = { ...fsrsCfg, fuzzSeed: BigInt(seed) };
      const good = calculateNextSchedule(newCard, 3, NOW, cfg);
      const easy = calculateNextSchedule(newCard, 4, NOW, cfg);
      if (good.queue === "Review" && easy.queue === "Review") {
        expect(easy.interval).toBeGreaterThanOrEqual(good.interval + 1);
      }
    }

    const relearnCard: CardScheduleState = {
      queue: "Learning",
      cardType: "Relearning",
      step: 0,
      interval: 40,
      easeFactor: 2500,
      reps: 10,
      lapses: 1,
      due: NOW,
      lastReviewedAt: NOW,
      stability: 40,
      difficulty: 5,
    };
    const again = calculateNextSchedule(relearnCard, 1, NOW, fsrsCfg);
    expect(again.cardType).toBe("Relearning");
    expect(again.interval).toBeLessThan(40);
    expect(again.interval).toBeGreaterThanOrEqual(1);
  });

  it("SM-2 Review passing intervals respect enableLoadBalancer and easyDaysPercentages", () => {
    const reviewCard: CardScheduleState = {
      queue: "Review",
      cardType: "Review",
      step: 0,
      interval: 10,
      easeFactor: 2500,
      reps: 5,
      lapses: 0,
      due: NOW,
      lastReviewedAt: new Date(NOW.getTime() - 10 * 86_400_000),
    };

    // Today 2026-06-15 is Monday (weekday=0). Make all weekdays normal EXCEPT avoid overloaded day.
    // With interval=10, base good ~ 25 days (fuzz range ~ 22..28). Set massive load on 25 and low on 24,
    // and set Minimum (0) on every day except day 24.
    const dueCounts = new Map<number, number>();
    for (let d = 20; d <= 32; d++) {
      dueCounts.set(d, d === 24 ? 0 : 500);
    }
    const res = calculateNextSchedule(reviewCard, 3, NOW, {
      schedulerAlgorithm: "sm2",
      enableFuzz: true,
      enableLoadBalancer: true,
      fuzzSeed: "lb-sm2-review-seed",
      loadBalancerDueCounts: dueCounts,
      loadBalancerTodayDayIndex: 0,
      loadBalancerTodayWeekday: 0,
      loadBalancerDueToday: 0,
      loadBalancerReviewedToday: 0,
      rolloverHour: 4,
      timezoneOffsetMinutes: 0,
    });
    expect(res.interval).toBe(24);
  });

  it("triggers leech at Math.ceil(leechThreshold / 2) cadence for odd threshold 5", () => {
    const reviewCard: CardScheduleState = {
      queue: "Review",
      cardType: "Review",
      step: 0,
      interval: 20,
      easeFactor: 2500,
      reps: 10,
      lapses: 7, // next lapse will be 8. For threshold=5: half=ceil(2.5)=3 => 5, 8, 11
      due: NOW,
      lastReviewedAt: new Date(NOW.getTime() - 20 * 86_400_000),
    };

    const res = calculateNextSchedule(reviewCard, 1, NOW, {
      schedulerAlgorithm: "sm2",
      leechThreshold: 5,
      leechAction: "tag_only",
      relearningStepsMinutes: [10],
    });
    expect(res.lapses).toBe(8);
    expect(res.leeched).toBe(true);
  });
});
