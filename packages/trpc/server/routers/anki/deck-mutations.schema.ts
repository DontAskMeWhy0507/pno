import { z } from "zod";

export const ZAnkiDeckOptionsSchema = z.object({
  // Daily Limits
  newCardsPerDay: z.number().int().min(0).max(9999),
  maxReviewsPerDay: z.number().int().min(0).max(9999),
  newCardsIgnoreReviewLimit: z.boolean(),
  applyAllParentLimits: z.boolean(),
  // New Cards
  learningStepsMinutes: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12),
  graduatingIntervalDays: z.number().int().min(1).max(36500),
  easyIntervalDays: z.number().int().min(1).max(36500),
  newCardGatherOrder: z.enum([
    "deck",
    "deck_random_notes",
    "lowest_position",
    "highest_position",
    "random_notes",
    "random_cards",
    "sequential",
    "random",
  ]),
  newCardSortOrder: z.enum([
    "gather",
    "card_type",
    "card_type_random",
    "random_note_card_type",
    "random",
  ]),
  newCardInsertionOrder: z.enum(["sequential", "random"]),
  // Lapses
  relearningStepsMinutes: z
    .array(z.number().min(1 / 60 - 1e-6).max(525600))
    .max(12),
  minimumLapseIntervalDays: z.number().int().min(1).max(36500),
  leechThreshold: z.number().int().min(0).max(999),
  leechAction: z.enum(["suspend", "tag_only"]),
  // Display Order
  newMix: z.enum(["mix", "after_reviews", "before_reviews"]),
  interdayLearnMix: z.enum(["mix", "after_reviews", "before_reviews"]),
  reviewSortOrder: z.enum([
    "due_asc",
    "day_then_deck",
    "deck_then_day",
    "interval_asc",
    "interval_desc",
    "ease_asc",
    "ease_desc",
    "retrievability_asc",
    "retrievability_desc",
    "relative_overdueness",
    "random",
    "added",
    "reverse_added",
  ]),
  // Burying
  buryNew: z.boolean(),
  buryReviews: z.boolean(),
  buryInterdayLearning: z.boolean(),
  // Timer & Audio
  showTimer: z.boolean(),
  capAnswerTimeSecs: z.number().int().min(5).max(3600),
  disableAutoplay: z.boolean(),
  // Advanced SM-2 & Scheduling
  maxIntervalDays: z.number().int().min(1).max(36500),
  startingEaseFactor: z.number().int().min(1300).max(5000),
  easyIntervalBonus: z.number().min(1).max(5),
  intervalModifier: z.number().min(0.05).max(10),
  hardIntervalMultiplier: z.number().min(0.05).max(2.5),
  lapseNewIntervalMultiplier: z.number().min(0).max(1),
  rolloverHour: z.number().int().min(0).max(23),
  learnAheadMinutes: z.number().int().min(0).max(180),
  // FSRS & Load Balancer
  schedulerAlgorithm: z.enum(["sm2", "fsrs"]),
  fsrsWeights: z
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
    ),
  fsrsDesiredRetention: z.number().min(0.7).max(0.99),
  fsrsHistoricalRetention: z.number().min(0.7).max(0.99),
  fsrsEnableShortTermWithSteps: z.boolean(),
  fsrsIgnoreRevlogsBefore: z.string().max(32).nullable(),
  enableLoadBalancer: z.boolean(),
  easyDaysPercentages: z.array(z.number().min(0).max(1)).length(7),
});

export const ZAnkiTemplateSchema = z.object({
  presetId: z
    .enum(["vocab_pro", "basic", "cloze", "imported", "custom"])
    .optional(),
  fields: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
  qfmt: z.string().max(16000),
  afmt: z.string().max(16000),
  css: z.string().max(16000).default(""),
  isCloze: z.boolean().optional(),
  options: ZAnkiDeckOptionsSchema.partial().optional(),
});

export const ZCreateAnkiDeckSchema = z.object({
  title: z.string().trim().min(1, "Deck title is required").max(255),
  description: z.string().trim().max(2000).optional(),
  presetId: z.enum(["vocab_pro", "basic", "cloze", "custom"]).optional(),
  template: ZAnkiTemplateSchema.optional(),
});

export const ZUpdateAnkiDeckSchema = z.object({
  studySetId: z.string().min(1),
  title: z.string().trim().min(1, "Deck title is required").max(255),
  description: z.string().trim().max(2000),
});

export const ZUpdateAnkiTemplateSchema = z.object({
  studySetId: z.string().min(1),
  template: ZAnkiTemplateSchema,
});

export const ZUpdateAnkiDeckOptionsSchema = z.object({
  studySetId: z.string().min(1),
  options: ZAnkiDeckOptionsSchema.partial().optional(),
  todayOnly: z
    .object({
      newCardsPerDay: z.number().int().min(0).max(9999).optional(),
      maxReviewsPerDay: z.number().int().min(0).max(9999).optional(),
    })
    .nullable()
    .optional(),
  timezoneOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  resetToDefaults: z.boolean().default(false),
  applyToSubdecks: z.boolean().optional().default(false),
});

export const ZDeleteAnkiDeckSchema = z.object({
  studySetId: z.string().min(1),
});

export type TCreateAnkiDeckSchema = z.infer<typeof ZCreateAnkiDeckSchema>;
export type TUpdateAnkiDeckSchema = z.infer<typeof ZUpdateAnkiDeckSchema>;
export type TUpdateAnkiTemplateSchema = z.infer<
  typeof ZUpdateAnkiTemplateSchema
>;
export type TUpdateAnkiDeckOptionsSchema = z.infer<
  typeof ZUpdateAnkiDeckOptionsSchema
>;
export type TDeleteAnkiDeckSchema = z.infer<typeof ZDeleteAnkiDeckSchema>;
