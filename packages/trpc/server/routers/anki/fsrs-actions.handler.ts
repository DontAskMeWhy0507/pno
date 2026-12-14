import { type AnkiCardType } from "@pno/lib/src/anki/burying";
import {
  type FsrsRevlogEntry,
  type FsrsRevlogKind,
  getFsrsDecay,
  memoryStateFromSm2,
  nextInterval,
  replayRevlogToMemoryState,
  resolveFsrsWeights,
} from "@pno/lib/src/anki/fsrs";
import {
  evaluateFsrsParameters,
  type FsrsOptimizerItem,
  optimizeFsrsParameters,
} from "@pno/lib/src/anki/fsrs-optimizer";
import { rescheduleInterval } from "@pno/lib/src/anki/load-balancer";
import {
  getAnkiDayStart,
  scheduleAnkiDaysDue,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type {
  TEvaluateFsrsSchema,
  TOptimizeFsrsSchema,
  TRescheduleFsrsSchema,
} from "./fsrs-actions.schema";
import { assertStudySetRowReadable } from "./access";
import {
  getAnkiDeckSubtree,
  resolveDeckOptionsForStudySet,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

function parseIgnoreBeforeMs(raw: string | null | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const parsed = Date.parse(raw.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function toValidRating(r: number): 1 | 2 | 3 | 4 | null {
  if (r === 1 || r === 2 || r === 3 || r === 4) return r;
  return null;
}

function isSchedulingKind(kind: string): boolean {
  return kind === "Learning" || kind === "Review" || kind === "Relearning";
}

function deriveEffectiveCardType(schedule: {
  cardType?: AnkiCardType | null;
  queue: string;
  interval: number;
  reps: number;
}): AnkiCardType {
  if (schedule.cardType && schedule.cardType !== "New") {
    return schedule.cardType;
  }
  if (schedule.queue === "Review") return "Review";
  if (schedule.queue === "Learning" || schedule.queue === "DayLearn") {
    return schedule.interval >= 1 ? "Relearning" : "Learning";
  }
  if (schedule.reps > 0) {
    return schedule.interval >= 1 ? "Review" : "Learning";
  }
  return "New";
}

async function loadSubtreeDeckContext(
  ctx: NonNullableUserContext,
  studySetId: string,
) {
  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: studySetId },
    select: {
      id: true,
      userId: true,
      title: true,
      created: true,
      visibility: true,
      ankiTemplate: true,
      ankiConfigPreset: {
        select: {
          id: true,
          name: true,
          options: true,
        },
      },
    },
  });
  await assertStudySetRowReadable(ctx, studySet);

  const subtree = await getAnkiDeckSubtree(
    ctx.prisma,
    {
      id: studySet!.id,
      title: studySet!.title,
      userId: studySet!.userId,
    },
    { includeCounts: false },
  );

  const deckIds = Array.from(
    new Set([studySet!.id, ...subtree.map((d) => d.id)]),
  );

  const options = resolveDeckOptionsForStudySet(studySet!);

  return {
    studySet: studySet!,
    deckIds,
    options,
  };
}

function buildOptimizerItemsFromRevlogs(
  revlogs: Array<{
    termId: string;
    rating: number;
    kind: string;
    reviewedAt: Date;
  }>,
  opts: {
    rolloverHour: number;
    timezoneOffsetMinutes?: number;
    ignoreBeforeMs: number | null;
  },
): { items: FsrsOptimizerItem[]; evaluableReviewCount: number } {
  const byTerm = new Map<
    string,
    Array<{ rating: 1 | 2 | 3 | 4; reviewedAt: Date }>
  >();

  for (const log of revlogs) {
    if (!isSchedulingKind(log.kind)) continue;
    const rating = toValidRating(log.rating);
    if (rating === null) continue;
    if (
      opts.ignoreBeforeMs !== null &&
      log.reviewedAt.getTime() < opts.ignoreBeforeMs
    ) {
      continue;
    }
    const list = byTerm.get(log.termId) ?? [];
    list.push({ rating, reviewedAt: log.reviewedAt });
    byTerm.set(log.termId, list);
  }

  const items: FsrsOptimizerItem[] = [];
  let evaluableReviewCount = 0;

  for (const logs of Array.from(byTerm.values())) {
    logs.sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime());
    const reviews: Array<{ rating: 1 | 2 | 3 | 4; deltaT: number }> = [];
    let prevDayIdx: number | null = null;

    for (const entry of logs) {
      const dayStartMs = getAnkiDayStart(
        entry.reviewedAt,
        opts.rolloverHour,
        opts.timezoneOffsetMinutes,
      ).getTime();
      const dayIdx = Math.round(dayStartMs / DAY_MS);
      const deltaT =
        prevDayIdx === null ? 0 : Math.max(0, dayIdx - prevDayIdx);
      if (reviews.length > 0 && deltaT > 0) {
        evaluableReviewCount++;
      }
      reviews.push({ rating: entry.rating, deltaT });
      prevDayIdx = dayIdx;
    }

    if (reviews.length > 0) {
      items.push({ reviews });
    }
  }

  return { items, evaluableReviewCount };
}

