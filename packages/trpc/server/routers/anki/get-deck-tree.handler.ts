import { buildAnkiDeckTree } from "@pno/lib/src/anki/deck-tree";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import { getAnkiDayStart, resolveDeckOptions } from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type { TGetDeckTreeSchema } from "./get-deck-tree.schema";
import { buildDeckCountInputs, isAnkiStudySet } from "./subtree";

export const getDeckTreeHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TGetDeckTreeSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();

  const allSets = await ctx.prisma.studySet.findMany({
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
      _count: {
        select: {
          terms: {
            where: { ephemeral: false },
          },
        },
      },
    },
    orderBy: { savedAt: "desc" },
  });

  const ankiSets = allSets.filter(isAnkiStudySet);
  if (ankiSets.length === 0) {
    return {
      tree: [],
      totalDecks: 0,
    };
  }

  const ankiSetIds = ankiSets.map((s) => s.id);
  let minDayStart = now;
  for (const set of ankiSets) {
    const parsed = parseAnkiDeckTemplate(set.ankiTemplate);
    const opts = resolveDeckOptions(parsed?.options);
    const dayStart = getAnkiDayStart(
      now,
      opts.rolloverHour,
      input.timezoneOffsetMinutes,
    );
    if (dayStart < minDayStart) {
      minDayStart = dayStart;
    }
  }

  const [schedules, revlogs] = await Promise.all([
    ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        studySetId: { in: ankiSetIds },
      },
      select: {
        studySetId: true,
        termId: true,
        queue: true,
        step: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        createdAt: true,
        lastReviewedAt: true,
      },
    }),
    ctx.prisma.ankiReviewLog.findMany({
      where: {
        userId,
        studySetId: { in: ankiSetIds },
        kind: "Review",
        reviewedAt: { gte: minDayStart },
      },
      select: {
        studySetId: true,
        termId: true,
        kind: true,
        reviewedAt: true,
      },
    }),
  ]);

  const { inputs } = buildDeckCountInputs({
    decks: ankiSets.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      ankiTemplate: s.ankiTemplate,
      totalOwnCards: s._count.terms,
    })),
    schedules,
    revlogs,
    now,
    timezoneOffsetMinutes: input.timezoneOffsetMinutes,
  });

  const tree = buildAnkiDeckTree(inputs);

  return {
    tree,
    totalDecks: ankiSets.length,
  };
};

export default getDeckTreeHandler;
