import {
  computeFsrsStateFromAnkiReviews,
  mapAnkiConnectCardToSchedule,
  mapAnkiConnectDeckConfigToOptions,
  shouldPushPnoSchedule,
} from "../anki-connect-sync";
import { buildAnkiDeckTree, type DeckCountInput } from "../deck-tree";
import { replayRevlogToMemoryState } from "../fsrs";
import { mapAnkiCardToSchedule } from "../progress";

const DAY_MS = 86_400_000;

// Helper for calling v3-extended signatures before implementation lands
type V3DeckCountInput = DeckCountInput & {
  ownIntradayLearn?: number;
  ownInterdayLearn?: number;
};

type BuildTreeConfig = {
  newCardsIgnoreReviewLimit?: boolean;
  applyAllParentLimits?: boolean;
};

const buildTreeV3 = buildAnkiDeckTree as unknown as (
  inputs: V3DeckCountInput[],
  config?: BuildTreeConfig,
) => ReturnType<typeof buildAnkiDeckTree>;

function makeDeckInput(
  overrides: Partial<V3DeckCountInput> & { id: string; title: string },
): V3DeckCountInput {
  const intraday = overrides.ownIntradayLearn ?? 0;
  const interday = overrides.ownInterdayLearn ?? 0;
  return {
    totalOwnCards: 100,
    ownUnseenNew: 0,
    ownDueLearn: overrides.ownDueLearn ?? intraday + interday,
    ownIntradayLearn: intraday,
    ownInterdayLearn: interday,
    ownDueReview: 0,
    ownNewStudiedToday: 0,
    ownReviewsStudiedToday: 0,
    effectiveNewLimit: 20,
    effectiveReviewLimit: 200,
    ...overrides,
  };
}

