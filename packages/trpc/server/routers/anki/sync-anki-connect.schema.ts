import { z } from "zod";

export const ZAnkiConnectCardPayloadSchema = z.object({
  ankiCardId: z.number().int(),
  ankiNoteId: z.number().int(),
  ord: z.number().int().min(0).optional(),
  tags: z.array(z.string()).optional(),
  front: z.string(),
  back: z.string(),
  fields: z.record(z.string()).default({}),
  queue: z.number().int(),
  type: z.number().int(),
  interval: z.number().int(),
  easeFactor: z.number().int(),
  reps: z.number().int(),
  lapses: z.number().int(),
  left: z.number().int().optional(),
  due: z.number().int(),
  mod: z.number().int(),
  stability: z.number().nullable().optional(),
  difficulty: z.number().nullable().optional(),
  desiredRetention: z.number().nullable().optional(),
  decay: z.number().nullable().optional(),
  data: z.union([z.string(), z.record(z.unknown())]).nullable().optional(),
  lastReviewedAtMs: z.number().int().nullable().optional(),
  introducedToday: z.boolean().optional(),
  ratedToday: z.boolean().optional(),
});

export const ZPullFromAnkiConnectSchema = z.object({
  deckName: z.string().min(1).max(255),
  css: z.string().optional(),
  qfmt: z.string().optional(),
  afmt: z.string().optional(),
  fields: z.array(z.string()).optional(),
  isCloze: z.boolean().optional(),
  deckOptions: z.record(z.unknown()).optional(),
  ankiToday: z.number().int().nullable().optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).default(0),
  mediaBase: z.string().nullable().optional(),
  syncProgress: z.boolean().default(true),
  forceOverwriteProgress: z.boolean().default(false),
  cards: z.array(ZAnkiConnectCardPayloadSchema).max(500),
});

export const ZGetDeckSyncSnapshotSchema = z
  .object({
    studySetId: z.string().min(1).optional(),
    deckName: z.string().min(1).max(255).optional(),
  })
  .refine((val) => Boolean(val.studySetId || val.deckName), {
    message: "Either studySetId or deckName is required.",
  });

export const ZLinkAnkiConnectIdsSchema = z.object({
  studySetId: z.string().min(1),
  links: z
    .array(
      z.object({
        termId: z.string().min(1),
        ankiCardId: z.number().int(),
        ankiNoteId: z.number().int(),
        ord: z.number().int().min(0).optional(),
      }),
    )
    .max(500),
});

export type TPullFromAnkiConnectSchema = z.infer<
  typeof ZPullFromAnkiConnectSchema
>;
export type TGetDeckSyncSnapshotSchema = z.infer<
  typeof ZGetDeckSyncSnapshotSchema
>;
export type TLinkAnkiConnectIdsSchema = z.infer<
  typeof ZLinkAnkiConnectIdsSchema
>;
