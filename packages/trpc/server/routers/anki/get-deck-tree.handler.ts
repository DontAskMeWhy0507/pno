import {
  buildAnkiDeckTree,
  compareDeckNames,
  getAncestorDeckNames,
  type AnkiDeckTreeNode,
} from "@pno/lib/src/anki/deck-tree";
import { getAnkiDayStart } from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type { TGetDeckTreeSchema } from "./get-deck-tree.schema";
import {
  fetchUserAnkiSchedulesCoalesced,
  fetchUserRecentReviewLogsCoalesced,
} from "./schedule-coalescer";
import {
  autoUnburyStaleSchedules,
  buildDeckCountInputs,
  isAnkiStudySet,
  resolveDeckOptionsForStudySet,
} from "./subtree";

export interface EnrichedAnkiDeckTreeNode extends AnkiDeckTreeNode {
  buriedCount: number;
  isFilteredDeck: boolean;
  ankiConfigPresetId: string | null;
  children: EnrichedAnkiDeckTreeNode[];
}

export const getDeckTreeHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TGetDeckTreeSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const revlogWindowStart = new Date(now.getTime() - 48 * 60 * 60 * 1000);

  const [allSets, allSchedules, recentRevlogs] = await Promise.all([
    ctx.prisma.studySet.findMany({
      where: {
        userId,
        created: true,
      },
      select: {
        id: true,
        title: true,
        description: true,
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
        _count: {
          select: {
            terms: {
              where: { ephemeral: false },
            },
          },
        },
      },
      orderBy: { savedAt: "desc" },
    }),
    fetchUserAnkiSchedulesCoalesced(ctx.prisma, userId),
    fetchUserRecentReviewLogsCoalesced(ctx.prisma, userId, revlogWindowStart),
  ]);

  const ankiSets = allSets.filter(isAnkiStudySet);
  if (ankiSets.length === 0) {
    return {
      tree: [] as EnrichedAnkiDeckTreeNode[],
      totalDecks: 0,
    };
  }

  const ankiSetIdSet = new Set(ankiSets.map((s) => s.id));
  const setById = new Map(ankiSets.map((s) => [s.id, s]));

  let minDayStart = now;
  for (const set of ankiSets) {
    const opts = resolveDeckOptionsForStudySet(set);
    const dayStart = getAnkiDayStart(
      now,
      opts.rolloverHour,
      input.timezoneOffsetMinutes,
    );
    if (dayStart < minDayStart) {
      minDayStart = dayStart;
    }
  }

  const schedules = allSchedules
    .filter((s) => ankiSetIdSet.has(s.studySetId))
    .map((s) => ({ ...s }));
  // Include schedules whose home deck is an Anki deck even while temporarily in a filtered deck
  const homeFilteredSchedules = allSchedules.filter(
    (s) =>
      s.filteredStudySetId &&
      s.homeStudySetId &&
      ankiSetIdSet.has(s.homeStudySetId) &&
      s.studySetId !== s.homeStudySetId,
  );
  const allRelevantSchedules = [...schedules, ...homeFilteredSchedules];
  const revlogs = recentRevlogs.filter(
    (r) => ankiSetIdSet.has(r.studySetId) && r.reviewedAt >= minDayStart,
  );

  // Count cards currently held in each filtered deck (via filteredStudySetId)
  const filteredCardCountsByDeckId = new Map<
    string,
    { total: number; learn: number; review: number; newCount: number }
  >();
  for (const s of allSchedules) {
    if (!s.filteredStudySetId || !ankiSetIdSet.has(s.filteredStudySetId)) {
      continue;
    }
    const bucket = filteredCardCountsByDeckId.get(s.filteredStudySetId) ?? {
      total: 0,
      learn: 0,
      review: 0,
      newCount: 0,
    };
    bucket.total += 1;
    if (
      s.queue === "Learning" ||
      s.queue === "DayLearn" ||
      s.queue === "PreviewRepeat"
    ) {
      bucket.learn += 1;
    } else if (s.queue === "New") {
      bucket.newCount += 1;
    } else if (s.queue === "Review") {
      bucket.review += 1;
    }
    filteredCardCountsByDeckId.set(s.filteredStudySetId, bucket);
  }

  const { inputs, metaByDeckId } = buildDeckCountInputs({
    decks: ankiSets.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      ankiTemplate: s.ankiTemplate,
      ankiConfigPreset: s.ankiConfigPreset ?? null,
      totalOwnCards: s.isFilteredDeck
        ? (filteredCardCountsByDeckId.get(s.id)?.total ?? 0)
        : s._count.terms,
    })),
    schedules: allRelevantSchedules,
    revlogs,
    now,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  // Persist auto-unbury for any stale buried schedules discovered across the collection
  await autoUnburyStaleSchedules({
    prisma: ctx.prisma,
    userId,
    schedules,
    metaByDeckId,
  });

  // Group inputs by root deck family so limit flags apply per root tree instead of leaking globally
  const inputsByRoot = new Map<string, typeof inputs>();
  for (const inp of inputs) {
    const rootTitle = getAncestorDeckNames(inp.title)[0] ?? inp.title;
    const list = inputsByRoot.get(rootTitle) ?? [];
    list.push(inp);
    inputsByRoot.set(rootTitle, list);
  }

  const baseTree: AnkiDeckTreeNode[] = [];
  for (const rootInputs of inputsByRoot.values()) {
    let rootIgnoreReviewLimit = false;
    let rootApplyAllParentLimits = false;
    for (const inp of rootInputs) {
      const meta = metaByDeckId.get(inp.id);
      if (meta?.options.newCardsIgnoreReviewLimit) {
        rootIgnoreReviewLimit = true;
      }
      if (meta?.options.applyAllParentLimits) {
        rootApplyAllParentLimits = true;
      }
    }
    const subRoots = buildAnkiDeckTree(rootInputs, {
      newCardsIgnoreReviewLimit: rootIgnoreReviewLimit,
      applyAllParentLimits: rootApplyAllParentLimits,
    });
    baseTree.push(...subRoots);
  }
  baseTree.sort(
    (a, b) =>
      compareDeckNames(a.shortName, b.shortName) ||
      compareDeckNames(a.title, b.title),
  );

  const enrichNode = (node: AnkiDeckTreeNode): EnrichedAnkiDeckTreeNode => {
    const children = node.children.map(enrichNode);
    const meta = metaByDeckId.get(node.id);
    const set = setById.get(node.id);
    const isFilteredDeck = Boolean(set?.isFilteredDeck);
    const ownBuried = meta?.buriedCount ?? 0;
    const childBuried = children.reduce((sum, c) => sum + c.buriedCount, 0);

    if (isFilteredDeck) {
      const fCounts = filteredCardCountsByDeckId.get(node.id) ?? {
        total: 0,
        learn: 0,
        review: 0,
        newCount: 0,
      };
      return {
        ...node,
        totalOwnCards: fCounts.total,
        totalCards: fCounts.total,
        learnCount: fCounts.learn,
        reviewCount: fCounts.review,
        newCount: fCounts.newCount,
        buriedCount: ownBuried + childBuried,
        isFilteredDeck: true,
        ankiConfigPresetId: set?.ankiConfigPresetId ?? null,
        children,
      };
    }

    return {
      ...node,
      buriedCount: ownBuried + childBuried,
      isFilteredDeck: false,
      ankiConfigPresetId: set?.ankiConfigPresetId ?? null,
      children,
    };
  };

  const tree = baseTree.map(enrichNode);

  return {
    tree,
    totalDecks: ankiSets.length,
  };
};

export default getDeckTreeHandler;
