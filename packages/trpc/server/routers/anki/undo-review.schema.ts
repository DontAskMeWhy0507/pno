import { z } from "zod";

const ZAnkiQueueEnum = z.enum([
  "New",
  "Learning",
  "Review",
  "DayLearn",
  "Suspended",
  "UserBuried",
  "SchedBuried",
  "PreviewRepeat",
]);

const ZAnkiCardTypeEnum = z.enum(["New", "Learning", "Review", "Relearning"]);

export const ZUndoAnkiReviewSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  reviewLogId: z.string().min(1),
  hadPreviousSchedule: z.boolean(),
  previousSchedule: z
    .object({
      queue: ZAnkiQueueEnum,
      cardType: ZAnkiCardTypeEnum.optional(),
      step: z.number().int(),
      interval: z.number().int(),
      easeFactor: z.number().int(),
      reps: z.number().int(),
      lapses: z.number().int(),
      due: z.coerce.date(),
      lastReviewedAt: z.coerce.date().nullable(),
      stability: z.number().nullable().optional(),
      difficulty: z.number().nullable().optional(),
      desiredRetention: z.number().nullable().optional(),
      decay: z.number().nullable().optional(),
      buriedDayKey: z.string().nullable().optional(),
      ankiNoteId: z.string().nullable().optional(),
      homeStudySetId: z.string().nullable().optional(),
      filteredStudySetId: z.string().nullable().optional(),
      filteredPosition: z.number().int().nullable().optional(),
      originalDue: z.coerce.date().nullable().optional(),
      originalQueue: ZAnkiQueueEnum.nullable().optional(),
    })
    .nullable(),
  leechTagAdded: z
    .union([
      z.object({
        termIds: z.array(z.string().min(1)),
      }),
      z.boolean(),
    ])
    .nullable()
    .optional(),
  buriedSiblings: z
    .array(
      z.object({
        termId: z.string().min(1),
        studySetId: z.string().min(1),
        hadPreviousSchedule: z.boolean(),
        previousQueue: ZAnkiQueueEnum,
        previousCardType: ZAnkiCardTypeEnum.optional(),
        previousBuriedDayKey: z.string().nullable().optional(),
      }),
    )
    .optional(),
});

export type TUndoAnkiReviewSchema = z.infer<typeof ZUndoAnkiReviewSchema>;
