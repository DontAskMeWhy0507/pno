import { z } from "zod";

export const ZBulkAnkiCardActionSchema = z.object({
  rootStudySetId: z.string().min(1),
  cards: z
    .array(
      z.object({
        termId: z.string().min(1),
        studySetId: z.string().min(1),
      }),
    )
    .min(1)
    .max(200),
  action: z.enum(["suspend", "unsuspend", "bury", "unbury", "delete", "move"]),
  targetStudySetId: z.string().min(1).optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export type TBulkAnkiCardActionSchema = z.infer<
  typeof ZBulkAnkiCardActionSchema
>;
