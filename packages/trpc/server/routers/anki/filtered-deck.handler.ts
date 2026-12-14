import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import {
  type AnkiCardType,
  type AnkiQueue,
  restoreQueueFromType,
} from "@pno/lib/src/anki/burying";
import { normalizeDeckName } from "@pno/lib/src/anki/deck-tree";
import {
  FSRS6_DEFAULT_DECAY,
  forgettingCurve,
} from "@pno/lib/src/anki/fsrs";
import { getAnkiPreset, parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { fnv1a64, knuthSalt } from "@pno/lib/src/anki/queue";
import {
  matchesAnkiSearchQuery,
  parseAnkiSearchQuery,
  type SearchableAnkiCard,
} from "@pno/lib/src/anki/search-query";
import {
  DEFAULT_DECK_OPTIONS,
  getAnkiDayStart,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type {
  TCreateFilteredDeckSchema,
  TEmptyFilteredDeckSchema,
  TFilteredSearchOrder,
  TFilteredSearchTerm,
  TRebuildFilteredDeckSchema,
} from "./filtered-deck.schema";
import { assertDeckOwner } from "./deck-mutations.handler";
import {
  autoUnburyStaleSchedules,
  buildDeckCountInputs,
  isAnkiStudySet,
  isBuriedQueue,
  resolveDeckOptionsForStudySet,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StoredFilteredDeckConfig {
  isFiltered: true;
  searchQuery: string;
  limit: number;
  order: TFilteredSearchOrder;
  searchTerms: TFilteredSearchTerm[];
  reschedule: boolean;
  customSteps?: number[];
  customStepsMinutes?: number[];
  previewAgainSecs: number;
  previewHardSecs: number;
  previewGoodSecs: number;
}

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function parseStoredFilteredConfig(
  raw: unknown,
): StoredFilteredDeckConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawTerms = Array.isArray(obj.searchTerms)
    ? (obj.searchTerms as Array<Record<string, unknown>>)
    : null;

  const searchTerms: TFilteredSearchTerm[] =
    rawTerms && rawTerms.length > 0
      ? rawTerms.slice(0, 2).map((t) => ({
          search: typeof t.search === "string" ? t.search : "",
          limit:
            typeof t.limit === "number" && Number.isFinite(t.limit)
              ? Math.max(1, Math.min(99999, Math.round(t.limit)))
              : 100,
          order:
            typeof t.order === "string"
              ? (t.order as TFilteredSearchOrder)
              : "due",
        }))
      : [
          {
            search: typeof obj.searchQuery === "string" ? obj.searchQuery : "",
            limit:
              typeof obj.limit === "number" && Number.isFinite(obj.limit)
                ? Math.max(1, Math.min(99999, Math.round(obj.limit)))
                : 100,
            order:
              typeof obj.order === "string"
                ? (obj.order as TFilteredSearchOrder)
                : "due",
          },
        ];

  const first = searchTerms[0]!;
  const steps = Array.isArray(obj.customStepsMinutes)
    ? (obj.customStepsMinutes as number[])
    : Array.isArray(obj.customSteps)
      ? (obj.customSteps as number[])
      : undefined;

  return {
    isFiltered: true,
    searchQuery: first.search,
    limit: first.limit,
    order: first.order,
    searchTerms,
    reschedule: typeof obj.reschedule === "boolean" ? obj.reschedule : true,
    ...(steps ? { customSteps: steps, customStepsMinutes: steps } : {}),
    previewAgainSecs:
      typeof obj.previewAgainSecs === "number" ? obj.previewAgainSecs : 60,
    previewHardSecs:
      typeof obj.previewHardSecs === "number" ? obj.previewHardSecs : 600,
    previewGoodSecs:
      typeof obj.previewGoodSecs === "number" ? obj.previewGoodSecs : 0,
  };
}

function buildFilteredConfigFromInput(
  input: {
    searchQuery?: string;
    limit?: number;
    order?: TFilteredSearchOrder;
    searchTerms?: TFilteredSearchTerm[];
    reschedule?: boolean;
    customSteps?: number[];
    customStepsMinutes?: number[];
    previewAgainSecs?: number;
    previewHardSecs?: number;
    previewGoodSecs?: number;
  },
  existing?: StoredFilteredDeckConfig | null,
): StoredFilteredDeckConfig {
  const fallbackFirst: TFilteredSearchTerm = existing?.searchTerms[0] ?? {
    search: "",
    limit: 100,
    order: "due",
  };

  let searchTerms: TFilteredSearchTerm[];
  if (input.searchTerms && input.searchTerms.length > 0) {
    searchTerms = input.searchTerms.slice(0, 2);
  } else if (
    input.searchQuery !== undefined ||
    input.limit !== undefined ||
    input.order !== undefined
  ) {
    searchTerms = [
      {
        search: input.searchQuery ?? fallbackFirst.search,
        limit: input.limit ?? fallbackFirst.limit,
        order: input.order ?? fallbackFirst.order,
      },
    ];
  } else if (existing?.searchTerms.length) {
    searchTerms = existing.searchTerms;
  } else {
    searchTerms = [fallbackFirst];
  }

  const first = searchTerms[0]!;
  const steps =
    input.customStepsMinutes ??
    input.customSteps ??
    existing?.customStepsMinutes ??
    existing?.customSteps;

  return {
    isFiltered: true,
    searchQuery: first.search,
    limit: first.limit,
    order: first.order,
    searchTerms,
    reschedule: input.reschedule ?? existing?.reschedule ?? true,
    ...(steps ? { customSteps: steps, customStepsMinutes: steps } : {}),
    previewAgainSecs:
      input.previewAgainSecs ?? existing?.previewAgainSecs ?? 60,
    previewHardSecs:
      input.previewHardSecs ?? existing?.previewHardSecs ?? 600,
    previewGoodSecs:
      input.previewGoodSecs ?? existing?.previewGoodSecs ?? 0,
  };
}

function deriveCardType(schedule: {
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

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface FilteredCandidate {
  term: {
    id: string;
    studySetId: string;
    rank: number;
    word: string;
    definition: string;
    ankiNoteId: string | null;
    ankiTags: Prisma.JsonValue | null;
  };
  deckTitle: string;
  schedule: {
    id: string;
    studySetId: string;
    queue: AnkiQueue;
    cardType: AnkiCardType;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date;
    lastReviewedAt: Date | null;
    createdAt: Date;
    stability: number | null;
    difficulty: number | null;
    desiredRetention: number | null;
    decay: number | null;
    homeStudySetId: string | null;
    filteredStudySetId: string | null;
    originalDue: Date | null;
    originalQueue: AnkiQueue | null;
  } | null;
  searchable: SearchableAnkiCard;
  retrievability: number | null;
  relativeOverdueness: number;
}

function sortFilteredCandidates(
  candidates: FilteredCandidate[],
  order: TFilteredSearchOrder,
  salt: number,
): FilteredCandidate[] {
  const list = [...candidates];
  list.sort((a, b) => {
    let cmp = 0;
    switch (order) {
      case "oldest_reviewed":
        cmp =
          (a.schedule?.lastReviewedAt?.getTime() ?? 0) -
          (b.schedule?.lastReviewedAt?.getTime() ?? 0);
        break;
      case "random":
        cmp = compareBigInt(fnv1a64(a.term.id, salt), fnv1a64(b.term.id, salt));
        break;
      case "intervals_asc":
        cmp = (a.schedule?.interval ?? 0) - (b.schedule?.interval ?? 0);
        break;
      case "intervals_desc":
        cmp = (b.schedule?.interval ?? 0) - (a.schedule?.interval ?? 0);
        break;
      case "lapses_desc":
        cmp = (b.schedule?.lapses ?? 0) - (a.schedule?.lapses ?? 0);
        break;
      case "added":
        cmp = a.term.rank - b.term.rank;
        break;
      case "reverse_added":
        cmp = b.term.rank - a.term.rank;
        break;
      case "due":
        cmp =
          (a.schedule?.due?.getTime() ?? 0) - (b.schedule?.due?.getTime() ?? 0);
        break;
      case "retrievability_asc":
        if (a.retrievability != null && b.retrievability != null) {
          cmp = a.retrievability - b.retrievability;
        } else if (a.retrievability != null) {
          cmp = -1;
        } else if (b.retrievability != null) {
          cmp = 1;
        }
        break;
      case "retrievability_desc":
        if (a.retrievability != null && b.retrievability != null) {
          cmp = b.retrievability - a.retrievability;
        } else if (a.retrievability != null) {
          cmp = -1;
        } else if (b.retrievability != null) {
          cmp = 1;
        }
        break;
      case "relative_overdueness":
        cmp = b.relativeOverdueness - a.relativeOverdueness;
        break;
    }

    if (cmp !== 0) return cmp;
    return compareBigInt(fnv1a64(a.term.id, salt), fnv1a64(b.term.id, salt));
  });
  return list;
}

export async function emptyFilteredDeckInternal(
  ctx: NonNullableUserContext,
  filteredDeckId: string,
  timezoneOffsetMinutes: number = 0,
): Promise<{ restoredCount: number; restoredTermIds: string[] }> {
  const userId = ctx.session.user.id;
  const now = new Date();
  const filteredDeckRow = await ctx.prisma.studySet.findUnique({
    where: { id: filteredDeckId },
    select: {
      ankiTemplate: true,
      ankiConfigPreset: { select: { options: true } },
    },
  });
  const deckRolloverHour = filteredDeckRow
    ? resolveDeckOptionsForStudySet(filteredDeckRow).rolloverHour
    : DEFAULT_DECK_OPTIONS.rolloverHour;
  const nextDayStart = new Date(
    getAnkiDayStart(
      now,
      deckRolloverHour,
      timezoneOffsetMinutes,
    ).getTime() + DAY_MS,
  );

  const schedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: {
      userId,
      filteredStudySetId: filteredDeckId,
    },
  });

  const restoredTermIds: string[] = [];

  for (const sched of schedules) {
    const targetHomeId = sched.homeStudySetId ?? sched.studySetId;
    const targetDue = sched.originalDue ?? sched.due;
    const isBuriedOrSuspended =
      sched.queue === "Suspended" ||
      sched.queue === "UserBuried" ||
      sched.queue === "SchedBuried";

    const effectiveCardType = deriveCardType(sched);
    const restoredQueue = isBuriedOrSuspended
      ? sched.queue
      : (sched.originalQueue ??
        restoreQueueFromType(effectiveCardType, targetDue, nextDayStart));

    await ctx.prisma.ankiCardSchedule.update({
      where: {
        userId_termId: { userId, termId: sched.termId },
      },
      data: {
        studySetId: targetHomeId,
        queue: restoredQueue,
        cardType: effectiveCardType,
        due: targetDue,
        filteredStudySetId: null,
        filteredPosition: null,
        originalDue: null,
        originalQueue: null,
        homeStudySetId: null,
      },
    });
    restoredTermIds.push(sched.termId);
  }

  return {
    restoredCount: restoredTermIds.length,
    restoredTermIds,
  };
}

async function populateFilteredDeck(
  ctx: NonNullableUserContext,
  filteredDeckId: string,
  config: StoredFilteredDeckConfig,
  opts: { allowEmpty: boolean; timezoneOffsetMinutes?: number },
): Promise<{ cardCount: number; termIds: string[] }> {
  const userId = ctx.session.user.id;
  const tzOffset = opts.timezoneOffsetMinutes ?? 0;
  const now = new Date();
  const nowMs = now.getTime();

  // Load user's non-filtered Anki decks
  const allUserSets = await ctx.prisma.studySet.findMany({
    where: { userId, created: true },
    select: {
      id: true,
      title: true,
      tags: true,
      description: true,
      isFilteredDeck: true,
      ankiTemplate: true,
      ankiConfigPreset: { select: { options: true } },
    },
  });

  const homeDecks = allUserSets.filter(
    (s) => !s.isFilteredDeck && s.id !== filteredDeckId && isAnkiStudySet(s),
  );
  const filteredSetRow = allUserSets.find((s) => s.id === filteredDeckId);
  const resolvedRolloverHour = filteredSetRow
    ? resolveDeckOptionsForStudySet(filteredSetRow).rolloverHour
    : homeDecks[0]
      ? resolveDeckOptionsForStudySet(homeDecks[0]).rolloverHour
      : DEFAULT_DECK_OPTIONS.rolloverHour;
  const dayStart = getAnkiDayStart(now, resolvedRolloverHour, tzOffset);
  const dayStartMs = dayStart.getTime();
  const daysElapsed = Math.floor(dayStartMs / DAY_MS);
  const salt = knuthSalt(daysElapsed);
  if (homeDecks.length === 0) {
    if (!opts.allowEmpty) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "No matching cards found for this filter.",
      });
    }
    return { cardCount: 0, termIds: [] };
  }

  const deckTitleById = new Map(homeDecks.map((d) => [d.id, d.title]));
  const homeDeckIds = homeDecks.map((d) => d.id);

  const terms = await ctx.prisma.term.findMany({
    where: {
      studySetId: { in: homeDeckIds },
      ephemeral: false,
    },
    select: {
      id: true,
      studySetId: true,
      rank: true,
      word: true,
      definition: true,
      ankiNoteId: true,
      ankiTags: true,
    },
  });

  if (terms.length === 0) {
    if (!opts.allowEmpty) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "No matching cards found for this filter.",
      });
    }
    return { cardCount: 0, termIds: [] };
  }

  const termIds = terms.map((t) => t.id);
  const schedulesRaw = await ctx.prisma.ankiCardSchedule.findMany({
    where: {
      userId,
      termId: { in: termIds },
    },
  });
  const schedules = schedulesRaw.map((s) => ({ ...s }));
  const { metaByDeckId } = buildDeckCountInputs({
    decks: homeDecks.map((d) => ({
      id: d.id,
      title: d.title,
      description: d.description,
      ankiTemplate: d.ankiTemplate,
      ankiConfigPreset: d.ankiConfigPreset ?? null,
      totalOwnCards: 0,
    })),
    schedules,
    revlogs: [],
    now,
    timezoneOffsetMinutes: tzOffset,
  });
  await autoUnburyStaleSchedules({
    prisma: ctx.prisma,
    userId,
    schedules,
    metaByDeckId,
  });
  const scheduleByTermId = new Map(schedules.map((s) => [s.termId, s]));

  // Only fetch review logs if any search term mentions `rated:`
  const needsRevlogs = config.searchTerms.some((st) =>
    /\brated:/i.test(st.search),
  );
  const ratingsByTermId = new Map<
    string,
    Array<{ daysAgo: number; rating: 1 | 2 | 3 | 4 }>
  >();

  if (needsRevlogs) {
    const revlogs = await ctx.prisma.ankiReviewLog.findMany({
      where: {
        userId,
        termId: { in: termIds },
      },
      orderBy: { reviewedAt: "desc" },
    });
    for (const log of revlogs) {
      const rating = log.rating;
      if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) {
        continue;
      }
      const daysAgo = Math.max(
        0,
        Math.floor((dayStartMs - log.reviewedAt.getTime()) / DAY_MS) + 1,
      );
      const list = ratingsByTermId.get(log.termId) ?? [];
      list.push({
        daysAgo: log.reviewedAt.getTime() >= dayStartMs ? 0 : daysAgo,
        rating,
      });
      ratingsByTermId.set(log.termId, list);
    }
  }

  // Build candidate pool (always excluding suspended, buried, and cards already in a filtered deck)
  const candidates: FilteredCandidate[] = [];
  for (const term of terms) {
    const sched = scheduleByTermId.get(term.id) ?? null;
    if (sched) {
      if (sched.filteredStudySetId != null) continue;
      if (sched.queue === "Suspended" || isBuriedQueue(sched.queue)) {
        continue;
      }
    }

    const deckTitle = deckTitleById.get(term.studySetId) ?? "";
    const tags = Array.isArray(term.ankiTags)
      ? term.ankiTags.filter((t): t is string => typeof t === "string")
      : [];
    const queue: AnkiQueue = (sched?.queue as AnkiQueue) ?? "New";
    const cardType: AnkiCardType = sched ? deriveCardType(sched) : "New";
    const interval = sched?.interval ?? 0;
    const dueDaysFromToday = sched
      ? Math.floor((sched.due.getTime() - dayStartMs) / DAY_MS)
      : 0;
    const addedDaysAgo = sched?.createdAt
      ? Math.max(0, Math.floor((nowMs - sched.createdAt.getTime()) / DAY_MS))
      : 0;

    let retrievability: number | null = null;
    if (
      sched &&
      typeof sched.stability === "number" &&
      sched.stability > 0
    ) {
      const elapsedDays = sched.lastReviewedAt
        ? Math.max(0, (nowMs - sched.lastReviewedAt.getTime()) / DAY_MS)
        : Math.max(0, interval - dueDaysFromToday);
      const decay = sched.decay ?? FSRS6_DEFAULT_DECAY;
      retrievability = forgettingCurve(elapsedDays, sched.stability, decay);
    }

    const overdueDays = Math.max(0, -dueDaysFromToday);
    const relativeOverdueness =
      interval > 0 ? (interval + overdueDays) / interval : overdueDays;

    const searchable: SearchableAnkiCard = {
      deckTitle,
      tags,
      queue,
      cardType,
      interval,
      lapses: sched?.lapses ?? 0,
      easeFactor: sched?.easeFactor ?? 2500,
      reps: sched?.reps ?? 0,
      dueDaysFromToday,
      addedDaysAgo,
      frontText: stripHtmlTags(term.word),
      backText: stripHtmlTags(term.definition),
      ...(needsRevlogs
        ? { recentRatings: ratingsByTermId.get(term.id) ?? [] }
        : {}),
    };

    candidates.push({
      term,
      deckTitle,
      schedule: sched
        ? {
            id: sched.id,
            studySetId: sched.studySetId,
            queue: sched.queue as AnkiQueue,
            cardType,
            interval: sched.interval,
            easeFactor: sched.easeFactor,
            reps: sched.reps,
            lapses: sched.lapses,
            due: sched.due,
            lastReviewedAt: sched.lastReviewedAt,
            createdAt: sched.createdAt,
            stability: sched.stability,
            difficulty: sched.difficulty,
            desiredRetention: sched.desiredRetention,
            decay: sched.decay,
            homeStudySetId: sched.homeStudySetId,
            filteredStudySetId: sched.filteredStudySetId,
            originalDue: sched.originalDue,
            originalQueue: sched.originalQueue as AnkiQueue | null,
          }
        : null,
      searchable,
      retrievability,
      relativeOverdueness,
    });
  }

  // Evaluate each search term and gather unique matched cards
  const selected: FilteredCandidate[] = [];
  const selectedIds = new Set<string>();

  for (const st of config.searchTerms) {
    const ast = parseAnkiSearchQuery(st.search);
    const matching = candidates.filter(
      (c) => !selectedIds.has(c.term.id) && matchesAnkiSearchQuery(c.searchable, ast),
    );
    const sorted = sortFilteredCandidates(matching, st.order, salt);
    const taken = sorted.slice(0, st.limit);
    for (const c of taken) {
      selectedIds.add(c.term.id);
      selected.push(c);
    }
  }

  if (selected.length === 0 && !opts.allowEmpty) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No matching cards found for this filter.",
    });
  }

  // Move matched schedules into the filtered deck while preserving home deck & original scheduling fields
  const movedTermIds: string[] = [];
  for (let i = 0; i < selected.length; i++) {
    const item = selected[i]!;
    const existing = item.schedule;
    const position = -100000 + i;
    const homeDeckId =
      existing?.homeStudySetId ?? existing?.studySetId ?? item.term.studySetId;
    const originalQueue: AnkiQueue = existing?.queue ?? "New";
    const originalDue = existing?.due ?? now;
    const filteredQueue: AnkiQueue = config.reschedule
      ? originalQueue
      : "Review";

    await ctx.prisma.ankiCardSchedule.upsert({
      where: {
        userId_termId: { userId, termId: item.term.id },
      },
      create: {
        userId,
        termId: item.term.id,
        studySetId: filteredDeckId,
        homeStudySetId: homeDeckId,
        filteredStudySetId: filteredDeckId,
        filteredPosition: position,
        originalQueue,
        originalDue,
        queue: filteredQueue,
        cardType: existing?.cardType ?? "New",
        ankiNoteId: item.term.ankiNoteId ?? null,
        due: now,
      },
      update: {
        studySetId: filteredDeckId,
        homeStudySetId: homeDeckId,
        filteredStudySetId: filteredDeckId,
        filteredPosition: position,
        originalQueue,
        originalDue,
        queue: filteredQueue,
        ...(filteredQueue === "Learning" ? { due: now } : {}),
      },
    });
    movedTermIds.push(item.term.id);
  }

  return {
    cardCount: movedTermIds.length,
    termIds: movedTermIds,
  };
}

