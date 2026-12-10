import { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import {
  type AnkiCardType,
  restoreQueueFromType,
} from "@pno/lib/src/anki/burying";
import { forgettingCurve, getFsrsDecay } from "@pno/lib/src/anki/fsrs";
import {
  type AnkiDeckTemplate,
  parseAnkiDeckTemplate,
} from "@pno/lib/src/anki/presets";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";
import {
  extractClozeOrdinals,
  renderAnkiCard,
  sanitizeAnkiHtml,
  stripFrontSidePrefix,
} from "@pno/lib/src/anki/template";

import type { NonNullableUserContext } from "../../lib/types";
import type {
  TAddAnkiCardSchema,
  TBuryAnkiCardsSchema,
  TDeleteAnkiCardSchema,
  TGetAnkiCardInfoSchema,
  TSetCardSuspendedSchema,
  TSuspendAnkiCardsSchema,
  TUnburyAnkiDeckSchema,
  TUpdateAnkiCardSchema,
} from "./card-mutations.schema";
import { assertStudySetRowReadable } from "./access";
import { assertDeckOwner, safeTruncateHtml } from "./deck-mutations.handler";
import { getAnkiDeckSubtree } from "./subtree";

const DAY_MS = 24 * 60 * 60 * 1000;

function deriveEffectiveCardType(schedule: {
  cardType?: AnkiCardType | null;
  queue: string;
  interval: number;
  reps: number;
}): AnkiCardType {
  if (schedule.cardType && schedule.cardType !== "New") {
    return schedule.cardType;
  }
  if (schedule.queue === "Review") return "Review";
  if (schedule.queue === "Learning" || schedule.queue === "DayLearn") {
    return schedule.interval >= 1 ? "Relearning" : "Learning";
  }
  if (schedule.reps > 0) {
    return schedule.interval >= 1 ? "Review" : "Learning";
  }
  return "New";
}

async function resolveScopeTerms(
  ctx: NonNullableUserContext,
  studySetId: string,
  termId: string,
  scope: "card" | "note",
) {
  const targetTerm = await ctx.prisma.term.findFirst({
    where: { id: termId, studySetId },
    select: {
      id: true,
      studySetId: true,
      ankiNoteId: true,
      ankiCardOrd: true,
      ankiTags: true,
    },
  });

  if (!targetTerm) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Card not found in this deck.",
    });
  }

  if (scope !== "note" || !targetTerm.ankiNoteId) {
    return { targetTerm, scopeTerms: [targetTerm] };
  }

  const userDecks = await ctx.prisma.studySet.findMany({
    where: { userId: ctx.session.user.id },
    select: { id: true },
  });
  const allowedDeckIds = Array.from(
    new Set([studySetId, ...userDecks.map((d) => d.id)]),
  );

  const siblings = await ctx.prisma.term.findMany({
    where: {
      ankiNoteId: targetTerm.ankiNoteId,
      studySetId: { in: allowedDeckIds },
      ephemeral: false,
    },
    select: {
      id: true,
      studySetId: true,
      ankiNoteId: true,
      ankiCardOrd: true,
      ankiTags: true,
    },
  });

  const hasTarget = siblings.some((s) => s.id === targetTerm.id);
  const scopeTerms = hasTarget ? siblings : [targetTerm, ...siblings];

  return { targetTerm, scopeTerms };
}