describe("Anki v3 Deck Tree Limits (deck-tree.ts)", () => {
  it("DayLearn (interday learning) consumes the daily review limit before Review cards", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "deck-1",
        title: "Japanese",
        effectiveReviewLimit: 10,
        effectiveNewLimit: 20,
        ownReviewsStudiedToday: 0,
        ownIntradayLearn: 2,
        ownInterdayLearn: 6,
        ownDueReview: 10,
        ownUnseenNew: 0,
      }),
    ];

    const [root] = buildTreeV3(inputs, { newCardsIgnoreReviewLimit: true });
    expect(root).toBeDefined();
    // Intraday (2, unlimited) + Interday (6, fits in review limit 10) = 8
    expect(root!.learnCount).toBe(8);
    // Remaining review limit = 10 - 6 = 4 -> Review count must be capped at 4 (not 10!)
    expect(root!.reviewCount).toBe(4);
  });

  it("caps DayLearn by review limit while leaving intraday Learning unlimited", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "deck-1",
        title: "Japanese",
        effectiveReviewLimit: 3,
        effectiveNewLimit: 0,
        ownReviewsStudiedToday: 0,
        ownIntradayLearn: 4,
        ownInterdayLearn: 5,
        ownDueReview: 10,
        ownUnseenNew: 5,
      }),
    ];

    const [root] = buildTreeV3(inputs, { newCardsIgnoreReviewLimit: false });
    expect(root).toBeDefined();
    // Intraday (4, unlimited) + Interday capped at min(5, 3) = 7
    expect(root!.learnCount).toBe(7);
    expect(root!.reviewCount).toBe(0);
    expect(root!.newCount).toBe(0);
  });

  it("caps new cards by remaining review limit when newCardsIgnoreReviewLimit is false", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "deck-1",
        title: "Vocab",
        effectiveReviewLimit: 10,
        effectiveNewLimit: 10,
        ownReviewsStudiedToday: 7,
        ownNewStudiedToday: 0,
        ownDueReview: 2,
        ownUnseenNew: 20,
      }),
    ];

    // Remaining review limit = 10 - 7 = 3. 2 due reviews consume 2 -> only 1 remains for New!
    const [root] = buildTreeV3(inputs, { newCardsIgnoreReviewLimit: false });
    expect(root).toBeDefined();
    expect(root!.reviewCount).toBe(2);
    expect(root!.newCount).toBe(1);
  });

  it("does NOT subtract newStudiedToday from remaining review limit when newCardsIgnoreReviewLimit is false (reviews cap new, never reverse)", () => {
    const inputsWithDueReviews: V3DeckCountInput[] = [
      makeDeckInput({
        id: "deck-1",
        title: "Vocab",
        effectiveReviewLimit: 10,
        effectiveNewLimit: 10,
        ownReviewsStudiedToday: 6,
        ownNewStudiedToday: 2,
        ownDueReview: 4,
        ownUnseenNew: 15,
      }),
    ];

    // Per Anki v3 limits.rs: reviewRem = 10 - 6 = 4 (newStudiedToday=2 does NOT reduce reviewRem)
    const [rootWithReviews] = buildTreeV3(inputsWithDueReviews, {
      newCardsIgnoreReviewLimit: false,
    });
    expect(rootWithReviews).toBeDefined();
    expect(rootWithReviews!.reviewCount).toBe(4);
    expect(rootWithReviews!.newCount).toBe(0);

    // When 0 due reviews remain, newRem = min(10 - 2, 4) = 4
    const [rootNoReviews] = buildTreeV3(
      [{ ...inputsWithDueReviews[0]!, ownDueReview: 0 }],
      { newCardsIgnoreReviewLimit: false },
    );
    expect(rootNoReviews!.newCount).toBe(4);
  });

  it("leaves new cards independent of review limit when newCardsIgnoreReviewLimit is true", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "deck-1",
        title: "Vocab",
        effectiveReviewLimit: 10,
        effectiveNewLimit: 10,
        ownReviewsStudiedToday: 7,
        ownNewStudiedToday: 0,
        ownDueReview: 2,
        ownUnseenNew: 20,
      }),
    ];

    const [root] = buildTreeV3(inputs, { newCardsIgnoreReviewLimit: true });
    expect(root).toBeDefined();
    expect(root!.reviewCount).toBe(2);
    expect(root!.newCount).toBe(10);
  });

  it("caps subdeck limits by ancestor limits when applyAllParentLimits is true", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "parent",
        title: "Languages",
        totalOwnCards: 0,
        effectiveNewLimit: 5,
        effectiveReviewLimit: 10,
        ownUnseenNew: 0,
        ownDueReview: 0,
      }),
      makeDeckInput({
        id: "child",
        title: "Languages::Kanji",
        totalOwnCards: 50,
        effectiveNewLimit: 20,
        effectiveReviewLimit: 50,
        ownUnseenNew: 15,
        ownDueReview: 30,
      }),
    ];

    // With applyAllParentLimits: false -> child displays its own uncapped limits
    const [parentOff] = buildTreeV3(inputs, {
      newCardsIgnoreReviewLimit: true,
      applyAllParentLimits: false,
    });
    const childOff = parentOff!.children[0]!;
    expect(childOff.newCount).toBe(15);
    expect(childOff.reviewCount).toBe(30);
    expect(parentOff!.newCount).toBe(5);
    expect(parentOff!.reviewCount).toBe(10);

    // With applyAllParentLimits: true -> child is capped by parent's (5 new, 10 review)
    const [parentOn] = buildTreeV3(inputs, {
      newCardsIgnoreReviewLimit: true,
      applyAllParentLimits: true,
    });
    const childOn = parentOn!.children[0]!;
    expect(childOn.newCount).toBe(5);
    expect(childOn.reviewCount).toBe(10);
    expect(parentOn!.newCount).toBe(5);
    expect(parentOn!.reviewCount).toBe(10);
  });

  it("propagates multi-level ancestor limits accounting for sibling studied counts when applyAllParentLimits is true", () => {
    const inputs: V3DeckCountInput[] = [
      makeDeckInput({
        id: "gp",
        title: "Root",
        totalOwnCards: 0,
        effectiveNewLimit: 4,
        effectiveReviewLimit: 20,
      }),
      makeDeckInput({
        id: "sib",
        title: "Root::Sibling",
        totalOwnCards: 10,
        effectiveNewLimit: 10,
        effectiveReviewLimit: 20,
        ownNewStudiedToday: 1,
        ownUnseenNew: 0,
      }),
      makeDeckInput({
        id: "parent",
        title: "Root::Branch",
        totalOwnCards: 0,
        effectiveNewLimit: 10,
        effectiveReviewLimit: 20,
      }),
      makeDeckInput({
        id: "leaf",
        title: "Root::Branch::Leaf",
        totalOwnCards: 30,
        effectiveNewLimit: 20,
        effectiveReviewLimit: 50,
        ownUnseenNew: 15,
      }),
    ];

    const [gp] = buildTreeV3(inputs, {
      newCardsIgnoreReviewLimit: true,
      applyAllParentLimits: true,
    });
    const branch = gp!.children.find((c) => c.id === "parent")!;
    const leaf = branch.children[0]!;
    // Grandparent has limit 4 minus 1 studied in Sibling = 3 remaining
    expect(gp!.newCount).toBe(3);
    expect(branch.newCount).toBe(3);
    expect(leaf.newCount).toBe(3);
  });
});

