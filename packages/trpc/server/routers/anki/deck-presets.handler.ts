import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import {
  getAnkiPreset,
  parseAnkiDeckTemplate,
} from "@pno/lib/src/anki/presets";
import {
  type AnkiDeckOptions,
  DEFAULT_DECK_OPTIONS,
  resolveDeckOptions,
} from "@pno/lib/src/anki/srs";

import type { NonNullableUserContext } from "../../lib/types";
import type {
  TApplyAnkiPresetToSubdecksSchema,
  TDeleteAnkiPresetSchema,
  TListAnkiPresetsSchema,
  TUpsertAnkiPresetSchema,
} from "./deck-presets.schema";
import { assertDeckOwner } from "./deck-mutations.handler";
import { getAnkiDeckSubtree } from "./subtree";

function stripTodayOverride(options: AnkiDeckOptions): AnkiDeckOptions {
  return {
    ...options,
    todayOverride: null,
  };
}

function formatPresetRow(row: {
  id: string;
  name: string;
  isDefault: boolean;
  options: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
  _count?: { studySets: number };
}) {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    options: stripTodayOverride(
      resolveDeckOptions(row.options as Record<string, unknown> | null),
    ),
    deckCount: row._count?.studySets ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function syncDeckTemplateOptions(
  ctx: NonNullableUserContext,
  decks: Array<{ id: string; ankiTemplate: Prisma.JsonValue | null }>,
  presetId: string,
  presetOptions: AnkiDeckOptions,
) {
  const cleanOptions = stripTodayOverride(presetOptions);
  for (const deck of decks) {
    const baseTemplate =
      parseAnkiDeckTemplate(deck.ankiTemplate) ?? getAnkiPreset("vocab_pro");
    const existingOverride = baseTemplate.options?.todayOverride ?? null;
    const nextTemplate = {
      ...baseTemplate,
      options: {
        ...cleanOptions,
        ...(existingOverride ? { todayOverride: existingOverride } : {}),
      },
    };
    await ctx.prisma.studySet.update({
      where: { id: deck.id },
      data: {
        ankiConfigPresetId: presetId,
        ankiTemplate: nextTemplate as unknown as Prisma.InputJsonValue,
      },
    });
  }
}

export const listPresetsHandler = async ({
  ctx,
}: {
  ctx: NonNullableUserContext;
  input?: TListAnkiPresetsSchema;
}) => {
  const userId = ctx.session.user.id;

  let presets = await ctx.prisma.ankiDeckConfigPreset.findMany({
    where: { userId },
    include: {
      _count: {
        select: { studySets: true },
      },
    },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
  });

  if (presets.length === 0) {
    const defaultPreset = await ctx.prisma.ankiDeckConfigPreset.create({
      data: {
        userId,
        name: "Default",
        isDefault: true,
        options: stripTodayOverride(
          DEFAULT_DECK_OPTIONS,
        ) as unknown as Prisma.InputJsonValue,
      },
      include: {
        _count: {
          select: { studySets: true },
        },
      },
    });
    presets = [defaultPreset];
  }

  return {
    presets: presets.map(formatPresetRow),
  };
};

export const upsertPresetHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TUpsertAnkiPresetSchema;
}) => {
  const userId = ctx.session.user.id;

  let existingPreset = input.id
    ? await ctx.prisma.ankiDeckConfigPreset.findFirst({
        where: { id: input.id, userId },
        include: { _count: { select: { studySets: true } } },
      })
    : null;

  if (input.id && !existingPreset) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Deck options preset not found.",
    });
  }

  // Check for name conflict with another preset owned by this user
  const conflict = await ctx.prisma.ankiDeckConfigPreset.findFirst({
    where: { userId, name: input.name },
  });
  if (conflict && (!existingPreset || conflict.id !== existingPreset.id)) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `A preset named "${input.name}" already exists.`,
    });
  }

  // Determine base options (existing -> cloned -> defaults)
  let baseOptions: Partial<AnkiDeckOptions> = {};
  if (existingPreset) {
    baseOptions = resolveDeckOptions(
      existingPreset.options as Record<string, unknown> | null,
    );
  } else if (input.cloneFromPresetId) {
    const sourcePreset = await ctx.prisma.ankiDeckConfigPreset.findFirst({
      where: { id: input.cloneFromPresetId, userId },
    });
    if (sourcePreset) {
      baseOptions = resolveDeckOptions(
        sourcePreset.options as Record<string, unknown> | null,
      );
    }
  }

  const resolvedOptions = stripTodayOverride(
    resolveDeckOptions({
      ...baseOptions,
      ...(input.options ?? {}),
    }),
  );

  let savedPreset;
  if (existingPreset) {
    savedPreset = await ctx.prisma.ankiDeckConfigPreset.update({
      where: { id: existingPreset.id },
      data: {
        name: input.name,
        options: resolvedOptions as unknown as Prisma.InputJsonValue,
        ...(typeof input.isDefault === "boolean"
          ? { isDefault: input.isDefault }
          : {}),
      },
      include: { _count: { select: { studySets: true } } },
    });

    // Propagate updated preset options to all decks linked to this preset
    const linkedDecks = await ctx.prisma.studySet.findMany({
      where: { userId, ankiConfigPresetId: savedPreset.id },
      select: { id: true, ankiTemplate: true },
    });

    if (linkedDecks.length > 0) {
      await syncDeckTemplateOptions(
        ctx,
        linkedDecks,
        savedPreset.id,
        resolvedOptions,
      );

      // Clamp active learning/relearning step indices if step arrays shrank
      const linkedIds = linkedDecks.map((d) => d.id);
      const maxLearnStep = Math.max(
        0,
        resolvedOptions.learningStepsMinutes.length - 1,
      );
      const maxRelearnStep = Math.max(
        0,
        resolvedOptions.relearningStepsMinutes.length - 1,
      );
      await Promise.all([
        ctx.prisma.ankiCardSchedule.updateMany({
          where: {
            userId,
            studySetId: { in: linkedIds },
            cardType: "Learning",
            queue: { in: ["Learning", "DayLearn"] },
            step: { gt: maxLearnStep },
          },
          data: { step: maxLearnStep },
        }),
        ctx.prisma.ankiCardSchedule.updateMany({
          where: {
            userId,
            studySetId: { in: linkedIds },
            cardType: "Relearning",
            queue: { in: ["Learning", "DayLearn"] },
            step: { gt: maxRelearnStep },
          },
          data: { step: maxRelearnStep },
        }),
      ]);
    }
  } else {
    const existingCount = (
      await ctx.prisma.ankiDeckConfigPreset.findMany({
        where: { userId },
        select: { id: true },
      })
    ).length;

    savedPreset = await ctx.prisma.ankiDeckConfigPreset.create({
      data: {
        userId,
        name: input.name,
        isDefault: input.isDefault ?? existingCount === 0,
        options: resolvedOptions as unknown as Prisma.InputJsonValue,
      },
      include: { _count: { select: { studySets: true } } },
    });
  }

  if (input.assignToStudySetId) {
    const deck = await assertDeckOwner(ctx, input.assignToStudySetId);
    await syncDeckTemplateOptions(ctx, [deck], savedPreset.id, resolvedOptions);
    // Re-read preset so deckCount reflects the assignment
    const refreshed = await ctx.prisma.ankiDeckConfigPreset.findFirst({
      where: { id: savedPreset.id, userId },
      include: { _count: { select: { studySets: true } } },
    });
    if (refreshed) {
      savedPreset = refreshed;
    }
  }

  return {
    preset: formatPresetRow(savedPreset),
  };
};

