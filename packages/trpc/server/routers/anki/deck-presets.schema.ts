import { z } from "zod";

import { ZAnkiDeckOptionsSchema } from "./deck-mutations.schema";

export const ZListAnkiPresetsSchema = z.object({}).optional();

export const ZUpsertAnkiPresetSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Preset name is required").max(120),
  options: ZAnkiDeckOptionsSchema.partial().optional(),
  cloneFromPresetId: z.string().min(1).optional(),
  assignToStudySetId: z.string().min(1).optional(),
  isDefault: z.boolean().optional(),
});

export const ZDeleteAnkiPresetSchema = z.object({
  presetId: z.string().min(1),
});

export const ZApplyAnkiPresetToSubdecksSchema = z.object({
  studySetId: z.string().min(1),
  presetId: z.string().min(1),
  includeSelf: z.boolean().optional().default(true),
});

export type TListAnkiPresetsSchema = z.infer<typeof ZListAnkiPresetsSchema>;
export type TUpsertAnkiPresetSchema = z.infer<typeof ZUpsertAnkiPresetSchema>;
export type TDeleteAnkiPresetSchema = z.infer<typeof ZDeleteAnkiPresetSchema>;
export type TApplyAnkiPresetToSubdecksSchema = z.infer<
  typeof ZApplyAnkiPresetToSubdecksSchema
>;