export const createFilteredDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TCreateFilteredDeckSchema;
}) => {
  const userId = ctx.session.user.id;
  const normalizedTitle = (
    normalizeDeckName(input.title) || input.title.trim()
  ).slice(0, 255);

  const config = buildFilteredConfigFromInput(input, null);
  const template = {
    ...getAnkiPreset("basic"),
    options: resolveDeckOptions(),
    filtered: config,
  };

  let studySetId: string;

  const existingDecks = await ctx.prisma.studySet.findMany({
    where: { userId, created: true },
    select: {
      id: true,
      title: true,
      tags: true,
      description: true,
      isFilteredDeck: true,
    },
  });

  const existingSameTitle = existingDecks.find(
    (d) =>
      isAnkiStudySet(d) &&
      (normalizeDeckName(d.title) || d.title.trim()) === normalizedTitle,
  );

  if (existingSameTitle) {
    if (existingSameTitle.isFilteredDeck && input.replaceExistingByTitle) {
      await emptyFilteredDeckInternal(
        ctx,
        existingSameTitle.id,
        input.timezoneOffsetMinutes,
      );
      await ctx.prisma.studySet.update({
        where: { id: existingSameTitle.id },
        data: {
          isFilteredDeck: true,
          filteredConfig: config as unknown as Prisma.InputJsonValue,
          ankiTemplate: template as unknown as Prisma.InputJsonValue,
        },
      });
      studySetId = existingSameTitle.id;
    } else {
      throw new TRPCError({
        code: "CONFLICT",
        message: `Deck "${normalizedTitle}" already exists.`,
      });
    }
  } else {
    const created = await ctx.prisma.$transaction(async (tx) => {
      const studySet = await tx.studySet.create({
        data: {
          title: normalizedTitle,
          description: `Filtered deck: ${config.searchQuery || "All cards"}`,
          userId,
          created: true,
          tags: ["anki", "anki-filtered"],
          isFilteredDeck: true,
          filteredConfig: config as unknown as Prisma.InputJsonValue,
          ankiTemplate: template as unknown as Prisma.InputJsonValue,
        },
        select: {
          id: true,
          title: true,
        },
      });

      await tx.container.create({
        data: {
          userId,
          entityId: studySet.id,
          type: "StudySet",
          viewedAt: new Date(),
        },
      });

      return studySet;
    });
    studySetId = created.id;
  }

  const built = await populateFilteredDeck(ctx, studySetId, config, {
    allowEmpty: input.allowEmpty ?? true,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  return {
    id: studySetId,
    studySetId,
    title: normalizedTitle,
    cardCount: built.cardCount,
    termIds: built.termIds,
    filteredConfig: config,
  };
};

export const rebuildFilteredDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TRebuildFilteredDeckSchema;
}) => {
  const studySet = await assertDeckOwner(ctx, input.studySetId);
  if (!studySet.isFilteredDeck) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This deck is not a filtered deck.",
    });
  }

  const existingConfig = parseStoredFilteredConfig(studySet.filteredConfig);
  const nextConfig = buildFilteredConfigFromInput(input, existingConfig);

  // Step 1: Empty current cards back to their home decks
  const emptied = await emptyFilteredDeckInternal(
    ctx,
    studySet.id,
    input.timezoneOffsetMinutes,
  );

  // Step 2: Persist any config/title updates
  const baseTemplate =
    parseAnkiDeckTemplate(studySet.ankiTemplate) ?? getAnkiPreset("basic");
  const nextTitle = input.title
    ? (normalizeDeckName(input.title) || input.title.trim()).slice(0, 255)
    : studySet.title;

  await ctx.prisma.studySet.update({
    where: { id: studySet.id },
    data: {
      title: nextTitle,
      filteredConfig: nextConfig as unknown as Prisma.InputJsonValue,
      ankiTemplate: {
        ...baseTemplate,
        filtered: nextConfig,
      } as unknown as Prisma.InputJsonValue,
    },
  });

  // Step 3: Re-gather matching cards
  const built = await populateFilteredDeck(ctx, studySet.id, nextConfig, {
    allowEmpty: input.allowEmpty ?? true,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  return {
    studySetId: studySet.id,
    title: nextTitle,
    emptiedCount: emptied.restoredCount,
    cardCount: built.cardCount,
    termIds: built.termIds,
    filteredConfig: nextConfig,
  };
};

export const emptyFilteredDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TEmptyFilteredDeckSchema;
}) => {
  const studySet = await assertDeckOwner(ctx, input.studySetId);
  if (!studySet.isFilteredDeck) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This deck is not a filtered deck.",
    });
  }

  const emptied = await emptyFilteredDeckInternal(
    ctx,
    studySet.id,
    input.timezoneOffsetMinutes,
  );

  return {
    studySetId: studySet.id,
    restoredCount: emptied.restoredCount,
    restoredTermIds: emptied.restoredTermIds,
  };
};