export const deletePresetHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TDeleteAnkiPresetSchema;
}) => {
  const userId = ctx.session.user.id;

  const target = await ctx.prisma.ankiDeckConfigPreset.findFirst({
    where: { id: input.presetId, userId },
  });
  if (!target) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Deck options preset not found.",
    });
  }

  if (target.isDefault) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The default preset cannot be deleted.",
    });
  }

  const allPresets = await ctx.prisma.ankiDeckConfigPreset.findMany({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  if (allPresets.length <= 1) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Cannot delete your last remaining preset.",
    });
  }

  const fallbackPreset =
    allPresets.find((p) => p.isDefault && p.id !== target.id) ??
    allPresets.find((p) => p.id !== target.id) ??
    null;

  // Reassign any decks linked to the deleted preset to the fallback default preset
  await ctx.prisma.studySet.updateMany({
    where: {
      userId,
      ankiConfigPresetId: target.id,
    },
    data: {
      ankiConfigPresetId: fallbackPreset ? fallbackPreset.id : null,
    },
  });

  await ctx.prisma.ankiDeckConfigPreset.delete({
    where: { id: target.id },
  });

  return {
    deletedId: target.id,
    reassignedToPresetId: fallbackPreset?.id ?? null,
  };
};

export const applyPresetToSubdecksHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TApplyAnkiPresetToSubdecksSchema;
}) => {
  const userId = ctx.session.user.id;
  const studySet = await assertDeckOwner(ctx, input.studySetId);

  const preset = await ctx.prisma.ankiDeckConfigPreset.findFirst({
    where: { id: input.presetId, userId },
  });
  if (!preset) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Deck options preset not found.",
    });
  }

  const presetOptions = stripTodayOverride(
    resolveDeckOptions(preset.options as Record<string, unknown> | null),
  );

  const subtree = await getAnkiDeckSubtree(
    ctx.prisma,
    {
      id: studySet.id,
      title: studySet.title,
      userId: studySet.userId,
    },
    { includeCounts: false },
  );

  const targets = input.includeSelf
    ? subtree
    : subtree.filter((d) => d.id !== studySet.id);

  // Ensure root deck is included if includeSelf === true and subtree missed it
  if (input.includeSelf && !targets.some((d) => d.id === studySet.id)) {
    targets.unshift({
      id: studySet.id,
      title: studySet.title,
      description: studySet.description,
      userId: studySet.userId,
      tags: ["anki"],
      ankiTemplate: studySet.ankiTemplate,
      _count: { terms: 0 },
    });
  }

  await syncDeckTemplateOptions(ctx, targets, preset.id, presetOptions);

  return {
    presetId: preset.id,
    updatedCount: targets.length,
    updatedDeckIds: targets.map((d) => d.id),
  };
};
