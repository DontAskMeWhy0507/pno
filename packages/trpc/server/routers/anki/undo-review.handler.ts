import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetReadable } from "./access";
import type { TUndoAnkiReviewSchema } from "./undo-review.schema";

export const undoReviewHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUndoAnkiReviewSchema;
}) => {
  const userId = ctx.session.user.id;
  await assertStudySetReadable(ctx, input.studySetId);

  await ctx.prisma.$transaction(async (tx) => {
    await tx.ankiReviewLog.deleteMany({
      where: {
        id: input.reviewLogId,
        userId,
        termId: input.termId,
      },
    });

    if (input.hadPreviousSchedule && input.previousSchedule) {
      await tx.ankiCardSchedule.upsert({
        where: {
          userId_termId: {
            userId,
            termId: input.termId,
          },
        },
        create: {
          userId,
          termId: input.termId,
          studySetId: input.studySetId,
          queue: input.previousSchedule.queue,
          step: input.previousSchedule.step,
          interval: input.previousSchedule.interval,
          easeFactor: input.previousSchedule.easeFactor,
          reps: input.previousSchedule.reps,
          lapses: input.previousSchedule.lapses,
          due: input.previousSchedule.due,
          lastReviewedAt: input.previousSchedule.lastReviewedAt,
        },
        update: {
          queue: input.previousSchedule.queue,
          step: input.previousSchedule.step,
          interval: input.previousSchedule.interval,
          easeFactor: input.previousSchedule.easeFactor,
          reps: input.previousSchedule.reps,
          lapses: input.previousSchedule.lapses,
          due: input.previousSchedule.due,
          lastReviewedAt: input.previousSchedule.lastReviewedAt,
        },
      });
    } else {
      await tx.ankiCardSchedule.deleteMany({
        where: {
          userId,
          termId: input.termId,
        },
      });
    }
  });

  return { success: true };
};

export default undoReviewHandler;