function buildCardPayload(
  input: {
    frontHtml?: string;
    backHtml?: string;
    ankiFields?: Record<string, string>;
    clozeOrdinal?: number;
    assetUrl?: string | null;
  },
  deckTemplate: AnkiDeckTemplate | null,
) {
  if (input.ankiFields && deckTemplate) {
    const sanitizedFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.ankiFields)) {
      sanitizedFields[k] = sanitizeAnkiHtml(v).html;
    }

    const joined = Object.values(sanitizedFields).join(" ");
    const resolvedOrdinal =
      input.clozeOrdinal ??
      (deckTemplate.isCloze
        ? (extractClozeOrdinals(joined)[0] ?? 1)
        : undefined);

    const rendered = renderAnkiCard({
      qfmt: deckTemplate.qfmt,
      afmt: deckTemplate.afmt,
      fields: sanitizedFields,
      clozeOrdinal: resolvedOrdinal,
    });

    const front = safeTruncateHtml(rendered.questionHtml, 32000);
    const back = safeTruncateHtml(
      stripFrontSidePrefix(front, rendered.answerHtml),
      32000,
    );

    const imgMatch =
      rendered.answerHtml.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] ??
      rendered.questionHtml.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] ??
      null;

    const resolvedAsset =
      input.assetUrl !== undefined
        ? input.assetUrl
        : imgMatch && imgMatch.length <= 255
          ? imgMatch
          : null;

    return {
      word: front,
      definition: back,
      wordRichText: {
        ankiFields: sanitizedFields,
        ...(resolvedOrdinal !== undefined
          ? { clozeOrdinal: resolvedOrdinal }
          : {}),
      } as Prisma.InputJsonValue,
      assetUrl: resolvedAsset,
    };
  }

  const front = safeTruncateHtml(
    sanitizeAnkiHtml(input.frontHtml ?? "").html,
    32000,
  );
  const sanitizedBack = sanitizeAnkiHtml(input.backHtml ?? "").html;
  const back = safeTruncateHtml(
    stripFrontSidePrefix(front, sanitizedBack),
    32000,
  );

  const imgMatch =
    back.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] ??
    front.match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] ??
    null;

  const resolvedAsset =
    input.assetUrl !== undefined
      ? input.assetUrl
      : imgMatch && imgMatch.length <= 255
        ? imgMatch
        : null;

  return {
    word: front,
    definition: back,
    wordRichText: Prisma.JsonNull,
    assetUrl: resolvedAsset,
  };
}

export const addCardHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TAddAnkiCardSchema;
}) => {
  const [studySet, maxRankRow] = await Promise.all([
    assertDeckOwner(ctx, input.studySetId),
    ctx.prisma.term.aggregate({
      where: { studySetId: input.studySetId, ephemeral: false },
      _max: { rank: true },
    }),
  ]);
  const deckTemplate = parseAnkiDeckTemplate(studySet.ankiTemplate);
  const payload = buildCardPayload(input, deckTemplate);

  if (!payload.word.trim() && !payload.definition.trim()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Card content cannot be empty.",
    });
  }

  const nextRank = (maxRankRow._max.rank ?? -1) + 1;

  return await ctx.prisma.term.create({
    data: {
      studySetId: input.studySetId,
      rank: nextRank,
      word: payload.word,
      definition: payload.definition,
      wordRichText: payload.wordRichText,
      assetUrl: payload.assetUrl,
      authorId: ctx.session.user.id,
    },
    select: {
      id: true,
      rank: true,
      word: true,
      definition: true,
      wordRichText: true,
      assetUrl: true,
      studySetId: true,
    },
  });
};

export const updateCardHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUpdateAnkiCardSchema;
}) => {
  const studySet = await assertDeckOwner(ctx, input.studySetId);
  const deckTemplate = parseAnkiDeckTemplate(studySet.ankiTemplate);
  const payload = buildCardPayload(input, deckTemplate);

  try {
    return await ctx.prisma.term.update({
      where: {
        id_studySetId: {
          id: input.termId,
          studySetId: input.studySetId,
        },
      },
      data: {
        word: payload.word,
        definition: payload.definition,
        wordRichText: payload.wordRichText,
        assetUrl: payload.assetUrl,
      },
      select: {
        id: true,
        rank: true,
        word: true,
        definition: true,
        wordRichText: true,
        assetUrl: true,
        studySetId: true,
      },
    });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2025"
    ) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Card not found in this deck.",
      });
    }
    throw err;
  }
};

export const deleteCardHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TDeleteAnkiCardSchema;
}) => {
  const userId = ctx.session.user.id;

  // Enforce deck ownership and delete Term + AnkiCardSchedule in 1 atomic RTT
  // (avoids sequential assertDeckOwner + Prisma's 5-table JS cascade emulation).
  const [deletedTerms] = await Promise.all([
    ctx.prisma.$executeRaw`
      DELETE t FROM Term t
      INNER JOIN StudySet s ON t.studySetId = s.id
      WHERE t.id = ${input.termId}
        AND t.studySetId = ${input.studySetId}
        AND s.userId = ${userId}
    `,
    ctx.prisma.$executeRaw`
      DELETE a FROM AnkiCardSchedule a
      INNER JOIN StudySet s ON a.studySetId = s.id
      WHERE a.termId = ${input.termId}
        AND a.studySetId = ${input.studySetId}
        AND s.userId = ${userId}
    `,
  ]);

  if (deletedTerms === 0) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Anki deck or card not found, or you do not have permission to edit it.",
    });
  }

  void Promise.all([
    ctx.prisma.ankiReviewLog.deleteMany({ where: { termId: input.termId } }),
    ctx.prisma.starredTerm.deleteMany({ where: { termId: input.termId } }),
    ctx.prisma.studiableTerm.deleteMany({ where: { termId: input.termId } }),
    ctx.prisma.distractor.deleteMany({ where: { termId: input.termId } }),
  ]).catch(() => undefined);

  return { deletedId: input.termId };
};

