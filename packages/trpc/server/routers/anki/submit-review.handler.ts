import { TRPCError } from "@trpc/server";

import {
  excludeEarlierGatheredQueues,
  restoreQueueFromType,
} from "@pno/lib/src/anki/burying";
import {
  encodeFsrsDifficultyToEaseFactor,
  replayRevlogToMemoryState,
  type FsrsRevlogKind,
} from "@pno/lib/src/anki/fsrs";
import { MAX_LOAD_BALANCE_INTERVAL } from "@pno/lib/src/anki/load-balancer";
import {
  calculateNextSchedule,
  deckOptionsToScheduleConfig,
  getAnkiDayKey,
  getAnkiDayStart,
  getCurrentStepDelaySecs,
  isRelearningCard,
  type AnkiCardType,
  type AnkiQueue,
  type CardScheduleState,
  type ScheduleConfig,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetReadable } from "./access";
import type { TSubmitReviewSchema } from "./submit-review.schema";
import {
  computeCardFuzzSeed,
  extractTermAnkiTags,
  inferEffectiveCardType,
  resolveDeckOptionsForStudySet,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

type SubmitReviewOptions = {
  ctx: NonNullableUserContext;
  input: TSubmitReviewSchema;
};

interface FilteredDeckConfigShape {
  isFiltered?: boolean;
  reschedule?: boolean;
  previewAgainSecs?: number;
  previewHardSecs?: number;
  previewGoodSecs?: number;
  customStepsMinutes?: number[];
}

export interface BuriedSiblingUndoEntry {
  termId: string;
  studySetId: string;
  hadPreviousSchedule: boolean;
  previousQueue: AnkiQueue;
  previousCardType: AnkiCardType;
  previousBuriedDayKey: string | null;
}

export const submitReviewHandler = async ({
  ctx,
  input,
}: SubmitReviewOptions) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const tzOffset = input.timezoneOffsetMinutes ?? 0;

  await assertStudySetReadable(ctx, input.studySetId);

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      userId: true,
      ankiTemplate: true,
      ankiConfigPresetId: true,
      ankiConfigPreset: {
        select: { id: true, name: true, options: true },
      },
      isFilteredDeck: true,
      filteredConfig: true,
    },
  });

  const term = studySet?.isFilteredDeck
    ? await ctx.prisma.term.findUnique({
        where: { id: input.termId },
        select: {
          id: true,
          studySetId: true,
          ankiNoteId: true,
          ankiTags: true,
          wordRichText: true,
        },
      })
    : await ctx.prisma.term.findUnique({
        where: {
          id_studySetId: {
            id: input.termId,
            studySetId: input.studySetId,
          },
        },
        select: {
          id: true,
          studySetId: true,
          ankiNoteId: true,
          ankiTags: true,
          wordRichText: true,
        },
      });

  if (!term) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Card not found in this deck.",
    });
  }

  const homeStudySetId = term.studySetId;
  const homeStudySet =
    homeStudySetId === studySet?.id
      ? studySet
      : await ctx.prisma.studySet.findUnique({
          where: { id: homeStudySetId },
          select: {
            id: true,
            userId: true,
            ankiTemplate: true,
            ankiConfigPresetId: true,
            ankiConfigPreset: {
              select: { id: true, name: true, options: true },
            },
            isFilteredDeck: true,
            filteredConfig: true,
          },
        });

  const options = resolveDeckOptionsForStudySet(homeStudySet ?? studySet ?? {});
  const cappedMillis = Math.min(
    input.takenMillis ?? 0,
    options.capAnswerTimeSecs * 1000,
  );
  const todayDayKey = getAnkiDayKey(now, options.rolloverHour, tzOffset);
  const todayStart = getAnkiDayStart(now, options.rolloverHour, tzOffset);
  const nextDayStart = new Date(todayStart.getTime() + DAY_MS);

  const updated = await ctx.prisma.$transaction(async (tx) => {
    const existing = await tx.ankiCardSchedule.findUnique({
      where: {
        userId_termId: {
          userId,
          termId: input.termId,
        },
      },
    });

    const activeFilteredDeckId =
      input.filteredStudySetId ??
      (studySet?.isFilteredDeck ? studySet.id : null) ??
      existing?.filteredStudySetId ??
      null;

    let filteredConfig: FilteredDeckConfigShape | null = null;
    if (activeFilteredDeckId) {
      if (studySet?.id === activeFilteredDeckId && studySet.isFilteredDeck) {
        filteredConfig =
          studySet.filteredConfig && typeof studySet.filteredConfig === "object"
            ? (studySet.filteredConfig as FilteredDeckConfigShape)
            : {};
      } else {
        const fDeck = await tx.studySet.findUnique({
          where: { id: activeFilteredDeckId },
          select: { isFilteredDeck: true, filteredConfig: true },
        });
        if (fDeck?.isFilteredDeck) {
          filteredConfig =
            fDeck.filteredConfig && typeof fDeck.filteredConfig === "object"
              ? (fDeck.filteredConfig as FilteredDeckConfigShape)
              : {};
        }
      }
    }

    const previousSchedule = existing
      ? {
          queue: existing.queue as AnkiQueue,
          cardType: inferEffectiveCardType(existing),
          step: existing.step,
          interval: existing.interval,
          easeFactor: existing.easeFactor,
          reps: existing.reps,
          lapses: existing.lapses,
          due: existing.due,
          lastReviewedAt: existing.lastReviewedAt,
          stability: existing.stability ?? null,
          difficulty: existing.difficulty ?? null,
          desiredRetention: existing.desiredRetention ?? null,
          decay: existing.decay ?? null,
          buriedDayKey: existing.buriedDayKey ?? null,
          ankiNoteId: existing.ankiNoteId ?? null,
          homeStudySetId: existing.homeStudySetId ?? null,
          filteredStudySetId: existing.filteredStudySetId ?? null,
          filteredPosition: existing.filteredPosition ?? null,
          originalDue: existing.originalDue ?? null,
          originalQueue: (existing.originalQueue as AnkiQueue | null) ?? null,
        }
      : null;

    // ========================================================================
    // Filtered Deck Preview Mode (`filteredConfig.reschedule === false`)
    // ========================================================================
    if (
      activeFilteredDeckId &&
      filteredConfig &&
      filteredConfig.reschedule === false &&
      existing
    ) {
      const previewAgainSecs = filteredConfig.previewAgainSecs ?? 60;
      const previewHardSecs = filteredConfig.previewHardSecs ?? 600;
      const previewGoodSecs = filteredConfig.previewGoodSecs ?? 0;
      const cardType = inferEffectiveCardType(existing);

      const exitsFilteredDeck =
        input.rating === 4 || (input.rating === 3 && previewGoodSecs <= 0);

      let schedule;
      if (exitsFilteredDeck) {
        const restoredHomeId = existing.homeStudySetId ?? homeStudySetId;
        const restoredDue = existing.originalDue ?? existing.due;
        const restoredQueue =
          (existing.originalQueue as AnkiQueue | null) ??
          restoreQueueFromType(cardType, restoredDue, nextDayStart);

        schedule = await tx.ankiCardSchedule.update({
          where: {
            userId_termId: {
              userId,
              termId: input.termId,
            },
          },
          data: {
            studySetId: restoredHomeId,
            queue: restoredQueue,
            cardType,
            due: restoredDue,
            homeStudySetId: null,
            filteredStudySetId: null,
            filteredPosition: null,
            originalDue: null,
            originalQueue: null,
          },
        });
      } else {
        const delaySecs =
          input.rating === 1
            ? previewAgainSecs
            : input.rating === 2
              ? previewHardSecs
              : previewGoodSecs;
        const nextDue = new Date(
          now.getTime() + Math.max(1, delaySecs) * 1000,
        );

        schedule = await tx.ankiCardSchedule.update({
          where: {
            userId_termId: {
              userId,
              termId: input.termId,
            },
          },
          data: {
            queue: "PreviewRepeat",
            due: nextDue,
          },
        });
      }

      const createdLog = await tx.ankiReviewLog.create({
        data: {
          userId,
          termId: input.termId,
          studySetId: homeStudySetId,
          rating: input.rating,
          kind: "Filtered",
          interval: existing.interval,
          lastInterval: existing.interval,
          easeFactor: existing.easeFactor,
          takenMillis: cappedMillis,
          reviewedAt: now,
        },
        select: { id: true },
      });

      return {
        schedule,
        isLeech: false,
        leechAction: options.leechAction,
        undoData: {
          termId: input.termId,
          studySetId: homeStudySetId,
          reviewLogId: createdLog.id,
          hadPreviousSchedule: true,
          previousSchedule,
          leechTagAdded: null as { termIds: string[] } | null,
          buriedSiblings: [] as BuriedSiblingUndoEntry[],
        },
      };
    }

    // ========================================================================
    // Normal Review & Filtered Deck Reschedule Mode
    // ========================================================================
    const inFilteredReschedule = Boolean(
      activeFilteredDeckId &&
        filteredConfig &&
        filteredConfig.reschedule !== false,
    );
    const effectiveNoteId = term.ankiNoteId ?? existing?.ankiNoteId ?? null;
    const currentCardType: AnkiCardType = existing
      ? inferEffectiveCardType(existing)
      : "New";

    const richObj =
      term.wordRichText &&
      typeof term.wordRichText === "object" &&
      !Array.isArray(term.wordRichText)
        ? (term.wordRichText as Record<string, unknown>)
        : null;
    const rawCardId = richObj?.ankiCardId;
    const ankiCardId =
      typeof rawCardId === "number" && Number.isFinite(rawCardId)
        ? Math.trunc(rawCardId)
        : typeof rawCardId === "string" && /^\d+$/.test(rawCardId)
          ? Number(rawCardId)
          : null;

    const baseScheduleConfig: Partial<ScheduleConfig> = {
      ...deckOptionsToScheduleConfig(options, tzOffset, true),
      ...(inFilteredReschedule &&
      Array.isArray(filteredConfig?.customStepsMinutes)
        ? {
            learningStepsMinutes: filteredConfig!.customStepsMinutes,
            relearningStepsMinutes: filteredConfig!.customStepsMinutes,
          }
        : {}),
      fuzzSeed: computeCardFuzzSeed(
        userId,
        input.termId,
        existing?.reps ?? 0,
        ankiCardId,
      ),
    };

    // Load Balancer due counts across preset (matching load_balancer.rs)
    // and sibling dispersal across all decks only when buryReviews is enabled.
    if (options.enableLoadBalancer) {
      const lookaheadEnd = new Date(
        todayStart.getTime() + (MAX_LOAD_BALANCE_INTERVAL + 10) * DAY_MS,
      );
      const presetId = homeStudySet?.ankiConfigPresetId ?? null;
      const presetDeckIds = presetId
        ? Array.from(
            new Set([
              homeStudySetId,
              ...(
                await tx.studySet.findMany({
                  where: { userId, ankiConfigPresetId: presetId },
                  select: { id: true },
                })
              ).map((d) => d.id),
            ]),
          )
        : [homeStudySetId];

      const [upcomingSchedules, siblingSchedules, reviewedTodayCount] =
        await Promise.all([
          tx.ankiCardSchedule.findMany({
            where: {
              userId,
              studySetId: { in: presetDeckIds },
              queue: { in: ["Review", "DayLearn"] },
              due: { lte: lookaheadEnd },
            },
            select: {
              termId: true,
              due: true,
            },
          }),
          options.buryReviews && effectiveNoteId
            ? tx.ankiCardSchedule.findMany({
                where: {
                  userId,
                  ankiNoteId: effectiveNoteId,
                  queue: { in: ["Review", "DayLearn"] },
                  due: { lte: lookaheadEnd },
                },
                select: {
                  termId: true,
                  due: true,
                },
              })
            : Promise.resolve([]),
          tx.ankiReviewLog.count({
            where: {
              userId,
              studySetId: { in: presetDeckIds },
              reviewedAt: { gte: todayStart },
            },
          }),
        ]);

      const todayDayIndex = Math.floor(todayStart.getTime() / DAY_MS);
      const dueCountsByDay = new Map<number, number>();
      const siblingDays = new Set<number>();
      let dueToday = 0;

      for (const s of upcomingSchedules) {
        if (s.termId === input.termId) continue;
        const dStart = getAnkiDayStart(s.due, options.rolloverHour, tzOffset);
        const dayIdx = Math.floor(dStart.getTime() / DAY_MS);
        if (dayIdx <= todayDayIndex) {
          dueToday += 1;
          dueCountsByDay.set(
            todayDayIndex,
            (dueCountsByDay.get(todayDayIndex) ?? 0) + 1,
          );
        } else {
          dueCountsByDay.set(dayIdx, (dueCountsByDay.get(dayIdx) ?? 0) + 1);
        }
      }

      if (options.buryReviews && effectiveNoteId) {
        for (const s of siblingSchedules) {
          if (s.termId === input.termId) continue;
          const dStart = getAnkiDayStart(s.due, options.rolloverHour, tzOffset);
          siblingDays.add(Math.floor(dStart.getTime() / DAY_MS));
        }
      }

      const localShifted = new Date(todayStart.getTime() - tzOffset * MINUTE_MS);
      // Convert JS getUTCDay() (0=Sun..6=Sat) -> Mon=0..Sun=6
      const todayWeekday = (localShifted.getUTCDay() + 6) % 7;

      baseScheduleConfig.loadBalancerDueCounts = dueCountsByDay;
      baseScheduleConfig.loadBalancerTodayDayIndex = todayDayIndex;
      baseScheduleConfig.loadBalancerTodayWeekday = todayWeekday;
      baseScheduleConfig.loadBalancerDueToday = dueToday;
      baseScheduleConfig.loadBalancerReviewedToday = reviewedTodayCount;
      if (siblingDays.size > 0) {
        baseScheduleConfig.loadBalancerSiblingDays = siblingDays;
      }
    }

    const currentQueue = (
      inFilteredReschedule
        ? (existing?.originalQueue ?? existing?.queue ?? "New")
        : (existing?.queue ?? "New")
    ) as AnkiQueue;

    // Replay revlog for FSRS non-New cards missing stored stability/difficulty
    // (parity with rslib/src/scheduler/answering/mod.rs:490-503)
    let resolvedStability = existing?.stability ?? null;
    let resolvedDifficulty = existing?.difficulty ?? null;
    if (
      options.schedulerAlgorithm === "fsrs" &&
      currentCardType !== "New" &&
      (resolvedStability == null || resolvedDifficulty == null)
    ) {
      const cardLogs = await tx.ankiReviewLog.findMany({
        where: { userId, termId: input.termId },
        orderBy: { reviewedAt: "asc" },
        select: {
          rating: true,
          kind: true,
          reviewedAt: true,
          interval: true,
          easeFactor: true,
        },
      });
      const replayed = replayRevlogToMemoryState(
        cardLogs
          .filter((l) => l.rating >= 1 && l.rating <= 4)
          .map((l) => ({
            rating: l.rating as 1 | 2 | 3 | 4,
            kind: l.kind as FsrsRevlogKind,
            reviewedAt: l.reviewedAt,
            interval: l.interval,
            easeFactor: l.easeFactor,
          })),
        {
          weights: options.fsrsWeights,
          historicalRetention: options.fsrsHistoricalRetention,
          rolloverHour: options.rolloverHour,
          timezoneOffsetMinutes: tzOffset,
          ignoreRevlogsBefore: options.fsrsIgnoreRevlogsBefore,
          fallbackCard: {
            interval: existing?.interval ?? 0,
            easeFactor: existing?.easeFactor ?? options.startingEaseFactor,
            cardType: currentCardType,
          },
        },
      );
      if (replayed) {
        resolvedStability = replayed.stability;
        resolvedDifficulty = replayed.difficulty;
      }
    }

    const currentState: CardScheduleState = {
      queue: currentQueue,
      cardType: currentCardType,
      step: existing?.step ?? 0,
      interval: existing?.interval ?? 0,
      easeFactor: existing?.easeFactor ?? options.startingEaseFactor,
      reps: existing?.reps ?? 0,
      lapses: existing?.lapses ?? 0,
      due: inFilteredReschedule
        ? (existing?.originalDue ?? existing?.due ?? now)
        : (existing?.due ?? now),
      lastReviewedAt: existing?.lastReviewedAt ?? null,
      stability: resolvedStability,
      difficulty: resolvedDifficulty,
      desiredRetention: existing?.desiredRetention ?? null,
      decay: existing?.decay ?? null,
    };

    const nextState = calculateNextSchedule(
      currentState,
      input.rating,
      now,
      baseScheduleConfig,
    );

    const nextCardType: AnkiCardType =
      nextState.cardType ??
      (nextState.queue === "Review"
        ? "Review"
        : nextState.queue === "New"
          ? "New"
          : isRelearningCard(nextState)
            ? "Relearning"
            : "Learning");

    const leavesFilteredDeck =
      inFilteredReschedule &&
      (nextState.queue === "Review" ||
        nextState.queue === "DayLearn" ||
        nextState.queue === "Suspended");

    const filteredFieldsUpdate = inFilteredReschedule
      ? leavesFilteredDeck
        ? {
            studySetId: existing?.homeStudySetId ?? homeStudySetId,
            homeStudySetId: null,
            filteredStudySetId: null,
            filteredPosition: null,
            originalDue: null,
            originalQueue: null,
          }
        : {
            originalDue: nextState.due,
            originalQueue: nextState.queue,
          }
      : {};

    const scheduleData = {
      queue: nextState.queue,
      cardType: nextCardType,
      step: nextState.step,
      interval: nextState.interval,
      easeFactor: nextState.easeFactor,
      reps: nextState.reps,
      lapses: nextState.lapses,
      due: nextState.due,
      lastReviewedAt: nextState.lastReviewedAt,
      ankiNoteId: effectiveNoteId,
      buriedDayKey: null as string | null,
      stability: nextState.stability ?? null,
      difficulty: nextState.difficulty ?? null,
      desiredRetention: nextState.desiredRetention ?? null,
      decay: nextState.decay ?? null,
      ...filteredFieldsUpdate,
    };

    const schedule = await tx.ankiCardSchedule.upsert({
      where: {
        userId_termId: {
          userId,
          termId: input.termId,
        },
      },
      create: {
        userId,
        termId: input.termId,
        studySetId: homeStudySetId,
        ...scheduleData,
      },
      update: scheduleData,
    });

    const reviewKind =
      nextState.reviewKind ??
      (currentState.queue === "Review"
        ? "Review"
        : isRelearningCard(currentState)
          ? "Relearning"
          : "Learning");

    // Revlog intervals match Anki revlog.rs: un-fuzzed negative seconds for intraday Learning/Relearning
    let logInterval: number;
    if (nextState.queue === "Learning") {
      const unfuzzedNext = calculateNextSchedule(
        currentState,
        input.rating,
        now,
        {
          ...baseScheduleConfig,
          skipLearningFuzz: true,
        },
      );
      logInterval = -Math.max(
        1,
        Math.round((unfuzzedNext.due.getTime() - now.getTime()) / 1000),
      );
    } else {
      logInterval = nextState.interval;
    }

    const currentStepSecs =
      currentState.queue === "Learning" || currentState.queue === "DayLearn"
        ? getCurrentStepDelaySecs(currentState, baseScheduleConfig)
        : null;
    const secsUntilRollover = Math.max(
      0,
      Math.floor((todayStart.getTime() + DAY_MS - now.getTime()) / 1000),
    );
    const logLastInterval =
      currentStepSecs != null
        ? currentStepSecs >= secsUntilRollover
          ? Math.floor((currentStepSecs - secsUntilRollover) / 86_400) + 1
          : -currentStepSecs
        : currentState.interval;

    const logEaseFactor =
      options.schedulerAlgorithm === "fsrs" &&
      typeof nextState.difficulty === "number" &&
      Number.isFinite(nextState.difficulty)
        ? encodeFsrsDifficultyToEaseFactor(nextState.difficulty)
        : nextState.easeFactor;

    const createdLog = await tx.ankiReviewLog.create({
      data: {
        userId,
        termId: input.termId,
        studySetId: homeStudySetId,
        rating: input.rating,
        kind: reviewKind,
        interval: logInterval,
        lastInterval: logLastInterval,
        easeFactor: logEaseFactor,
        takenMillis: cappedMillis,
        reviewedAt: now,
      },
      select: { id: true },
    });

    // ========================================================================
    // Leech Tagging (BOTH `suspend` and `tag_only` append deduped "leech" tag)
    // ========================================================================
    let leechTagAdded: { termIds: string[] } | null = null;
    if (nextState.leeched) {
      const targetTerms = effectiveNoteId
        ? await tx.term.findMany({
            where: {
              ankiNoteId: effectiveNoteId,
              ephemeral: false,
            },
            select: {
              id: true,
              studySetId: true,
              ankiTags: true,
              wordRichText: true,
            },
          })
        : [term];

      const seenTermIds = new Set(targetTerms.map((t) => t.id));
      const allTargetTerms = seenTermIds.has(term.id)
        ? targetTerms
        : [...targetTerms, term];

      const taggedTermIds: string[] = [];
      for (const target of allTargetTerms) {
        const existingTags = extractTermAnkiTags(
          target.ankiTags,
          target.wordRichText,
        );
        const alreadyHasLeech = existingTags.some(
          (tag) => tag.toLowerCase() === "leech",
        );
        if (!alreadyHasLeech) {
          const nextTags = [...existingTags, "leech"];
          await tx.term.update({
            where: { id: target.id },
            data: { ankiTags: nextTags },
          });
          taggedTermIds.push(target.id);
        }
      }

      if (taggedTermIds.length > 0) {
        leechTagAdded = { termIds: taggedTermIds };
      }
    }

    // ========================================================================
    // Answer-Time Sibling Burying (`SchedBuried` + `buriedDayKey`)
    // ========================================================================
    const buriedSiblings: BuriedSiblingUndoEntry[] = [];
    if (
      effectiveNoteId &&
      (options.buryNew || options.buryReviews || options.buryInterdayLearning)
    ) {
      const effectiveBuryMode = excludeEarlierGatheredQueues(
        {
          buryNew: options.buryNew,
          buryReviews: options.buryReviews,
          buryInterdayLearning: options.buryInterdayLearning,
        },
        currentState.queue,
      );

      if (
        effectiveBuryMode.buryNew ||
        effectiveBuryMode.buryReviews ||
        effectiveBuryMode.buryInterdayLearning
      ) {
        const siblingTerms = await tx.term.findMany({
          where: {
            ankiNoteId: effectiveNoteId,
            id: { not: input.termId },
            ephemeral: false,
          },
          select: {
            id: true,
            studySetId: true,
          },
        });

        if (siblingTerms.length > 0) {
          // Ensure cross-deck siblings belong to this user (if any live in another StudySet)
          const otherSetIds = Array.from(
            new Set(
              siblingTerms
                .map((s) => s.studySetId)
                .filter((id) => id !== homeStudySetId),
            ),
          );
          let allowedSetIds: Set<string> | null = null;
          if (otherSetIds.length > 0) {
            const ownedSets = await tx.studySet.findMany({
              where: { id: { in: otherSetIds }, userId },
              select: { id: true },
            });
            allowedSetIds = new Set([
              homeStudySetId,
              ...ownedSets.map((s) => s.id),
            ]);
          }

          const eligibleSiblings = allowedSetIds
            ? siblingTerms.filter((s) => allowedSetIds!.has(s.studySetId))
            : siblingTerms;

          if (eligibleSiblings.length > 0) {
            const siblingTermIds = eligibleSiblings.map((s) => s.id);
            const siblingSchedules = await tx.ankiCardSchedule.findMany({
              where: {
                userId,
                termId: { in: siblingTermIds },
              },
            });
            const sibSchedMap = new Map(
              siblingSchedules.map((s) => [s.termId, s]),
            );

            for (const sib of eligibleSiblings) {
              const sibSched = sibSchedMap.get(sib.id);

              if (!sibSched) {
                // Untouched New sibling
                if (effectiveBuryMode.buryNew) {
                  await tx.ankiCardSchedule.create({
                    data: {
                      userId,
                      termId: sib.id,
                      studySetId: sib.studySetId,
                      queue: "SchedBuried",
                      cardType: "New",
                      step: 0,
                      interval: 0,
                      easeFactor: options.startingEaseFactor,
                      reps: 0,
                      lapses: 0,
                      due: now,
                      ankiNoteId: effectiveNoteId,
                      buriedDayKey: todayDayKey,
                    },
                  });
                  buriedSiblings.push({
                    termId: sib.id,
                    studySetId: sib.studySetId,
                    hadPreviousSchedule: false,
                    previousQueue: "New",
                    previousCardType: "New",
                    previousBuriedDayKey: null,
                  });
                }
                continue;
              }

              // Never overwrite Suspended, UserBuried, SchedBuried, or cards in a filtered deck
              if (
                sibSched.filteredStudySetId != null ||
                sibSched.queue === "Suspended" ||
                sibSched.queue === "UserBuried" ||
                sibSched.queue === "SchedBuried"
              ) {
                continue;
              }

              const nextDayStartMs = todayStart.getTime() + DAY_MS;
              const isSibDueToday = sibSched.due.getTime() < nextDayStartMs;
              const shouldBury =
                (sibSched.queue === "New" && effectiveBuryMode.buryNew) ||
                (sibSched.queue === "Review" &&
                  isSibDueToday &&
                  effectiveBuryMode.buryReviews) ||
                (sibSched.queue === "DayLearn" &&
                  isSibDueToday &&
                  effectiveBuryMode.buryInterdayLearning);

              if (!shouldBury) continue;

              const prevCardType = inferEffectiveCardType(sibSched);
              await tx.ankiCardSchedule.update({
                where: {
                  userId_termId: {
                    userId,
                    termId: sib.id,
                  },
                },
                data: {
                  queue: "SchedBuried",
                  cardType: prevCardType,
                  buriedDayKey: todayDayKey,
                  ankiNoteId: effectiveNoteId,
                },
              });

              buriedSiblings.push({
                termId: sib.id,
                studySetId: sibSched.studySetId,
                hadPreviousSchedule: true,
                previousQueue: sibSched.queue as AnkiQueue,
                previousCardType: prevCardType,
                previousBuriedDayKey: sibSched.buriedDayKey ?? null,
              });
            }
          }
        }
      }
    }

    return {
      schedule,
      isLeech: Boolean(nextState.leeched),
      leechAction: options.leechAction,
      undoData: {
        termId: input.termId,
        studySetId: homeStudySetId,
        reviewLogId: createdLog.id,
        hadPreviousSchedule: Boolean(existing),
        previousSchedule,
        leechTagAdded,
        buriedSiblings,
      },
    };
  });

  return {
    success: true,
    schedule: updated.schedule,
    isLeech: updated.isLeech,
    leechAction: updated.leechAction,
    undoData: updated.undoData,
  };
};

export default submitReviewHandler;
