import {
  foldAnkiSearchText,
  stripAnkiHtmlToPlainText,
} from "@pno/lib/src/anki/card-browser";
import { getDeckShortName } from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { resolveDeckOptions } from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetRowReadable } from "./access";
import type { TBrowseAnkiCardsSchema } from "./browse-cards.schema";
import { getAnkiDeckSubtree } from "./subtree";

export type AnkiBrowserCardState =
  | "new"
  | "learning"
  | "young"
  | "mature"
  | "suspended";

export const browseCardsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TBrowseAnkiCardsSchema;
}) => {
  const userId = ctx.session.user.id;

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
      _count: {
        select: {
          terms: { where: { ephemeral: false } },
        },
      },
    },
  });

  await assertStudySetRowReadable(ctx, studySet);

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
      stateCounts: {
        all: 0,
        new: 0,
        learning: 0,
        young: 0,
        mature: 0,
        suspended: 0,
      },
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
    { id: string; title: string; shortName: string; defaultEase: number }
  >();

  subtreeDecks.forEach((d, idx) => {
    deckOrderIndex.set(d.id, idx);
    const parsedTmpl = parseAnkiDeckTemplate(d.ankiTemplate);
    const opts = resolveDeckOptions(parsedTmpl?.options);
    deckMetaById.set(d.id, {
      id: d.id,
      title: d.title,
      shortName: getDeckShortName(d.title),
      defaultEase: opts.startingEaseFactor,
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
      stateCounts: {
        all: 0,
        new: 0,
        learning: 0,
        young: 0,
        mature: 0,
        suspended: 0,
      },
    };
  }

  const rawSearch = input.search.trim();
  const needle = foldAnkiSearchText(rawSearch);
  const needsSearch = needle.length > 0;
  const needsAlphaSort =
    input.sortBy === "alpha_asc" || input.sortBy === "alpha_desc";

  // Push ASCII text search down to MySQL when no deck shortName matches,
  // avoiding transferring thousands of HTML blobs over the wire.
  const canPushSearchToDb =
    needsSearch &&
    /^[a-zA-Z0-9_-]{2,}$/.test(rawSearch) &&
    !queryDeckIds.some((id) =>
      foldAnkiSearchText(deckMetaById.get(id)?.shortName ?? "").includes(needle),
    );

  // Step 1: Lightweight scalar scan (avoid wordRichText/assetUrl and avoid HTML-stripping unless searching/alpha-sorting)
  const [terms, schedules] = await Promise.all([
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
        ...(needsSearch || needsAlphaSort ? { word: true } : {}),
        ...(needsSearch ? { definition: true } : {}),
      },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, studySetId: { in: queryDeckIds } },
      select: {
        termId: true,
        queue: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
      },
    }),
  ]);

  const scheduleByTermId = new Map(schedules.map((s) => [s.termId, s]));

  const stateCounts = {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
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
    queue: string;
    interval: number;
    easeFactor: number;
    reps: number;
    lapses: number;
    due: Date | null;
  };

  const searchFiltered: LightweightRow[] = [];

  for (const t of terms) {
    const deckMeta = deckMetaById.get(t.studySetId);
    const deckTitle = deckMeta?.title ?? studySet.title;
    const deckShortName =
      deckMeta?.shortName ?? getDeckShortName(studySet.title);
    const s = scheduleByTermId.get(t.id);

    let state: AnkiBrowserCardState = "new";
    if (s?.queue === "Suspended") {
      state = "suspended";
    } else if (!s || s.queue === "New") {
      state = "new";
    } else if (s.queue === "Learning" || s.queue === "DayLearn") {
      state = "learning";
    } else if (s.queue === "Review" && s.interval >= 21) {
      state = "mature";
    } else {
      state = "young";
    }

    const rawWord = (t as { word?: string }).word ?? "";
    const rawDefinition = (t as { definition?: string }).definition ?? "";
    const frontPreview =
      needsSearch || needsAlphaSort ? stripAnkiHtmlToPlainText(rawWord) : "";
    const backPreview = needsSearch
      ? stripAnkiHtmlToPlainText(rawDefinition)
      : "";

    if (needsSearch) {
      const hay = foldAnkiSearchText(
        `${frontPreview} ${backPreview} ${deckShortName}`,
      );
      if (!hay.includes(needle)) {
        continue;
      }
    }

    stateCounts.all += 1;
    stateCounts[state] += 1;

    if (input.state !== "all" && state !== input.state) {
      continue;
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
      queue: s?.queue ?? "New",
      interval: s?.interval ?? 0,
      easeFactor: s?.easeFactor ?? deckMeta?.defaultEase ?? 2500,
      reps: s?.reps ?? 0,
      lapses: s?.lapses ?? 0,
      due: s && s.queue !== "New" ? s.due : null,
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
          r.due && r.state !== "suspended" ? 0 : r.state === "new" ? 1 : 2;
        const tierDiff = rankTier(a) - rankTier(b);
        if (tierDiff !== 0) return tierDiff;
        if (a.due && b.due) return a.due.getTime() - b.due.getTime();
        return a.deckIdx - b.deckIdx || a.rank - b.rank;
      }
      case "due_desc": {
        const rankTier = (r: LightweightRow) =>
          r.due && r.state !== "suspended" ? 0 : r.state === "new" ? 1 : 2;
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

  // Step 2: Fetch full content & strip HTML ONLY for the <= 15 sliced items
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

    return {
      ...rest,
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
