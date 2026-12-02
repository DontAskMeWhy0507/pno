import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";

import {
  mapAnkiConnectCardToSchedule,
  normalizeFrontMatchKey,
  shouldPullAnkiSchedule,
} from "@pno/lib/src/anki/anki-connect-sync";
import { normalizeDeckName } from "@pno/lib/src/anki/deck-tree";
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
  key: "ankiCardId" | "ankiNoteId",
): number | null {
  const rec = asRecord(richText);
  const v = rec[key];
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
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
    input.qfmt || input.afmt || input.css || (input.fields && input.fields.length > 0),
  );
  const templateJson: Prisma.InputJsonValue | undefined = hasTemplatePayload
    ? ({
        presetId: "ankiconnect",
        fields: input.fields ?? [],
        qfmt: input.qfmt ?? "",
        afmt: input.afmt ?? "",
        css: input.css ?? "",
        isCloze: Boolean(input.isCloze),
      } as Prisma.InputJsonValue)
    : undefined;

  await ensureAncestorDecks(
    ctx.prisma,
    userId,
    normalizedDeckName,
    templateJson,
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

  if (!targetSet) {
    const created = await ctx.prisma.studySet.create({
      data: {
        title: normalizedDeckName.slice(0, 255),
        description: "Synced with AnkiConnect",
        userId,
        created: true,
        tags: ["anki"],
        ...(templateJson ? { ankiTemplate: templateJson } : {}),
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
  } else if (templateJson && !targetSet.ankiTemplate) {
    await ctx.prisma.studySet.update({
      where: { id: targetSet.id },
      data: { ankiTemplate: templateJson },
    });
  }

  const studySetId = targetSet.id;

  const existingTerms = await ctx.prisma.term.findMany({
    where: { studySetId, ephemeral: false },
    select: {
      id: true,
      word: true,
      definition: true,
      wordRichText: true,
      assetUrl: true,
      rank: true,
    },
    orderBy: { rank: "asc" },
  });

  const existingSchedules = await ctx.prisma.ankiCardSchedule.findMany({
    where: { userId, studySetId },
    select: {
      id: true,
      termId: true,
      reps: true,
      lastReviewedAt: true,
    },
  });
  const scheduleByTermId = new Map(
    existingSchedules.map((s) => [s.termId, s]),
  );

  const termByCardId = new Map<number, (typeof existingTerms)[number]>();
  const termByNoteId = new Map<number, (typeof existingTerms)[number]>();
  const frontBuckets = new Map<string, (typeof existingTerms)[number][]>();

  let nextRank = 0;
  for (const t of existingTerms) {
    if (t.rank >= nextRank) nextRank = t.rank + 1;
    const cId = readIntField(t.wordRichText, "ankiCardId");
    const nId = readIntField(t.wordRichText, "ankiNoteId");
    if (cId !== null && !termByCardId.has(cId)) {
      termByCardId.set(cId, t);
    }
    if (nId !== null && !termByNoteId.has(nId)) {
      termByNoteId.set(nId, t);
    }
    const fk = normalizeFrontMatchKey(t.word);
    if (fk) {
      const list = frontBuckets.get(fk) ?? [];
      list.push(t);
      frontBuckets.set(fk, list);
    }
  }

  const usedTermIds = new Set<string>();

  type PreparedCard = {
    card: TPullFromAnkiConnectSchema["cards"][number];
    word: string;
    definition: string;
    wordRichText: Record<string, unknown>;
    assetUrl: string | null;
    matchedTerm: (typeof existingTerms)[number] | null;
  };

  const prepared: PreparedCard[] = [];

  for (const card of input.cards) {
    const sanitizedFront = sanitizeAnkiHtml(
      card.front,
      resolvedMediaPrefix,
    ).html;
    const sanitizedBackRaw = sanitizeAnkiHtml(
      card.back,
      resolvedMediaPrefix,
    ).html;
    const sanitizedBack = stripFrontSidePrefix(sanitizedFront, sanitizedBackRaw);

    const normalizedFields: Record<string, string> = {};
    for (const [fKey, fVal] of Object.entries(card.fields ?? {})) {
      normalizedFields[fKey] = sanitizeAnkiHtml(
        fVal,
        resolvedMediaPrefix,
      ).html;
    }

    const assetUrl = extractFirstImageAssetUrl(
      [card.front, card.back, ...Object.values(card.fields ?? {})],
      input.mediaBase ?? null,
    );

    const word = safeTruncateHtml(sanitizedFront, 32000);
    const definition = safeTruncateHtml(sanitizedBack, 32000);

    let matched = termByCardId.get(card.ankiCardId) ?? null;
    if (matched && usedTermIds.has(matched.id)) {
      matched = null;
    }
    if (!matched) {
      const byNote = termByNoteId.get(card.ankiNoteId);
      if (byNote && !usedTermIds.has(byNote.id)) {
        matched = byNote;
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

    if (matched) {
      usedTermIds.add(matched.id);
    }

    const existingRich = matched ? asRecord(matched.wordRichText) : {};
    const wordRichText: Record<string, unknown> = {
      ...existingRich,
      ankiFields: normalizedFields,
      ankiCardId: card.ankiCardId,
      ankiNoteId: card.ankiNoteId,
      ankiMod: card.mod,
    };

    prepared.push({
      card,
      word,
      definition,
      wordRichText,
      assetUrl: assetUrl ?? matched?.assetUrl ?? null,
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
      newItems.push({ item, rank: nextRank++ });
    }
  }

  if (newItems.length > 0) {
    await ctx.prisma.term.createMany({
      data: newItems.map(({ item, rank }) => ({
        word: item.word,
        definition: item.definition,
        wordRichText: item.wordRichText as Prisma.InputJsonValue,
        assetUrl: item.assetUrl,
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
        ...(item.assetUrl ? { assetUrl: item.assetUrl } : {}),
      },
    });
  });

  let schedulesUpdated = 0;

  if (input.syncProgress) {
    const newRanks = newItems.map((n) => n.rank);
    const createdTermByRank = new Map<number, string>();
    if (newRanks.length > 0) {
      const createdTerms = await ctx.prisma.term.findMany({
        where: {
          studySetId,
          rank: { in: newRanks },
        },
        select: { id: true, rank: true },
      });
      for (const ct of createdTerms) {
        createdTermByRank.set(ct.rank, ct.id);
      }
    }

    const schedulesToCreate: Array<{
      userId: string;
      termId: string;
      studySetId: string;
      queue: "New" | "Learning" | "Review" | "DayLearn" | "Suspended";
      step: number;
      interval: number;
      easeFactor: number;
      reps: number;
      lapses: number;
      due: Date;
      lastReviewedAt: Date | null;
      createdAt: Date;
    }> = [];

    const schedulesToUpdate: Array<{
      termId: string;
      mapped: ReturnType<typeof mapAnkiConnectCardToSchedule>;
    }> = [];

    const nowMs = now.getTime();

    for (const { item, rank } of newItems) {
      const termId = createdTermByRank.get(rank);
      if (!termId) continue;
      if (item.card.queue === 0 && item.card.reps === 0) continue;
      const mapped = mapAnkiConnectCardToSchedule(
        { ...item.card, factor: item.card.easeFactor },
        nowMs,
      );
      schedulesToCreate.push({
        userId,
        termId,
        studySetId,
        ...mapped,
        createdAt: now,
      });
    }

    for (const { item, termId } of updateItems) {
      const existing = scheduleByTermId.get(termId) ?? null;
      if (
        !shouldPullAnkiSchedule(
          existing,
          { reps: item.card.reps, mod: item.card.mod },
          input.forceOverwriteProgress,
        )
      ) {
        continue;
      }
      if (!existing && item.card.queue === 0 && item.card.reps === 0) {
        continue;
      }
      const mapped = mapAnkiConnectCardToSchedule(
        { ...item.card, factor: item.card.easeFactor },
        nowMs,
      );
      if (!existing) {
        schedulesToCreate.push({
          userId,
          termId,
          studySetId,
          ...mapped,
          createdAt: now,
        });
      } else {
        schedulesToUpdate.push({ termId, mapped });
      }
    }

    if (schedulesToCreate.length > 0) {
      await ctx.prisma.ankiCardSchedule.createMany({
        data: schedulesToCreate,
        skipDuplicates: true,
      });
      schedulesUpdated += schedulesToCreate.length;
    }

    await runWithConcurrency(schedulesToUpdate, 4, async ({ termId, mapped }) => {
      await ctx.prisma.ankiCardSchedule.update({
        where: {
          userId_termId: { userId, termId },
        },
        data: {
          queue: mapped.queue,
          step: mapped.step,
          interval: mapped.interval,
          easeFactor: mapped.easeFactor,
          reps: mapped.reps,
          lapses: mapped.lapses,
          due: mapped.due,
          lastReviewedAt: mapped.lastReviewedAt,
        },
      });
      schedulesUpdated += 1;
    });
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
  let studySet: { id: string; title: string; tags: Prisma.JsonValue; description: string } | null =
    null;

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
        rank: true,
      },
      orderBy: { rank: "asc" },
    }),
    ctx.prisma.ankiCardSchedule.findMany({
      where: { userId, studySetId: studySet.id },
      select: {
        termId: true,
        queue: true,
        interval: true,
        easeFactor: true,
        reps: true,
        lapses: true,
        due: true,
        lastReviewedAt: true,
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
        ankiNoteId: readIntField(t.wordRichText, "ankiNoteId"),
        schedule: sched
          ? {
              queue: sched.queue,
              interval: sched.interval,
              easeFactor: sched.easeFactor,
              reps: sched.reps,
              lapses: sched.lapses,
              due: sched.due.toISOString(),
              lastReviewedAt: sched.lastReviewedAt?.toISOString() ?? null,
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
        wordRichText: {
          ...rich,
          ankiCardId: link.ankiCardId,
          ankiNoteId: link.ankiNoteId,
        } as Prisma.InputJsonValue,
      },
    });
    linkedCount += 1;
  });

  return { linkedCount };
};
