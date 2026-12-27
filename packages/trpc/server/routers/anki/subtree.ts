import type { Prisma, PrismaClient } from "@prisma/client";

import { restoreQueueFromType } from "@pno/lib/src/anki/burying";
import {
  buildAnkiDeckTree,
  compareDeckNames,
  flattenAnkiDeckTree,
  getAncestorDeckNames,
  isDescendantDeck,
  normalizeDeckName,
  type DeckCountInput,
} from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { fnv1a64 } from "@pno/lib/src/anki/queue";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
  type AnkiCardType,
  type AnkiDeckOptions,
} from "@pno/lib/src/anki/srs";

const DAY_MS = 24 * 60 * 60 * 1000;

export function isAnkiStudySet(set: {
  tags: unknown;
  description?: string | null;
}): boolean {
  return (
    (Array.isArray(set.tags) && set.tags.includes("anki")) ||
    (typeof set.tags === "string" && set.tags.includes("anki")) ||
    (set.description?.toLowerCase().includes("anki") ?? false)
  );
}

/**
 * Resolves effective AnkiDeckOptions for a StudySet using the 3-tier hierarchy:
 * 1. Linked AnkiDeckConfigPreset.options (if set) -> falls back to studySet.ankiTemplate.options
 * 2. Per-deck overrides from studySet.ankiTemplate.deckOverrides (if present)
 * 3. Today-only override from template options / deckOverrides (if present)
 */
export function resolveDeckOptionsForStudySet(deck: {
  ankiTemplate?: unknown;
  ankiConfigPreset?: { options?: unknown } | null;
}): AnkiDeckOptions {
  const parsedTemplate = parseAnkiDeckTemplate(deck.ankiTemplate);
  const rawTemplateObj =
    deck.ankiTemplate && typeof deck.ankiTemplate === "object"
      ? (deck.ankiTemplate as Record<string, unknown>)
      : null;
  const presetOptions =
    deck.ankiConfigPreset?.options &&
    typeof deck.ankiConfigPreset.options === "object"
      ? (deck.ankiConfigPreset.options as Record<string, unknown>)
      : null;
  const templateOptions =
    parsedTemplate?.options && typeof parsedTemplate.options === "object"
      ? (parsedTemplate.options as Record<string, unknown>)
      : null;
  const deckOverrides =
    rawTemplateObj?.deckOverrides &&
    typeof rawTemplateObj.deckOverrides === "object"
      ? (rawTemplateObj.deckOverrides as Record<string, unknown>)
      : null;

  const merged: Record<string, unknown> = {
    ...(templateOptions ?? {}),
    ...(presetOptions ?? {}),
  };

  if (deckOverrides) {
    if (typeof deckOverrides.newCardsPerDay === "number") {
      merged.newCardsPerDay = deckOverrides.newCardsPerDay;
    }
    if (typeof deckOverrides.maxReviewsPerDay === "number") {
      merged.maxReviewsPerDay = deckOverrides.maxReviewsPerDay;
    }
    if (typeof deckOverrides.fsrsDesiredRetention === "number") {
      merged.fsrsDesiredRetention = deckOverrides.fsrsDesiredRetention;
    } else if (typeof deckOverrides.desiredRetention === "number") {
      merged.fsrsDesiredRetention = deckOverrides.desiredRetention;
    }
    if (deckOverrides.todayOverride !== undefined) {
      merged.todayOverride = deckOverrides.todayOverride;
    }
  }

  if (
    presetOptions &&
    !presetOptions.todayOverride &&
    templateOptions?.todayOverride &&
    merged.todayOverride === undefined
  ) {
    merged.todayOverride = templateOptions.todayOverride;
  }

  return resolveDeckOptions(merged);
}

/**
 * Deterministic 64-bit card fuzz seed matching Anki v3 `get_fuzz_seed_for_id_and_reps`
 * (`card_id.wrapping_add(card_reps)` when `ankiCardId` is known, FNV-1a fallback otherwise).
 */
export function computeCardFuzzSeed(
  userId: string,
  termId: string,
  reps: number,
  ankiCardId?: number | null,
): bigint {
  const safeReps = BigInt(Math.max(0, Math.trunc(reps)));
  if (
    typeof ankiCardId === "number" &&
    Number.isFinite(ankiCardId) &&
    ankiCardId > 0
  ) {
    return BigInt.asUintN(64, BigInt(Math.trunc(ankiCardId)) + safeReps);
  }
  return fnv1a64(`${userId}:${termId}`, safeReps);
}

/**
 * Infers effective AnkiCardType, handling legacy pre-v3 schedule rows where
 * `cardType` defaulted to `"New"` even for existing Learning/Review/Relearning cards.
 */
