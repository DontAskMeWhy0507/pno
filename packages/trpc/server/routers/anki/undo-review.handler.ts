import type { NonNullableUserContext } from "../../lib/types";
import { assertStudySetReadable } from "./access";
import { extractTermAnkiTags } from "./subtree";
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
      const prev = input.previousSchedule;
      const restoredFields = {
        queue: prev.queue,
        ...(prev.cardType !== undefined ? { cardType: prev.cardType } : {}),
        step: prev.step,
        interval: prev.interval,
        easeFactor: prev.easeFactor,
        reps: prev.reps,
        lapses: prev.lapses,
        due: prev.due,
        lastReviewedAt: prev.lastReviewedAt,
        ...(prev.stability !== undefined ? { stability: prev.stability } : {}),
        ...(prev.difficulty !== undefined
          ? { difficulty: prev.difficulty }
          : {}),
        ...(prev.desiredRetention !== undefined
          ? { desiredRetention: prev.desiredRetention }
          : {}),
        ...(prev.decay !== undefined ? { decay: prev.decay } : {}),
        ...(prev.buriedDayKey !== undefined
          ? { buriedDayKey: prev.buriedDayKey }
          : {}),
        ...(prev.ankiNoteId !== undefined
          ? { ankiNoteId: prev.ankiNoteId }
          : {}),
        ...(prev.homeStudySetId !== undefined
          ? { homeStudySetId: prev.homeStudySetId }
          : {}),
        ...(prev.filteredStudySetId !== undefined
          ? { filteredStudySetId: prev.filteredStudySetId }
          : {}),
        ...(prev.filteredPosition !== undefined
          ? { filteredPosition: prev.filteredPosition }
          : {}),
        ...(prev.originalDue !== undefined
          ? { originalDue: prev.originalDue }
          : {}),
        ...(prev.originalQueue !== undefined
          ? { originalQueue: prev.originalQueue }
          : {}),
      };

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
          ...restoredFields,
        },
        update: {
          studySetId: prev.filteredStudySetId
            ? prev.filteredStudySetId
            : input.studySetId,
          ...restoredFields,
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

    // Remove newly added "leech" tag(s) if this review triggered leech tagging
    if (input.leechTagAdded) {
      const termIds =
        typeof input.leechTagAdded === "object" &&
        Array.isArray(input.leechTagAdded.termIds)
          ? input.leechTagAdded.termIds
          : [input.termId];

      for (const tid of termIds) {
        const termRow = await tx.term.findUnique({
          where: { id: tid },
          select: { id: true, ankiTags: true, wordRichText: true },
        });
        if (!termRow) continue;
        const currentTags = extractTermAnkiTags(
          termRow.ankiTags,
          termRow.wordRichText,
        );
        const filteredTags = currentTags.filter(
          (tag) => tag.toLowerCase() !== "leech",
        );
        if (filteredTags.length !== currentTags.length) {
          await tx.term.update({
            where: { id: tid },
            data: { ankiTags: filteredTags },
          });
        }
      }
    }

    // Restore or remove sibling schedules that were auto-buried by this review
    if (input.buriedSiblings && input.buriedSiblings.length > 0) {
      for (const sib of input.buriedSiblings) {
        if (!sib.hadPreviousSchedule) {
          await tx.ankiCardSchedule.deleteMany({
            where: {
              userId,
              termId: sib.termId,
            },
          });
        } else {
          await tx.ankiCardSchedule.updateMany({
            where: {
              userId,
              termId: sib.termId,
            },
            data: {
              queue: sib.previousQueue,
              ...(sib.previousCardType !== undefined
                ? { cardType: sib.previousCardType }
                : {}),
              buriedDayKey: sib.previousBuriedDayKey ?? null,
            },
          });
        }
      }
    }
  });

  return { success: true };
};

export default undoReviewHandler;
