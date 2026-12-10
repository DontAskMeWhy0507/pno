import { z } from "zod";

export const ZFilteredSearchOrderSchema = z.enum([
  "oldest_reviewed",
  "random",
  "intervals_asc",
  "intervals_desc",
  "lapses_desc",
  "added",
  "reverse_added",
  "due",
  "retrievability_asc",
  "retrievability_desc",
  "relative_overdueness",
]);

export const ZFilteredSearchTermSchema = z.object({
  search: z.string().max(1000).default(""),
  limit: z.number().int().min(1).max(99999).default(100),
  order: ZFilteredSearchOrderSchema.default("due"),
});

export const ZCreateFilteredDeckSchema = z.object({
  title: z.string().trim().min(1).max(255).default("Custom Study Session"),
  searchQuery: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(99999).optional(),
  order: ZFilteredSearchOrderSchema.optional(),
  searchTerms: z.array(ZFilteredSearchTermSchema).min(1).max(2).optional(),
  reschedule: z.boolean().default(true),
  customSteps: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12)
    .optional(),
  customStepsMinutes: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12)
    .optional(),
  previewAgainSecs: z.number().int().min(1).max(86400).optional().default(60),
  previewHardSecs: z.number().int().min(1).max(86400).optional().default(600),
  previewGoodSecs: z.number().int().min(0).max(86400).optional().default(0),
  allowEmpty: z.boolean().optional().default(true),
  replaceExistingByTitle: z.boolean().optional().default(false),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZRebuildFilteredDeckSchema = z.object({
  studySetId: z.string().min(1),
  title: z.string().trim().min(1).max(255).optional(),
  searchQuery: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(99999).optional(),
  order: ZFilteredSearchOrderSchema.optional(),
  searchTerms: z.array(ZFilteredSearchTermSchema).min(1).max(2).optional(),
  reschedule: z.boolean().optional(),
  customSteps: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12)
    .optional(),
  customStepsMinutes: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12)
    .optional(),
  previewAgainSecs: z.number().int().min(1).max(86400).optional(),
  previewHardSecs: z.number().int().min(1).max(86400).optional(),
  previewGoodSecs: z.number().int().min(0).max(86400).optional(),
  allowEmpty: z.boolean().optional().default(true),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZEmptyFilteredDeckSchema = z.object({
  studySetId: z.string().min(1),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export type TFilteredSearchOrder = z.infer<typeof ZFilteredSearchOrderSchema>;
export type TFilteredSearchTerm = z.infer<typeof ZFilteredSearchTermSchema>;
export type TCreateFilteredDeckSchema = z.infer<
  typeof ZCreateFilteredDeckSchema
>;
export type TRebuildFilteredDeckSchema = z.infer<
  typeof ZRebuildFilteredDeckSchema
>;
export type TEmptyFilteredDeckSchema = z.infer<typeof ZEmptyFilteredDeckSchema>;