export function inferEffectiveCardType(schedule: {
  cardType?: string | null;
  queue: string;
  interval: number;
  reps: number;
}): AnkiCardType {
  const ct = schedule.cardType;
  if (ct === "Learning" || ct === "Review" || ct === "Relearning") {
    return ct;
  }
  if (
    schedule.queue === "UserBuried" ||
    schedule.queue === "SchedBuried" ||
    schedule.queue === "Suspended"
  ) {
    if (ct === "New" && schedule.reps === 0 && schedule.interval === 0) {
      return "New";
    }
    if (schedule.interval >= 1) return "Review";
    return schedule.reps > 0 ? "Learning" : "New";
  }
  if (schedule.queue === "New") return "New";
  if (schedule.queue === "Review") return "Review";
  if (schedule.queue === "Learning" || schedule.queue === "DayLearn") {
    return schedule.interval >= 1 ? "Relearning" : "Learning";
  }
  if (schedule.interval >= 1) return "Review";
  return schedule.reps > 0 ? "Learning" : "New";
}

export function isBuriedQueue(queue: string): boolean {
  return queue === "UserBuried" || queue === "SchedBuried";
}

/**
 * Extracts string[] tags safely from `Term.ankiTags` JSON or `wordRichText.ankiTags`.
 */
export function extractTermAnkiTags(
  ankiTags: unknown,
  wordRichText?: unknown,
): string[] {
  const rawList = Array.isArray(ankiTags)
    ? ankiTags
    : wordRichText &&
        typeof wordRichText === "object" &&
        Array.isArray((wordRichText as Record<string, unknown>).ankiTags)
      ? ((wordRichText as Record<string, unknown>).ankiTags as unknown[])
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export interface SubtreeDeckRow {
  id: string;
  title: string;
  description: string;
  userId: string;
  tags: Prisma.JsonValue;
  ankiTemplate: Prisma.JsonValue | null;
  ankiConfigPresetId?: string | null;
  ankiConfigPreset?: {
    id: string;
    name?: string;
    options: Prisma.JsonValue;
  } | null;
  isFilteredDeck?: boolean;
  filteredConfig?: Prisma.JsonValue | null;
  _count: { terms: number };
}

export async function getAnkiDeckSubtree(
  prisma: PrismaClient,
  rootDeck: { id: string; title: string; userId: string },
  opts?: { includeCounts?: boolean },
): Promise<SubtreeDeckRow[]> {
  const includeCounts = opts?.includeCounts ?? true;
  const normTitle = normalizeDeckName(rootDeck.title) || rootDeck.title.trim();

  const rawCandidates = await prisma.studySet.findMany({
    where: {
      userId: rootDeck.userId,
      created: true,
      OR: [
        { id: rootDeck.id },
        { title: { startsWith: `${normTitle}::` } },
        ...(rootDeck.title !== normTitle
          ? [{ title: { startsWith: `${rootDeck.title}::` } }]
          : []),
      ],
    },
    select: {
      id: true,
      title: true,
      description: true,
      userId: true,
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
      ...(includeCounts
        ? {
            _count: {
              select: {
                terms: {
                  where: { ephemeral: false },
                },
              },
            },
          }
        : {}),
    },
  });

  const candidates: SubtreeDeckRow[] = rawCandidates.map((c) => ({
    ...c,
    _count:
      (c as { _count?: { terms: number } })._count ?? {
        terms: 0,
      },
  }));

  const matching = candidates.filter(
    (s) =>
      s.id === rootDeck.id ||
      (isAnkiStudySet(s) && isDescendantDeck(s.title, normTitle)),
  );

  // Order in Anki tree pre-order using buildAnkiDeckTree + flattenAnkiDeckTree
  const rowById = new Map(matching.map((m) => [m.id, m]));
  const tree = buildAnkiDeckTree(
    matching.map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      totalOwnCards: m._count.terms,
      ownUnseenNew: 0,
      ownDueLearn: 0,
      ownIntradayLearn: 0,
      ownInterdayLearn: 0,
      ownDueReview: 0,
      ownNewStudiedToday: 0,
      ownReviewsStudiedToday: 0,
      effectiveNewLimit: 20,
      effectiveReviewLimit: 200,
    })),
  );
  const orderedIds = flattenAnkiDeckTree(tree).map((n) => n.id);
  const ordered: SubtreeDeckRow[] = [];
  for (const id of orderedIds) {
    const row = rowById.get(id);
    if (row) ordered.push(row);
  }

  // Ensure rootDeck itself is first even if another set existed
  ordered.sort((a, b) => {
    if (a.id === rootDeck.id) return -1;
    if (b.id === rootDeck.id) return 1;
    return compareDeckNames(a.title, b.title);
  });

  // Preserve tree pre-order if rootDeck is already first
  if (ordered[0]?.id === rootDeck.id) {
    const preOrdered: SubtreeDeckRow[] = [];
    for (const id of orderedIds) {
      const row = rowById.get(id);
      if (row) preOrdered.push(row);
    }
    return preOrdered;
  }

  return ordered;
}

