import { TRPCError } from "@trpc/server";

import type { NonNullableUserContext } from "../../lib/types";
import type { TBulkAnkiCardActionSchema } from "./bulk-card-action.schema";
import { assertDeckOwner } from "./deck-mutations.handler";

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
    select: { id: true },
  });
  if (ownedSets.length !== uniqueSetIds.length) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to modify one or more selected cards.",
    });
  }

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
    const chunkSize = 25;
    for (let i = 0; i < input.cards.length; i += chunkSize) {
      const chunk = input.cards.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map((c) =>
          ctx.prisma.ankiCardSchedule.upsert({
            where: {
              userId_termId: { userId, termId: c.termId },
            },
            create: {
              userId,
              termId: c.termId,
              studySetId: c.studySetId,
              queue: "Suspended",
              due: now,
            },
            update: {
              queue: "Suspended",
            },
          }),
        ),
      );
    }
    return { updatedCount: input.cards.length };
  }

  if (input.action === "unsuspend") {
    const [r1, r2, r3] = await Promise.all([
      ctx.prisma.ankiCardSchedule.updateMany({
        where: {
          userId,
          termId: { in: termIds },
          queue: "Suspended",
          interval: { gte: 1 },
        },
        data: { queue: "Review" },
      }),
      ctx.prisma.ankiCardSchedule.updateMany({
        where: {
          userId,
          termId: { in: termIds },
          queue: "Suspended",
          interval: { lt: 1 },
          reps: { gt: 0 },
        },
        data: { queue: "Learning" },
      }),
      ctx.prisma.ankiCardSchedule.updateMany({
        where: {
          userId,
          termId: { in: termIds },
          queue: "Suspended",
          reps: 0,
        },
        data: { queue: "New" },
      }),
    ]);
    return { updatedCount: r1.count + r2.count + r3.count };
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
