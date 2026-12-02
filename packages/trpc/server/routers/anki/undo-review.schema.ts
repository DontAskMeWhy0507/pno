import { z } from "zod";

export const ZUndoAnkiReviewSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  reviewLogId: z.string().min(1),
  hadPreviousSchedule: z.boolean(),
  previousSchedule: z
    .object({
      queue: z.enum(["New", "Learning", "Review", "DayLearn", "Suspended"]),
      step: z.number().int(),
      interval: z.number().int(),
      easeFactor: z.number().int(),
      reps: z.number().int(),
      lapses: z.number().int(),
      due: z.coerce.date(),
      lastReviewedAt: z.coerce.date().nullable(),
    })
    .nullable(),
});

export type TUndoAnkiReviewSchema = z.infer<typeof ZUndoAnkiReviewSchema>;