export const evaluateFsrsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TEvaluateFsrsSchema;
}) => {
  const userId = ctx.session.user.id;
  const { deckIds, options } = await loadSubtreeDeckContext(
    ctx,
    input.studySetId,
  );

  const ignoreRevlogsBefore =
    input.ignoreRevlogsBefore !== undefined
      ? input.ignoreRevlogsBefore
      : options.fsrsIgnoreRevlogsBefore;
  const ignoreBeforeMs = parseIgnoreBeforeMs(ignoreRevlogsBefore);

  const revlogs = await ctx.prisma.ankiReviewLog.findMany({
    where: {
      userId,
      studySetId: { in: deckIds },
    },
    orderBy: { reviewedAt: "asc" },
    select: {
      termId: true,
      rating: true,
      kind: true,
      reviewedAt: true,
    },
  });

  const { items, evaluableReviewCount } = buildOptimizerItemsFromRevlogs(
    revlogs,
    {
      rolloverHour: options.rolloverHour,
      timezoneOffsetMinutes: input.timezoneOffsetMinutes,
      ignoreBeforeMs,
    },
  );

  const weights =
    input.weights && input.weights.length > 0
      ? input.weights
      : options.fsrsWeights;

  const metrics = evaluateFsrsParameters(items, weights);

  return {
    logLoss: metrics.logLoss,
    rmseBins: metrics.rmseBins,
    reviewCount: evaluableReviewCount,
    cardCount: items.length,
  };
};

export const optimizeFsrsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TOptimizeFsrsSchema;
}) => {
  const userId = ctx.session.user.id;
  const { deckIds, options } = await loadSubtreeDeckContext(
    ctx,
    input.studySetId,
  );

  const ignoreRevlogsBefore =
    input.ignoreRevlogsBefore !== undefined
      ? input.ignoreRevlogsBefore
      : options.fsrsIgnoreRevlogsBefore;
  const ignoreBeforeMs = parseIgnoreBeforeMs(ignoreRevlogsBefore);

  const revlogs = await ctx.prisma.ankiReviewLog.findMany({
    where: {
      userId,
      studySetId: { in: deckIds },
    },
    orderBy: { reviewedAt: "asc" },
    select: {
      termId: true,
      rating: true,
      kind: true,
      reviewedAt: true,
    },
  });

  const { items } = buildOptimizerItemsFromRevlogs(revlogs, {
    rolloverHour: options.rolloverHour,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
    ignoreBeforeMs,
  });

  const result = optimizeFsrsParameters(items, {
    enableShortTerm: input.enableShortTerm ?? true,
    ...(input.maxIterations !== undefined
      ? { maxIterations: input.maxIterations }
      : {}),
  });

  return {
    weights: result.weights,
    logLoss: result.logLoss,
    rmseBins: result.rmseBins,
    defaultLogLoss: result.defaultLogLoss,
    defaultRmseBins: result.defaultRmseBins,
    reviewCount: result.reviewCount,
    cardCount: result.cardCount,
  };
};

