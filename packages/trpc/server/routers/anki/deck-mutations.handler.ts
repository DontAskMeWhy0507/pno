import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import { env } from "@pno/env/server";
import { deleteStudySetAssets } from "@pno/images/server";
import {
  deleteAnkiImportPrefix,
  extractAnkiImportIdsFromTexts,
} from "@pno/images/server/media-storage";
import { restoreQueueFromType } from "@pno/lib/src/anki/burying";
import { normalizeDeckName } from "@pno/lib/src/anki/deck-tree";
import {
  getAnkiPreset,
  parseAnkiCardFields,
  parseAnkiDeckTemplate,
} from "@pno/lib/src/anki/presets";
import {
  DEFAULT_DECK_OPTIONS,
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";
import {
  renderAnkiCard,
  stripFrontSidePrefix,
} from "@pno/lib/src/anki/template";

import type { NonNullableUserContext } from "../../lib/types";
import type {
  TCreateAnkiDeckSchema,
  TDeleteAnkiDeckSchema,
  TUpdateAnkiDeckOptionsSchema,
  TUpdateAnkiDeckSchema,
  TUpdateAnkiTemplateSchema,
} from "./deck-mutations.schema";
import {
  ensureAncestorDecks,
  getAnkiDeckSubtree,
  isAnkiStudySet,
} from "./subtree";

export function safeTruncateHtml(str: string, maxLen = 32000): string {
  if (!str || str.length <= maxLen) return str;
  let cut = str.slice(0, maxLen);
  const lastOpen = cut.lastIndexOf("<");
  const lastClose = cut.lastIndexOf(">");
  if (lastOpen > lastClose) {
    cut = cut.slice(0, lastOpen);
  }
  return cut;
}

export async function assertDeckOwner(
  ctx: NonNullableUserContext,
  studySetId: string,
) {
  const studySet = await ctx.prisma.studySet.findFirst({
    where: {
      id: studySetId,
      userId: ctx.session.user.id,
    },
    select: {
      id: true,
      userId: true,
      title: true,
      description: true,
      ankiTemplate: true,
      ankiConfigPresetId: true,
      isFilteredDeck: true,
      filteredConfig: true,
    },
  });

  if (!studySet) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Anki deck not found or you do not have permission to edit it.",
    });
  }

  return studySet;
}

