import {
  buildAnkiDeckTree,
  computeSubtreeCardQuotas,
  getDeckShortName,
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
import { assertStudySetReadable } from "./access";
import type { TGetReviewQueueSchema } from "./get-review-queue.schema";
import {
  buildDeckCountInputs,
  getAnkiDeckSubtree,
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

  await assertStudySetReadable(ctx, input.studySetId);

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      title: true,
      description: true,
      userId: true,
      tags: true,
      ankiTemplate: true,
      _count: {
        select: {
          terms: {
            where: { ephemeral: false },
          },
        },
      },
    },
  });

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
    };
  }

  const isOwner = studySet.userId === userId;
  const subtreeDecks: SubtreeDeckRow[] = isOwner
    ? await getAnkiDeckSubtree(ctx.prisma, studySet)
    : [studySet];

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

  const [terms, existingSchedules, todayReviewLogs] = await Promise.all([
    ctx.prisma.term.findMany({
      where: { studySetId: { in: subtreeDeckIds }, ephemeral: false },
      orderBy: { rank: "asc" },
      select: { id: true, rank: true, studySetId: true },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        studySetId: { in: subtreeDeckIds },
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
      totalOwnCards: termsByDeckId.get(d.id)?.length ?? d._count.terms,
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
  }

  learnDue.sort((a, b) => a.due.getTime() - b.due.getTime());
  learnAhead.sort((a, b) => a.due.getTime() - b.due.getTime());
  dayLearnDue.sort((a, b) => a.due.getTime() - b.due.getTime());

  let orderedReviews = [...reviewDue];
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

  const orderedNew =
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

  const queueCards = targetCards.map((c) => {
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

  const learnCount = learnDue.length + dayLearnDue.length + learnAhead.length;
  const templatesByDeckId: Record<string, unknown> = {};
  for (const d of subtreeDecks) {
    if (d.ankiTemplate) {
      templatesByDeckId[d.id] = d.ankiTemplate;
    }
  }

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
  };
};

export default getReviewQueueHandler;