describe("Anki v3 Import Progress Mapping (progress.ts)", () => {
  const collectionCreatedAt = Math.floor(Date.UTC(2025, 0, 1, 4, 0, 0) / 1000);
  const now = new Date(Date.UTC(2025, 0, 20, 12, 0, 0));

  type V3SrsInput = {
    type: number;
    queue: number;
    interval: number;
    factor: number;
    reps: number;
    lapses: number;
    due: number;
    left: number;
    mod: number;
    data?: string | { s?: number; d?: number; dr?: number; decay?: number } | null;
  };

  type V3MappedSchedule = NonNullable<ReturnType<typeof mapAnkiCardToSchedule>> & {
    cardType?: string;
    buriedDayKey?: string | null;
    stability?: number | null;
    difficulty?: number | null;
    desiredRetention?: number | null;
    decay?: number | null;
  };

  const mapCardV3 = mapAnkiCardToSchedule as unknown as (params: {
    srs?: V3SrsInput | null;
    collectionCreatedAt: number;
    now?: Date;
    todayDayKey?: string;
  }) => V3MappedSchedule | null;

  it("maps cardType accurately from Anki srs.type (0->New, 1->Learning, 2->Review, 3->Relearning)", () => {
    const cases: Array<{ type: number; queue: number; expected: string }> = [
      { type: 0, queue: -1, expected: "New" },
      { type: 1, queue: 1, expected: "Learning" },
      { type: 2, queue: 2, expected: "Review" },
      { type: 3, queue: 1, expected: "Relearning" },
    ];

    for (const c of cases) {
      const mapped = mapCardV3({
        srs: {
          type: c.type,
          queue: c.queue,
          interval: c.type >= 2 ? 5 : 0,
          factor: 2500,
          reps: c.type === 0 ? 0 : 3,
          lapses: c.type === 3 ? 1 : 0,
          due: c.queue === 1 ? Math.floor(now.getTime() / 1000) : 19,
          left: 1001,
          mod: Math.floor(now.getTime() / 1000) - 3600,
        },
        collectionCreatedAt,
        now,
        todayDayKey: "2025-01-20",
      });
      expect(mapped).not.toBeNull();
      expect(mapped!.cardType).toBe(c.expected);
    }
  });

  it("maps queue === -2 to SchedBuried and queue === -3 to UserBuried with buriedDayKey", () => {
    const schedBuried = mapCardV3({
      srs: {
        type: 2,
        queue: -2,
        interval: 12,
        factor: 2500,
        reps: 6,
        lapses: 0,
        due: 19,
        left: 0,
        mod: Math.floor(now.getTime() / 1000) - 1000,
      },
      collectionCreatedAt,
      now,
      todayDayKey: "2025-01-20",
    });

    expect(schedBuried).not.toBeNull();
    expect(schedBuried!.queue).toBe("SchedBuried");
    expect(schedBuried!.cardType).toBe("Review");
    expect(schedBuried!.buriedDayKey).toBe("2025-01-20");
    // Due must preserve original due day (day 19 from col.crt), NOT shifted +1 day
    expect(schedBuried!.due.getTime()).toBe(
      collectionCreatedAt * 1000 + 19 * DAY_MS,
    );

    const userBuried = mapCardV3({
      srs: {
        type: 0,
        queue: -3,
        interval: 0,
        factor: 0,
        reps: 0,
        lapses: 0,
        due: 42,
        left: 0,
        mod: Math.floor(now.getTime() / 1000) - 500,
      },
      collectionCreatedAt,
      now,
      todayDayKey: "2025-01-20",
    });

    expect(userBuried).not.toBeNull();
    expect(userBuried!.queue).toBe("UserBuried");
    expect(userBuried!.cardType).toBe("New");
    expect(userBuried!.buriedDayKey).toBe("2025-01-20");
  });

  it("extracts FSRS (stability, difficulty, desiredRetention, decay) from card data JSON or object", () => {
    const fromJson = mapCardV3({
      srs: {
        type: 2,
        queue: 2,
        interval: 15,
        factor: 0,
        reps: 4,
        lapses: 0,
        due: 25,
        left: 0,
        mod: Math.floor(now.getTime() / 1000) - 1000,
        data: JSON.stringify({ s: 14.75, d: 5.32, dr: 0.9, decay: 0.1542 }),
      },
      collectionCreatedAt,
      now,
      todayDayKey: "2025-01-20",
    });

    expect(fromJson).not.toBeNull();
    expect(fromJson!.stability).toBeCloseTo(14.75, 4);
    expect(fromJson!.difficulty).toBeCloseTo(5.32, 4);
    expect(fromJson!.desiredRetention).toBeCloseTo(0.9, 4);
    expect(fromJson!.decay).toBeCloseTo(0.1542, 4);
    expect(fromJson!.buriedDayKey).toBeNull();

    const fromObj = mapCardV3({
      srs: {
        type: 2,
        queue: 2,
        interval: 30,
        factor: 0,
        reps: 7,
        lapses: 1,
        due: 30,
        left: 0,
        mod: Math.floor(now.getTime() / 1000) - 1000,
        data: { s: 28.4, d: 6.1, dr: 0.85, decay: 0.5 },
      },
      collectionCreatedAt,
      now,
    });

    expect(fromObj).not.toBeNull();
    expect(fromObj!.stability).toBeCloseTo(28.4, 4);
    expect(fromObj!.difficulty).toBeCloseTo(6.1, 4);
    expect(fromObj!.desiredRetention).toBeCloseTo(0.85, 4);
    expect(fromObj!.decay).toBeCloseTo(0.5, 4);

    // Non-FSRS card returns nulls for FSRS fields
    const nonFsrs = mapCardV3({
      srs: {
        type: 2,
        queue: 2,
        interval: 10,
        factor: 2500,
        reps: 3,
        lapses: 0,
        due: 20,
        left: 0,
        mod: Math.floor(now.getTime() / 1000) - 1000,
        data: "",
      },
      collectionCreatedAt,
      now,
    });
    expect(nonFsrs!.stability ?? null).toBeNull();
    expect(nonFsrs!.difficulty ?? null).toBeNull();
  });
});

