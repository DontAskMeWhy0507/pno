import {
  foldAnkiSearchText,
  stripAnkiHtmlToPlainText,
} from "@pno/lib/src/anki/card-browser";
import { getDeckShortName } from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { resolveDeckOptions } from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetReadable } from "./access";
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
          terms: { where: { ephemeral: false } },
        },
      },
    },
  });

  if (!studySet) {
    return {
      items: [],
      totalCount: 0,
      totalSubtreeCards: 0,
      page: 1,
      pageSize: input.pageSize,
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

  const [terms, schedules] = await Promise.all([
    ctx.prisma.term.findMany({
      where: { studySetId: { in: queryDeckIds }, ephemeral: false },
      orderBy: [{ rank: "asc" }],
      select: {
        id: true,
        studySetId: true,
        rank: true,
        word: true,
        definition: true,
        wordRichText: true,
        assetUrl: true,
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
  const needle = foldAnkiSearchText(input.search.trim());

  const stateCounts = {
    all: 0,
    new: 0,
    learning: 0,
    young: 0,
    mature: 0,
    suspended: 0,
  };

  type EnrichedRow = {
    id: string;
    studySetId: string;
    deckTitle: string;
    deckShortName: string;
    deckIdx: number;
    rank: number;
    word: string;
    definition: string;
    wordRichText: unknown;
    assetUrl: string | null;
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

  const searchFiltered: EnrichedRow[] = [];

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

    const frontPreview = stripAnkiHtmlToPlainText(t.word);
    const backPreview = stripAnkiHtmlToPlainText(t.definition);

    if (needle) {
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
      word: t.word,
      definition: t.definition,
      wordRichText: t.wordRichText,
      assetUrl: t.assetUrl,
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
        const rankTier = (r: EnrichedRow) =>
          r.due && r.state !== "suspended" ? 0 : r.state === "new" ? 1 : 2;
        const tierDiff = rankTier(a) - rankTier(b);
        if (tierDiff !== 0) return tierDiff;
        if (a.due && b.due) return a.due.getTime() - b.due.getTime();
        return a.deckIdx - b.deckIdx || a.rank - b.rank;
      }
      case "due_desc": {
        const rankTier = (r: EnrichedRow) =>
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
  const safePage = Math.min(Math.max(1, input.page), totalPages);
  const start = (safePage - 1) * input.pageSize;
  const items = searchFiltered
    .slice(start, start + input.pageSize)
    .map(({ deckIdx: _deckIdx, ...rest }) => rest);

  return {
    items,
    totalCount,
    totalSubtreeCards,
    page: safePage,
    pageSize: input.pageSize,
    totalPages,
    subdeckOptions,
    stateCounts,
  };
};

export default browseCardsHandler;