export async function ensureAncestorDecks(
  prisma: PrismaClient,
  userId: string,
  fullTitle: string,
  template?: Prisma.InputJsonValue | null,
): Promise<string[]> {
  const ancestors = getAncestorDeckNames(fullTitle);
  if (ancestors.length === 0) return [];

  const existing = await prisma.studySet.findMany({
    where: {
      userId,
      created: true,
      title: { in: ancestors },
    },
    select: { id: true, title: true, tags: true, description: true },
  });

  const existingByTitle = new Map<string, string>();
  for (const row of existing) {
    if (isAnkiStudySet(row)) {
      existingByTitle.set(normalizeDeckName(row.title), row.id);
    }
  }

  const now = new Date();
  const createdIds: string[] = [];

  for (const ancestorTitle of ancestors) {
    if (existingByTitle.has(ancestorTitle)) continue;

    const created = await prisma.studySet.create({
      data: {
        title: ancestorTitle.slice(0, 255),
        description: "",
        userId,
        created: true,
        tags: ["anki"],
        ...(template !== undefined && template !== null
          ? { ankiTemplate: template }
          : {}),
      },
      select: { id: true },
    });

    await prisma.container.create({
      data: {
        userId,
        entityId: created.id,
        type: "StudySet",
        viewedAt: now,
      },
    });

    existingByTitle.set(ancestorTitle, created.id);
    createdIds.push(created.id);
  }

  return createdIds;
}

export interface DeckScheduleRow {
  studySetId: string;
  termId: string;
  queue: string;
  cardType?: string;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  createdAt: Date;
  updatedAt?: Date;
  lastReviewedAt: Date | null;
  ankiNoteId?: string | null;
  buriedDayKey?: string | null;
  stability?: number | null;
  difficulty?: number | null;
  desiredRetention?: number | null;
  decay?: number | null;
  homeStudySetId?: string | null;
  filteredStudySetId?: string | null;
  filteredPosition?: number | null;
  originalDue?: Date | null;
  originalQueue?: string | null;
}

export interface DeckRevlogRow {
  studySetId: string;
  termId: string;
  kind: string;
  reviewedAt: Date;
}

export interface DeckResolvedMeta {
  options: AnkiDeckOptions;
  dayKey: string;
  dayStart: Date;
  nextDayStart: Date;
  learnAheadCutoff: Date;
  effectiveNewLimit: number;
  effectiveReviewLimit: number;
  suspendedCount: number;
  buriedCount: number;
  ownIntradayLearn: number;
  ownInterdayLearn: number;
  ownNewStudiedToday: number;
  ownReviewsStudiedToday: number;
}

export interface AutoUnburyCandidate {
  termId: string;
  restoredQueue: "New" | "Learning" | "Review" | "DayLearn";
  restoredCardType: AnkiCardType;
}

/**
 * Finds buried schedules whose `buriedDayKey` is stale (null or !== today's deck dayKey),
 * mutates them in-memory to their restored active queue, and persists the unbury to Prisma.
 */
