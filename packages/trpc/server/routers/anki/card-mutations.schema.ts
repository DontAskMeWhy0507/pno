import { z } from "zod";

const ZCardPayloadShape = {
  frontHtml: z.string().max(32000).optional(),
  backHtml: z.string().max(32000).optional(),
  ankiFields: z.record(z.string().max(16000)).optional(),
  clozeOrdinal: z.number().int().min(1).max(50).optional(),
  assetUrl: z.string().max(255).nullable().optional(),
};

export const ZAddAnkiCardSchema = z.object({
  studySetId: z.string().min(1),
  ...ZCardPayloadShape,
});

export const ZUpdateAnkiCardSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  ...ZCardPayloadShape,
});

export const ZDeleteAnkiCardSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
});

export const ZSetCardSuspendedSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  suspended: z.boolean(),
  scope: z.enum(["card", "note"]).optional().default("card"),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZSuspendAnkiCardsSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  suspended: z.boolean().optional().default(true),
  scope: z.enum(["card", "note"]).optional().default("card"),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZBuryAnkiCardsSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  scope: z.enum(["card", "note"]).optional().default("card"),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZUnburyAnkiDeckSchema = z.object({
  studySetId: z.string().min(1),
  mode: z.enum(["all", "user", "sched"]).optional().default("all"),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export const ZGetAnkiCardInfoSchema = z.object({
  studySetId: z.string().min(1),
  termId: z.string().min(1),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export type TAddAnkiCardSchema = z.infer<typeof ZAddAnkiCardSchema>;
export type TUpdateAnkiCardSchema = z.infer<typeof ZUpdateAnkiCardSchema>;
export type TDeleteAnkiCardSchema = z.infer<typeof ZDeleteAnkiCardSchema>;
export type TSetCardSuspendedSchema = z.infer<typeof ZSetCardSuspendedSchema>;
export type TSuspendAnkiCardsSchema = z.infer<typeof ZSuspendAnkiCardsSchema>;
export type TBuryAnkiCardsSchema = z.infer<typeof ZBuryAnkiCardsSchema>;
export type TUnburyAnkiDeckSchema = z.infer<typeof ZUnburyAnkiDeckSchema>;
export type TGetAnkiCardInfoSchema = z.infer<typeof ZGetAnkiCardInfoSchema>;
