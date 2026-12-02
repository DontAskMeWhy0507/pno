import {
  calculateNextSchedule,
  getIntervalEstimateLabel,
  isRelearningCard,
  type CardScheduleState,
} from "../packages/lib/src/anki/srs";
import { browseCardsHandler } from "../packages/trpc/server/routers/anki/browse-cards.handler";
import { ZBrowseAnkiCardsSchema } from "../packages/trpc/server/routers/anki/browse-cards.schema";
import { getReviewQueueHandler } from "../packages/trpc/server/routers/anki/get-review-queue.handler";
import { ZGetReviewQueueSchema } from "../packages/trpc/server/routers/anki/get-review-queue.schema";
import { getStatsHandler } from "../packages/trpc/server/routers/anki/get-stats.handler";
import type { NonNullableUserContext } from "../packages/trpc/server/lib/types";

describe("Anki Review Queue and State Transitions", () => {
  const now = new Date("2026-10-15T12:00:00Z");
  const opts = { timezoneOffsetMinutes: 0, enableFuzz: false };

  test("calculates interval badges for cards in review queue", () => {
    const card: CardScheduleState = {
      queue: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: now,
      lastReviewedAt: null,
    };

    const estimates = {
      again: getIntervalEstimateLabel(card, 1, now, opts),
      hard: getIntervalEstimateLabel(card, 2, now, opts),
      good: getIntervalEstimateLabel(card, 3, now, opts),
      easy: getIntervalEstimateLabel(card, 4, now, opts),
    };

    expect(estimates.again).toBe("< 1m");
    expect(estimates.hard).toBe("< 6m");
    expect(estimates.good).toBe("< 10m");
    expect(estimates.easy).toBe("4d");
  });

  test("submitting rating 3 (Good) on step 0 transitions to step 1 and sets due in 10 minutes", () => {
    const card: CardScheduleState = {
      queue: "New",
      step: 0,
      interval: 0,
      easeFactor: 2500,
      reps: 0,
      lapses: 0,
      due: now,
      lastReviewedAt: null,
    };

    const next = calculateNextSchedule(card, 3, now, opts);
    expect(next.queue).toBe("Learning");
    expect(next.step).toBe(1);
    expect(next.due.getTime()).toBe(now.getTime() + 10 * 60 * 1000);
  });

  test("submitting rating 1 (Again) on review card enters Relearning (10m) with lapse count", () => {
    const card: CardScheduleState = {
      queue: "Review",
      step: 0,
      interval: 15,
      easeFactor: 2400,
      reps: 7,
      lapses: 1,
      due: now,
      lastReviewedAt: new Date(now.getTime() - 15 * 86400000),
    };

    const next = calculateNextSchedule(card, 1, now, opts);
    expect(next.queue).toBe("Learning");
    expect(isRelearningCard(next)).toBe(true);
    expect(next.step).toBe(0);
    expect(next.lapses).toBe(2);
    expect(next.easeFactor).toBe(2200); // 2400 - 200
    expect(next.due.getTime()).toBe(now.getTime() + 10 * 60 * 1000);
  });
});

