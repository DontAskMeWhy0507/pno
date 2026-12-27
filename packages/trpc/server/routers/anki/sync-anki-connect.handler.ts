import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import {
  extractPrimaryFieldKey,
  hasExternalMediaReference,
  mapAnkiConnectCardToSchedule,
  normalizeFrontMatchKey,
  shouldPullAnkiSchedule,
  stripAnkiPlayPlaceholders,
} from "@pno/lib/src/anki/anki-connect-sync";
import { normalizeDeckName } from "@pno/lib/src/anki/deck-tree";
import {
  getAnkiPreset,
  parseAnkiDeckTemplate,
} from "@pno/lib/src/anki/presets";
import {
  getAnkiDayKey,
  getAnkiDayStart,
  resolveDeckOptions,
  type AnkiCardType,
  type AnkiQueue,
} from "@pno/lib/src/anki/srs";
import {
  sanitizeAnkiHtml,
  stripFrontSidePrefix,
} from "@pno/lib/src/anki/template";

import type { NonNullableUserContext } from "../../lib/types";
import { assertDeckOwner, safeTruncateHtml } from "./deck-mutations.handler";
import { ensureAncestorDecks, isAnkiStudySet } from "./subtree";
import type {
  TGetDeckSyncSnapshotSchema,
  TLinkAnkiConnectIdsSchema,
  TPullFromAnkiConnectSchema,
} from "./sync-anki-connect.schema";

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        const item = items[idx];
        if (item !== undefined) {
          await worker(item);
        }
      }
    },
  );
  await Promise.all(workers);
}

