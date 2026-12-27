import {
  FSRS6_DEFAULT_DECAY,
  forgettingCurve,
} from "@pno/lib/src/anki/fsrs";
import {
  getAnkiDayKey,
  resolveDeckOptions,
  type AnkiQueue,
} from "@pno/lib/src/anki/srs";
import {
  computeAnkiDeckStats,
  type AnkiRetentionPeriod,
  type AnkiStatsCardInput,
  type AnkiStatsReviewKind,
} from "@pno/lib/src/anki/stats";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetRowReadable } from "./access";
import type { TGetAnkiStatsSchema } from "./get-stats.schema";
import {
  getAnkiDeckSubtree,
  isAnkiStudySet,
  isBuriedQueue,
  resolveDeckOptionsForStudySet,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EnhancedAnkiRetentionPeriod extends AnkiRetentionPeriod {
  youngTotal: number;
  matureTotal: number;
  allPassed: number;
  allFailed: number;
  allTotal: number;
}

export interface FsrsHistogramBucket {
  label: string;
  min: number;
  max: number;
  count: number;
}

export interface AnkiFsrsStats {
  hasData: boolean;
  cardCount: number;
  desiredRetention: number;
  stability: {
    buckets: FsrsHistogramBucket[];
    averageDays: number;
    medianDays: number;
  };
  difficulty: {
    buckets: FsrsHistogramBucket[];
    averageDifficulty: number;
    averageDifficultyPct: number;
    medianDifficulty: number;
  };
  retrievability: {
    buckets: FsrsHistogramBucket[];
    averageRetrievabilityPct: number;
    estimatedKnowledge: number;
  };
}

export interface AnkiAddedStats {
  total: number;
  averagePerDay: number;
  days: Array<{ dateKey: string; count: number }>;
}

function computeAddedStats(
  schedules: Array<{ createdAt?: Date | null }>,
  rangeDays: number,
  rolloverHour: number,
  timezoneOffsetMinutes: number,
  now: Date,
): AnkiAddedStats {
  const safeRange = Math.max(7, Math.min(365, Math.trunc(rangeDays)));
  const countByDay = new Map<string, number>();
  for (const s of schedules) {
    if (!s.createdAt) continue;
    const key = getAnkiDayKey(s.createdAt, rolloverHour, timezoneOffsetMinutes);
    countByDay.set(key, (countByDay.get(key) ?? 0) + 1);
  }
  const days: Array<{ dateKey: string; count: number }> = [];
  let total = 0;
  for (let i = safeRange - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY_MS);
    const key = getAnkiDayKey(d, rolloverHour, timezoneOffsetMinutes);
    const count = countByDay.get(key) ?? 0;
    total += count;
    days.push({ dateKey: key, count });
  }
  return {
    total,
    averagePerDay: Math.round((total / safeRange) * 10) / 10,
    days,
  };
}

function enhanceRetentionPeriod(
  p: AnkiRetentionPeriod,
): EnhancedAnkiRetentionPeriod {
  const youngTotal = p.youngPassed + p.youngFailed;
  const matureTotal = p.maturePassed + p.matureFailed;
  const allPassed = p.youngPassed + p.maturePassed;
  const allFailed = p.youngFailed + p.matureFailed;
  return {
    ...p,
    youngTotal,
    matureTotal,
    allPassed,
    allFailed,
    allTotal: allPassed + allFailed,
  };
}

