import { restoreQueueFromType } from "@pno/lib/src/anki/burying";
import {
  foldAnkiSearchText,
  stripAnkiHtmlToPlainText,
} from "@pno/lib/src/anki/card-browser";
import { getDeckShortName } from "@pno/lib/src/anki/deck-tree";
import {
  FSRS6_DEFAULT_DECAY,
  forgettingCurve,
} from "@pno/lib/src/anki/fsrs";
import {
  matchesAnkiSearchQuery,
  parseAnkiSearchQuery,
  type AnkiSearchNode,
  type SearchableAnkiCard,
  type SearchableAnkiCardRating,
} from "@pno/lib/src/anki/search-query";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  type AnkiCardType,
  type AnkiQueue,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetRowReadable } from "./access";
import type { TBrowseAnkiCardsSchema } from "./browse-cards.schema";
import {
  extractTermAnkiTags,
  getAnkiDeckSubtree,
  inferEffectiveCardType,
  isBuriedQueue,
  resolveDeckOptionsForStudySet,
} from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

export type AnkiBrowserCardState =
  | "new"
  | "learning"
  | "young"
  | "mature"
  | "suspended"
  | "buried";

const ANKI_QUERY_OPERATOR_REGEX =
  /(^|\s)(-?(?:deck:|tag:|is:|prop:|rated:|added:)|OR\b|[()"])/i;

function isStructuredAnkiQuery(raw: string): boolean {
  return ANKI_QUERY_OPERATOR_REGEX.test(raw);
}

function getMaxRatedDays(node: AnkiSearchNode): number {
  switch (node.type) {
    case "rated":
      return node.days;
    case "and":
    case "or":
      return node.children.reduce(
        (max, child) => Math.max(max, getMaxRatedDays(child)),
        0,
      );
    case "not":
      return getMaxRatedDays(node.child);
    default:
      return 0;
  }
}

export const browseCardsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TBrowseAnkiCardsSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const tzOffset = input.timezoneOffsetMinutes ?? 0;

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
        select: { id: true, name: true, options: true },
      },
      _count: {
        select: {
          terms: { where: { ephemeral: false } },
        },
      },
    },
  });

  await assertStudySetRowReadable(ctx, studySet);

  const emptyStateCounts = {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
    buried: 0,
    leech: 0,
  };

  if (!studySet) {
    return {
      items: [],
      totalCount: 0,
      totalSubtreeCards: 0,
      page: 1,
      pageSize: input.pageSize,
      offset: input.offset ?? 0,
      limit: input.limit ?? input.pageSize,
      totalPages: 1,
      subdeckOptions: [],
      stateCounts: emptyStateCounts,
    };
  }

  const isOwner = studySet.userId === userId;
  const subtreeDecks = isOwner
    ? await getAnkiDeckSubtree(ctx.prisma, studySet)
    : [studySet];

  const allSubtreeIds = subtreeDecks.map((d) => d.id);
  const deckOrderIndex = new Map<string, number>();
  const deckMetaById = new Map<
    string,
    {
      id: string;
      title: string;
      shortName: string;
      defaultEase: number;
      rolloverHour: number;
      dayKey: string;
      dayStart: Date;
      nextDayStart: Date;
    }
  >();

  subtreeDecks.forEach((d, idx) => {
    deckOrderIndex.set(d.id, idx);
    const opts = resolveDeckOptionsForStudySet(d);
    const dayKey = getAnkiDayKey(now, opts.rolloverHour, tzOffset);
    const dayStart = getAnkiDayStart(now, opts.rolloverHour, tzOffset);
    deckMetaById.set(d.id, {
      id: d.id,
      title: d.title,
      shortName: getDeckShortName(d.title),
      defaultEase: opts.startingEaseFactor,
      rolloverHour: opts.rolloverHour,
      dayKey,
      dayStart,
      nextDayStart: new Date(dayStart.getTime() + DAY_MS),
    });
  });

  const subdeckOptions = subtreeDecks.map((d) => ({
    id: d.id,
    title: d.title,
    shortName: getDeckShortName(d.title),
    totalCards: d._count.terms,
  }));

  let queryDeckIds: string[] = allSubtreeIds;
  if (input.subdeckId === "direct") {
    queryDeckIds = [studySet.id];
  } else if (input.subdeckId && input.subdeckId !== "all") {
    queryDeckIds = deckMetaById.has(input.subdeckId) ? [input.subdeckId] : [];
  }

  const totalSubtreeCards = subtreeDecks.reduce(
    (sum, d) => sum + d._count.terms,
    0,
  );

  if (queryDeckIds.length === 0) {
    return {
      items: [],
      totalCount: 0,
      totalSubtreeCards,
      page: 1,
      pageSize: input.pageSize,
      offset: input.offset ?? 0,
      limit: input.limit ?? input.pageSize,
      totalPages: 1,
      subdeckOptions,
      stateCounts: emptyStateCounts,
    };
  }

  const rawSearch = input.search.trim();
  const needle = foldAnkiSearchText(rawSearch);
  const needsSearch = needle.length > 0;
  const useStructuredQuery = needsSearch && isStructuredAnkiQuery(rawSearch);
  const parsedQueryAst = useStructuredQuery
    ? parseAnkiSearchQuery(rawSearch)
    : null;
  const maxRatedDays = parsedQueryAst ? getMaxRatedDays(parsedQueryAst) : 0;
  const needsAlphaSort =
    input.sortBy === "alpha_asc" || input.sortBy === "alpha_desc";

  // Push plain ASCII text search down to MySQL when no structured operators and no deck shortName matches
  const canPushSearchToDb =
    needsSearch &&
    !useStructuredQuery &&
    /^[a-zA-Z0-9_-]{2,}$/.test(rawSearch) &&
    !queryDeckIds.some((id) =>
      foldAnkiSearchText(deckMetaById.get(id)?.shortName ?? "").includes(needle),
    );

  // Step 1: Lightweight scalar scan
  const [terms, schedules, ratedLogs] = await Promise.all([
    ctx.prisma.term.findMany({
      where: {
        studySetId: { in: queryDeckIds },
        ephemeral: false,
        ...(canPushSearchToDb
          ? {
              OR: [
                { word: { contains: rawSearch } },
                { definition: { contains: rawSearch } },
              ],
            }
          : {}),
      },
      orderBy: [{ rank: "asc" }],
      select: {
        id: true,
        studySetId: true,
        rank: true,
        ankiNoteId: true,
        ankiCardOrd: true,
        ankiTags: true,
        ...(needsSearch || needsAlphaSort ? { word: true } : {}),
        ...(needsSearch ? { definition: true } : {}),
      },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, studySetId: { in: queryDeckIds } },
      select: {
        termId: true,
        studySetId: true,
        queue: true,
        cardType: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        createdAt: true,
        lastReviewedAt: true,
        buriedDayKey: true,
        stability: true,
        difficulty: true,
        desiredRetention: true,
        decay: true,
      },
    }),
    maxRatedDays > 0
      ? ctx.prisma.ankiReviewLog.findMany({
          where: {
            userId,
            studySetId: { in: queryDeckIds },
            reviewedAt: {
              gte: new Date(now.getTime() - (maxRatedDays + 1) * DAY_MS),
            },
          },
          select: {
            termId: true,
            rating: true,
            reviewedAt: true,
          },
        })
      : Promise.resolve(
          [] as Array<{ termId: string; rating: number; reviewedAt: Date }>,
        ),
  ]);

  const scheduleByTermId = new Map(schedules.map((s) => [s.termId, s]));

  // Build recent ratings map when `rated:N` is used in search query
  const recentRatingsByTermId = new Map<string, SearchableAnkiCardRating[]>();
  if (ratedLogs.length > 0) {
    for (const log of ratedLogs) {
      if (log.rating < 1 || log.rating > 4) continue;
      const daysAgo = Math.max(
        0,
        Math.floor((now.getTime() - log.reviewedAt.getTime()) / DAY_MS),
      );
      const list = recentRatingsByTermId.get(log.termId) ?? [];
      list.push({
        daysAgo,
        rating: log.rating as 1 | 2 | 3 | 4,
      });
      recentRatingsByTermId.set(log.termId, list);
    }
  }

  const stateCounts = {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
    buried: 0,
    leech: 0,
  };

  type LightweightRow = {
    id: string;
    studySetId: string;
    deckTitle: string;
    deckShortName: string;
    deckIdx: number;
    rank: number;
    frontPreview: string;
    backPreview: string;
    state: AnkiBrowserCardState;
    queue: AnkiQueue;
    cardType: AnkiCardType;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date | null;
    ankiNoteId: string | null;
    ankiCardOrd: number | null;
    ankiTags: string[];
    isLeech: boolean;
    stability: number | null;
    difficulty: number | null;
    retrievability: number | null;
  };

  const searchFiltered: LightweightRow[] = [];

  for (const t of terms) {
    const deckMeta = deckMetaById.get(t.studySetId);
    const deckTitle = deckMeta?.title ?? studySet.title;
    const deckShortName =
      deckMeta?.shortName ?? getDeckShortName(studySet.title);
    const s = scheduleByTermId.get(t.id);
    const cardType: AnkiCardType = s ? inferEffectiveCardType(s) : "New";

    // Resolve effective queue (handling stale buried schedules seamlessly)
    let effectiveQueue: AnkiQueue = (s?.queue ?? "New") as AnkiQueue;
    if (s && isBuriedQueue(s.queue) && deckMeta) {
      if (s.buriedDayKey !== deckMeta.dayKey) {
        effectiveQueue = restoreQueueFromType(
          cardType,
          s.due,
          deckMeta.nextDayStart,
        );
      }
    }

    let state: AnkiBrowserCardState = "new";
    if (effectiveQueue === "Suspended") {
      state = "suspended";
    } else if (isBuriedQueue(effectiveQueue)) {
      state = "buried";
    } else if (!s || effectiveQueue === "New") {
      state = "new";
    } else if (
      effectiveQueue === "Learning" ||
      effectiveQueue === "DayLearn" ||
      effectiveQueue === "PreviewRepeat"
    ) {
      state = "learning";
    } else if (effectiveQueue === "Review" && s.interval >= 21) {
      state = "mature";
    } else {
      state = "young";
    }

    const ankiTags = extractTermAnkiTags(t.ankiTags);
    const isLeech = ankiTags.some((tag) => tag.toLowerCase() === "leech");

    const rawWord = (t as { word?: string }).word ?? "";
    const rawDefinition = (t as { definition?: string }).definition ?? "";
    const frontPreview =
      needsSearch || needsAlphaSort ? stripAnkiHtmlToPlainText(rawWord) : "";
    const backPreview = needsSearch
      ? stripAnkiHtmlToPlainText(rawDefinition)
      : "";

    if (needsSearch) {
      if (parsedQueryAst) {
        const todayStartMs = (deckMeta?.dayStart ?? now).getTime();
        const dueDaysFromToday = s
          ? Math.floor((s.due.getTime() - todayStartMs) / DAY_MS)
          : 0;
        const addedDaysAgo = s?.createdAt
          ? Math.max(
              0,
              Math.floor((now.getTime() - s.createdAt.getTime()) / DAY_MS),
            )
          : 0;

        const searchable: SearchableAnkiCard = {
          deckTitle,
          tags: ankiTags,
          queue: effectiveQueue,
          cardType,
          interval: s?.interval ?? 0,
          lapses: s?.lapses ?? 0,
          easeFactor: s?.easeFactor ?? deckMeta?.defaultEase ?? 2500,
          reps: s?.reps ?? 0,
          dueDaysFromToday,
          addedDaysAgo,
          frontText: frontPreview,
          backText: backPreview,
          recentRatings: recentRatingsByTermId.get(t.id),
        };
        if (!matchesAnkiSearchQuery(searchable, parsedQueryAst)) {
          continue;
        }
      } else {
        const hay = foldAnkiSearchText(
          `${frontPreview} ${backPreview} ${deckShortName} ${ankiTags.join(" ")}`,
        );
        if (!hay.includes(needle)) {
          continue;
        }
      }
    }

    stateCounts.all += 1;
    stateCounts[state] += 1;
    if (isLeech) {
      stateCounts.leech += 1;
    }

    if (input.state === "leech") {
      if (!isLeech) continue;
    } else if (input.state !== "all" && state !== input.state) {
      continue;
    }

    const stability =
      typeof s?.stability === "number" && Number.isFinite(s.stability)
        ? s.stability
        : null;
    const difficulty =
      typeof s?.difficulty === "number" && Number.isFinite(s.difficulty)
        ? s.difficulty
        : null;
    let retrievability: number | null = null;
    if (stability != null && stability > 0) {
      const decay =
        typeof s?.decay === "number" &&
        Number.isFinite(s.decay) &&
        s.decay > 0
          ? s.decay
          : FSRS6_DEFAULT_DECAY;
      const elapsedDays = s?.lastReviewedAt
        ? Math.max(0, (now.getTime() - s.lastReviewedAt.getTime()) / DAY_MS)
        : 0;
      retrievability = forgettingCurve(elapsedDays, stability, decay);
    }

    searchFiltered.push({
      id: t.id,
      studySetId: t.studySetId,
      deckTitle,
      deckShortName,
      deckIdx: deckOrderIndex.get(t.studySetId) ?? 0,
      rank: t.rank,
      frontPreview: frontPreview || "(Card)",
      backPreview,
      state,
      queue: effectiveQueue,
      cardType,
      interval: s?.interval ?? 0,
      easeFactor: s?.easeFactor ?? deckMeta?.defaultEase ?? 2500,
      reps: s?.reps ?? 0,
      lapses: s?.lapses ?? 0,
      due: s && effectiveQueue !== "New" ? s.due : null,
      ankiNoteId: t.ankiNoteId ?? null,
      ankiCardOrd: t.ankiCardOrd ?? null,
      ankiTags,
      isLeech,
      stability,
      difficulty,
      retrievability,
    });
  }

  searchFiltered.sort((a, b) => {
    switch (input.sortBy) {
      case "alpha_asc":
        return (
          a.frontPreview.localeCompare(b.frontPreview, undefined, {
            sensitivity: "base",
          }) || a.rank - b.rank
        );
      case "alpha_desc":
        return (
          b.frontPreview.localeCompare(a.frontPreview, undefined, {
            sensitivity: "base",
          }) || a.rank - b.rank
        );
      case "due_asc": {
        const rankTier = (r: LightweightRow) =>
          r.due && r.state !== "suspended" && r.state !== "buried"
            ? 0
            : r.state === "new"
              ? 1
              : 2;
        const tierDiff = rankTier(a) - rankTier(b);
        if (tierDiff !== 0) return tierDiff;
        if (a.due && b.due) return a.due.getTime() - b.due.getTime();
        return a.deckIdx - b.deckIdx || a.rank - b.rank;
      }
      case "due_desc": {
        const rankTier = (r: LightweightRow) =>
          r.due && r.state !== "suspended" && r.state !== "buried"
            ? 0
            : r.state === "new"
              ? 1
              : 2;
        const tierDiff = rankTier(a) - rankTier(b);
        if (tierDiff !== 0) return tierDiff;
        if (a.due && b.due) return b.due.getTime() - a.due.getTime();
        return a.deckIdx - b.deckIdx || a.rank - b.rank;
      }
      case "lapses_desc":
        return (
          b.lapses - a.lapses ||
          b.reps - a.reps ||
          a.deckIdx - b.deckIdx ||
          a.rank - b.rank
        );
      case "order":
      default:
        return a.deckIdx - b.deckIdx || a.rank - b.rank;
    }
  });

  const totalCount = searchFiltered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / input.pageSize));
  const sliceLimit = input.limit ?? input.pageSize;
  const start =
    typeof input.offset === "number"
      ? input.offset
      : (Math.min(Math.max(1, input.page), totalPages) - 1) * input.pageSize;
  const safePage =
    typeof input.offset === "number"
      ? Math.min(Math.floor(input.offset / input.pageSize) + 1, totalPages)
      : Math.min(Math.max(1, input.page), totalPages);
  const paged = searchFiltered.slice(start, start + sliceLimit);

  // Step 2: Fetch full content & strip HTML ONLY for the sliced page items
  const pagedIds = paged.map((r) => r.id);
  const fullTerms =
    pagedIds.length > 0
      ? await ctx.prisma.term.findMany({
          where: { id: { in: pagedIds } },
          select: {
            id: true,
            word: true,
            definition: true,
            wordRichText: true,
            assetUrl: true,
            ankiTags: true,
          },
        })
      : [];
  const fullById = new Map(fullTerms.map((t) => [t.id, t]));

  const items = paged.map(({ deckIdx: _deckIdx, ...rest }) => {
    const full = fullById.get(rest.id);
    const word = full?.word ?? "";
    const definition = full?.definition ?? "";
    const frontPreview =
      needsSearch || needsAlphaSort
        ? rest.frontPreview
        : stripAnkiHtmlToPlainText(word) || "(Card)";
    const backPreview = needsSearch
      ? rest.backPreview
      : stripAnkiHtmlToPlainText(definition);
    const resolvedTags =
      rest.ankiTags.length > 0
        ? rest.ankiTags
        : extractTermAnkiTags(full?.ankiTags, full?.wordRichText);

    return {
      ...rest,
      ankiTags: resolvedTags,
      word,
      definition,
      wordRichText: full?.wordRichText ?? null,
      assetUrl: full?.assetUrl ?? null,
      frontPreview,
      backPreview,
    };
  });

  return {
    items,
    totalCount,
    totalSubtreeCards,
    page: safePage,
    pageSize: input.pageSize,
    offset: start,
    limit: sliceLimit,
    totalPages,
    subdeckOptions,
    stateCounts,
  };
};

export default browseCardsHandler;
