import type { Prisma, PrismaClient } from "@prisma/client";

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
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
  type AnkiDeckOptions,
} from "@pno/lib/src/anki/srs";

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

export interface SubtreeDeckRow {
  id: string;
  title: string;
  description: string;
  userId: string;
  tags: Prisma.JsonValue;
  ankiTemplate: Prisma.JsonValue | null;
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
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  createdAt: Date;
  lastReviewedAt: Date | null;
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
  learnAheadCutoff: Date;
  effectiveNewLimit: number;
  effectiveReviewLimit: number;
  suspendedCount: number;
  ownNewStudiedToday: number;
  ownReviewsStudiedToday: number;
}

export function buildDeckCountInputs(params: {
  decks: Array<{
    id: string;
    title: string;
    description: string;
    ankiTemplate: unknown;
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
  const scheduleByTermId = new Map<string, DeckScheduleRow>();
  for (const s of schedules) {
    scheduleByTermId.set(s.termId, s);
    const list = schedulesBySet.get(s.studySetId) ?? [];
    list.push(s);
    schedulesBySet.set(s.studySetId, list);
  }

  const revlogsBySet = new Map<string, DeckRevlogRow[]>();
  for (const r of revlogs) {
    const list = revlogsBySet.get(r.studySetId) ?? [];
    list.push(r);
    revlogsBySet.set(r.studySetId, list);
  }

  const inputs: DeckCountInput[] = [];
  const metaByDeckId = new Map<string, DeckResolvedMeta>();

  for (const deck of decks) {
    const parsedTemplate = parseAnkiDeckTemplate(deck.ankiTemplate);
    const options = resolveDeckOptions(parsedTemplate?.options);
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
    let ownDueLearn = 0;
    let ownDueReview = 0;
    let ownNewStudiedToday = 0;
    let reviewsByScheduleToday = 0;
    let suspendedCount = 0;

    for (const s of deckSchedules) {
      if (s.createdAt >= dayStart) {
        ownNewStudiedToday += 1;
      } else if (s.lastReviewedAt && s.lastReviewedAt >= dayStart) {
        reviewsByScheduleToday += 1;
      }

      if (s.queue === "Suspended") {
        suspendedCount += 1;
        continue;
      }
      if (s.queue === "New") {
        explicitNewCount += 1;
      } else if (s.queue === "Learning") {
        if (s.due <= learnAheadCutoff) {
          ownDueLearn += 1;
        }
      } else if (s.queue === "DayLearn") {
        if (s.due <= now) {
          ownDueLearn += 1;
        }
      } else if (s.queue === "Review" && s.due <= now) {
        ownDueReview += 1;
      }
    }

    const reviewedTodayTermIds = new Set<string>();
    for (const r of deckRevlogs) {
      if (r.kind === "Review" && r.reviewedAt >= dayStart) {
        reviewedTodayTermIds.add(r.termId);
      }
    }
    const ownReviewsStudiedToday = Math.max(
      reviewsByScheduleToday,
      reviewedTodayTermIds.size,
    );

    const ownUnseenNew =
      Math.max(0, deck.totalOwnCards - deckSchedules.length) + explicitNewCount;

    metaByDeckId.set(deck.id, {
      options,
      dayKey,
      dayStart,
      learnAheadCutoff,
      effectiveNewLimit,
      effectiveReviewLimit,
      suspendedCount,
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