describe("Anki tRPC handlers (M1 optimizations)", () => {
  test("getReviewQueueHandler with includeCards: false skips fullTerms, resolves ancestors, and matches counts", async () => {
    const termFindManyCalls: unknown[] = [];
    const decks = [
      {
        id: "deck_root",
        title: "4000 Essential English Words",
        description: "",
        userId: "u1",
        created: true,
        visibility: "Public",
        tags: ["anki"],
        ankiTemplate: { presetId: "vocab_pro", fields: ["Word"], qfmt: "{{Word}}", afmt: "{{Word}}", css: "" },
        _count: { terms: 1 },
      },
      {
        id: "deck_sub",
        title: "4000 Essential English Words::1.Book",
        description: "",
        userId: "u1",
        created: true,
        visibility: "Public",
        tags: ["anki"],
        ankiTemplate: { presetId: "vocab_pro", fields: ["Word"], qfmt: "{{Word}}", afmt: "{{Word}}", css: "" },
        _count: { terms: 3 },
      },
    ];
    const termsData = [
      {
        id: "t1",
        studySetId: "deck_sub",
        rank: 0,
        word: "<b>alpha</b>",
        definition: "first",
        wordRichText: null,
        assetUrl: null,
      },
      {
        id: "t2",
        studySetId: "deck_sub",
        rank: 1,
        word: "<b>beta</b>",
        definition: "second",
        wordRichText: null,
        assetUrl: null,
      },
      {
        id: "t3",
        studySetId: "deck_sub",
        rank: 2,
        word: "<b>gamma</b>",
        definition: "third",
        wordRichText: null,
        assetUrl: null,
      },
    ];

    const mockPrisma = {
      studySet: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          decks.find((d) => d.id === where.id) ?? null,
        findMany: async ({ where }: { where: { title?: { in?: string[] }; OR?: unknown } }) => {
          if (where.title?.in) {
            return decks.filter((d) => where.title!.in!.includes(d.title));
          }
          return [decks[1]!];
        },
      },
      term: {
        findMany: async (args: { where: { id?: { in: string[] } } }) => {
          termFindManyCalls.push(args);
          if (args.where?.id?.in) {
            return termsData.filter((t) => args.where.id!.in.includes(t.id));
          }
          return termsData;
        },
      },
      ankiCardSchedule: {
        findMany: async () => [],
      },
      ankiReviewLog: {
        findMany: async () => [],
      },
    };

    const ctx = {
      session: { user: { id: "u1" } },
      prisma: mockPrisma,
    } as unknown as NonNullableUserContext;

    const parsedLight = ZGetReviewQueueSchema.parse({
      studySetId: "deck_sub",
      includeCards: false,
    });
    expect(parsedLight.includeCards).toBe(false);

    const lightRes = await getReviewQueueHandler({ ctx, input: parsedLight });
    expect(lightRes.cards).toEqual([]);
    expect(lightRes.templatesByDeckId).toEqual({});
    expect(lightRes.ancestors).toEqual([
      {
        id: "deck_root",
        fullTitle: "4000 Essential English Words",
        shortName: "4000 Essential English Words",
      },
    ]);
    expect(lightRes.totalCards).toBe(3);
    expect(lightRes.directCardsCount).toBe(3);
    expect(lightRes.counts).toEqual({
      learn: 0,
      review: 0,
      new: 3,
      totalDue: 3,
    });
    // Zero term.findMany queries on includeCards: false (uses _count + schedules only)
    expect(termFindManyCalls).toHaveLength(0);

    const fullRes = await getReviewQueueHandler({
      ctx,
      input: ZGetReviewQueueSchema.parse({ studySetId: "deck_sub" }),
    });
    expect(fullRes.cards).toHaveLength(3);
    expect(fullRes.counts).toEqual(lightRes.counts);
    expect(Object.keys(fullRes.templatesByDeckId)).toContain("deck_sub");
    expect(termFindManyCalls).toHaveLength(2);
  });

  test("browseCardsHandler slices 5 -> 10 with offset/limit, computes totalPages from pageSize, and fetches content only for sliced rows", async () => {
    const termFindManyArgs: Array<{ select: Record<string, unknown>; where: { id?: { in: string[] } } }> = [];
    const rootDeck = {
      id: "deck_root",
      title: "Root Deck",
      description: "",
      userId: "u1",
      created: true,
      visibility: "Public",
      tags: ["anki"],
      ankiTemplate: null,
      _count: { terms: 20 },
    };
    const allTerms = Array.from({ length: 20 }, (_, i) => ({
      id: `t_${i + 1}`,
      studySetId: "deck_root",
      rank: i,
      word: `<b>Word ${i + 1}</b>`,
      definition: `<i>Def ${i + 1}</i>`,
      wordRichText: null,
      assetUrl: null,
    }));

    const mockPrisma = {
      studySet: {
        findUnique: async () => rootDeck,
        findMany: async () => [rootDeck],
      },
      term: {
        findMany: async (args: { select: Record<string, unknown>; where: { id?: { in: string[] } } }) => {
          termFindManyArgs.push(args);
          if (args.where?.id?.in) {
            return allTerms.filter((t) => args.where.id!.in.includes(t.id));
          }
          return allTerms.map((t) => ({
            id: t.id,
            studySetId: t.studySetId,
            rank: t.rank,
          }));
        },
      },
      ankiCardSchedule: {
        findMany: async () => [],
      },
    };

    const ctx = {
      session: { user: { id: "u1" } },
      prisma: mockPrisma,
    } as unknown as NonNullableUserContext;

    const headInput = ZBrowseAnkiCardsSchema.parse({
      studySetId: "deck_root",
      pageSize: 15,
      offset: 0,
      limit: 5,
    });
    const headRes = await browseCardsHandler({ ctx, input: headInput });
    expect(headRes.items.map((x) => x.id)).toEqual([
      "t_1",
      "t_2",
      "t_3",
      "t_4",
      "t_5",
    ]);
    expect(headRes.items[0]?.frontPreview).toBe("Word 1");
    expect(headRes.totalCount).toBe(20);
    // totalPages must be ceil(20 / 15) = 2, NOT ceil(20 / 5) = 4
    expect(headRes.totalPages).toBe(2);
    expect(headRes.page).toBe(1);
    expect(termFindManyArgs).toHaveLength(2);
    expect(termFindManyArgs[0]?.select.word).toBeUndefined();
    expect(termFindManyArgs[1]?.where.id?.in).toEqual([
      "t_1",
      "t_2",
      "t_3",
      "t_4",
      "t_5",
    ]);

    const tailInput = ZBrowseAnkiCardsSchema.parse({
      studySetId: "deck_root",
      pageSize: 15,
      offset: 5,
      limit: 10,
    });
    const tailRes = await browseCardsHandler({ ctx, input: tailInput });
    expect(tailRes.items).toHaveLength(10);
    expect(tailRes.items[0]?.id).toBe("t_6");
    expect(tailRes.items[9]?.id).toBe("t_15");
    expect(tailRes.totalPages).toBe(2);
  });

  test("getStatsHandler omits cardStates and uses explicit schedule select", async () => {
    let capturedScheduleSelect: Record<string, unknown> | undefined;
    const rootDeck = {
      id: "deck_root",
      title: "Root Deck",
      userId: "u1",
      created: true,
      visibility: "Public",
      tags: ["anki"],
      ankiTemplate: null,
      _count: { terms: 2 },
    };

    const mockPrisma = {
      studySet: {
        findUnique: async () => rootDeck,
        findMany: async () => [rootDeck],
      },
      term: {
        findMany: async () => [
          { id: "t1", studySetId: "deck_root", word: "<b>One</b>", rank: 0 },
          { id: "t2", studySetId: "deck_root", word: "<b>Two</b>", rank: 1 },
        ],
      },
      ankiCardSchedule: {
        findMany: async (args: { select?: Record<string, unknown> }) => {
          capturedScheduleSelect = args.select;
          return [
            {
              termId: "t2",
              queue: "Suspended",
              step: 0,
              interval: 5,
              easeFactor: 2500,
              reps: 3,
              lapses: 2,
              due: new Date(),
              lastReviewedAt: null,
            },
          ];
        },
      },
      ankiReviewLog: {
        findMany: async () => [],
      },
    };

    const ctx = {
      session: { user: { id: "u1" } },
      prisma: mockPrisma,
    } as unknown as NonNullableUserContext;

    const res = await getStatsHandler({
      ctx,
      input: { studySetId: "deck_root", rangeDays: 30, timezoneOffsetMinutes: 0 },
    });

    expect("cardStates" in res).toBe(false);
    expect(capturedScheduleSelect).toBeDefined();
    expect(capturedScheduleSelect?.termId).toBe(true);
    expect(res.suspendedCards).toHaveLength(1);
    expect(res.suspendedCards[0]?.wordPreview).toBe("Two");
  });
});