export const rescheduleFsrsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TRescheduleFsrsSchema;
}) => {
  const userId = ctx.session.user.id;
  const { deckIds, options } = await loadSubtreeDeckContext(
    ctx,
    input.studySetId,
  );

  const rawWeights =
    input.weights && input.weights.length > 0
      ? input.weights
      : options.fsrsWeights;
  const resolvedWeights = resolveFsrsWeights(rawWeights);
  const decay = getFsrsDecay(resolvedWeights);
  const desiredRetention =
    input.desiredRetention ?? options.fsrsDesiredRetention;
  const historicalRetention =
    input.historicalRetention ?? options.fsrsHistoricalRetention;
  const ignoreRevlogsBefore =
    input.ignoreRevlogsBefore !== undefined
      ? input.ignoreRevlogsBefore
      : options.fsrsIgnoreRevlogsBefore;

  const [schedules, revlogs] = await Promise.all([
    ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        studySetId: { in: deckIds },
      },
    }),
    ctx.prisma.ankiReviewLog.findMany({
      where: {
        userId,
        studySetId: { in: deckIds },
      },
      orderBy: { reviewedAt: "asc" },
      select: {
        termId: true,
        rating: true,
        kind: true,
        interval: true,
        easeFactor: true,
        reviewedAt: true,
      },
    }),
  ]);

  const logsByTermId = new Map<string, FsrsRevlogEntry[]>();
  for (const log of revlogs) {
    const rating = toValidRating(log.rating);
    if (rating === null) continue;
    const list = logsByTermId.get(log.termId) ?? [];
    list.push({
      rating,
      kind: log.kind as FsrsRevlogKind,
      reviewedAt: log.reviewedAt,
      interval: log.interval,
      easeFactor: log.easeFactor,
    });
    logsByTermId.set(log.termId, list);
  }

  let updatedCount = 0;
  let rescheduledCount = 0;

  for (const sched of schedules) {
    const effectiveCardType = deriveEffectiveCardType(sched);
    const cardLogs = logsByTermId.get(sched.termId) ?? [];

    if (effectiveCardType === "New" && cardLogs.length === 0) {
      continue;
    }

    let memory = replayRevlogToMemoryState(cardLogs, {
      weights: resolvedWeights,
      historicalRetention,
      rolloverHour: options.rolloverHour,
      timezoneOffsetMinutes: input.timezoneOffsetMinutes,
      ignoreRevlogsBefore,
      fallbackCard:
        (effectiveCardType === "Review" ||
          effectiveCardType === "Relearning") &&
        sched.interval > 0
          ? {
              interval: sched.interval,
              easeFactor: sched.easeFactor,
              cardType: effectiveCardType,
            }
          : null,
    });

    if (
      !memory &&
      (effectiveCardType === "Review" || effectiveCardType === "Relearning") &&
      sched.interval > 0
    ) {
      const easeFloat = Math.max(1.3, sched.easeFactor / 1000);
      memory = memoryStateFromSm2(
        easeFloat,
        sched.interval,
        historicalRetention,
        resolvedWeights,
      );
    }

    if (!memory) {
      continue;
    }

    const updateData: {
      stability: number;
      difficulty: number;
      desiredRetention: number;
      decay: number;
      interval?: number;
      due?: Date;
    } = {
      stability: memory.stability,
      difficulty: memory.difficulty,
      desiredRetention,
      decay,
    };

    if (input.rescheduleCards && sched.queue === "Review") {
      const tzOffset = input.timezoneOffsetMinutes ?? 0;
      const now = new Date();
      const todayStart = getAnkiDayStart(now, options.rolloverHour, tzOffset);
      const todayDayIdx = Math.floor(todayStart.getTime() / DAY_MS);
      const anchorDate =
        sched.lastReviewedAt ??
        new Date(sched.due.getTime() - Math.max(1, sched.interval) * DAY_MS);
      const anchorDayStart = getAnkiDayStart(
        anchorDate,
        options.rolloverHour,
        tzOffset,
      );
      const daysElapsed = Math.max(
        0,
        Math.round((todayStart.getTime() - anchorDayStart.getTime()) / DAY_MS),
      );
      const rawIvl = nextInterval(memory.stability, desiredRetention, decay);
      const reschedIvl = rescheduleInterval({
        interval: rawIvl,
        minimumInterval: 1,
        maximumInterval: options.maxIntervalDays,
        daysElapsed,
        today: todayDayIdx,
        dueCountsByDay: new Map<number, number>(),
        easyDaysPercentages: options.easyDaysPercentages,
        fuzzSeed: null,
      });
      if (reschedIvl != null) {
        const nextDue = scheduleAnkiDaysDue(
          anchorDate,
          reschedIvl,
          options.rolloverHour,
          tzOffset,
        );
        updateData.interval = reschedIvl;
        updateData.due = nextDue;
        rescheduledCount++;
      }
    }

    await ctx.prisma.ankiCardSchedule.update({
      where: {
        userId_termId: { userId, termId: sched.termId },
      },
      data: updateData,
    });
    updatedCount++;
  }

  return {
    updatedCount,
    rescheduledCount,
    totalCards: schedules.length,
  };
};
