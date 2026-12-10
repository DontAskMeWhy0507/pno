import { TRPCError } from "@trpc/server";

import {
  type AnkiCardType,
  restoreQueueFromType,
} from "@pno/lib/src/anki/burying";
import { parseAnkiDeckTemplate } from "@pno/lib/src/anki/presets";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type { TBulkAnkiCardActionSchema } from "./bulk-card-action.schema";
import { assertDeckOwner } from "./deck-mutations.handler";

const DAY_MS = 24 * 60 * 60 * 1000;

function deriveEffectiveCardType(schedule: {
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

export const bulkCardActionHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TBulkAnkiCardActionSchema;
}) => {
  const userId = ctx.session.user.id;
  await assertDeckOwner(ctx, input.rootStudySetId);

  const uniqueSetIds = Array.from(
    new Set(input.cards.map((c) => c.studySetId)),
  );

  const ownedSets = await ctx.prisma.studySet.findMany({
    where: {
      id: { in: uniqueSetIds },
      userId,
    },
    select: { id: true, ankiTemplate: true },
  });
  if (ownedSets.length !== uniqueSetIds.length) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to modify one or more selected cards.",
    });
  }

  const optionsByDeckId = new Map(
    ownedSets.map((s) => {
      const parsed = parseAnkiDeckTemplate(s.ankiTemplate);
      return [s.id, resolveDeckOptions(parsed?.options)] as const;
    }),
  );

  if (input.action === "move") {
    if (!input.targetStudySetId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Target deck is required for move action.",
      });
    }
    await assertDeckOwner(ctx, input.targetStudySetId);
  }

  const now = new Date();
  const termIds = Array.from(new Set(input.cards.map((c) => c.termId)));

  if (input.action === "suspend") {
    const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, termId: { in: termIds } },
    });
    const existingByTermId = new Map(
      existingSchedules.map((s) => [s.termId, s]),
    );
    const chunkSize = 25;
    for (let i = 0; i < input.cards.length; i += chunkSize) {
      const chunk = input.cards.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map((c) => {
          const existing = existingByTermId.get(c.termId);
          const effectiveCardType = existing
            ? deriveEffectiveCardType(existing)
            : "New";
          return ctx.prisma.ankiCardSchedule.upsert({
            where: {
              userId_termId: { userId, termId: c.termId },
            },
            create: {
              userId,
              termId: c.termId,
              studySetId: c.studySetId,
              queue: "Suspended",
              cardType: "New",
              buriedDayKey: null,
              due: now,
            },
            update: {
              queue: "Suspended",
              cardType: effectiveCardType,
              buriedDayKey: null,
            },
          });
        }),
      );
    }
    return { updatedCount: input.cards.length };
  }

  if (input.action === "unsuspend") {
    const suspendedSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        termId: { in: termIds },
        queue: "Suspended",
      },
    });

    const chunkSize = 25;
    for (let i = 0; i < suspendedSchedules.length; i += chunkSize) {
      const chunk = suspendedSchedules.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map((s) => {
          const opts = optionsByDeckId.get(s.studySetId);
          const nextDayStart = new Date(
            getAnkiDayStart(
              now,
              opts?.rolloverHour,
              input.timezoneOffsetMinutes,
            ).getTime() + DAY_MS,
          );
          const effectiveCardType = deriveEffectiveCardType(s);
          const restoredQueue = restoreQueueFromType(
            effectiveCardType,
            s.due,
            nextDayStart,
          );
          return ctx.prisma.ankiCardSchedule.update({
            where: { userId_termId: { userId, termId: s.termId } },
            data: {
              queue: restoredQueue,
              cardType: effectiveCardType,
              buriedDayKey: null,
            },
          });
        }),
      );
    }
    return { updatedCount: suspendedSchedules.length };
  }

  if (input.action === "bury") {
    const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, termId: { in: termIds } },
    });
    const existingByTermId = new Map(
      existingSchedules.map((s) => [s.termId, s]),
    );

    let updatedCount = 0;
    const chunkSize = 25;
    for (let i = 0; i < input.cards.length; i += chunkSize) {
      const chunk = input.cards.slice(i, i + chunkSize);
      const results = await Promise.all(
        chunk.map(async (c) => {
          const existing = existingByTermId.get(c.termId);
          if (existing?.queue === "Suspended") {
            return false;
          }
          const opts = optionsByDeckId.get(c.studySetId);
          const todayDayKey = getAnkiDayKey(
            now,
            opts?.rolloverHour,
            input.timezoneOffsetMinutes,
          );
          const effectiveCardType = existing
            ? deriveEffectiveCardType(existing)
            : "New";
          await ctx.prisma.ankiCardSchedule.upsert({
            where: {
              userId_termId: { userId, termId: c.termId },
            },
            create: {
              userId,
              termId: c.termId,
              studySetId: c.studySetId,
              queue: "UserBuried",
              cardType: "New",
              buriedDayKey: todayDayKey,
              due: now,
            },
            update: {
              queue: "UserBuried",
              cardType: effectiveCardType,
              buriedDayKey: todayDayKey,
            },
          });
          return true;
        }),
      );
      updatedCount += results.filter(Boolean).length;
    }
    return { updatedCount };
  }

  if (input.action === "unbury") {
    const buriedSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId,
        termId: { in: termIds },
        queue: { in: ["UserBuried", "SchedBuried"] },
      },
    });

    const chunkSize = 25;
    for (let i = 0; i < buriedSchedules.length; i += chunkSize) {
      const chunk = buriedSchedules.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map((s) => {
          const opts = optionsByDeckId.get(s.studySetId);
          const nextDayStart = new Date(
            getAnkiDayStart(
              now,
              opts?.rolloverHour,
              input.timezoneOffsetMinutes,
            ).getTime() + DAY_MS,
          );
          const effectiveCardType = deriveEffectiveCardType(s);
          const restoredQueue = restoreQueueFromType(
            effectiveCardType,
            s.due,
            nextDayStart,
          );
          return ctx.prisma.ankiCardSchedule.update({
            where: { userId_termId: { userId, termId: s.termId } },
            data: {
              queue: restoredQueue,
              cardType: effectiveCardType,
              buriedDayKey: null,
            },
          });
        }),
      );
    }
    return { updatedCount: buriedSchedules.length };
  }

  if (input.action === "delete") {
    const res = await ctx.prisma.term.deleteMany({
      where: {
        id: { in: termIds },
        studySetId: { in: uniqueSetIds },
      },
    });
    return { updatedCount: res.count };
  }

  // action === "move"
  const targetStudySetId = input.targetStudySetId!;
  const cardsToMove = input.cards.filter(
    (c) => c.studySetId !== targetStudySetId,
  );
  if (cardsToMove.length === 0) {
    return { updatedCount: 0 };
  }

  const maxRankRow = await ctx.prisma.term.aggregate({
    where: { studySetId: targetStudySetId, ephemeral: false },
    _max: { rank: true },
  });
  let nextRank = (maxRankRow._max.rank ?? -1) + 1;
  const movedTermIds = cardsToMove.map((c) => c.termId);

  await ctx.prisma.$transaction(
    async (tx) => {
      for (const c of cardsToMove) {
        await tx.term.updateMany({
          where: { id: c.termId, studySetId: c.studySetId },
          data: {
            studySetId: targetStudySetId,
            rank: nextRank++,
          },
        });
      }

      await Promise.all([
        tx.ankiCardSchedule.updateMany({
          where: { userId, termId: { in: movedTermIds } },
          data: { studySetId: targetStudySetId },
        }),
        tx.ankiReviewLog.updateMany({
          where: { userId, termId: { in: movedTermIds } },
          data: { studySetId: targetStudySetId },
        }),
      ]);
    },
    { timeout: 15000 },
  );

  return { updatedCount: cardsToMove.length };
};

export default bulkCardActionHandler;