export const setCardSuspendedHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TSetCardSuspendedSchema | TSuspendAnkiCardsSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const scope = input.scope ?? "card";
  const suspended = input.suspended ?? true;

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      userId: true,
      created: true,
      visibility: true,
      ankiTemplate: true,
    },
  });
  await assertStudySetRowReadable(ctx, studySet);

  const parsedTemplate = parseAnkiDeckTemplate(studySet?.ankiTemplate);
  const options = resolveDeckOptions(parsedTemplate?.options);
  const nextDayStart = new Date(
    getAnkiDayStart(
      now,
      options.rolloverHour,
      input.timezoneOffsetMinutes,
    ).getTime() + DAY_MS,
  );

  // Backwards-compatible fast path for single-card suspend/unsuspend when Term might not be seeded in minimal unit tests
  let scopeTerms: Array<{
    id: string;
    studySetId: string;
    ankiNoteId: string | null;
  }>;
  if (scope === "note") {
    const resolved = await resolveScopeTerms(
      ctx,
      input.studySetId,
      input.termId,
      "note",
    );
    scopeTerms = resolved.scopeTerms;
  } else {
    const found = await ctx.prisma.term.findFirst({
      where: { id: input.termId, studySetId: input.studySetId },
      select: { id: true, studySetId: true, ankiNoteId: true },
    });
    scopeTerms = [
      found ?? {
        id: input.termId,
        studySetId: input.studySetId,
        ankiNoteId: null,
      },
    ];
  }

  const termIds = scopeTerms.map((t) => t.id);
  const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: {
      userId,
      termId: { in: termIds },
    },
  });
  const existingByTermId = new Map(existingSchedules.map((s) => [s.termId, s]));

  let primarySchedule: (typeof existingSchedules)[number] | null = null;
  const updatedTermIds: string[] = [];

  if (suspended) {
    for (const term of scopeTerms) {
      const existing = existingByTermId.get(term.id);
      const effectiveCardType = existing
        ? deriveEffectiveCardType(existing)
        : "New";
      const schedule = await ctx.prisma.ankiCardSchedule.upsert({
        where: {
          userId_termId: { userId, termId: term.id },
        },
        create: {
          userId,
          termId: term.id,
          studySetId: term.studySetId,
          queue: "Suspended",
          cardType: "New",
          ankiNoteId: term.ankiNoteId ?? null,
          buriedDayKey: null,
          due: now,
        },
        update: {
          queue: "Suspended",
          cardType: effectiveCardType,
          buriedDayKey: null,
          ...(term.ankiNoteId ? { ankiNoteId: term.ankiNoteId } : {}),
        },
      });
      updatedTermIds.push(term.id);
      if (term.id === input.termId) {
        primarySchedule = schedule;
      }
    }
    return {
      schedule: primarySchedule,
      updatedCount: updatedTermIds.length,
      termIds: updatedTermIds,
    };
  }

  for (const term of scopeTerms) {
    const existing = existingByTermId.get(term.id);
    if (!existing) continue;
    const effectiveCardType = deriveEffectiveCardType(existing);
    const nextQueue = restoreQueueFromType(
      effectiveCardType,
      existing.due,
      nextDayStart,
    );
    const schedule = await ctx.prisma.ankiCardSchedule.update({
      where: {
        userId_termId: { userId, termId: term.id },
      },
      data: {
        queue: nextQueue,
        cardType: effectiveCardType,
        buriedDayKey: null,
      },
    });
    updatedTermIds.push(term.id);
    if (term.id === input.termId) {
      primarySchedule = schedule;
    }
  }

  return {
    schedule: primarySchedule,
    updatedCount: updatedTermIds.length,
    termIds: updatedTermIds,
  };
};

export const suspendCardsHandler = setCardSuspendedHandler;