export async function autoUnburyStaleSchedules(params: {
  prisma: PrismaClient;
  userId: string;
  schedules: DeckScheduleRow[];
  metaByDeckId: Map<string, DeckResolvedMeta>;
}): Promise<AutoUnburyCandidate[]> {
  const { prisma, userId, schedules, metaByDeckId } = params;
  const toRestore: AutoUnburyCandidate[] = [];

  for (const s of schedules) {
    if (!isBuriedQueue(s.queue)) continue;
    const meta = metaByDeckId.get(s.studySetId);
    if (!meta) continue;
    if (s.buriedDayKey === meta.dayKey) continue;

    const cardType = inferEffectiveCardType(s);
    const restoredQueue = restoreQueueFromType(
      cardType,
      s.due,
      meta.nextDayStart,
    );
    s.queue = restoredQueue;
    s.cardType = cardType;
    s.buriedDayKey = null;
    toRestore.push({
      termId: s.termId,
      restoredQueue,
      restoredCardType: cardType,
    });
  }

  if (toRestore.length === 0) return toRestore;

  // Group by (restoredQueue, restoredCardType) to minimize DB round-trips
  const grouped = new Map<
    string,
    {
      queue: "New" | "Learning" | "Review" | "DayLearn";
      cardType: AnkiCardType;
      termIds: string[];
    }
  >();
  for (const item of toRestore) {
    const key = `${item.restoredQueue}:${item.restoredCardType}`;
    const bucket = grouped.get(key) ?? {
      queue: item.restoredQueue,
      cardType: item.restoredCardType,
      termIds: [],
    };
    bucket.termIds.push(item.termId);
    grouped.set(key, bucket);
  }

  await Promise.all(
    Array.from(grouped.values()).map((bucket) =>
      prisma.ankiCardSchedule.updateMany({
        where: {
          userId,
          termId: { in: bucket.termIds },
          queue: { in: ["UserBuried", "SchedBuried"] },
        },
        data: {
          queue: bucket.queue,
          cardType: bucket.cardType,
          buriedDayKey: null,
        },
      }),
    ),
  );

  return toRestore;
}

