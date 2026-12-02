import {
  buildAnkiDeckTree,
  computeSubtreeCardQuotas,
  getAncestorDeckNames,
  getDeckShortName,
  normalizeDeckName,
} from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import {
  deckOptionsToScheduleConfig,
  getAnkiDayStart,
  getIntervalEstimateLabel,
  resolveDeckOptions,
  type AnkiQueue,
  type CardScheduleState,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetRowReadable } from "./access";
import type { TGetReviewQueueSchema } from "./get-review-queue.schema";
import {
  buildDeckCountInputs,
  getAnkiDeckSubtree,
  isAnkiStudySet,
  type SubtreeDeckRow,
} from "./subtree";

type GetReviewQueueOptions = {
  ctx: NonNullableUserContext;
  input: TGetReviewQueueSchema;
};

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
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
    },
  });

  await assertStudySetRowReadable(ctx, studySet);

  if (!studySet) {
    const parsedTemplate = parseAnkiDeckTemplate(null);
    const options = resolveDeckOptions(parsedTemplate?.options);
    return {
      deck: null,
      cards: [],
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
        learnAheadMinutes: options.learnAheadMinutes,
      },
      templatesByDeckId: {} as Record<string, unknown>,
      subdecks: [],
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
  const ancestorNames = getAncestorDeckNames(studySet.title);
  const [subtreeDecks, ancestorRows]: [
    SubtreeDeckRow[],
    Array<{ id: string; title: string; tags: unknown; description: string }>,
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
          },
        })
      : Promise.resolve([]),
  ]);

  const subtreeDeckIds = subtreeDecks.map((d) => d.id);
  const deckById = new Map(subtreeDecks.map((d) => [d.id, d]));

  let minDayStart = now;
  for (const d of subtreeDecks) {
    const parsed = parseAnkiDeckTemplate(d.ankiTemplate);
    const opts = resolveDeckOptions(parsed?.options);
    const dayStart = getAnkiDayStart(now, opts.rolloverHour, tzOffset);
    if (dayStart < minDayStart) {
      minDayStart = dayStart;
    }
  }

  const [terms, termCounts, existingSchedules, todayReviewLogs] =
    await Promise.all([
      includeCards
        ? ctx.prisma.term.findMany({
            where: { studySetId: { in: subtreeDeckIds }, ephemeral: false },
            orderBy: { rank: "asc" },
            select: { id: true, rank: true, studySetId: true },
          })
        : Promise.resolve(
            [] as Array<{ id: string; rank: number; studySetId: string }>,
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
          studySetId: { in: subtreeDeckIds },
        },
        select: {
          termId: true,
          studySetId: true,
          queue: true,
          step: true,
          interval: true,
          easeFactor: true,
          reps: true,
          lapses: true,
          due: true,
          createdAt: true,
          lastReviewedAt: true,
        },
      }),
      ctx.prisma.ankiReviewLog.findMany({
        where: {
          userId,
          studySetId: { in: subtreeDeckIds },
          reviewedAt: { gte: minDayStart },
        },
        select: { studySetId: true, termId: true, kind: true, reviewedAt: true },
      }),
    ]);

  const termCountByDeckId = new Map<string, number>();
  for (const row of termCounts) {
    termCountByDeckId.set(row.studySetId, row._count._all);
  }

  const ancestorIdByTitle = new Map<string, string>();
  for (const row of ancestorRows) {
    if (isAnkiStudySet(row)) {
      ancestorIdByTitle.set(normalizeDeckName(row.title), row.id);
    }
  }
  const ancestors = ancestorNames.map((fullTitle) => ({
    id: ancestorIdByTitle.get(fullTitle) ?? null,
    fullTitle,
    shortName: getDeckShortName(fullTitle),
  }));

  const termsByDeckId = new Map<string, Array<{ id: string; rank: number }>>();
  for (const t of terms) {
    const list = termsByDeckId.get(t.studySetId) ?? [];
    list.push({ id: t.id, rank: t.rank });
    termsByDeckId.set(t.studySetId, list);
  }

  const { inputs, metaByDeckId, scheduleByTermId } = buildDeckCountInputs({
    decks: subtreeDecks.map((d) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      ankiTemplate: d.ankiTemplate,
      totalOwnCards:
        termsByDeckId.get(d.id)?.length ??
        termCountByDeckId.get(d.id) ??
        d._count.terms,
    })),
    schedules: existingSchedules,
    revlogs: todayReviewLogs,
    now,
    timezoneOffsetMinutes: tzOffset,
  });

  const tree = buildAnkiDeckTree(inputs);
  const rootTreeNode = tree.find((n) => n.id === studySet.id) ?? tree[0]!;
  const rootMeta = metaByDeckId.get(studySet.id)!;
  const options = rootMeta.options;

  const quotas = computeSubtreeCardQuotas(rootTreeNode, input.ignoreDailyLimit);

  // Fast path for Deck Hub (includeCards=false): counts & quotas are already computed from _count + schedules
  if (!includeCards) {
    let totalSuspendedCount = 0;
    let totalAvailableNew = 0;
    let totalAvailableReview = 0;
    let reviewCount = 0;
    let newCount = 0;

    const inputByDeckId = new Map(inputs.map((i) => [i.id, i]));
    for (const quota of quotas) {
      const deckMeta = metaByDeckId.get(quota.id);
      if (deckMeta) {
        totalSuspendedCount += deckMeta.suspendedCount;
      }
      const deckInput = inputByDeckId.get(quota.id);
      if (deckInput) {
        totalAvailableNew += deckInput.ownUnseenNew;
        totalAvailableReview += deckInput.ownDueReview;
      }
      reviewCount += quota.reviewQuota;
      newCount += quota.newQuota;
    }

    const learnCount = rootTreeNode.learnCount;

    return {
      deck: {
        id: studySet.id,
        title: studySet.title,
        userId: studySet.userId,
        isOwner,
        ankiTemplate: studySet.ankiTemplate ?? null,
        options,
      },
      cards: [],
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
        learnAheadMinutes: options.learnAheadMinutes,
      },
      templatesByDeckId: {} as Record<string, unknown>,
      subdecks: rootTreeNode.children,
      totalCards: rootTreeNode.totalCards,
      directCardsCount: rootTreeNode.totalOwnCards,
      ancestors,
    };
  }

  type LightweightCard = {
    termId: string;
    studySetId: string;
    deckName: string;
    rank: number;
    queue: AnkiQueue;
    step: number;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date;
    lastReviewedAt: Date | null;
  };

  const learnDue: LightweightCard[] = [];
  const learnAhead: LightweightCard[] = [];
  const dayLearnDue: LightweightCard[] = [];
  const reviewDue: LightweightCard[] = [];
  const newCards: LightweightCard[] = [];

  let totalAvailableNew = 0;
  let totalAvailableReview = 0;
  let totalSuspendedCount = 0;

  for (const quota of quotas) {
    const deckMeta = metaByDeckId.get(quota.id);
    if (!deckMeta) continue;
    totalSuspendedCount += deckMeta.suspendedCount;

    const deckTerms = termsByDeckId.get(quota.id) ?? [];
    const deckShortName = getDeckShortName(
      deckById.get(quota.id)?.title ?? quota.shortName,
    );

    const deckReviews: LightweightCard[] = [];
    const deckNew: LightweightCard[] = [];

    for (const term of deckTerms) {
      const s = scheduleByTermId.get(term.id);
      const queue = (s?.queue ?? "New") as AnkiQueue;
      const due = s?.due ?? now;

      if (queue === "Suspended") {
        continue;
      }

      const item: LightweightCard = {
        termId: term.id,
        studySetId: quota.id,
        deckName: deckShortName,
        rank: term.rank,
        queue,
        step: s?.step ?? 0,
        interval: s?.interval ?? 0,
        easeFactor: s?.easeFactor ?? deckMeta.options.startingEaseFactor,
        reps: s?.reps ?? 0,
        lapses: s?.lapses ?? 0,
        due,
        lastReviewedAt: s?.lastReviewedAt ?? null,
      };

      if (queue === "Learning") {
        if (due <= now) {
          learnDue.push(item);
        } else if (due <= deckMeta.learnAheadCutoff) {
          learnAhead.push(item);
        }
      } else if (queue === "DayLearn") {
        if (due <= now) {
          dayLearnDue.push(item);
        }
      } else if (queue === "Review" && due <= now) {
        deckReviews.push(item);
      } else if (queue === "New") {
        deckNew.push(item);
      }
    }

    totalAvailableNew += deckNew.length;
    totalAvailableReview += deckReviews.length;

    if (includeCards) {
      let orderedDeckReviews = [...deckReviews];
      if (options.reviewSortOrder === "interval_asc") {
        orderedDeckReviews.sort(
          (a, b) => a.interval - b.interval || a.due.getTime() - b.due.getTime(),
        );
      } else if (options.reviewSortOrder === "interval_desc") {
        orderedDeckReviews.sort(
          (a, b) => b.interval - a.interval || a.due.getTime() - b.due.getTime(),
        );
      } else if (options.reviewSortOrder === "random") {
        orderedDeckReviews = shuffleArray(orderedDeckReviews);
      } else {
        orderedDeckReviews.sort(
          (a, b) => a.due.getTime() - b.due.getTime() || a.rank - b.rank,
        );
      }
      reviewDue.push(...orderedDeckReviews.slice(0, quota.reviewQuota));

      const orderedDeckNew =
        options.newCardGatherOrder === "random"
          ? shuffleArray(deckNew)
          : deckNew;
      newCards.push(...orderedDeckNew.slice(0, quota.newQuota));
    } else {
      reviewDue.push(...deckReviews.slice(0, quota.reviewQuota));
      newCards.push(...deckNew.slice(0, quota.newQuota));
    }
  }

  let orderedReviews = reviewDue;
  let orderedNew = newCards;
  let queueCards: Array<{
    termId: string;
    studySetId: string;
    deckName: string;
    word: string;
    definition: string;
    wordRichText: unknown;
    assetUrl: string | null;
    rank: number;
    queue: AnkiQueue;
    step: number;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date;
    estimates: {
      again: string;
      hard: string;
      good: string;
      easy: string;
    };
  }> = [];

  const templatesByDeckId: Record<string, unknown> = {};

  if (includeCards) {
    learnDue.sort((a, b) => a.due.getTime() - b.due.getTime());
    learnAhead.sort((a, b) => a.due.getTime() - b.due.getTime());
    dayLearnDue.sort((a, b) => a.due.getTime() - b.due.getTime());

    orderedReviews = [...reviewDue];
    if (options.reviewSortOrder === "interval_asc") {
      orderedReviews.sort(
        (a, b) => a.interval - b.interval || a.due.getTime() - b.due.getTime(),
      );
    } else if (options.reviewSortOrder === "interval_desc") {
      orderedReviews.sort(
        (a, b) => b.interval - a.interval || a.due.getTime() - b.due.getTime(),
      );
    } else if (options.reviewSortOrder === "random") {
      orderedReviews = shuffleArray(orderedReviews);
    } else {
      orderedReviews.sort(
        (a, b) => a.due.getTime() - b.due.getTime() || a.rank - b.rank,
      );
    }

    orderedNew =
      options.newCardGatherOrder === "random" ? shuffleArray(newCards) : newCards;

    // Order New / DayLearn / Review according to Display Order options
    const mainPool: LightweightCard[] = [];
    if (options.interdayLearnMix === "before_reviews") {
      mainPool.push(...dayLearnDue);
    }
    if (options.newMix === "before_reviews") {
      mainPool.push(...orderedNew);
    }
    mainPool.push(...orderedReviews);
    if (options.interdayLearnMix !== "before_reviews") {
      mainPool.push(...dayLearnDue);
    }
    if (options.newMix !== "before_reviews") {
      mainPool.push(...orderedNew);
    }

    const targetCards = [...learnDue, ...mainPool, ...learnAhead].slice(
      0,
      input.limit,
    );
    const targetTermIds = targetCards.map((c) => c.termId);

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
            },
          })
        : [];
    const termDetailsMap = new Map(fullTerms.map((t) => [t.id, t]));

    const estimateConfig = deckOptionsToScheduleConfig(
      options,
      input.timezoneOffsetMinutes,
      false,
    );

    queueCards = targetCards.map((c) => {
      const details = termDetailsMap.get(c.termId);
      const state: CardScheduleState = {
        queue: c.queue,
        step: c.step,
        interval: c.interval,
        easeFactor: c.easeFactor,
        reps: c.reps,
        lapses: c.lapses,
        due: c.due,
        lastReviewedAt: c.lastReviewedAt,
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
        step: c.step,
        interval: c.interval,
        easeFactor: c.easeFactor,
        reps: c.reps,
        lapses: c.lapses,
        due: c.due,
        estimates,
      };
    });

    for (const d of subtreeDecks) {
      if (d.ankiTemplate) {
        templatesByDeckId[d.id] = d.ankiTemplate;
      }
    }
  }

  const learnCount = learnDue.length + dayLearnDue.length + learnAhead.length;

  return {
    deck: {
      id: studySet.id,
      title: studySet.title,
      userId: studySet.userId,
      isOwner,
      ankiTemplate: studySet.ankiTemplate ?? null,
      options,
    },
    cards: queueCards,
    counts: {
      learn: learnCount,
      review: orderedReviews.length,
      new: orderedNew.length,
      totalDue: learnCount + orderedReviews.length + orderedNew.length,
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
      remainingNewAvailable: Math.max(0, totalAvailableNew - orderedNew.length),
      remainingReviewAvailable: Math.max(
        0,
        totalAvailableReview - orderedReviews.length,
      ),
      suspendedCount: totalSuspendedCount,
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