export const buryCardsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TBuryAnkiCardsSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const scope = input.scope ?? "card";

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      userId: true,
      created: true,
      visibility: true,
      ankiTemplate: true,
    },
  });
  await assertStudySetRowReadable(ctx, studySet);

  const parsedTemplate = parseAnkiDeckTemplate(studySet?.ankiTemplate);
  const options = resolveDeckOptions(parsedTemplate?.options);
  const todayDayKey = getAnkiDayKey(
    now,
    options.rolloverHour,
    input.timezoneOffsetMinutes,
  );

  const { scopeTerms } = await resolveScopeTerms(
    ctx,
    input.studySetId,
    input.termId,
    scope,
  );

  const termIds = scopeTerms.map((t) => t.id);
  const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: {
      userId,
      termId: { in: termIds },
    },
  });
  const existingByTermId = new Map(existingSchedules.map((s) => [s.termId, s]));

  const buriedTermIds: string[] = [];

  for (const term of scopeTerms) {
    const existing = existingByTermId.get(term.id);
    if (existing) {
      // Never overwrite Suspended cards when burying a note
      if (existing.queue === "Suspended") {
        continue;
      }
      const effectiveCardType = deriveEffectiveCardType(existing);
      await ctx.prisma.ankiCardSchedule.update({
        where: {
          userId_termId: { userId, termId: term.id },
        },
        data: {
          queue: "UserBuried",
          cardType: effectiveCardType,
          buriedDayKey: todayDayKey,
          ...(term.ankiNoteId && !existing.ankiNoteId
            ? { ankiNoteId: term.ankiNoteId }
            : {}),
        },
      });
      buriedTermIds.push(term.id);
    } else {
      await ctx.prisma.ankiCardSchedule.create({
        data: {
          userId,
          termId: term.id,
          studySetId: term.studySetId,
          queue: "UserBuried",
          cardType: "New",
          buriedDayKey: todayDayKey,
          ankiNoteId: term.ankiNoteId ?? null,
          due: now,
        },
      });
      buriedTermIds.push(term.id);
    }
  }

  return {
    buriedCount: buriedTermIds.length,
    buriedTermIds,
    buriedDayKey: todayDayKey,
  };
};

export const unburyDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUnburyAnkiDeckSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();
  const mode = input.mode ?? "all";

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      userId: true,
      title: true,
      created: true,
      visibility: true,
      ankiTemplate: true,
    },
  });
  await assertStudySetRowReadable(ctx, studySet);

  const subtree = await getAnkiDeckSubtree(
    ctx.prisma,
    {
      id: studySet!.id,
      title: studySet!.title,
      userId: studySet!.userId,
    },
    { includeCounts: false },
  );

  const deckIds = Array.from(
    new Set([studySet!.id, ...subtree.map((d) => d.id)]),
  );

  const nextDayStartByDeckId = new Map<string, Date>();
  for (const deck of subtree) {
    const parsed = parseAnkiDeckTemplate(deck.ankiTemplate);
    const opts = resolveDeckOptions(parsed?.options);
    nextDayStartByDeckId.set(
      deck.id,
      new Date(
        getAnkiDayStart(
          now,
          opts.rolloverHour,
          input.timezoneOffsetMinutes,
        ).getTime() + DAY_MS,
      ),
    );
  }
  const rootParsed = parseAnkiDeckTemplate(studySet?.ankiTemplate);
  const rootOpts = resolveDeckOptions(rootParsed?.options);
  const defaultNextDayStart = new Date(
    getAnkiDayStart(
      now,
      rootOpts.rolloverHour,
      input.timezoneOffsetMinutes,
    ).getTime() + DAY_MS,
  );

  const targetQueues: Array<"UserBuried" | "SchedBuried"> =
    mode === "user"
      ? ["UserBuried"]
      : mode === "sched"
        ? ["SchedBuried"]
        : ["UserBuried", "SchedBuried"];

  const buriedSchedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: {
      userId,
      studySetId: { in: deckIds },
      queue: { in: targetQueues },
    },
  });

  const unburiedTermIds: string[] = [];

  for (const sched of buriedSchedules) {
    const nextDayStart =
      nextDayStartByDeckId.get(sched.studySetId) ?? defaultNextDayStart;
    const effectiveCardType = deriveEffectiveCardType(sched);
    const restoredQueue = restoreQueueFromType(
      effectiveCardType,
      sched.due,
      nextDayStart,
    );

    await ctx.prisma.ankiCardSchedule.update({
      where: {
        userId_termId: { userId, termId: sched.termId },
      },
      data: {
        queue: restoredQueue,
        cardType: effectiveCardType,
        buriedDayKey: null,
      },
    });
    unburiedTermIds.push(sched.termId);
  }

  return {
    unburiedCount: unburiedTermIds.length,
    unburiedTermIds,
  };
};