export function buildDeckCountInputs(params: {
  decks: Array<{
    id: string;
    title: string;
    description: string;
    ankiTemplate: unknown;
    ankiConfigPreset?: { options?: unknown } | null;
    totalOwnCards: number;
  }>;
  schedules: DeckScheduleRow[];
  revlogs: DeckRevlogRow[];
  now: Date;
  timezoneOffsetMinutes: number;
}): {
  inputs: DeckCountInput[];
  metaByDeckId: Map<string, DeckResolvedMeta>;
  scheduleByTermId: Map<string, DeckScheduleRow>;
} {
  const { decks, schedules, revlogs, now, timezoneOffsetMinutes } = params;

  const schedulesBySet = new Map<string, DeckScheduleRow[]>();
  const filteredHomeCountBySet = new Map<string, number>();
  const scheduleByTermId = new Map<string, DeckScheduleRow>();
  for (const s of schedules) {
    scheduleByTermId.set(s.termId, s);
    const list = schedulesBySet.get(s.studySetId) ?? [];
    list.push(s);
    schedulesBySet.set(s.studySetId, list);
    if (
      s.homeStudySetId &&
      s.filteredStudySetId &&
      s.studySetId !== s.homeStudySetId
    ) {
      filteredHomeCountBySet.set(
        s.homeStudySetId,
        (filteredHomeCountBySet.get(s.homeStudySetId) ?? 0) + 1,
      );
    }
  }

  const revlogsBySet = new Map<string, DeckRevlogRow[]>();
  const revlogsByTermId = new Map<string, DeckRevlogRow[]>();
  for (const r of revlogs) {
    const list = revlogsBySet.get(r.studySetId) ?? [];
    list.push(r);
    revlogsBySet.set(r.studySetId, list);
    const tList = revlogsByTermId.get(r.termId) ?? [];
    tList.push(r);
    revlogsByTermId.set(r.termId, tList);
  }

  const inputs: DeckCountInput[] = [];
  const metaByDeckId = new Map<string, DeckResolvedMeta>();

  for (const deck of decks) {
    const options = resolveDeckOptionsForStudySet(deck);
    const dayKey = getAnkiDayKey(
      now,
      options.rolloverHour,
      timezoneOffsetMinutes,
    );
    const dayStart = getAnkiDayStart(
      now,
      options.rolloverHour,
      timezoneOffsetMinutes,
    );
    const nextDayStart = new Date(dayStart.getTime() + DAY_MS);
    const learnAheadCutoff = new Date(
      now.getTime() + options.learnAheadMinutes * 60 * 1000,
    );

    const effectiveNewLimit =
      options.todayOverride?.dayKey === dayKey &&
      typeof options.todayOverride.newCardsPerDay === "number"
        ? options.todayOverride.newCardsPerDay
        : options.newCardsPerDay;
    const effectiveReviewLimit =
      options.todayOverride?.dayKey === dayKey &&
      typeof options.todayOverride.maxReviewsPerDay === "number"
        ? options.todayOverride.maxReviewsPerDay
        : options.maxReviewsPerDay;

    const deckSchedules = schedulesBySet.get(deck.id) ?? [];
    const deckRevlogs = revlogsBySet.get(deck.id) ?? [];

    let explicitNewCount = 0;
    let ownIntradayLearn = 0;
    let ownInterdayLearn = 0;
    let ownDueReview = 0;
    let ownNewStudiedToday = 0;
    let reviewsByScheduleToday = 0;
    let suspendedCount = 0;
    let buriedCount = 0;

    for (const s of deckSchedules) {
      const wasActuallyStudiedToday =
        s.reps > 0 ||
        s.lastReviewedAt != null ||
        (s.queue !== "New" &&
          s.queue !== "UserBuried" &&
          s.queue !== "SchedBuried" &&
          s.queue !== "Suspended");

      const todayTermLogs = (revlogsByTermId.get(s.termId) ?? []).filter(
        (r) => r.reviewedAt >= dayStart,
      );

      if (s.createdAt >= dayStart && wasActuallyStudiedToday) {
        ownNewStudiedToday += 1;
      } else if (
        s.createdAt < dayStart &&
        s.lastReviewedAt &&
        s.lastReviewedAt >= dayStart
      ) {
        const isPreExistingNewIntroducedToday =
          todayTermLogs.length > 0 &&
          !todayTermLogs.some((r) => r.kind === "Review") &&
          s.reps <= todayTermLogs.length &&
          s.lapses === 0 &&
          s.interval === 0;
        const isIntradayLearningCarryover =
          todayTermLogs.length > 0 &&
          !todayTermLogs.some(
            (r) =>
              r.kind === "Review" ||
              (r.kind === "Relearning" && s.interval >= 1),
          ) &&
          s.queue !== "DayLearn" &&
          s.interval === 0;

        if (isPreExistingNewIntroducedToday) {
          ownNewStudiedToday += 1;
        } else if (!isIntradayLearningCarryover) {
          // Covers Review and interday DayLearn / Relearning cards studied today
          reviewsByScheduleToday += 1;
        }
      }

      if (s.queue === "Suspended") {
        suspendedCount += 1;
        continue;
      }

      let effectiveQueue = s.queue;
      if (isBuriedQueue(s.queue)) {
        if (s.buriedDayKey === dayKey) {
          buriedCount += 1;
          continue;
        }
        // Stale buried card from an earlier day counts under its restored queue
        const cardType = inferEffectiveCardType(s);
        effectiveQueue = restoreQueueFromType(cardType, s.due, nextDayStart);
      }

      if (effectiveQueue === "New") {
        explicitNewCount += 1;
      } else if (effectiveQueue === "Learning") {
        if (s.due <= learnAheadCutoff) {
          ownIntradayLearn += 1;
        }
      } else if (effectiveQueue === "DayLearn") {
        if (s.due < nextDayStart) {
          ownInterdayLearn += 1;
        }
      } else if (effectiveQueue === "Review" && s.due < nextDayStart) {
        ownDueReview += 1;
      }
    }

    const reviewedTodayTermIds = new Set<string>();
    for (const r of deckRevlogs) {
      if (r.reviewedAt < dayStart) continue;
      if (r.kind === "Review") {
        reviewedTodayTermIds.add(r.termId);
      } else if (r.kind === "Relearning") {
        const sched = scheduleByTermId.get(r.termId);
        if (sched && sched.createdAt < dayStart && sched.interval >= 1) {
          reviewedTodayTermIds.add(r.termId);
        }
      } else if (r.kind === "Learning") {
        const sched = scheduleByTermId.get(r.termId);
        if (sched && sched.createdAt < dayStart && sched.queue === "DayLearn") {
          reviewedTodayTermIds.add(r.termId);
        }
      }
    }
    const ownReviewsStudiedToday = Math.max(
      reviewsByScheduleToday,
      reviewedTodayTermIds.size,
    );

    const filteredHomeCount = filteredHomeCountBySet.get(deck.id) ?? 0;
    const ownUnseenNew =
      Math.max(0, deck.totalOwnCards - deckSchedules.length - filteredHomeCount) +
      explicitNewCount;
    const ownDueLearn = ownIntradayLearn + ownInterdayLearn;

    metaByDeckId.set(deck.id, {
      options,
      dayKey,
      dayStart,
      nextDayStart,
      learnAheadCutoff,
      effectiveNewLimit,
      effectiveReviewLimit,
      suspendedCount,
      buriedCount,
      ownIntradayLearn,
      ownInterdayLearn,
      ownNewStudiedToday,
      ownReviewsStudiedToday,
    });

    inputs.push({
      id: deck.id,
      title: deck.title,
      description: deck.description,
      totalOwnCards: deck.totalOwnCards,
      ownUnseenNew,
      ownDueLearn,
      ownIntradayLearn,
      ownInterdayLearn,
      ownDueReview,
      ownNewStudiedToday,
      ownReviewsStudiedToday,
      effectiveNewLimit,
      effectiveReviewLimit,
      options,
    });
  }

  return { inputs, metaByDeckId, scheduleByTermId };
}