function asRecord(val: unknown): Record<string, unknown> {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

function readIntField(
  richText: unknown,
  key: "ankiCardId" | "ankiNoteId" | "ankiCardOrd",
): number | null {
  const rec = asRecord(richText);
  const v = rec[key];
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
}

function readAnkiNoteIdNum(term: {
  ankiNoteId?: string | null;
  wordRichText?: unknown;
}): number | null {
  const fromRich = readIntField(term.wordRichText, "ankiNoteId");
  if (fromRich !== null) return fromRich;
  if (typeof term.ankiNoteId === "string" && term.ankiNoteId.length > 0) {
    const stripped = term.ankiNoteId.startsWith("ac:")
      ? term.ankiNoteId.slice(3)
      : term.ankiNoteId;
    const parsed = Number(stripped);
    if (Number.isInteger(parsed)) return parsed;
  }
  return null;
}

function readAnkiCardOrd(term: {
  ankiCardOrd?: number | null;
  wordRichText?: unknown;
}): number | null {
  if (typeof term.ankiCardOrd === "number" && Number.isFinite(term.ankiCardOrd)) {
    return Math.trunc(term.ankiCardOrd);
  }
  return readIntField(term.wordRichText, "ankiCardOrd");
}

function formatAcNoteKey(ankiNoteId: number): string {
  return `ac:${ankiNoteId}`.slice(0, 64);
}

function extractFirstImageAssetUrl(
  rawStrings: string[],
  mediaBase: string | null,
): string | null {
  const imgRe = /<img[^>]+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  for (const s of rawStrings) {
    if (!s) continue;
    const m = imgRe.exec(s);
    const src = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
    if (!src) continue;
    if (/^(https?:|data:|\/api\/)/i.test(src)) {
      return src.length <= 255 ? src : null;
    }
    const baseName = src.replace(/\\/g, "/").split("/").pop() ?? src;
    const encoded = encodeURIComponent(baseName);
    const candidate = mediaBase
      ? `${mediaBase}/${encoded}`
      : `/api/anki/media/${encoded}`;
    if (candidate.length <= 255) return candidate;
  }
  return null;
}

function buildMergedAnkiTemplate(params: {
  existingRaw: unknown;
  incomingTemplate?: {
    fields: string[];
    qfmt: string;
    afmt: string;
    css: string;
    isCloze: boolean;
  };
  incomingOptions?: Record<string, unknown>;
  ankiCrtDayOffset?: number | null;
}): Prisma.InputJsonValue | undefined {
  const existingParsed = parseAnkiDeckTemplate(params.existingRaw);
  const hasIncomingTpl = Boolean(params.incomingTemplate);
  const hasIncomingOpts = Boolean(
    params.incomingOptions && Object.keys(params.incomingOptions).length > 0,
  );
  const hasCrtOffset =
    typeof params.ankiCrtDayOffset === "number" &&
    Number.isFinite(params.ankiCrtDayOffset);

  if (!hasIncomingTpl && !hasIncomingOpts && !hasCrtOffset) {
    return undefined;
  }

  const baseTpl =
    existingParsed ??
    (hasIncomingTpl
      ? {
          presetId: "custom" as const,
          fields:
            params.incomingTemplate!.fields.length > 0
              ? params.incomingTemplate!.fields
              : ["Front", "Back"],
          qfmt: params.incomingTemplate!.qfmt || "{{Front}}",
          afmt:
            params.incomingTemplate!.afmt ||
            "{{FrontSide}}<hr id=answer>{{Back}}",
          css: params.incomingTemplate!.css,
          isCloze: params.incomingTemplate!.isCloze,
        }
      : getAnkiPreset("basic"));

  const mergedOptions = hasIncomingOpts
    ? {
        ...(existingParsed?.options ?? {}),
        ...params.incomingOptions,
      }
    : existingParsed?.options;

  const existingRawObj =
    params.existingRaw &&
    typeof params.existingRaw === "object" &&
    !Array.isArray(params.existingRaw)
      ? (params.existingRaw as Record<string, unknown>)
      : null;
  const existingOverrides =
    existingRawObj?.deckOverrides &&
    typeof existingRawObj.deckOverrides === "object" &&
    !Array.isArray(existingRawObj.deckOverrides)
      ? (existingRawObj.deckOverrides as Record<string, unknown>)
      : null;

  const incomingOverrides: Record<string, unknown> = {
    ...(existingOverrides ?? {}),
  };
  if (typeof params.incomingOptions?.newCardsPerDay === "number") {
    incomingOverrides.newCardsPerDay = params.incomingOptions.newCardsPerDay;
  }
  if (typeof params.incomingOptions?.maxReviewsPerDay === "number") {
    incomingOverrides.maxReviewsPerDay =
      params.incomingOptions.maxReviewsPerDay;
  }

  const resolvedCrtDayOffset = hasCrtOffset
    ? Math.trunc(params.ankiCrtDayOffset!)
    : existingParsed?.ankiCrtDayOffset;

  return {
    presetId: existingParsed?.presetId ?? baseTpl.presetId,
    fields: baseTpl.fields,
    qfmt: baseTpl.qfmt,
    afmt: baseTpl.afmt,
    css: baseTpl.css,
    isCloze: baseTpl.isCloze,
    ...(mergedOptions ? { options: mergedOptions } : {}),
    ...(Object.keys(incomingOverrides).length > 0
      ? { deckOverrides: incomingOverrides }
      : {}),
    ...(resolvedCrtDayOffset !== undefined
      ? { ankiCrtDayOffset: resolvedCrtDayOffset }
      : {}),
  } as Prisma.InputJsonValue;
}

export const pullFromAnkiConnectHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TPullFromAnkiConnectSchema;
}) => {
  const userId = ctx.session.user.id;
  const normalizedDeckName =
    normalizeDeckName(input.deckName) || input.deckName.trim();
  if (!normalizedDeckName) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Deck name cannot be empty.",
    });
  }

  const resolvedMediaPrefix = input.mediaBase ?? "/api/anki/media";
  const hasTemplatePayload = Boolean(
    input.qfmt ||
      input.afmt ||
      input.css ||
      (input.fields && input.fields.length > 0),
  );
  const incomingTemplate = hasTemplatePayload
    ? {
        fields: input.fields ?? [],
        qfmt: input.qfmt ?? "",
        afmt: input.afmt ?? "",
        css: input.css ?? "",
        isCloze: Boolean(input.isCloze),
      }
    : undefined;

  const ancestorTemplateJson = buildMergedAnkiTemplate({
    existingRaw: null,
    incomingTemplate,
  });

  await ensureAncestorDecks(
    ctx.prisma,
    userId,
    normalizedDeckName,
    ancestorTemplateJson,
  );

  // Locate or create the target Anki StudySet
  const candidateSets = await ctx.prisma.studySet.findMany({
    where: {
      userId,
      created: true,
      title: normalizedDeckName.slice(0, 255),
    },
    select: {
      id: true,
      title: true,
      tags: true,
      description: true,
      ankiTemplate: true,
    },
  });

  let targetSet = candidateSets.find((s) => isAnkiStudySet(s)) ?? null;
  const now = new Date();

  const existingDeckOpts = resolveDeckOptions(
    parseAnkiDeckTemplate(targetSet?.ankiTemplate)?.options ??
      (input.deckOptions as Record<string, unknown> | undefined),
  );
  const ankiCrtDayOffset =
    typeof input.ankiToday === "number" && Number.isFinite(input.ankiToday)
      ? Math.floor(
          getAnkiDayStart(
            now,
            existingDeckOpts.rolloverHour,
            input.timezoneOffsetMinutes,
          ).getTime() / 86_400_000,
        ) - Math.trunc(input.ankiToday)
      : null;

  const mergedTemplateJson = buildMergedAnkiTemplate({
    existingRaw: targetSet?.ankiTemplate ?? null,
    incomingTemplate,
    incomingOptions: input.deckOptions,
    ankiCrtDayOffset,
  });

  if (!targetSet) {
    const created = await ctx.prisma.studySet.create({
      data: {
        title: normalizedDeckName.slice(0, 255),
        description: "Synced with AnkiConnect",
        userId,
        created: true,
        tags: ["anki"],
        ...(mergedTemplateJson ? { ankiTemplate: mergedTemplateJson } : {}),
      },
      select: {
        id: true,
        title: true,
        tags: true,
        description: true,
        ankiTemplate: true,
      },
    });
    await ctx.prisma.container.create({
      data: {
        userId,
        entityId: created.id,
        type: "StudySet",
        viewedAt: now,
      },
    });
    targetSet = created;
  } else if (mergedTemplateJson) {
    await ctx.prisma.studySet.update({
      where: { id: targetSet.id },
      data: { ankiTemplate: mergedTemplateJson },
    });
    targetSet = { ...targetSet, ankiTemplate: mergedTemplateJson as Prisma.JsonValue };
  }

  const studySetId = targetSet.id;

  if (input.cards.length === 0) {
    return {
      studySetId,
      deckName: normalizedDeckName,
      createdCount: 0,
      updatedCount: 0,
      schedulesUpdated: 0,
    };
  }

  const existingTerms = await ctx.prisma.term.findMany({
    where: { studySetId, ephemeral: false },
    select: {
      id: true,
      word: true,
      definition: true,
      wordRichText: true,
      assetUrl: true,
      rank: true,
      ankiNoteId: true,
      ankiCardOrd: true,
      ankiTags: true,
    },
    orderBy: { rank: "asc" },
  });

  const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: { userId, studySetId },
    select: {
      id: true,
      termId: true,
      queue: true,
      reps: true,
      lastReviewedAt: true,
    },
  });
  const scheduleByTermId = new Map(
    existingSchedules.map((s) => [s.termId, s]),
  );

  type ExistingTermRow = (typeof existingTerms)[number];
  const termByCardId = new Map<number, ExistingTermRow>();
  const termByNoteAndOrd = new Map<string, ExistingTermRow>();
  const frontBuckets = new Map<string, ExistingTermRow[]>();
  const fieldKeyBuckets = new Map<string, ExistingTermRow[]>();

  let nextRank = 0;
  for (const t of existingTerms) {
    if (t.rank >= nextRank) nextRank = t.rank + 1;
    const cId = readIntField(t.wordRichText, "ankiCardId");
    const nId = readAnkiNoteIdNum(t);
    const ord = readAnkiCardOrd(t);
    if (cId !== null && !termByCardId.has(cId)) {
      termByCardId.set(cId, t);
    }
    if (nId !== null && ord !== null) {
      const compositeKey = `${nId}:${ord}`;
      if (!termByNoteAndOrd.has(compositeKey)) {
        termByNoteAndOrd.set(compositeKey, t);
      }
    }
    // Only index unlinked terms (without ankiCardId or ankiNoteId) for text/field fallback
    // so multi-card notes sharing the same fields never collide across sibling cards.
    if (cId === null && nId === null) {
      const fk = normalizeFrontMatchKey(t.word);
      if (fk) {
        const list = frontBuckets.get(fk) ?? [];
        list.push(t);
        frontBuckets.set(fk, list);
      }
      const rawAnkiFields = asRecord(t.wordRichText).ankiFields;
      if (
        rawAnkiFields &&
        typeof rawAnkiFields === "object" &&
        !Array.isArray(rawAnkiFields)
      ) {
        const pk = extractPrimaryFieldKey(
          rawAnkiFields as Record<string, string>,
        );
        if (pk) {
          const list = fieldKeyBuckets.get(pk) ?? [];
          list.push(t);
          fieldKeyBuckets.set(pk, list);
        }
      }
    }
  }

  const usedTermIds = new Set<string>();

  const hasExternalMedia = (t: ExistingTermRow): boolean =>
    hasExternalMediaReference(t.word, t.definition, t.assetUrl);

  type PreparedCard = {
    card: TPullFromAnkiConnectSchema["cards"][number];
    word: string;
    definition: string;
    wordRichText: Record<string, unknown>;
    assetUrl: string | null;
    ankiNoteKey: string;
    ankiCardOrd: number | null;
    ankiTags: string[] | undefined;
    ankiNewPosition: number | null;
    matchedTerm: ExistingTermRow | null;
  };

  const prepared: PreparedCard[] = [];

  for (const card of input.cards) {
    const cleanFrontRaw = stripAnkiPlayPlaceholders(card.front);
    const cleanBackRaw = stripAnkiPlayPlaceholders(card.back);

    const sanitizedFront = sanitizeAnkiHtml(
      cleanFrontRaw,
      resolvedMediaPrefix,
    ).html;
    const sanitizedBackRaw = sanitizeAnkiHtml(
      cleanBackRaw,
      resolvedMediaPrefix,
    ).html;
    const sanitizedBack = stripFrontSidePrefix(sanitizedFront, sanitizedBackRaw);

    const normalizedFields: Record<string, string> = {};
    for (const [fKey, fVal] of Object.entries(card.fields ?? {})) {
      normalizedFields[fKey] = sanitizeAnkiHtml(
        stripAnkiPlayPlaceholders(fVal),
        resolvedMediaPrefix,
      ).html;
    }

    const assetUrl = extractFirstImageAssetUrl(
      [cleanFrontRaw, cleanBackRaw, ...Object.values(card.fields ?? {})],
      input.mediaBase ?? null,
    );

    const word = safeTruncateHtml(sanitizedFront, 32000);
    const definition = safeTruncateHtml(sanitizedBack, 32000);

    // Match strictly by ankiCardId first, then composite (ankiNoteId, ord) — NEVER bare ankiNoteId!
    let matched = termByCardId.get(card.ankiCardId) ?? null;
    if (matched && usedTermIds.has(matched.id)) {
      matched = null;
    }
    if (!matched && typeof card.ord === "number") {
      const byNoteAndOrd = termByNoteAndOrd.get(
        `${card.ankiNoteId}:${card.ord}`,
      );
      if (byNoteAndOrd && !usedTermIds.has(byNoteAndOrd.id)) {
        matched = byNoteAndOrd;
      }
    }
    if (!matched) {
      const fk = normalizeFrontMatchKey(word);
      if (fk) {
        const candidates = (frontBuckets.get(fk) ?? []).filter(
          (t) => !usedTermIds.has(t.id),
        );
        if (candidates.length === 1) {
          matched = candidates[0]!;
        }
      }
    }
    if (!matched) {
      const pk = extractPrimaryFieldKey(card.fields);
      if (pk) {
        const candidates = (fieldKeyBuckets.get(pk) ?? []).filter(
          (t) => !usedTermIds.has(t.id),
        );
        if (candidates.length === 1) {
          matched = candidates[0]!;
        }
      }
    }

    if (matched) {
      usedTermIds.add(matched.id);
    }

    const existingRich = matched ? asRecord(matched.wordRichText) : {};
    const preserveExistingMedia = Boolean(
      matched && !input.mediaBase && hasExternalMedia(matched),
    );
    const cardOrd =
      typeof card.ord === "number"
        ? card.ord
        : matched
          ? readAnkiCardOrd(matched)
          : null;
    const normalizedTags = Array.isArray(card.tags)
      ? Array.from(new Set(card.tags.map((t) => t.trim()).filter(Boolean)))
      : undefined;

    const wordRichText: Record<string, unknown> = {
      ...existingRich,
      ankiFields:
        preserveExistingMedia && existingRich.ankiFields
          ? existingRich.ankiFields
          : normalizedFields,
      ankiCardId: card.ankiCardId,
      ankiNoteId: card.ankiNoteId,
      ...(cardOrd !== null ? { ankiCardOrd: cardOrd } : {}),
      ...(normalizedTags ? { ankiTags: normalizedTags } : {}),
      ankiMod: card.mod,
    };

    const ankiNewPosition =
      (card.queue === 0 || card.type === 0) &&
      typeof card.due === "number" &&
      Number.isFinite(card.due) &&
      card.due >= 0
        ? Math.min(2_147_483_647, Math.trunc(card.due))
        : null;

    prepared.push({
      card,
      word: preserveExistingMedia && matched ? matched.word : word,
      definition:
        preserveExistingMedia && matched ? matched.definition : definition,
      wordRichText,
      assetUrl:
        preserveExistingMedia && matched
          ? matched.assetUrl
          : assetUrl ?? matched?.assetUrl ?? null,
      ankiNoteKey: formatAcNoteKey(card.ankiNoteId),
      ankiCardOrd: cardOrd,
      ankiTags: normalizedTags,
      ankiNewPosition,
      matchedTerm: matched,
    });
  }

  const newItems: Array<{
    item: PreparedCard;
    rank: number;
  }> = [];
  const updateItems: Array<{
    item: PreparedCard;
    termId: string;
  }> = [];

  for (const item of prepared) {
    if (item.matchedTerm) {
      updateItems.push({ item, termId: item.matchedTerm.id });
    } else {
      newItems.push({ item, rank: item.ankiNewPosition ?? nextRank++ });
    }
  }

  if (newItems.length > 0) {
    await ctx.prisma.term.createMany({
      data: newItems.map(({ item, rank }) => ({
        word: item.word,
        definition: item.definition,
        wordRichText: item.wordRichText as Prisma.InputJsonValue,
        assetUrl: item.assetUrl,
        ankiNoteId: item.ankiNoteKey,
        ankiCardOrd: item.ankiCardOrd,
        ...(item.ankiTags !== undefined
          ? { ankiTags: item.ankiTags as Prisma.InputJsonValue }
          : {}),
        rank,
        studySetId,
      })),
    });
  }

  await runWithConcurrency(updateItems, 4, async ({ item, termId }) => {
    await ctx.prisma.term.update({
      where: { id: termId },
      data: {
        word: item.word,
        definition: item.definition,
        wordRichText: item.wordRichText as Prisma.InputJsonValue,
        ankiNoteId: item.ankiNoteKey,
        ...(item.ankiNewPosition !== null ? { rank: item.ankiNewPosition } : {}),
        ...(item.ankiCardOrd !== null ? { ankiCardOrd: item.ankiCardOrd } : {}),
        ...(item.ankiTags !== undefined
          ? { ankiTags: item.ankiTags as Prisma.InputJsonValue }
          : {}),
        ...(item.assetUrl ? { assetUrl: item.assetUrl } : {}),
      },
    });
  });

  let schedulesUpdated = 0;

  if (input.syncProgress) {
    const newRanks = Array.from(new Set(newItems.map((n) => n.rank)));
    const createdTermByCardId = new Map<number, string>();
    const createdTermByNoteOrd = new Map<string, string>();
    const createdTermByRank = new Map<number, string>();
    if (newRanks.length > 0) {
      const createdTerms = await ctx.prisma.term.findMany({
        where: {
          studySetId,
          rank: { in: newRanks },
        },
        select: {
          id: true,
          rank: true,
          ankiNoteId: true,
          ankiCardOrd: true,
          wordRichText: true,
        },
      });
      for (const ct of createdTerms) {
        const cId = readIntField(ct.wordRichText, "ankiCardId");
        if (cId !== null) {
          createdTermByCardId.set(cId, ct.id);
        }
        if (ct.ankiNoteId && ct.ankiCardOrd !== null) {
          createdTermByNoteOrd.set(`${ct.ankiNoteId}:${ct.ankiCardOrd}`, ct.id);
        }
        if (!createdTermByRank.has(ct.rank)) {
          createdTermByRank.set(ct.rank, ct.id);
        }
      }
    }

    const schedulesToCreate: Array<{
      userId: string;
      termId: string;
      studySetId: string;
      ankiNoteId: string;
      queue: AnkiQueue;
      cardType: AnkiCardType;
      step: number;
      interval: number;
      easeFactor: number;
      reps: number;
      lapses: number;
      due: Date;
      lastReviewedAt: Date | null;
      buriedDayKey: string | null;
      stability: number | null;
      difficulty: number | null;
      desiredRetention: number | null;
      decay: number | null;
      createdAt: Date;
    }> = [];

    const schedulesToUpdate: Array<{
      termId: string;
      ankiNoteId: string;
      mapped: ReturnType<typeof mapAnkiConnectCardToSchedule>;
      updateCreatedAt: boolean;
    }> = [];

    const parsedTpl = parseAnkiDeckTemplate(targetSet.ankiTemplate);
    const resolvedOpts = resolveDeckOptions(parsedTpl?.options);
    const nowMs = now.getTime();
    const dayStartMs = getAnkiDayStart(
      now,
      resolvedOpts.rolloverHour,
      input.timezoneOffsetMinutes,
    ).getTime();
    const todayDayKey = getAnkiDayKey(
      now,
      resolvedOpts.rolloverHour,
      input.timezoneOffsetMinutes,
    );

    const buildScheduleInput = (
      card: TPullFromAnkiConnectSchema["cards"][number],
    ) =>
      mapAnkiConnectCardToSchedule(
        {
          queue: card.queue,
          type: card.type,
          interval: card.interval,
          factor: card.easeFactor,
          reps: card.reps,
          lapses: card.lapses,
          ...(card.left !== undefined ? { left: card.left } : {}),
          due: card.due,
          mod: card.mod,
          stability: card.stability,
          difficulty: card.difficulty,
          desiredRetention: card.desiredRetention,
          decay: card.decay,
          data: card.data as
            | string
            | { s?: number; d?: number; dr?: number; decay?: number }
            | null
            | undefined,
          lastReviewedAtMs: card.lastReviewedAtMs,
        },
        {
          nowMs,
          dayStartMs,
          ankiToday: input.ankiToday ?? null,
          todayDayKey,
          introducedToday: card.introducedToday,
          ratedToday: card.ratedToday,
          learningStepsCount: resolvedOpts.learningStepsMinutes.length,
          relearningStepsCount: resolvedOpts.relearningStepsMinutes.length,
        },
      );

    for (const { item, rank } of newItems) {
      const termId =
        createdTermByCardId.get(item.card.ankiCardId) ??
        (item.ankiCardOrd !== null
          ? createdTermByNoteOrd.get(`${item.ankiNoteKey}:${item.ankiCardOrd}`)
          : undefined) ??
        createdTermByRank.get(rank);
      if (!termId) continue;
      const isPureNew =
        item.card.queue === 0 &&
        item.card.reps === 0 &&
        !item.card.introducedToday;
      if (isPureNew) continue;
      const mapped = buildScheduleInput(item.card);
      schedulesToCreate.push({
        userId,
        termId,
        studySetId,
        ankiNoteId: item.ankiNoteKey,
        queue: mapped.queue,
        cardType: mapped.cardType,
        step: mapped.step,
        interval: mapped.interval,
        easeFactor: mapped.easeFactor,
        reps: mapped.reps,
        lapses: mapped.lapses,
        due: mapped.due,
        lastReviewedAt: mapped.lastReviewedAt,
        buriedDayKey: mapped.buriedDayKey,
        stability: mapped.stability,
        difficulty: mapped.difficulty,
        desiredRetention: mapped.desiredRetention,
        decay: mapped.decay,
        createdAt: mapped.createdAt,
      });
    }

    for (const { item, termId } of updateItems) {
      const existing = scheduleByTermId.get(termId) ?? null;
      if (
        !shouldPullAnkiSchedule(
          existing,
          { reps: item.card.reps, mod: item.card.mod, queue: item.card.queue },
          input.forceOverwriteProgress,
        )
      ) {
        continue;
      }
      const isPureNew =
        item.card.queue === 0 &&
        item.card.reps === 0 &&
        !item.card.introducedToday;
      if (!existing && isPureNew) {
        continue;
      }
      const mapped = buildScheduleInput(item.card);
      if (!existing) {
        schedulesToCreate.push({
          userId,
          termId,
          studySetId,
          ankiNoteId: item.ankiNoteKey,
          queue: mapped.queue,
          cardType: mapped.cardType,
          step: mapped.step,
          interval: mapped.interval,
          easeFactor: mapped.easeFactor,
          reps: mapped.reps,
          lapses: mapped.lapses,
          due: mapped.due,
          lastReviewedAt: mapped.lastReviewedAt,
          buriedDayKey: mapped.buriedDayKey,
          stability: mapped.stability,
          difficulty: mapped.difficulty,
          desiredRetention: mapped.desiredRetention,
          decay: mapped.decay,
          createdAt: mapped.createdAt,
        });
      } else {
        schedulesToUpdate.push({
          termId,
          ankiNoteId: item.ankiNoteKey,
          mapped,
          updateCreatedAt:
            Boolean(item.card.introducedToday) ||
            Boolean(input.forceOverwriteProgress),
        });
      }
    }

    if (schedulesToCreate.length > 0) {
      await ctx.prisma.ankiCardSchedule.createMany({
        data: schedulesToCreate,
        skipDuplicates: true,
      });
      schedulesUpdated += schedulesToCreate.length;
    }

    await runWithConcurrency(
      schedulesToUpdate,
      4,
      async ({ termId, ankiNoteId, mapped, updateCreatedAt }) => {
        await ctx.prisma.ankiCardSchedule.update({
          where: {
            userId_termId: { userId, termId },
          },
          data: {
            queue: mapped.queue,
            cardType: mapped.cardType,
            ankiNoteId,
            step: mapped.step,
            interval: mapped.interval,
            easeFactor: mapped.easeFactor,
            reps: mapped.reps,
            lapses: mapped.lapses,
            due: mapped.due,
            lastReviewedAt: mapped.lastReviewedAt,
            buriedDayKey: mapped.buriedDayKey,
            stability: mapped.stability,
            difficulty: mapped.difficulty,
            desiredRetention: mapped.desiredRetention,
            decay: mapped.decay,
            ...(updateCreatedAt ? { createdAt: mapped.createdAt } : {}),
          },
        });
        schedulesUpdated += 1;
      },
    );
  }

  return {
    studySetId,
    deckName: normalizedDeckName,
    createdCount: newItems.length,
    updatedCount: updateItems.length,
    schedulesUpdated,
  };
};

export const getDeckSyncSnapshotHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TGetDeckSyncSnapshotSchema;
}) => {
  const userId = ctx.session.user.id;
  let studySet: {
    id: string;
    title: string;
    tags: Prisma.JsonValue;
    description: string;
  } | null = null;

  if (input.studySetId) {
    studySet = await ctx.prisma.studySet.findFirst({
      where: { id: input.studySetId, userId },
      select: { id: true, title: true, tags: true, description: true },
    });
  } else if (input.deckName) {
    const norm = normalizeDeckName(input.deckName) || input.deckName.trim();
    const candidates = await ctx.prisma.studySet.findMany({
      where: {
        userId,
        created: true,
        title: norm.slice(0, 255),
      },
      select: { id: true, title: true, tags: true, description: true },
    });
    studySet = candidates.find((c) => isAnkiStudySet(c)) ?? candidates[0] ?? null;
  }

  if (!studySet) {
    return null;
  }

  const [terms, schedules] = await Promise.all([
    ctx.prisma.term.findMany({
      where: { studySetId: studySet.id, ephemeral: false },
      select: {
        id: true,
        word: true,
        definition: true,
        wordRichText: true,
        ankiNoteId: true,
        ankiCardOrd: true,
        ankiTags: true,
        rank: true,
      },
      orderBy: { rank: "asc" },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, studySetId: studySet.id },
      select: {
        termId: true,
        queue: true,
        cardType: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        lastReviewedAt: true,
        buriedDayKey: true,
        stability: true,
        difficulty: true,
        desiredRetention: true,
        decay: true,
      },
    }),
  ]);

  const scheduleByTermId = new Map(schedules.map((s) => [s.termId, s]));

  return {
    studySetId: studySet.id,
    deckName: studySet.title,
    cards: terms.map((t) => {
      const rich = asRecord(t.wordRichText);
      const rawFields = rich.ankiFields;
      const ankiFields =
        rawFields && typeof rawFields === "object" && !Array.isArray(rawFields)
          ? (rawFields as Record<string, string>)
          : {};
      const sched = scheduleByTermId.get(t.id);
      return {
        termId: t.id,
        word: t.word,
        definition: t.definition,
        ankiFields,
        ankiCardId: readIntField(t.wordRichText, "ankiCardId"),
        ankiNoteId: readAnkiNoteIdNum(t),
        ankiCardOrd: readAnkiCardOrd(t),
        ankiTags: Array.isArray(t.ankiTags) ? (t.ankiTags as string[]) : [],
        schedule: sched
          ? {
              queue: sched.queue,
              cardType: sched.cardType,
              interval: sched.interval,
              easeFactor: sched.easeFactor,
              reps: sched.reps,
              lapses: sched.lapses,
              due: sched.due.toISOString(),
              lastReviewedAt: sched.lastReviewedAt?.toISOString() ?? null,
              buriedDayKey: sched.buriedDayKey,
              stability: sched.stability,
              difficulty: sched.difficulty,
              desiredRetention: sched.desiredRetention,
              decay: sched.decay,
            }
          : null,
      };
    }),
  };
};