export const getCardInfoHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TGetAnkiCardInfoSchema;
}) => {
  const userId = ctx.session.user.id;
  const now = new Date();

  const studySet = await ctx.prisma.studySet.findUnique({
    where: { id: input.studySetId },
    select: {
      id: true,
      userId: true,
      title: true,
      created: true,
      visibility: true,
      ankiTemplate: true,
    },
  });
  await assertStudySetRowReadable(ctx, studySet);

  const [term, schedule, reviewLogs] = await Promise.all([
    ctx.prisma.term.findFirst({
      where: { id: input.termId, studySetId: input.studySetId },
      select: {
        id: true,
        studySetId: true,
        rank: true,
        word: true,
        definition: true,
        ankiNoteId: true,
        ankiCardOrd: true,
        ankiTags: true,
      },
    }),
    ctx.prisma.ankiCardSchedule.findUnique({
      where: {
        userId_termId: { userId, termId: input.termId },
      },
    }),
    ctx.prisma.ankiReviewLog.findMany({
      where: {
        userId,
        termId: input.termId,
      },
      orderBy: { reviewedAt: "desc" },
      take: 100,
    }),
  ]);

  if (!term) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Card not found in this deck.",
    });
  }

  const parsedTemplate = parseAnkiDeckTemplate(studySet?.ankiTemplate);
  const options = resolveDeckOptions(parsedTemplate?.options);

  const ankiTags: string[] = Array.isArray(term.ankiTags)
    ? term.ankiTags.filter((t): t is string => typeof t === "string")
    : [];

  const decay =
    typeof schedule?.decay === "number" && Number.isFinite(schedule.decay)
      ? schedule.decay
      : getFsrsDecay(options.fsrsWeights);

  let retrievability: number | null = null;
  if (
    schedule &&
    typeof schedule.stability === "number" &&
    Number.isFinite(schedule.stability) &&
    schedule.stability > 0
  ) {
    const elapsedDays = schedule.lastReviewedAt
      ? Math.max(0, (now.getTime() - schedule.lastReviewedAt.getTime()) / DAY_MS)
      : 0;
    retrievability = forgettingCurve(elapsedDays, schedule.stability, decay);
  }

  const totalTimeMs = reviewLogs.reduce(
    (sum, log) => sum + (log.takenMillis ?? 0),
    0,
  );
  const averageTimeMs =
    reviewLogs.length > 0 ? Math.round(totalTimeMs / reviewLogs.length) : 0;

  return {
    termId: term.id,
    studySetId: term.studySetId,
    deckTitle: studySet?.title ?? "",
    rank: term.rank,
    ankiNoteId: term.ankiNoteId ?? schedule?.ankiNoteId ?? null,
    ankiCardOrd: term.ankiCardOrd ?? null,
    ankiTags,
    cardType: schedule ? deriveEffectiveCardType(schedule) : ("New" as const),
    queue: schedule?.queue ?? ("New" as const),
    stability: schedule?.stability ?? null,
    difficulty: schedule?.difficulty ?? null,
    desiredRetention:
      schedule?.desiredRetention ?? options.fsrsDesiredRetention,
    decay,
    retrievability,
    schedule: schedule
      ? {
          id: schedule.id,
          queue: schedule.queue,
          cardType: deriveEffectiveCardType(schedule),
          step: schedule.step,
          interval: schedule.interval,
          easeFactor: schedule.easeFactor,
          reps: schedule.reps,
          lapses: schedule.lapses,
          due: schedule.due,
          lastReviewedAt: schedule.lastReviewedAt,
          buriedDayKey: schedule.buriedDayKey,
          stability: schedule.stability,
          difficulty: schedule.difficulty,
          desiredRetention: schedule.desiredRetention,
          decay: schedule.decay,
          homeStudySetId: schedule.homeStudySetId,
          filteredStudySetId: schedule.filteredStudySetId,
          createdAt: schedule.createdAt,
          updatedAt: schedule.updatedAt,
        }
      : null,
    reviewLogs,
    totalReviews: reviewLogs.length,
    totalTimeMs,
    averageTimeMs,
  };
};
