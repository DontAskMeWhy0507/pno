import {
  mergeBuryMode,
  type BuryMode,
} from "@pno/lib/src/anki/burying";
import {
  buildAnkiDeckTree,
  getAncestorDeckNames,
  getDeckShortName,
  normalizeDeckName,
  type AnkiDeckTreeNode,
} from "@pno/lib/src/anki/deck-tree";
import {
  cmpLearningByRepsThenDue,
  gatherNewCards,
  LimitTreeMap,
  mergeDayLearning,
  mergeNew,
  sortNewCards,
  sortReviewCards,
  type LimitDeckInput,
} from "@pno/lib/src/anki/queue";
import {
  deckOptionsToScheduleConfig,
  getAnkiDayStart,
  getIntervalEstimateLabel,
  resolveDeckOptions,
  type AnkiCardType,
  type AnkiDeckOptions,
  type AnkiQueue,
  type CardScheduleState,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetRowReadable } from "./access";
import type { TGetReviewQueueSchema } from "./get-review-queue.schema";
import {
  autoUnburyStaleSchedules,
  buildDeckCountInputs,
  computeCardFuzzSeed,
  extractTermAnkiTags,
  getAnkiDeckSubtree,
  inferEffectiveCardType,
  isAnkiStudySet,
  isBuriedQueue,
  resolveDeckOptionsForStudySet,
  type SubtreeDeckRow,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

type GetReviewQueueOptions = {
  ctx: NonNullableUserContext;
  input: TGetReviewQueueSchema;
};

interface FilteredDeckConfigShape {
  isFiltered?: boolean;
  reschedule?: boolean;
  previewAgainSecs?: number;
  previewHardSecs?: number;
  previewGoodSecs?: number;
  customStepsMinutes?: number[];
}

export interface HydratedQueueCard {
  termId: string;
  studySetId: string;
  deckName: string;
  word: string;
  definition: string;
  wordRichText: unknown;
  assetUrl: string | null;
  rank: number;
  queue: AnkiQueue;
  cardType: AnkiCardType;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  ankiNoteId: string | null;
  ankiCardOrd: number | null;
  ankiTags: string[];
  stability: number | null;
  difficulty: number | null;
  desiredRetention: number | null;
  decay: number | null;
  estimates: {
    again: string;
    hard: string;
    good: string;
    easy: string;
  };
}

function formatPreviewSecsLabel(secs: number): string {
  const safe = Math.max(0, Math.round(secs));
  if (safe === 0) return "End";
  if (safe < 60) return `< ${safe}s`;
  if (safe >= 86400 && safe % 86400 === 0) return `${safe / 86400}d`;
  const mins = Math.max(1, Math.round(safe / 60));
  return `< ${mins}m`;
}

function findNodeInTree(
  nodes: AnkiDeckTreeNode[],
  id: string,
): AnkiDeckTreeNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNodeInTree(node.children, id);
    if (found) return found;
  }
  return null;
}

function collectLimitDeckInputs(
  nodes: AnkiDeckTreeNode[],
  metaByDeckId: Map<
    string,
    { effectiveNewLimit: number; effectiveReviewLimit: number }
  >,
  ignoreDailyLimit: boolean,
  parentDeckId: string | null = null,
  out: LimitDeckInput[] = [],
): LimitDeckInput[] {
  for (const node of nodes) {
    const meta = metaByDeckId.get(node.id);
    out.push({
      deckId: node.id,
      parentDeckId,
      newLimit: ignoreDailyLimit
        ? 999_999
        : (meta?.effectiveNewLimit ?? node.effectiveNewLimit),
      reviewLimit: ignoreDailyLimit
        ? 999_999
        : (meta?.effectiveReviewLimit ?? node.effectiveReviewLimit),
      newStudiedToday: ignoreDailyLimit ? 0 : node.subtreeNewStudiedToday,
      reviewsStudiedToday: ignoreDailyLimit
        ? 0
        : node.subtreeReviewsStudiedToday,
    });
    collectLimitDeckInputs(
      node.children,
      metaByDeckId,
      ignoreDailyLimit,
      node.id,
      out,
    );
  }
  return out;
}