function medianOfSorted(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function computeFsrsStats(
  schedules: Array<{
    queue: string;
    stability: number | null;
    difficulty: number | null;
    decay: number | null;
    lastReviewedAt: Date | null;
  }>,
  desiredRetention: number,
  now: Date,
): AnkiFsrsStats {
  const stabilityBuckets: FsrsHistogramBucket[] = [
    { label: "<1d", min: 0, max: 1, count: 0 },
    { label: "1-3d", min: 1, max: 3, count: 0 },
    { label: "4-7d", min: 3, max: 7, count: 0 },
    { label: "8-20d", min: 7, max: 20, count: 0 },
    { label: "21-60d", min: 20, max: 60, count: 0 },
    { label: "61-180d", min: 60, max: 180, count: 0 },
    { label: "181-365d", min: 180, max: 365, count: 0 },
    { label: "365d+", min: 365, max: Number.MAX_SAFE_INTEGER, count: 0 },
  ];

  const difficultyBuckets: FsrsHistogramBucket[] = Array.from(
    { length: 10 },
    (_, i) => ({
      label: `${i * 10}-${(i + 1) * 10}%`,
      min: i * 10,
      max: (i + 1) * 10,
      count: 0,
    }),
  );

  const retrievabilityBuckets: FsrsHistogramBucket[] = Array.from(
    { length: 10 },
    (_, i) => ({
      label: `${i * 10}-${(i + 1) * 10}%`,
      min: i * 10,
      max: (i + 1) * 10,
      count: 0,
    }),
  );

  const stabilities: number[] = [];
  const difficulties: number[] = [];
  let sumRetrievability = 0;

  for (const s of schedules) {
    if (s.queue === "Suspended") continue;
    if (
      typeof s.stability !== "number" ||
      !Number.isFinite(s.stability) ||
      s.stability <= 0 ||
      typeof s.difficulty !== "number" ||
      !Number.isFinite(s.difficulty)
    ) {
      continue;
    }

    const stability = s.stability;
    const difficulty = Math.max(1, Math.min(10, s.difficulty));
    const decay =
      typeof s.decay === "number" && Number.isFinite(s.decay) && s.decay > 0
        ? s.decay
        : FSRS6_DEFAULT_DECAY;
    const elapsedDays = s.lastReviewedAt
      ? Math.max(0, (now.getTime() - s.lastReviewedAt.getTime()) / DAY_MS)
      : 0;
    const retrievability = forgettingCurve(elapsedDays, stability, decay);

    stabilities.push(stability);
    difficulties.push(difficulty);
    sumRetrievability += retrievability;

    // Bin stability
    for (let i = 0; i < stabilityBuckets.length; i++) {
      const b = stabilityBuckets[i]!;
      const isLast = i === stabilityBuckets.length - 1;
      if (stability >= b.min && (isLast || stability < b.max)) {
        b.count += 1;
        break;
      }
    }

    // Bin difficulty (1..10 -> 0..100%)
    const diffPct = Math.max(0, Math.min(100, ((difficulty - 1) / 9) * 100));
    const diffIdx = Math.min(9, Math.max(0, Math.floor(diffPct / 10)));
    difficultyBuckets[diffIdx]!.count += 1;

    // Bin retrievability (0..1 -> 0..100%)
    const retPct = Math.max(0, Math.min(100, retrievability * 100));
    const retIdx = Math.min(9, Math.max(0, Math.floor(retPct / 10)));
    retrievabilityBuckets[retIdx]!.count += 1;
  }

  const cardCount = stabilities.length;
  stabilities.sort((a, b) => a - b);
  difficulties.sort((a, b) => a - b);

  const averageDays =
    cardCount > 0
      ? Math.round(
          (stabilities.reduce((a, b) => a + b, 0) / cardCount) * 10,
        ) / 10
      : 0;
  const medianDays =
    cardCount > 0 ? Math.round(medianOfSorted(stabilities) * 10) / 10 : 0;

  const averageDifficulty =
    cardCount > 0
      ? Math.round(
          (difficulties.reduce((a, b) => a + b, 0) / cardCount) * 100,
        ) / 100
      : 0;
  const averageDifficultyPct =
    cardCount > 0
      ? Math.round(((averageDifficulty - 1) / 9) * 1000) / 10
      : 0;
  const medianDifficulty =
    cardCount > 0
      ? Math.round(medianOfSorted(difficulties) * 100) / 100
      : 0;

  const averageRetrievabilityPct =
    cardCount > 0
      ? Math.round((sumRetrievability / cardCount) * 1000) / 10
      : 0;
  const estimatedKnowledge = Math.round(sumRetrievability * 10) / 10;

  return {
    hasData: cardCount > 0,
    cardCount,
    desiredRetention,
    stability: {
      buckets: stabilityBuckets,
      averageDays,
      medianDays,
    },
    difficulty: {
      buckets: difficultyBuckets,
      averageDifficulty,
      averageDifficultyPct,
      medianDifficulty,
    },
    retrievability: {
      buckets: retrievabilityBuckets,
      averageRetrievabilityPct,
      estimatedKnowledge,
    },
  };
}

export const getStatsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TGetAnkiStatsSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const effectiveScope: "deck" | "collection" =
    input.scope ?? (input.studySetId ? "deck" : "collection");

  let deckTitle = "All Anki Decks";
  let options = resolveDeckOptions(null);
  let subtreeDeckIds: string[] = [];

  if (effectiveScope === "deck" && input.studySetId) {
    const studySet = await ctx.prisma.studySet.findUnique({
      where: { id: input.studySetId },
      select: {
        id: true,
        title: true,
        userId: true,
        created: true,
        visibility: true,
        ankiTemplate: true,
        ankiConfigPresetId: true,
        ankiConfigPreset: {
          select: { id: true, name: true, options: true },
        },
      },
    });
    await assertStudySetRowReadable(ctx, studySet);

    deckTitle = studySet?.title ?? "";
    if (studySet) {
      options = resolveDeckOptionsForStudySet(studySet);
    }

    subtreeDeckIds =
      studySet && studySet.userId === userId
        ? (await getAnkiDeckSubtree(ctx.prisma, studySet)).map((d) => d.id)
        : [input.studySetId];
  } else {
    const allSets = await ctx.prisma.studySet.findMany({
      where: { userId, created: true },
      select: {
        id: true,
        tags: true,
        description: true,
        ankiTemplate: true,
        ankiConfigPresetId: true,
        ankiConfigPreset: {
          select: { id: true, name: true, options: true },
        },
      },
    });
    const ankiSets = allSets.filter(isAnkiStudySet);
    subtreeDeckIds = ankiSets.map((s) => s.id);
    if (ankiSets[0]) {
      options = resolveDeckOptionsForStudySet(ankiSets[0]);
    }
  }

  if (subtreeDeckIds.length === 0) {
    const baseStats = computeAnkiDeckStats({
      cards: [],
      revlogs: [],
      rangeDays: input.rangeDays,
      rolloverHour: options.rolloverHour,
      timezoneOffsetMinutes: input.timezoneOffsetMinutes,
      now,
    });
    return {
      scope: effectiveScope,
      deckTitle,
      schedulerAlgorithm: options.schedulerAlgorithm,
      desiredRetention: options.fsrsDesiredRetention,
      stats: {
        ...baseStats,
        cardCounts: {
          ...baseStats.cardCounts,
          buried: 0,
        },
        trueRetention: {
          today: enhanceRetentionPeriod(baseStats.trueRetention.today),
          yesterday: enhanceRetentionPeriod(baseStats.trueRetention.yesterday),
          week: enhanceRetentionPeriod(baseStats.trueRetention.week),
          month: enhanceRetentionPeriod(baseStats.trueRetention.month),
          year: enhanceRetentionPeriod(baseStats.trueRetention.year),
          allTime: enhanceRetentionPeriod(baseStats.trueRetention.allTime),
        },
        fsrs: computeFsrsStats([], options.fsrsDesiredRetention, now),
        added: computeAddedStats(
          [],
          input.rangeDays,
          options.rolloverHour,
          input.timezoneOffsetMinutes ?? 0,
          now,
        ),
      },
      suspendedCards: [],
    };
  }

  const [terms, schedules, revlogs] = await Promise.all([
    ctx.prisma.term.findMany({
      where: { studySetId: { in: subtreeDeckIds }, ephemeral: false },
      orderBy: { rank: "asc" },
      select: { id: true, studySetId: true, word: true, rank: true },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, studySetId: { in: subtreeDeckIds } },
      select: {
        termId: true,
        queue: true,
        cardType: true,
        step: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        lastReviewedAt: true,
        buriedDayKey: true,
        stability: true,
        difficulty: true,
        desiredRetention: true,
        decay: true,
        createdAt: true,
      },
    }),
    ctx.prisma.ankiReviewLog.findMany({
      where: { userId, studySetId: { in: subtreeDeckIds } },
      orderBy: { reviewedAt: "asc" },
      select: {
        termId: true,
        rating: true,
        kind: true,
        interval: true,
        lastInterval: true,
        easeFactor: true,
        takenMillis: true,
        reviewedAt: true,
      },
    }),
  ]);

  const todayDayKey = getAnkiDayKey(
    now,
    options.rolloverHour,
    input.timezoneOffsetMinutes,
  );
  const scheduleMap = new Map(schedules.map((s) => [s.termId, s]));
  const cards: AnkiStatsCardInput[] = [];
  const suspendedCards: Array<{
    termId: string;
    studySetId: string;
    wordPreview: string;
    lapses: number;
    interval: number;
  }> = [];

  let buriedCount = 0;

  for (const t of terms) {
    const s = scheduleMap.get(t.id);
    const queue = (s?.queue ?? "New") as AnkiQueue;
    const interval = s?.interval ?? 0;
    const easeFactor = s?.easeFactor ?? options.startingEaseFactor;
    const lapses = s?.lapses ?? 0;
    const reps = s?.reps ?? 0;
    const due = s?.due ?? now;

    if (s && isBuriedQueue(s.queue) && s.buriedDayKey === todayDayKey) {
      buriedCount += 1;
    }

    cards.push({
      termId: t.id,
      queue,
      step: s?.step ?? 0,
      interval,
      easeFactor,
      reps,
      lapses,
      due,
      lastReviewedAt: s?.lastReviewedAt ?? null,
    });

    if (queue === "Suspended") {
      const stripped = t.word
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      suspendedCards.push({
        termId: t.id,
        studySetId: t.studySetId,
        wordPreview: stripped || "(Card)",
        lapses,
        interval,
      });
    }
  }

  const baseStats = computeAnkiDeckStats({
    cards,
    revlogs: revlogs
      .filter((r) => r.kind !== "Rescheduled")
      .map((r) => ({
        termId: r.termId,
        rating: r.rating,
        kind: r.kind as AnkiStatsReviewKind,
        interval: r.interval,
        lastInterval: r.lastInterval,
        easeFactor: r.easeFactor,
        takenMillis: r.takenMillis,
        reviewedAt: r.reviewedAt,
      })),
    rangeDays: input.rangeDays,
    rolloverHour: options.rolloverHour,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
    now,
  });

  const fsrsStats = computeFsrsStats(
    schedules,
    options.fsrsDesiredRetention,
    now,
  );

  return {
    scope: effectiveScope,
    deckTitle,
    schedulerAlgorithm: options.schedulerAlgorithm,
    desiredRetention: options.fsrsDesiredRetention,
    stats: {
      ...baseStats,
      cardCounts: {
        ...baseStats.cardCounts,
        buried: buriedCount,
      },
      trueRetention: {
        today: enhanceRetentionPeriod(baseStats.trueRetention.today),
        yesterday: enhanceRetentionPeriod(baseStats.trueRetention.yesterday),
        week: enhanceRetentionPeriod(baseStats.trueRetention.week),
        month: enhanceRetentionPeriod(baseStats.trueRetention.month),
        year: enhanceRetentionPeriod(baseStats.trueRetention.year),
        allTime: enhanceRetentionPeriod(baseStats.trueRetention.allTime),
      },
      fsrs: fsrsStats,
      added: computeAddedStats(
        schedules,
        input.rangeDays,
        options.rolloverHour,
        input.timezoneOffsetMinutes ?? 0,
        now,
      ),
    },
    suspendedCards,
  };
};

export default getStatsHandler;
