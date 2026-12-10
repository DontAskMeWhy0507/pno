import { z } from "zod";

const ZFsrsWeightsArraySchema = z
  .array(z.number().finite())
  .refine(
    (arr) =>
      arr.length === 0 ||
      arr.length === 17 ||
      arr.length === 19 ||
      arr.length === 21,
    {
      message: "FSRS weights must contain 0, 17, 19, or 21 numbers.",
    },
  );

export const ZEvaluateFsrsSchema = z.object({
  studySetId: z.string().min(1),
  weights: ZFsrsWeightsArraySchema.optional(),
  ignoreRevlogsBefore: z.string().max(32).nullable().optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZOptimizeFsrsSchema = z.object({
  studySetId: z.string().min(1),
  ignoreRevlogsBefore: z.string().max(32).nullable().optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  enableShortTerm: z.boolean().optional(),
  maxIterations: z.number().int().min(10).max(500).optional(),
});

export const ZRescheduleFsrsSchema = z.object({
  studySetId: z.string().min(1),
  rescheduleCards: z.boolean().optional().default(false),
  weights: ZFsrsWeightsArraySchema.optional(),
  desiredRetention: z.number().min(0.7).max(0.99).optional(),
  historicalRetention: z.number().min(0.7).max(0.99).optional(),
  ignoreRevlogsBefore: z.string().max(32).nullable().optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export type TEvaluateFsrsSchema = z.infer<typeof ZEvaluateFsrsSchema>;
export type TOptimizeFsrsSchema = z.infer<typeof ZOptimizeFsrsSchema>;
export type TRescheduleFsrsSchema = z.infer<typeof ZRescheduleFsrsSchema>;