export const linkAnkiConnectIdsHandler = async ({
  ctx,
  input,
}: {
  ctx: NonNullableUserContext;
  input: TLinkAnkiConnectIdsSchema;
}) => {
  await assertDeckOwner(ctx, input.studySetId);
  if (input.links.length === 0) return { linkedCount: 0 };

  const termIds = Array.from(new Set(input.links.map((l) => l.termId)));
  const terms = await ctx.prisma.term.findMany({
    where: {
      id: { in: termIds },
      studySetId: input.studySetId,
    },
    select: {
      id: true,
      wordRichText: true,
    },
  });
  const termById = new Map(terms.map((t) => [t.id, t]));

  let linkedCount = 0;
  await runWithConcurrency(input.links, 4, async (link) => {
    const existing = termById.get(link.termId);
    if (!existing) return;
    const rich = asRecord(existing.wordRichText);
    await ctx.prisma.term.update({
      where: { id: existing.id },
      data: {
        ankiNoteId: formatAcNoteKey(link.ankiNoteId),
        ...(typeof link.ord === "number" ? { ankiCardOrd: link.ord } : {}),
        wordRichText: {
          ...rich,
          ankiCardId: link.ankiCardId,
          ankiNoteId: link.ankiNoteId,
          ...(typeof link.ord === "number" ? { ankiCardOrd: link.ord } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    linkedCount += 1;
  });

  return { linkedCount };
};
