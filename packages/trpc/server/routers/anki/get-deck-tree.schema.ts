import { z } from "zod";

export const ZGetDeckTreeSchema = z.object({
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).default(0),
});

export type TGetDeckTreeSchema = z.infer<typeof ZGetDeckTreeSchema>;