export const createDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TCreateAnkiDeckSchema;
}) => {
  const userId = ctx.session.user.id;
  const presetKey =
    input.presetId && input.presetId !== "custom"
      ? input.presetId
      : "vocab_pro";
  const resolvedTemplate = input.template ?? getAnkiPreset(presetKey);
  const normalizedTitle = (
    normalizeDeckName(input.title) || input.title.trim()
  ).slice(0, 255);

  const existingDecks = await ctx.prisma.studySet.findMany({
    where: { userId, created: true },
    select: { id: true, title: true, tags: true, description: true },
  });
  const conflict = existingDecks.find(
    (d) =>
      isAnkiStudySet(d) &&
      (normalizeDeckName(d.title) || d.title.trim()) === normalizedTitle,
  );
  if (conflict) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Deck "${normalizedTitle}" already exists.`,
    });
  }

  await ensureAncestorDecks(
    ctx.prisma,
    userId,
    normalizedTitle,
    resolvedTemplate as unknown as Prisma.InputJsonValue,
  );

  return await ctx.prisma.$transaction(async (tx) => {
    const studySet = await tx.studySet.create({
      data: {
        title: normalizedTitle,
        description: input.description ?? "",
        userId,
        created: true,
        tags: ["anki"],
        ankiTemplate: resolvedTemplate as unknown as Prisma.InputJsonValue,
      },
      select: {
        id: true,
        title: true,
      },
    });

    await tx.container.create({
      data: {
        userId,
        entityId: studySet.id,
        type: "StudySet",
        viewedAt: new Date(),
      },
    });

    return studySet;
  });
};

export const updateDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUpdateAnkiDeckSchema;
}) => {
  const existing = await assertDeckOwner(ctx, input.studySetId);
  const prevNorm = normalizeDeckName(existing.title) || existing.title.trim();
  const nextTitle = (
    normalizeDeckName(input.title) || input.title.trim()
  ).slice(0, 255);

  if (nextTitle !== prevNorm) {
    const subtree = await getAnkiDeckSubtree(ctx.prisma, existing);
    const subtreeIds = new Set(subtree.map((d) => d.id));
    const otherDecks = await ctx.prisma.studySet.findMany({
      where: {
        userId: existing.userId,
        created: true,
        id: { notIn: Array.from(subtreeIds) },
      },
      select: { id: true, title: true, tags: true, description: true },
    });
    const renameConflict = otherDecks.find((d) => {
      if (!isAnkiStudySet(d)) return false;
      const dNorm = normalizeDeckName(d.title) || d.title.trim();
      return dNorm === nextTitle || dNorm.startsWith(`${nextTitle}::`);
    });
    if (renameConflict) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `Deck "${nextTitle}" already exists.`,
      });
    }

    await ensureAncestorDecks(
      ctx.prisma,
      existing.userId,
      nextTitle,
      existing.ankiTemplate as Prisma.InputJsonValue | null,
    );

    const descendants = subtree.filter((d) => d.id !== existing.id);
    for (const child of descendants) {
      const childNorm = normalizeDeckName(child.title) || child.title.trim();
      if (childNorm.startsWith(`${prevNorm}::`)) {
        const suffix = childNorm.slice(prevNorm.length);
        await ctx.prisma.studySet.update({
          where: { id: child.id },
          data: { title: `${nextTitle}${suffix}`.slice(0, 255) },
        });
      }
    }
  }

  return await ctx.prisma.studySet.update({
    where: { id: input.studySetId },
    data: {
      title: nextTitle,
      description: input.description,
    },
    select: {
      id: true,
      title: true,
      description: true,
    },
  });
};

export const updateTemplateHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUpdateAnkiTemplateSchema;
}) => {
  const existingDeck = await assertDeckOwner(ctx, input.studySetId);
  const existingParsed = parseAnkiDeckTemplate(existingDeck.ankiTemplate);
  const tmpl = {
    ...input.template,
    ...(input.template.options ?? existingParsed?.options
      ? { options: input.template.options ?? existingParsed?.options }
      : {}),
  };

  await ctx.prisma.studySet.update({
    where: { id: input.studySetId },
    data: {
      ankiTemplate: tmpl as unknown as Prisma.InputJsonValue,
      cortexStale: true,
    },
  });

  const terms = await ctx.prisma.term.findMany({
    where: { studySetId: input.studySetId, ephemeral: false },
    select: {
      id: true,
      wordRichText: true,
      assetUrl: true,
    },
  });

  const updates: Array<{
    id: string;
    word: string;
    definition: string;
    assetUrl: string | null;
  }> = [];

  for (const term of terms) {
    const parsedFields = parseAnkiCardFields(term.wordRichText);
    if (!parsedFields) continue;

    const rendered = renderAnkiCard({
      qfmt: tmpl.qfmt,
      afmt: tmpl.afmt,
      fields: parsedFields.ankiFields,
      clozeOrdinal: parsedFields.clozeOrdinal,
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
    const nextAsset =
      imgMatch && imgMatch.length <= 255
        ? imgMatch
        : term.assetUrl && term.assetUrl.length <= 255
          ? term.assetUrl
          : null;

    updates.push({
      id: term.id,
      word: front,
      definition: back,
      assetUrl: nextAsset,
    });
  }

  const chunkSize = 25;
  for (let i = 0; i < updates.length; i += chunkSize) {
    const chunk = updates.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map((u) =>
        ctx.prisma.term.update({
          where: { id: u.id },
          data: {
            word: u.word,
            definition: u.definition,
            assetUrl: u.assetUrl,
          },
        }),
      ),
    );
  }

  return {
    updatedCardsCount: updates.length,
    template: tmpl,
  };
};

export const updateDeckOptionsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUpdateAnkiDeckOptionsSchema;
}) => {
  const studySet = await assertDeckOwner(ctx, input.studySetId);
  const baseTemplate =
    parseAnkiDeckTemplate(studySet.ankiTemplate) ?? getAnkiPreset("vocab_pro");

  const nextOptions = input.resetToDefaults
    ? { ...DEFAULT_DECK_OPTIONS }
    : resolveDeckOptions({
        ...(baseTemplate.options ?? {}),
        ...(input.options ?? {}),
      });

  if (input.todayOnly === null) {
    nextOptions.todayOverride = null;
  } else if (input.todayOnly !== undefined) {
    const dayKey = getAnkiDayKey(
      new Date(),
      nextOptions.rolloverHour,
      input.timezoneOffsetMinutes,
    );
    nextOptions.todayOverride = {
      dayKey,
      ...(input.todayOnly.newCardsPerDay !== undefined
        ? { newCardsPerDay: input.todayOnly.newCardsPerDay }
        : {}),
      ...(input.todayOnly.maxReviewsPerDay !== undefined
        ? { maxReviewsPerDay: input.todayOnly.maxReviewsPerDay }
        : {}),
    };
  }

  const nextTemplate = {
    ...baseTemplate,
    options: nextOptions,
  };

  await ctx.prisma.studySet.update({
    where: { id: input.studySetId },
    data: {
      ankiTemplate: nextTemplate as unknown as Prisma.InputJsonValue,
    },
  });

  if (input.applyToSubdecks) {
    const subtree = await getAnkiDeckSubtree(ctx.prisma, studySet);
    const descendants = subtree.filter((d) => d.id !== studySet.id);
    for (const child of descendants) {
      const childBase =
        parseAnkiDeckTemplate(child.ankiTemplate) ?? getAnkiPreset("vocab_pro");
      const childNextTemplate = {
        ...childBase,
        options: nextOptions,
      };
      await ctx.prisma.studySet.update({
        where: { id: child.id },
        data: {
          ankiTemplate: childNextTemplate as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }

  return {
    options: nextOptions,
  };
};

export const deleteDeckHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TDeleteAnkiDeckSchema;
}) => {
  const studySet = await assertDeckOwner(ctx, input.studySetId);

  if (studySet.isFilteredDeck) {
    const now = new Date();
    const nextDayStart = new Date(
      getAnkiDayStart(now, DEFAULT_DECK_OPTIONS.rolloverHour).getTime() +
        24 * 60 * 60 * 1000,
    );
    const filteredSchedules = await ctx.prisma.ankiCardSchedule.findMany({
      where: {
        userId: ctx.session.user.id,
        filteredStudySetId: studySet.id,
      },
    });
    for (const sched of filteredSchedules) {
      const targetDue = sched.originalDue ?? sched.due;
      const isBuriedOrSuspended =
        sched.queue === "Suspended" ||
        sched.queue === "UserBuried" ||
        sched.queue === "SchedBuried";
      const restoredQueue = isBuriedOrSuspended
        ? sched.queue
        : (sched.originalQueue ??
          restoreQueueFromType(sched.cardType, targetDue, nextDayStart));
      await ctx.prisma.ankiCardSchedule.update({
        where: { id: sched.id },
        data: {
          studySetId: sched.homeStudySetId ?? sched.studySetId,
          queue: restoredQueue,
          due: targetDue,
          filteredStudySetId: null,
          filteredPosition: null,
          originalDue: null,
          originalQueue: null,
          homeStudySetId: null,
        },
      });
    }

    await ctx.prisma.container.deleteMany({
      where: {
        entityId: studySet.id,
        userId: ctx.session.user.id,
      },
    });

    await ctx.prisma.studySet.deleteMany({
      where: {
        id: studySet.id,
        userId: ctx.session.user.id,
      },
    });

    return {
      deletedCount: 1,
      deletedIds: [studySet.id],
    };
  }

  const subtree = await getAnkiDeckSubtree(ctx.prisma, studySet);
  const ids = subtree.map((d) => d.id);

  const termsToDelete =
    ids.length > 0
      ? await ctx.prisma.term.findMany({
          where: { studySetId: { in: ids } },
          select: { word: true, definition: true, assetUrl: true },
        })
      : [];
  const candidateImportIds = extractAnkiImportIdsFromTexts(
    termsToDelete.flatMap((t) => [t.word, t.definition, t.assetUrl]),
  );

  if (env.ASSETS_BUCKET_URL && ids.length > 0) {
    const termsWithCdnAsset = await ctx.prisma.term.findMany({
      where: {
        studySetId: { in: ids },
        assetUrl: { startsWith: env.ASSETS_BUCKET_URL },
      },
      select: { studySetId: true },
      distinct: ["studySetId"],
    });

    for (const row of termsWithCdnAsset) {
      await deleteStudySetAssets(row.studySetId).catch((err) => {
        console.error("deleteStudySetAssets failed:", err);
      });
    }
  }

  await ctx.prisma.container.deleteMany({
    where: {
      entityId: { in: ids },
      userId: ctx.session.user.id,
    },
  });

  await ctx.prisma.studySet.deleteMany({
    where: {
      id: { in: ids },
      userId: ctx.session.user.id,
    },
  });

  for (const importId of candidateImportIds) {
    const stillReferenced = await ctx.prisma.term.findFirst({
      where: {
        OR: [
          { word: { contains: importId } },
          { definition: { contains: importId } },
          { assetUrl: { contains: importId } },
        ],
      },
      select: { id: true },
    });
    if (!stillReferenced) {
      await deleteAnkiImportPrefix(importId).catch((err) => {
        console.error(`deleteAnkiImportPrefix(${importId}) failed:`, err);
      });
    }
  }

  return {
    deletedCount: ids.length,
    deletedIds: ids,
  };
};