describe("Anki v3 AnkiConnect Sync (anki-connect-sync.ts)", () => {
  it("mapAnkiConnectDeckConfigToOptions maps all v3 burying, display order, FSRS, and timer fields", () => {
    const fsrs6Weights = [
      0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
      0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425,
      0.0912, 0.0658, 0.1542,
    ];

    const mapped = mapAnkiConnectDeckConfigToOptions({
      id: 1,
      name: "Default",
      new: {
        perDay: 25,
        delays: [1, 10],
        ints: [1, 4],
        initialFactor: 2500,
        bury: true,
      },
      rev: {
        perDay: 150,
        maxIvl: 36500,
        ivlFct: 1.0,
        ease4: 1.3,
        hardFactor: 1.2,
        bury: true,
      },
      lapse: {
        delays: [10],
        mult: 0,
        minInt: 1,
        leechFails: 8,
        leechAction: 1,
      },
      buryInterdayLearning: true,
      newMix: 0, // REVIEW_MIX_MIX_WITH_REVIEWS -> "mix"
      interdayLearningMix: 2, // REVIEW_MIX_BEFORE_REVIEWS -> "before_reviews"
      reviewOrder: 12, // REVIEW_CARD_ORDER_RELATIVE_OVERDUENESS -> "relative_overdueness"
      newSortOrder: 3, // NEW_CARD_SORT_ORDER_RANDOM_NOTE_THEN_TEMPLATE -> "random_note_card_type"
      newGatherPriority: 5, // NEW_CARD_GATHER_PRIORITY_DECK_THEN_RANDOM_NOTES -> "deck_random_notes"
      fsrsParams6: fsrs6Weights,
      desiredRetention: 0.88,
      maxTaken: 90,
      autoplay: false,
      timer: 1,
    } as Record<string, unknown>) as Record<string, unknown>;

    expect(mapped.buryNew).toBe(true);
    expect(mapped.buryReviews).toBe(true);
    expect(mapped.buryInterdayLearning).toBe(true);
    expect(mapped.newMix).toBe("mix");
    expect(mapped.interdayLearnMix).toBe("before_reviews");
    expect(mapped.reviewSortOrder).toBe("relative_overdueness");
    expect(mapped.newCardSortOrder).toBe("random_note_card_type");
    expect(mapped.newCardGatherOrder).toBe("deck_random_notes");
    expect(mapped.fsrsWeights).toEqual(fsrs6Weights);
    expect(mapped.schedulerAlgorithm).toBe("fsrs");
    expect(mapped.fsrsDesiredRetention).toBeCloseTo(0.88, 4);
    expect(mapped.capAnswerTimeSecs).toBe(90);
    expect(mapped.disableAutoplay).toBe(true);
    expect(mapped.showTimer).toBe(true);
  });

  it("mapAnkiConnectDeckConfigToOptions maps all enum variants and FSRS weight fallbacks (fsrsParams5 / fsrsWeights)", () => {
    const fsrs5 = Array.from({ length: 19 }, (_, i) => Number((0.1 * (i + 1)).toFixed(2)));
    const mapped1 = mapAnkiConnectDeckConfigToOptions({
      newMix: 1,
      interdayLearningMix: 1,
      reviewOrder: 7, // retrievability_asc
      newSortOrder: 1, // gather
      newGatherPriority: 2, // highest_position
      fsrsParams5: fsrs5,
    } as Record<string, unknown>) as Record<string, unknown>;

    expect(mapped1.newMix).toBe("after_reviews");
    expect(mapped1.interdayLearnMix).toBe("after_reviews");
    expect(mapped1.reviewSortOrder).toBe("retrievability_asc");
    expect(mapped1.newCardSortOrder).toBe("gather");
    expect(mapped1.newCardGatherOrder).toBe("highest_position");
    expect(mapped1.fsrsWeights).toEqual(fsrs5);

    const mapped2 = mapAnkiConnectDeckConfigToOptions({
      newMix: 2,
      interdayLearningMix: 0,
      reviewOrder: 11, // retrievability_desc
      newSortOrder: 0, // card_type
      newGatherPriority: 4, // random_cards
      new: { bury: false },
      rev: { bury: false },
      buryInterdayLearning: false,
    } as Record<string, unknown>) as Record<string, unknown>;

    expect(mapped2.newMix).toBe("before_reviews");
    expect(mapped2.interdayLearnMix).toBe("mix");
    expect(mapped2.reviewSortOrder).toBe("retrievability_desc");
    expect(mapped2.newCardSortOrder).toBe("card_type");
    expect(mapped2.newCardGatherOrder).toBe("random_cards");
    expect(mapped2.buryNew).toBe(false);
    expect(mapped2.buryReviews).toBe(false);
    expect(mapped2.buryInterdayLearning).toBe(false);
  });

  it("mapAnkiConnectCardToSchedule preserves buried queue states and does NOT shift due by +1 day", () => {
    const dayStartMs = Date.UTC(2025, 4, 10, 4, 0, 0);
    const nowMs = dayStartMs + 6 * 3600 * 1000;

    const schedBuried = mapAnkiConnectCardToSchedule(
      {
        queue: -2,
        type: 2,
        interval: 10,
        factor: 2500,
        reps: 5,
        lapses: 0,
        due: 100,
        mod: Math.floor(nowMs / 1000) - 600,
      },
      { nowMs, dayStartMs, ankiToday: 100 },
    ) as unknown as Record<string, unknown> & { due: Date; queue: string };

    expect(schedBuried.queue).toBe("SchedBuried");
    expect(schedBuried.cardType).toBe("Review");
    expect(typeof schedBuried.buriedDayKey).toBe("string");
    // Must stay on today (dayStartMs), NOT shifted to dayStartMs + DAY_MS!
    expect(schedBuried.due.getTime()).toBe(dayStartMs);

    // Overdue SchedBuried card preserves negative daysFromToday
    const overdueBuried = mapAnkiConnectCardToSchedule(
      {
        queue: -2,
        type: 2,
        interval: 10,
        factor: 2500,
        reps: 5,
        lapses: 0,
        due: 97,
        mod: Math.floor(nowMs / 1000) - 600,
      },
      { nowMs, dayStartMs, ankiToday: 100 },
    ) as unknown as Record<string, unknown> & { due: Date; queue: string };
    expect(overdueBuried.due.getTime()).toBe(dayStartMs - 3 * DAY_MS);

    const userBuriedFuture = mapAnkiConnectCardToSchedule(
      {
        queue: -3,
        type: 2,
        interval: 14,
        factor: 2500,
        reps: 8,
        lapses: 1,
        due: 105,
        mod: Math.floor(nowMs / 1000) - 600,
      },
      { nowMs, dayStartMs, ankiToday: 100 },
    ) as unknown as Record<string, unknown> & { due: Date; queue: string };

    expect(userBuriedFuture.queue).toBe("UserBuried");
    expect(userBuriedFuture.cardType).toBe("Review");
    expect(typeof userBuriedFuture.buriedDayKey).toBe("string");
    // Due is 5 days ahead (105 - 100), NOT overwritten with dayStartMs + 1 day!
    expect(userBuriedFuture.due.getTime()).toBe(dayStartMs + 5 * DAY_MS);
  });

  it("shouldPushPnoSchedule compares buried queues (UserBuried / SchedBuried) accurately", () => {
    const baseTime = new Date("2025-05-10T10:00:00.000Z");
    const baseMod = Math.floor(baseTime.getTime() / 1000);

    // PNO buried manually, Anki still active Review -> must push
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "UserBuried" },
        { reps: 5, mod: baseMod, queue: 2 },
      ),
    ).toBe(true);

    // PNO sibling-buried, Anki still active Review -> must push
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "SchedBuried" },
        { reps: 5, mod: baseMod, queue: 2 },
      ),
    ).toBe(true);

    // PNO unburied (Review), Anki still UserBuried (-3) -> must push
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "Review" },
        { reps: 5, mod: baseMod, queue: -3 },
      ),
    ).toBe(true);

    // Both UserBuried (-3) with identical reps/mod -> no push needed
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "UserBuried" },
        { reps: 5, mod: baseMod, queue: -3 },
      ),
    ).toBe(false);

    // Both SchedBuried (-2) with identical reps/mod -> no push needed
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "SchedBuried" },
        { reps: 5, mod: baseMod, queue: -2 },
      ),
    ).toBe(false);

    // Different bury kinds (UserBuried vs SchedBuried) -> must push
    expect(
      shouldPushPnoSchedule(
        { reps: 5, lastReviewedAt: baseTime, queue: "UserBuried" },
        { reps: 5, mod: baseMod, queue: -2 },
      ),
    ).toBe(true);
  });

  it("shouldPushPnoSchedule compares FSRS stability and difficulty", () => {
    const baseTime = new Date("2025-05-10T10:00:00.000Z");
    const baseMod = Math.floor(baseTime.getTime() / 1000);

    const shouldPushV3 = shouldPushPnoSchedule as unknown as (
      pno: {
        reps: number;
        lastReviewedAt: Date | string | null;
        queue: string;
        stability?: number | null;
        difficulty?: number | null;
      },
      anki: {
        reps: number;
        mod: number;
        queue: number;
        stability?: number | null;
        difficulty?: number | null;
      },
    ) => boolean;

    // PNO has FSRS stability/difficulty differing from Anki -> push
    expect(
      shouldPushV3(
        {
          reps: 5,
          lastReviewedAt: baseTime,
          queue: "Review",
          stability: 18.5,
          difficulty: 4.8,
        },
        {
          reps: 5,
          mod: baseMod,
          queue: 2,
          stability: 12.0,
          difficulty: 5.5,
        },
      ),
    ).toBe(true);

    // PNO has FSRS state while Anki has none -> push
    expect(
      shouldPushV3(
        {
          reps: 5,
          lastReviewedAt: baseTime,
          queue: "Review",
          stability: 18.5,
          difficulty: 4.8,
        },
        {
          reps: 5,
          mod: baseMod,
          queue: 2,
          stability: null,
          difficulty: null,
        },
      ),
    ).toBe(true);

    // Matching FSRS stability/difficulty (within epsilon) and same reps/mod/queue -> no push
    expect(
      shouldPushV3(
        {
          reps: 5,
          lastReviewedAt: baseTime,
          queue: "Review",
          stability: 18.5001,
          difficulty: 4.8002,
        },
        {
          reps: 5,
          mod: baseMod,
          queue: 2,
          stability: 18.5,
          difficulty: 4.8,
        },
      ),
    ).toBe(false);
  });

  it("reconstructs FSRS-6 state from AnkiConnect getReviewsOfCards revlogs and honors Reset / Filtered / Rescheduled entries", () => {
    const customWeights = [
      5.083159, 5.094463, 28.708082, 40.287964, 6.447199, 0.8046655, 3.057856,
      0.001, 1.83978, 0.1973336, 0.7635688, 1.5567368, 0.017591985, 0.34114152,
      1.7144446, 0.5617051, 1.9687397, 0.5693353, 0.06368885, 0.09623836,
      0.28163955,
    ];
    const t0 = new Date("2026-11-20T10:00:00.000Z").getTime();
    const t1 = new Date("2026-11-21T10:00:00.000Z").getTime();
    const t2 = new Date("2026-11-22T10:00:00.000Z").getTime(); // Reset boundary
    const t3 = new Date("2026-11-23T10:00:00.000Z").getTime(); // Learn Good
    const t4 = new Date("2026-11-27T14:27:31.000Z").getTime(); // Review Good
    const t5 = new Date("2026-11-28T12:00:00.000Z").getTime(); // Filtered (skip)
    const t6 = new Date("2026-11-29T12:00:00.000Z").getTime(); // Rescheduled (skip)

    const reviews = [
      { id: t0, usn: 1, ease: 3, ivl: 1, lastIvl: 0, factor: 2500, time: 2000, type: 0 },
      { id: t1, usn: 1, ease: 3, ivl: 6, lastIvl: 1, factor: 2500, time: 1800, type: 1 },
      // Manual reset: ease=0, ivl=0, type=4 -> Reset
      { id: t2, usn: 1, ease: 0, ivl: 0, lastIvl: 6, factor: 0, time: 0, type: 4 },
      // Post-reset scheduling logs:
      { id: t3, usn: 1, ease: 3, ivl: 1, lastIvl: 0, factor: 2500, time: 2100, type: 0 },
      { id: t4, usn: 1, ease: 3, ivl: 6, lastIvl: 1, factor: 2500, time: 2400, type: 1 },
      // Non-scheduling logs (must not advance memory state or lastReviewedAtMs):
      { id: t5, usn: 1, ease: 4, ivl: 30, lastIvl: 6, factor: 2500, time: 900, type: 3 },
      { id: t6, usn: 1, ease: 0, ivl: 20, lastIvl: 30, factor: 0, time: 0, type: 5 },
    ];

    const computed = computeFsrsStateFromAnkiReviews(reviews, {
      weights: customWeights,
      desiredRetention: 0.9,
      historicalRetention: 0.9,
      rolloverHour: 4,
      timezoneOffsetMinutes: -420,
    });

    const expectedMem = replayRevlogToMemoryState(
      [
        {
          rating: 3,
          kind: "Learning",
          reviewedAt: new Date(t3),
          interval: 1,
          easeFactor: 2500,
        },
        {
          rating: 3,
          kind: "Review",
          reviewedAt: new Date(t4),
          interval: 6,
          easeFactor: 2500,
        },
      ],
      {
        weights: customWeights,
        historicalRetention: 0.9,
        rolloverHour: 4,
        timezoneOffsetMinutes: -420,
      },
    )!;

    expect(computed).not.toBeNull();
    expect(computed!.stability).toBeCloseTo(expectedMem.stability, 6);
    expect(computed!.difficulty).toBeCloseTo(expectedMem.difficulty, 6);
    expect(computed!.desiredRetention).toBe(0.9);
    expect(computed!.decay).toBeCloseTo(0.28163955, 6);
    expect(computed!.lastReviewedAtMs).toBe(t4);
  });

  it("prefers explicit lastReviewedAtMs over later card.mod in mapAnkiConnectCardToSchedule", () => {
    const actualReviewMs = new Date("2026-11-27T14:27:31.000Z").getTime();
    const laterNoteEditModSec = Math.floor(new Date("2026-12-10T08:00:00.000Z").getTime() / 1000);
    const mapped = mapAnkiConnectCardToSchedule(
      {
        queue: 2,
        type: 2,
        interval: 6,
        factor: 2500,
        reps: 2,
        lapses: 0,
        due: 1500,
        mod: laterNoteEditModSec,
        lastReviewedAtMs: actualReviewMs,
      },
      {
        nowMs: new Date("2026-12-14T08:00:00.000Z").getTime(),
        dayStartMs: new Date("2026-12-13T21:00:00.000Z").getTime(),
        ankiToday: 1500,
        todayDayKey: "2026-12-14",
      },
    );

    expect(mapped.lastReviewedAt?.getTime()).toBe(actualReviewMs);
  });
});