export const getReviewQueueHandler = async ({
  ctx,
  input,
}: GetReviewQueueOptions) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const tzOffset = input.timezoneOffsetMinutes ?? 0;
  const includeCards = input.includeCards ?? true;

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      title: true,
      description: true,
      userId: true,
      created: true,
      visibility: true,
      tags: true,
      ankiTemplate: true,
      ankiConfigPresetId: true,
      ankiConfigPreset: {
        select: {
          id: true,
          name: true,
          options: true,
        },
      },
      isFilteredDeck: true,
      filteredConfig: true,
    },
  });

  await assertStudySetRowReadable(ctx, studySet);

  if (!studySet) {
    const options = resolveDeckOptions(null);
    return {
      deck: null,
      main: [] as HydratedQueueCard[],
      intradayLearning: [] as HydratedQueueCard[],
      cards: [] as HydratedQueueCard[],
      optionsByDeckId: {} as Record<string, AnkiDeckOptions>,
      buriedCount: 0,
      counts: { learn: 0, review: 0, new: 0, totalDue: 0 },
      dailyStats: {
        dayKey: "",
        newStudiedToday: 0,
        newLimit: options.newCardsPerDay,
        baseNewLimit: options.newCardsPerDay,
        reviewsStudiedToday: 0,
        reviewLimit: options.maxReviewsPerDay,
        baseReviewLimit: options.maxReviewsPerDay,
        hasTodayOverride: false,
        remainingNewAvailable: 0,
        remainingReviewAvailable: 0,
        suspendedCount: 0,
        buriedCount: 0,
        learnAheadMinutes: options.learnAheadMinutes,
      },
      templatesByDeckId: {} as Record<string, unknown>,
      subdecks: [] as AnkiDeckTreeNode[],
      totalCards: 0,
      directCardsCount: 0,
      ancestors: [] as Array<{
        id: string | null;
        fullTitle: string;
        shortName: string;
      }>,
    };
  }

  const isOwner = studySet.userId === userId;
  const rootOptions = resolveDeckOptionsForStudySet(studySet);

  // ============================================================================
  // Filtered Deck Fast Branch (`studySet.isFilteredDeck === true`)
  // ============================================================================
  if (studySet.isFilteredDeck) {
    const filteredCfg: FilteredDeckConfigShape =
      studySet.filteredConfig && typeof studySet.filteredConfig === "object"
        ? (studySet.filteredConfig as FilteredDeckConfigShape)
        : {};
    const reschedule = filteredCfg.reschedule !== false;
    const previewAgainSecs = filteredCfg.previewAgainSecs ?? 60;
    const previewHardSecs = filteredCfg.previewHardSecs ?? 600;
    const previewGoodSecs = filteredCfg.previewGoodSecs ?? 0;

    const filteredSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        filteredStudySetId: studySet.id,
      },
      orderBy: [{ filteredPosition: "asc" }, { due: "asc" }],
      select: {
        termId: true,
        studySetId: true,
        homeStudySetId: true,
        filteredStudySetId: true,
        filteredPosition: true,
        originalDue: true,
        originalQueue: true,
        queue: true,
        cardType: true,
        step: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        lastReviewedAt: true,
        ankiNoteId: true,
        buriedDayKey: true,
        stability: true,
        difficulty: true,
        desiredRetention: true,
        decay: true,
      },
    });

    const activeFiltered = filteredSchedules.filter(
      (s) => s.queue !== "Suspended" && !isBuriedQueue(s.queue),
    );
    const learnAheadCutoff = new Date(
      now.getTime() + rootOptions.learnAheadMinutes * 60 * 1000,
    );

    const intradayRaw: typeof activeFiltered = [];
    const mainRaw: typeof activeFiltered = [];

    for (const s of activeFiltered) {
      if (s.queue === "Learning" || s.queue === "PreviewRepeat") {
        if (s.due <= learnAheadCutoff) {
          intradayRaw.push(s);
        }
      } else {
        mainRaw.push(s);
      }
    }

    intradayRaw.sort((a, b) =>
      cmpLearningByRepsThenDue(
        { termId: a.termId, dueMs: a.due.getTime(), reps: a.reps },
        { termId: b.termId, dueMs: b.due.getTime(), reps: b.reps },
      ),
    );

    const learnCount = intradayRaw.length + mainRaw.filter((s) => s.queue === "DayLearn").length;
    const newCount = mainRaw.filter((s) => s.queue === "New").length;
    const reviewCount = mainRaw.filter((s) => s.queue === "Review").length;

    const optionsByDeckId: Record<string, AnkiDeckOptions> = {
      [studySet.id]: rootOptions,
    };
    const templatesByDeckId: Record<string, unknown> = {};
    if (studySet.ankiTemplate) {
      templatesByDeckId[studySet.id] = studySet.ankiTemplate;
    }

    let intradayHydrated: HydratedQueueCard[] = [];
    let mainHydrated: HydratedQueueCard[] = [];

    if (includeCards && activeFiltered.length > 0) {
      const intradayLimited = intradayRaw.slice(0, input.limit);
      const mainLimited = mainRaw.slice(
        0,
        Math.max(0, input.limit - intradayLimited.length),
      );
      const allSelected = [...intradayLimited, ...mainLimited];
      const termIds = allSelected.map((s) => s.termId);
      const homeDeckIds = Array.from(
        new Set(
          allSelected
            .map((s) => s.homeStudySetId ?? s.studySetId)
            .filter(Boolean),
        ),
      );

      const [fullTerms, homeDecks] = await Promise.all([
        ctx.prisma.term.findMany({
          where: { id: { in: termIds } },
          select: {
            id: true,
            studySetId: true,
            word: true,
            definition: true,
            wordRichText: true,
            assetUrl: true,
            rank: true,
            ankiNoteId: true,
            ankiCardOrd: true,
            ankiTags: true,
          },
        }),
        homeDeckIds.length > 0
          ? ctx.prisma.studySet.findMany({
              where: { id: { in: homeDeckIds } },
              select: {
                id: true,
                title: true,
                ankiTemplate: true,
                ankiConfigPresetId: true,
                ankiConfigPreset: {
                  select: { id: true, name: true, options: true },
                },
              },
            })
          : Promise.resolve([]),
      ]);

      const termMap = new Map(fullTerms.map((t) => [t.id, t]));
      const homeDeckMap = new Map(homeDecks.map((d) => [d.id, d]));

      for (const hd of homeDecks) {
        optionsByDeckId[hd.id] = resolveDeckOptionsForStudySet(hd);
        if (hd.ankiTemplate) {
          templatesByDeckId[hd.id] = hd.ankiTemplate;
        }
      }

      const hydrateFiltered = (
        s: (typeof activeFiltered)[number],
      ): HydratedQueueCard => {
        const term = termMap.get(s.termId);
        const homeId = s.homeStudySetId ?? term?.studySetId ?? s.studySetId;
        const homeDeck = homeDeckMap.get(homeId);
        const cardOptions = optionsByDeckId[homeId] ?? rootOptions;
        const cardType = inferEffectiveCardType(s);

        let estimates: HydratedQueueCard["estimates"];
        if (!reschedule) {
          estimates = {
            again: formatPreviewSecsLabel(previewAgainSecs),
            hard: formatPreviewSecsLabel(previewHardSecs),
            good: formatPreviewSecsLabel(previewGoodSecs),
            easy: "End",
          };
        } else {
          const schedCfg = {
            ...deckOptionsToScheduleConfig(cardOptions, tzOffset, true),
            ...(Array.isArray(filteredCfg.customStepsMinutes)
              ? {
                  learningStepsMinutes: filteredCfg.customStepsMinutes,
                  relearningStepsMinutes: filteredCfg.customStepsMinutes,
                }
              : {}),
            fuzzSeed: computeCardFuzzSeed(userId, s.termId, s.reps),
          };
          const state: CardScheduleState = {
            queue: (s.originalQueue ?? s.queue) as AnkiQueue,
            cardType,
            step: s.step,
            interval: s.interval,
            easeFactor: s.easeFactor,
            reps: s.reps,
            lapses: s.lapses,
            due: s.originalDue ?? s.due,
            lastReviewedAt: s.lastReviewedAt,
            stability: s.stability,
            difficulty: s.difficulty,
            desiredRetention: s.desiredRetention,
            decay: s.decay,
          };
          estimates = {
            again: getIntervalEstimateLabel(state, 1, now, schedCfg),
            hard: getIntervalEstimateLabel(state, 2, now, schedCfg),
            good: getIntervalEstimateLabel(state, 3, now, schedCfg),
            easy: getIntervalEstimateLabel(state, 4, now, schedCfg),
          };
        }

        return {
          termId: s.termId,
          studySetId: homeId,
          deckName: homeDeck
            ? getDeckShortName(homeDeck.title)
            : getDeckShortName(studySet.title),
          word: term?.word ?? "",
          definition: term?.definition ?? "",
          wordRichText: term?.wordRichText ?? null,
          assetUrl: term?.assetUrl ?? null,
          rank: term?.rank ?? 0,
          queue: s.queue as AnkiQueue,
          cardType,
          step: s.step,
          interval: s.interval,
          easeFactor: s.easeFactor,
          reps: s.reps,
          lapses: s.lapses,
          due: s.due,
          ankiNoteId: term?.ankiNoteId ?? s.ankiNoteId ?? null,
          ankiCardOrd: term?.ankiCardOrd ?? null,
          ankiTags: extractTermAnkiTags(term?.ankiTags, term?.wordRichText),
          stability: s.stability ?? null,
          difficulty: s.difficulty ?? null,
          desiredRetention: s.desiredRetention ?? null,
          decay: s.decay ?? null,
          estimates,
        };
      };

      intradayHydrated = intradayLimited.map(hydrateFiltered);
      mainHydrated = mainLimited.map(hydrateFiltered);
    }

    const cards = [
      ...intradayHydrated.filter((c) => c.due <= now),
      ...mainHydrated,
      ...intradayHydrated.filter((c) => c.due > now),
    ];

    return {
      deck: {
        id: studySet.id,
        title: studySet.title,
        userId: studySet.userId,
        isOwner,
        ankiTemplate: studySet.ankiTemplate ?? null,
        ankiConfigPresetId: studySet.ankiConfigPresetId ?? null,
        isFilteredDeck: true,
        filteredConfig: studySet.filteredConfig ?? null,
        options: rootOptions,
      },
      main: mainHydrated,
      intradayLearning: intradayHydrated,
      cards,
      optionsByDeckId,
      buriedCount: 0,
      counts: {
        learn: learnCount,
        review: reviewCount,
        new: newCount,
        totalDue: learnCount + reviewCount + newCount,
      },
      dailyStats: {
        dayKey: "",
        newStudiedToday: 0,
        newLimit: 9999,
        baseNewLimit: 9999,
        reviewsStudiedToday: 0,
        reviewLimit: 9999,
        baseReviewLimit: 9999,
        hasTodayOverride: false,
        remainingNewAvailable: 0,
        remainingReviewAvailable: 0,
        suspendedCount: 0,
        buriedCount: 0,
        learnAheadMinutes: rootOptions.learnAheadMinutes,
      },
      templatesByDeckId,
      subdecks: [] as AnkiDeckTreeNode[],
      totalCards: activeFiltered.length,
      directCardsCount: activeFiltered.length,
      ancestors: [] as Array<{
        id: string | null;
        fullTitle: string;
        shortName: string;
      }>,
    };
  }

  // ============================================================================
  // Standard Anki v3 Deck / Subtree Branch
  // ============================================================================
  const ancestorNames = getAncestorDeckNames(studySet.title);
  const [subtreeDecks, ancestorRows]: [
    SubtreeDeckRow[],
    Array<{
      id: string;
      title: string;
      tags: unknown;
      description: string;
      ankiTemplate: unknown;
      ankiConfigPresetId: string | null;
      ankiConfigPreset: {
        id: string;
        name: string;
        options: unknown;
      } | null;
    }>,
  ] = await Promise.all([
    isOwner
      ? getAnkiDeckSubtree(ctx.prisma, studySet, { includeCounts: false })
      : Promise.resolve([
          {
            ...studySet,
            _count:
              (studySet as { _count?: { terms: number } })._count ?? {
                terms: 0,
              },
          },
        ]),
    isOwner && ancestorNames.length > 0
      ? ctx.prisma.studySet.findMany({
          where: {
            userId,
            created: true,
            title: { in: ancestorNames },
          },
          select: {
            id: true,
            title: true,
            tags: true,
            description: true,
            ankiTemplate: true,
            ankiConfigPresetId: true,
            ankiConfigPreset: {
              select: {
                id: true,
                name: true,
                options: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  const validAncestorRows = ancestorRows.filter((r) => isAnkiStudySet(r));
  const ancestorIdByTitle = new Map<string, string>();
  for (const row of validAncestorRows) {
    ancestorIdByTitle.set(normalizeDeckName(row.title), row.id);
  }
  const ancestors = ancestorNames.map((fullTitle) => ({
    id: ancestorIdByTitle.get(fullTitle) ?? null,
    fullTitle,
    shortName: getDeckShortName(fullTitle),
  }));

  const subtreeDeckIds = subtreeDecks.map((d) => d.id);
  const subtreeDeckIdSet = new Set(subtreeDeckIds);
  const deckById = new Map(subtreeDecks.map((d) => [d.id, d]));

  // Determine applyAllParentLimits / newCardsIgnoreReviewLimit from root or ancestors
  let applyAllParentLimits = rootOptions.applyAllParentLimits;
  let newCardsIgnoreReviewLimit = rootOptions.newCardsIgnoreReviewLimit;
  for (const anc of validAncestorRows) {
    const ancOpts = resolveDeckOptionsForStudySet(anc);
    if (ancOpts.applyAllParentLimits) applyAllParentLimits = true;
    if (ancOpts.newCardsIgnoreReviewLimit) newCardsIgnoreReviewLimit = true;
  }

  const limitScopeDecks: Array<{
    id: string;
    title: string;
    description: string;
    ankiTemplate: unknown;
    ankiConfigPreset?: { options?: unknown } | null;
    totalOwnCards: number;
  }> = [];
  const limitScopeDeckIds: string[] = [];

  if (applyAllParentLimits && validAncestorRows.length > 0) {
    for (const anc of validAncestorRows) {
      if (!subtreeDeckIdSet.has(anc.id)) {
        limitScopeDeckIds.push(anc.id);
        limitScopeDecks.push({
          id: anc.id,
          title: anc.title,
          description: anc.description,
          ankiTemplate: anc.ankiTemplate,
          ankiConfigPreset: anc.ankiConfigPreset ?? null,
          totalOwnCards: 0,
        });
      }
    }
  }
  for (const d of subtreeDecks) {
    limitScopeDeckIds.push(d.id);
  }

  let minDayStart = now;
  for (const d of [...(applyAllParentLimits ? validAncestorRows : []), ...subtreeDecks]) {
    const opts = resolveDeckOptionsForStudySet(d);
    const dayStart = getAnkiDayStart(now, opts.rolloverHour, tzOffset);
    if (dayStart < minDayStart) {
      minDayStart = dayStart;
    }
  }

  const [terms, termCounts, existingSchedulesRaw, todayReviewLogs] =
    await Promise.all([
      includeCards
        ? ctx.prisma.term.findMany({
            where: { studySetId: { in: subtreeDeckIds }, ephemeral: false },
            orderBy: { rank: "asc" },
            select: {
              id: true,
              rank: true,
              studySetId: true,
              ankiNoteId: true,
              ankiCardOrd: true,
            },
          })
        : Promise.resolve(
            [] as Array<{
              id: string;
              rank: number;
              studySetId: string;
              ankiNoteId: string | null;
              ankiCardOrd: number | null;
            }>,
          ),
      !includeCards && typeof ctx.prisma.term.groupBy === "function"
        ? ctx.prisma.term.groupBy({
            by: ["studySetId"],
            where: { studySetId: { in: subtreeDeckIds }, ephemeral: false },
            _count: { _all: true },
          })
        : Promise.resolve(
            [] as Array<{ studySetId: string; _count: { _all: number } }>,
          ),
      ctx.prisma.ankiCardSchedule.findMany({
        where: {
          userId,
          studySetId: { in: limitScopeDeckIds },
        },
        select: {
          termId: true,
          studySetId: true,
          queue: true,
          cardType: true,
          step: true,
          interval: true,
          easeFactor: true,
          reps: true,
          lapses: true,
          due: true,
          createdAt: true,
          updatedAt: true,
          lastReviewedAt: true,
          ankiNoteId: true,
          buriedDayKey: true,
          stability: true,
          difficulty: true,
          desiredRetention: true,
          decay: true,
          filteredStudySetId: true,
        },
      }),
      ctx.prisma.ankiReviewLog.findMany({
        where: {
          userId,
          studySetId: { in: limitScopeDeckIds },
          reviewedAt: { gte: minDayStart },
        },
        select: { studySetId: true, termId: true, kind: true, reviewedAt: true },
      }),
    ]);

  // Shallow-clone schedule rows so auto-unbury mutation doesn't unexpectedly alias mock state before DB updateMany
  const existingSchedules = existingSchedulesRaw.map((s) => ({ ...s }));

  const termCountByDeckId = new Map<string, number>();
  for (const row of termCounts) {
    termCountByDeckId.set(row.studySetId, row._count._all);
  }

  const termsByDeckId = new Map<
    string,
    Array<{
      id: string;
      rank: number;
      ankiNoteId: string | null;
      ankiCardOrd: number | null;
    }>
  >();
  for (const t of terms) {
    const list = termsByDeckId.get(t.studySetId) ?? [];
    list.push({
      id: t.id,
      rank: t.rank,
      ankiNoteId: t.ankiNoteId ?? null,
      ankiCardOrd: t.ankiCardOrd ?? null,
    });
    termsByDeckId.set(t.studySetId, list);
  }

  const countInputDecks = [
    ...limitScopeDecks,
    ...subtreeDecks.map((d) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      ankiTemplate: d.ankiTemplate,
      ankiConfigPreset: d.ankiConfigPreset ?? null,
      totalOwnCards:
        termsByDeckId.get(d.id)?.length ??
        termCountByDeckId.get(d.id) ??
        d._count.terms,
    })),
  ];

  const { inputs, metaByDeckId, scheduleByTermId } = buildDeckCountInputs({
    decks: countInputDecks,
    schedules: existingSchedules,
    revlogs: todayReviewLogs,
    now,
    timezoneOffsetMinutes: tzOffset,
  });

  // Auto-unbury stale buried schedules (buriedDayKey !== today's deck dayKey)
  await autoUnburyStaleSchedules({
    prisma: ctx.prisma,
    userId,
    schedules: existingSchedules,
    metaByDeckId,
  });

  const tree = buildAnkiDeckTree(inputs, {
    newCardsIgnoreReviewLimit,
    applyAllParentLimits,
  });
  const rootTreeNode = findNodeInTree(tree, studySet.id) ?? tree[0]!;
  const rootMeta = metaByDeckId.get(studySet.id)!;
  const options = rootMeta.options;

  const optionsByDeckId: Record<string, AnkiDeckOptions> = {};
  let totalSuspendedCount = 0;
  let totalBuriedCount = 0;

  for (const d of subtreeDecks) {
    const m = metaByDeckId.get(d.id);
    if (m) {
      optionsByDeckId[d.id] = m.options;
      totalSuspendedCount += m.suspendedCount;
      totalBuriedCount += m.buriedCount;
    }
  }

  // Fast path for Deck Hub (includeCards=false)
  if (!includeCards) {
    let totalAvailableNew = 0;
    let totalAvailableReview = 0;
    const inputByDeckId = new Map(inputs.map((i) => [i.id, i]));
    for (const d of subtreeDecks) {
      const deckInput = inputByDeckId.get(d.id);
      if (deckInput) {
        totalAvailableNew += deckInput.ownUnseenNew;
        totalAvailableReview += deckInput.ownDueReview;
      }
    }

    const learnCount = rootTreeNode.learnCount;
    const reviewCount = rootTreeNode.reviewCount;
    const newCount = rootTreeNode.newCount;

    return {
      deck: {
        id: studySet.id,
        title: studySet.title,
        userId: studySet.userId,
        isOwner,
        ankiTemplate: studySet.ankiTemplate ?? null,
        ankiConfigPresetId: studySet.ankiConfigPresetId ?? null,
        isFilteredDeck: false,
        filteredConfig: null,
        options,
      },
      main: [] as HydratedQueueCard[],
      intradayLearning: [] as HydratedQueueCard[],
      cards: [] as HydratedQueueCard[],
      optionsByDeckId,
      buriedCount: totalBuriedCount,
      counts: {
        learn: learnCount,
        review: reviewCount,
        new: newCount,
        totalDue: learnCount + reviewCount + newCount,
      },
      dailyStats: {
        dayKey: rootMeta.dayKey,
        newStudiedToday: rootTreeNode.subtreeNewStudiedToday,
        newLimit: rootMeta.effectiveNewLimit,
        baseNewLimit: options.newCardsPerDay,
        reviewsStudiedToday: rootTreeNode.subtreeReviewsStudiedToday,
        reviewLimit: rootMeta.effectiveReviewLimit,
        baseReviewLimit: options.maxReviewsPerDay,
        hasTodayOverride: options.todayOverride?.dayKey === rootMeta.dayKey,
        remainingNewAvailable: Math.max(0, totalAvailableNew - newCount),
        remainingReviewAvailable: Math.max(
          0,
          totalAvailableReview - reviewCount,
        ),
        suspendedCount: totalSuspendedCount,
        buriedCount: totalBuriedCount,
        learnAheadMinutes: options.learnAheadMinutes,
      },
      templatesByDeckId: {} as Record<string, unknown>,
      subdecks: rootTreeNode.children,
      totalCards: rootTreeNode.totalCards,
      directCardsCount: rootTreeNode.totalOwnCards,
      ancestors,
    };
  }

  // ============================================================================
  // Full Anki v3 Queue Gathering, Sorting, Sibling Burying & Interspersing
  // ============================================================================
  type CandidateCard = {
    termId: string;
    noteId: string;
    rawNoteId: string | null;
    deckId: string;
    studySetId: string;
    deckName: string;
    deckTreeIdx: number;
    rank: number;
    templateIndex: number;
    queue: AnkiQueue;
    cardType: AnkiCardType;
    step: number;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date;
    dueMs: number;
    dueDay: number;
    updatedAtSec: number;
    lastReviewedAt: Date | null;
    stability: number | null;
    difficulty: number | null;
    desiredRetention: number | null;
    decay: number | null;
  };

  const todayDayIndex = Math.floor(rootMeta.dayStart.getTime() / DAY_MS);

  const limitInputs = collectLimitDeckInputs(
    tree,
    metaByDeckId,
    input.ignoreDailyLimit,
  );
  const limitTree = new LimitTreeMap(limitInputs, {
    newCardsIgnoreReviewLimit,
    applyAllParentLimits,
  });

  const rawLearning: CandidateCard[] = [];
  const rawDayLearn: CandidateCard[] = [];
  const rawReview: CandidateCard[] = [];
  const rawNew: CandidateCard[] = [];

  for (let deckIdx = 0; deckIdx < subtreeDecks.length; deckIdx++) {
    const deck = subtreeDecks[deckIdx]!;
    const deckMeta = metaByDeckId.get(deck.id);
    if (!deckMeta) continue;
    const deckShortName = getDeckShortName(deck.title);
    const deckTerms = termsByDeckId.get(deck.id) ?? [];

    for (const term of deckTerms) {
      const s = scheduleByTermId.get(term.id);
      // Cards temporarily pulled into a filtered deck are skipped in their home deck
      if (s?.filteredStudySetId) continue;

      const queue = (s?.queue ?? "New") as AnkiQueue;
      if (queue === "Suspended" || isBuriedQueue(queue)) {
        continue;
      }

      const due = s?.due ?? now;
      const cardType: AnkiCardType = s
        ? inferEffectiveCardType(s)
        : "New";
      const rawNoteId = term.ankiNoteId ?? s?.ankiNoteId ?? null;
      const noteId = rawNoteId ?? term.id;
      const templateIndex = term.ankiCardOrd ?? 0;
      const dueDayStart = getAnkiDayStart(
        due,
        deckMeta.options.rolloverHour,
        tzOffset,
      );
      const dueDay = Math.floor(dueDayStart.getTime() / DAY_MS);
      const updatedAtSec = Math.floor(
        (s?.updatedAt ?? s?.lastReviewedAt ?? s?.createdAt ?? now).getTime() /
          1000,
      );

      const candidate: CandidateCard = {
        termId: term.id,
        noteId,
        rawNoteId,
        deckId: deck.id,
        studySetId: deck.id,
        deckName: deckShortName,
        deckTreeIdx: deckIdx,
        rank: term.rank,
        templateIndex,
        queue,
        cardType,
        step: s?.step ?? 0,
        interval: s?.interval ?? 0,
        easeFactor: s?.easeFactor ?? deckMeta.options.startingEaseFactor,
        reps: s?.reps ?? 0,
        lapses: s?.lapses ?? 0,
        due,
        dueMs: due.getTime(),
        dueDay,
        updatedAtSec,
        lastReviewedAt: s?.lastReviewedAt ?? null,
        stability: s?.stability ?? null,
        difficulty: s?.difficulty ?? null,
        desiredRetention: s?.desiredRetention ?? null,
        decay: s?.decay ?? null,
      };

      if (queue === "Learning") {
        if (due <= deckMeta.learnAheadCutoff) {
          rawLearning.push(candidate);
        }
      } else if (queue === "DayLearn") {
        if (due <= now) {
          rawDayLearn.push(candidate);
        }
      } else if (queue === "Review" && due <= now) {
        rawReview.push(candidate);
      } else if (queue === "New") {
        rawNew.push(candidate);
      }
    }
  }

  const totalAvailableNew = rawNew.length;
  const totalAvailableReview = rawReview.length;

  const getDeckBuryMode = (deckId: string): BuryMode => {
    const opts = metaByDeckId.get(deckId)?.options ?? options;
    return {
      buryNew: opts.buryNew,
      buryReviews: opts.buryReviews,
      buryInterdayLearning: opts.buryInterdayLearning,
    };
  };

  // Sibling tracking in exact Anki v3 gather order: Learning -> DayLearn -> Review -> New
  const seenNoteIds = new Map<string, BuryMode>();

  // 1. Intraday Learning (unlimited; records noteIds for sibling burying of later queues)
  const gatheredLearning = [...rawLearning].sort(cmpLearningByRepsThenDue);
  for (const c of gatheredLearning) {
    if (c.rawNoteId) {
      mergeBuryMode(seenNoteIds, c.rawNoteId, getDeckBuryMode(c.studySetId));
    }
  }

  // 2. Interday DayLearn (shares Review limit)
  const sortedDayLearn = [...rawDayLearn].sort(
    (a, b) =>
      a.dueMs - b.dueMs ||
      a.deckTreeIdx - b.deckTreeIdx ||
      a.rank - b.rank,
  );
  const gatheredDayLearn: CandidateCard[] = [];
  for (const c of sortedDayLearn) {
    if (!limitTree.canTake(c.studySetId, "Review")) continue;
    if (c.rawNoteId) {
      const prev = mergeBuryMode(
        seenNoteIds,
        c.rawNoteId,
        getDeckBuryMode(c.studySetId),
      );
      if (prev && prev.buryInterdayLearning) continue;
    }
    if (limitTree.decrement(c.studySetId, "Review")) {
      gatheredDayLearn.push(c);
    }
  }

  // 3. Review (sorted globally BEFORE limit filtering)
  const sortedAllReviews = sortReviewCards(rawReview, options.reviewSortOrder, {
    daysElapsed: todayDayIndex,
    fsrsEnabled: options.schedulerAlgorithm === "fsrs",
  });
  const gatheredReviews: CandidateCard[] = [];
  for (const c of sortedAllReviews) {
    if (!limitTree.canTake(c.studySetId, "Review")) continue;
    if (c.rawNoteId) {
      const prev = mergeBuryMode(
        seenNoteIds,
        c.rawNoteId,
        getDeckBuryMode(c.studySetId),
      );
      if (prev && prev.buryReviews) continue;
    }
    if (limitTree.decrement(c.studySetId, "Review")) {
      gatheredReviews.push(c);
    }
  }

  // 4. New (gathered globally by newCardGatherOrder up to limits, then sorted by newCardSortOrder)
  const orderedNewCandidates = gatherNewCards(
    rawNew,
    options.newCardGatherOrder,
    todayDayIndex,
  );
  const gatheredNew: CandidateCard[] = [];
  for (const c of orderedNewCandidates) {
    if (!limitTree.canTake(c.studySetId, "New")) continue;
    if (c.rawNoteId) {
      const prev = mergeBuryMode(
        seenNoteIds,
        c.rawNoteId,
        getDeckBuryMode(c.studySetId),
      );
      if (prev && prev.buryNew) continue;
    }
    if (limitTree.decrement(c.studySetId, "New")) {
      gatheredNew.push(c);
    }
  }
  const sortedNew = sortNewCards(
    gatheredNew,
    options.newCardSortOrder,
    todayDayIndex,
  );

  // 5. Two-stage exact Anki v3 intersperser for `main` queue
  const stage1 = mergeDayLearning(
    gatheredReviews,
    gatheredDayLearn,
    options.interdayLearnMix,
  );
  const mainPool = mergeNew(stage1, sortedNew, options.newMix);

  const intradayLimited = gatheredLearning.slice(0, input.limit);
  const mainLimited = mainPool.slice(
    0,
    Math.max(0, input.limit - intradayLimited.length),
  );
  const targetTermIds = Array.from(
    new Set([
      ...intradayLimited.map((c) => c.termId),
      ...mainLimited.map((c) => c.termId),
    ]),
  );

  const fullTerms =
    targetTermIds.length > 0
      ? await ctx.prisma.term.findMany({
          where: { id: { in: targetTermIds } },
          select: {
            id: true,
            studySetId: true,
            word: true,
            definition: true,
            wordRichText: true,
            assetUrl: true,
            ankiNoteId: true,
            ankiCardOrd: true,
            ankiTags: true,
          },
        })
      : [];
  const termDetailsMap = new Map(fullTerms.map((t) => [t.id, t]));

  const hydrateCandidate = (c: CandidateCard): HydratedQueueCard => {
    const details = termDetailsMap.get(c.termId);
    const deckOptions = optionsByDeckId[c.studySetId] ?? options;
    const estimateConfig = {
      ...deckOptionsToScheduleConfig(deckOptions, tzOffset, true),
      fuzzSeed: computeCardFuzzSeed(userId, c.termId, c.reps),
    };

    const state: CardScheduleState = {
      queue: c.queue,
      cardType: c.cardType,
      step: c.step,
      interval: c.interval,
      easeFactor: c.easeFactor,
      reps: c.reps,
      lapses: c.lapses,
      due: c.due,
      lastReviewedAt: c.lastReviewedAt,
      stability: c.stability,
      difficulty: c.difficulty,
      desiredRetention: c.desiredRetention,
      decay: c.decay,
    };

    const estimates = {
      again: getIntervalEstimateLabel(state, 1, now, estimateConfig),
      hard: getIntervalEstimateLabel(state, 2, now, estimateConfig),
      good: getIntervalEstimateLabel(state, 3, now, estimateConfig),
      easy: getIntervalEstimateLabel(state, 4, now, estimateConfig),
    };

    return {
      termId: c.termId,
      studySetId: details?.studySetId ?? c.studySetId,
      deckName: c.deckName,
      word: details?.word ?? "",
      definition: details?.definition ?? "",
      wordRichText: details?.wordRichText ?? null,
      assetUrl: details?.assetUrl ?? null,
      rank: c.rank,
      queue: c.queue,
      cardType: c.cardType,
      step: c.step,
      interval: c.interval,
      easeFactor: c.easeFactor,
      reps: c.reps,
      lapses: c.lapses,
      due: c.due,
      ankiNoteId: details?.ankiNoteId ?? c.rawNoteId ?? null,
      ankiCardOrd: details?.ankiCardOrd ?? c.templateIndex ?? null,
      ankiTags: extractTermAnkiTags(details?.ankiTags, details?.wordRichText),
      stability: c.stability,
      difficulty: c.difficulty,
      desiredRetention: c.desiredRetention,
      decay: c.decay,
      estimates,
    };
  };

  const intradayHydrated = intradayLimited.map(hydrateCandidate);
  const mainHydrated = mainLimited.map(hydrateCandidate);

  // Backwards-compatible `cards` in Anki v3 presentation order: intradayNow -> main -> intradayAhead
  const queueCards = [
    ...intradayHydrated.filter((c) => c.due <= now),
    ...mainHydrated,
    ...intradayHydrated.filter((c) => c.due > now),
  ];

  const templatesByDeckId: Record<string, unknown> = {};
  for (const d of subtreeDecks) {
    if (d.ankiTemplate) {
      templatesByDeckId[d.id] = d.ankiTemplate;
    }
  }

  const learnCount = gatheredLearning.length + gatheredDayLearn.length;

  return {
    deck: {
      id: studySet.id,
      title: studySet.title,
      userId: studySet.userId,
      isOwner,
      ankiTemplate: studySet.ankiTemplate ?? null,
      ankiConfigPresetId: studySet.ankiConfigPresetId ?? null,
      isFilteredDeck: false,
      filteredConfig: null,
      options,
    },
    main: mainHydrated,
    intradayLearning: intradayHydrated,
    cards: queueCards,
    optionsByDeckId,
    buriedCount: totalBuriedCount,
    counts: {
      learn: learnCount,
      review: gatheredReviews.length,
      new: sortedNew.length,
      totalDue: learnCount + gatheredReviews.length + sortedNew.length,
    },
    dailyStats: {
      dayKey: rootMeta.dayKey,
      newStudiedToday: rootTreeNode.subtreeNewStudiedToday,
      newLimit: rootMeta.effectiveNewLimit,
      baseNewLimit: options.newCardsPerDay,
      reviewsStudiedToday: rootTreeNode.subtreeReviewsStudiedToday,
      reviewLimit: rootMeta.effectiveReviewLimit,
      baseReviewLimit: options.maxReviewsPerDay,
      hasTodayOverride: options.todayOverride?.dayKey === rootMeta.dayKey,
      remainingNewAvailable: Math.max(0, totalAvailableNew - sortedNew.length),
      remainingReviewAvailable: Math.max(
        0,
        totalAvailableReview - gatheredReviews.length,
      ),
      suspendedCount: totalSuspendedCount,
      buriedCount: totalBuriedCount,
      learnAheadMinutes: options.learnAheadMinutes,
    },
    templatesByDeckId,
    subdecks: rootTreeNode.children,
    totalCards: rootTreeNode.totalCards,
    directCardsCount: rootTreeNode.totalOwnCards,
    ancestors,
  };
};

export default getReviewQueueHandler;
