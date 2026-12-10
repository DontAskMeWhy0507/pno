import { z } from "zod";

export const ZBrowseAnkiCardsSchema = z.object({
  studySetId: z.string().min(1),
  search: z.string().max(500).optional().default(""),
  subdeckId: z.string().optional().default("all"),
  state: z
    .enum([
      "all",
      "new",
      "learning",
      "young",
      "mature",
      "suspended",
      "buried",
      "leech",
    ])
    .optional()
    .default("all"),
  sortBy: z
    .enum([
      "order",
      "due_asc",
      "due_desc",
      "alpha_asc",
      "alpha_desc",
      "lapses_desc",
    ])
    .optional()
    .default("order"),
  page: z.number().int().min(1).optional().default(1),
  pageSize: z.number().int().min(1).max(100).optional().default(50),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
});

export type TBrowseAnkiCardsSchema = z.infer<typeof ZBrowseAnkiCardsSchema>;
