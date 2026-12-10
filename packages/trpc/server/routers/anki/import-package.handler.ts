import fsSync from "fs";
import fs from "fs/promises";
import path from "path";
import JSZip from "jszip";
import * as fzstd from "fzstd";

import {
  compareDeckNames,
  disambiguateImportedDeckTitles,
  getAncestorDeckNames,
  normalizeDeckName,
} from "@pno/lib/src/anki/deck-tree";
import { parseAnkiPackage, type ParsedDeck } from "@pno/lib/src/anki/parser";
import {
  mapAnkiCardToSchedule,
  mapAnkiRevlogToRecord,
  summarizeRevlogsByCard,
} from "@pno/lib/src/anki/progress";
import { getAnkiDayKey } from "@pno/lib/src/anki/srs";
import {
  sanitizeAnkiHtml,
  stripFrontSidePrefix,
} from "@pno/lib/src/anki/template";
import {
  downloadAndDeleteTempCollection,
  uploadMediaBatchWithFailover,
} from "@pno/images/server/media-storage";

import { TRPCError } from "@trpc/server";

import type { NonNullableUserContext } from "../../lib/types";
import type { TImportPackageSchema } from "./import-package.schema";
import { isAnkiStudySet } from "./subtree";

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;

function sanitizeMediaFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "media";
  return base.replace(INVALID_FILENAME_CHARS, "_").slice(0, 180) || "media";
}

function resolveLocalUploadsDir(): string {
  const cwd = process.cwd();
  const directPublic = path.resolve(cwd, "public");
  if (fsSync.existsSync(directPublic)) {
    return path.join(directPublic, "uploads", "anki");
  }
  return path.resolve(cwd, "apps/next/public/uploads/anki");
}

function safeTruncate(str: string, maxLen = 1000): string {
  if (!str || str.length <= maxLen) return str;
  let cut = str.slice(0, maxLen);
  const lastOpen = cut.lastIndexOf("<");
  const lastClose = cut.lastIndexOf(">");
  if (lastOpen > lastClose) {
    cut = cut.slice(0, lastOpen);
  }
  return cut;
}

type ImportPackageOptions = {
  ctx: NonNullableUserContext;
  input: TImportPackageSchema;
};

export async function uploadFilesToGithubTree(
  files: { name: string; content: Buffer }[],
  importId?: string,
): Promise<string | null> {
  if (files.length === 0) return null;
  const safeImportId =
    importId?.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const prefix = `anki/imports/${safeImportId}`;
  const res = await uploadMediaBatchWithFailover(files, prefix);
  return res?.mediaBase ?? null;
}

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

export interface ImportAnkiBufferOptions {
  mediaBaseOverride?: string;
  importProgress?: boolean;
}

export async function importAnkiBuffer(
  ctx: NonNullableUserContext,
  buffer: Buffer,
  _fileName: string,
  optionsOrMediaBase?: string | ImportAnkiBufferOptions,
) {
  const userId = ctx.session.user.id;
  const opts: ImportAnkiBufferOptions =
    typeof optionsOrMediaBase === "string"
      ? { mediaBaseOverride: optionsOrMediaBase, importProgress: true }
      : {
          mediaBaseOverride: optionsOrMediaBase?.mediaBaseOverride,
          importProgress: optionsOrMediaBase?.importProgress ?? true,
        };
  const importProgress = opts.importProgress !== false;

  // Parse collection metadata, cards, and optionally revlogs
  const parsed = await parseAnkiPackage(buffer, {
    mediaUrlPrefix: "/api/anki/media",
    includeRevlog: importProgress,
  });

  if (!parsed.decks.length) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No decks found in Anki package.",
    });
  }

  // Only extract media files actually referenced by imported cards
  const usedMediaNames = new Set<string>();
  for (const deck of parsed.decks) {
    for (const card of deck.cards) {
      for (const a of card.audioFiles) usedMediaNames.add(a);
      for (const img of card.imageFiles) usedMediaNames.add(img);
    }
  }

  let mediaBase: string | null = opts.mediaBaseOverride ?? null;
  const loadMediaFiles = async () => {
    const files: { name: string; content: Buffer }[] = [];
    if (Object.keys(parsed.mediaMap).length === 0) return files;
    const zip = await JSZip.loadAsync(buffer);
    for (const [entryId, realName] of Object.entries(parsed.mediaMap)) {
      if (usedMediaNames.size > 0 && !usedMediaNames.has(realName)) {
        continue;
      }
      const fileEntry = zip.file(entryId);
      if (fileEntry) {
        let content = await fileEntry.async("nodebuffer");
        if (
          content.length >= 4 &&
          content[0] === 0x28 &&
          content[1] === 0xb5 &&
          content[2] === 0x2f &&
          content[3] === 0xfd
        ) {
          content = Buffer.from(fzstd.decompress(content));
        }
        files.push({ name: sanitizeMediaFilename(realName), content });
      }
    }
    return files;
  };

  let extractedFiles: { name: string; content: Buffer }[] = [];
  if (!mediaBase) {
    extractedFiles = await loadMediaFiles();
    if (extractedFiles.length > 0) {
      mediaBase = await uploadFilesToGithubTree(extractedFiles);
    }
  }

  if (!mediaBase && extractedFiles.length > 0) {
    if (process.env.VERCEL === "1") {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Media storage upload failed for Anki package.",
      });
    }
    const uploadsBase = resolveLocalUploadsDir();
    try {
      await fs.mkdir(uploadsBase, { recursive: true });
      for (const file of extractedFiles) {
        await fs.writeFile(path.join(uploadsBase, file.name), file.content);
      }
    } catch (err) {
      console.warn("Media extraction warning:", err);
    }
  }

  const rewriteMedia = (html: string) =>
    mediaBase ? html.split("/api/anki/media/").join(`${mediaBase}/`) : html;

  const nonEmptyDecks =
    parsed.decks.length > 1
      ? parsed.decks.filter((d) => d.cards.length > 0)
      : parsed.decks;

  if (
    nonEmptyDecks.length === 0 ||
    nonEmptyDecks.every((d) => !d.cards.length)
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This Anki package contains no importable cards.",
    });
  }

  // Normalize deck titles with "::" and ensure every ancestor deck exists
  const parsedByNormTitle = new Map<string, ParsedDeck>();
  for (const d of parsed.decks) {
    const norm = normalizeDeckName(d.name) || d.name.trim() || "Anki Deck";
    if (!parsedByNormTitle.has(norm)) {
      parsedByNormTitle.set(norm, { ...d, name: norm, cards: [...d.cards] });
    } else {
      parsedByNormTitle.get(norm)!.cards.push(...d.cards);
    }
  }

  const decksToEnsure = new Map<string, ParsedDeck>();
  for (const d of nonEmptyDecks) {
    const norm = normalizeDeckName(d.name) || d.name.trim() || "Anki Deck";
    const entry = parsedByNormTitle.get(norm) ?? { ...d, name: norm };
    decksToEnsure.set(norm, entry);

    for (const ancestorTitle of getAncestorDeckNames(norm)) {
      if (!decksToEnsure.has(ancestorTitle)) {
        const parsedAncestor = parsedByNormTitle.get(ancestorTitle);
        decksToEnsure.set(
          ancestorTitle,
          parsedAncestor ?? {
            id: `ancestor:${ancestorTitle}`,
            name: ancestorTitle,
            template: entry.template,
            cards: [],
          },
        );
      }
    }
  }

  const orderedDecks = Array.from(decksToEnsure.values()).sort((a, b) => {
    const depthDiff = a.name.split("::").length - b.name.split("::").length;
    if (depthDiff !== 0) return depthDiff;
    return compareDeckNames(a.name, b.name);
  });

  // Disambiguate colliding root deck names so re-importing never merges into or deletes another import's subdecks
  const existingUserSets = await ctx.prisma.studySet.findMany({
    where: { userId, created: true },
    select: { id: true, title: true, tags: true, description: true },
  });
  const existingAnkiTitles = existingUserSets
    .filter(isAnkiStudySet)
    .map((s) => s.title);
  const titleRemap = disambiguateImportedDeckTitles(
    orderedDecks.map((d) => d.name),
    existingAnkiTitles,
  );
  for (const deck of orderedDecks) {
    deck.name = titleRemap.get(deck.name) ?? deck.name;
  }

  const existingAncestorByTitle = new Map<string, string>();

  const now = new Date();
  const todayDayKey = getAnkiDayKey(now);
  const importId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const buildApkgNoteKey = (noteId: string): string =>
    `apkg:${importId}:${noteId}`.slice(0, 64);
  const revlogSummaryByCard = importProgress
    ? summarizeRevlogsByCard(parsed.revlogs)
    : new Map();

  const createdStudySetIds: string[] = [];

  try {
    let firstSetId = "";
    let rootDeckId = "";
    let rootDeckTitle = "";
    let totalTerms = 0;
    let schedulesImported = 0;
    let revlogsImported = 0;
    const cardIdToTerm = new Map<string, { termId: string; studySetId: string }>();

    const resolvedMediaPrefix = mediaBase ?? "/api/anki/media";

    for (const deck of orderedDecks) {
      const cleanTitle = deck.name.slice(0, 255);
      const existingEmptyId =
        deck.cards.length === 0
          ? existingAncestorByTitle.get(deck.name)
          : undefined;

      if (existingEmptyId) {
        if (!rootDeckId) {
          rootDeckId = existingEmptyId;
          rootDeckTitle = cleanTitle;
        }
        if (!firstSetId) firstSetId = existingEmptyId;
        continue;
      }

      const studySet = await ctx.prisma.studySet.create({
        data: {
          title: cleanTitle,
          description:
            deck.cards.length > 0
              ? `Imported from Anki (${deck.cards.length} cards)`.slice(
                  0,
                  2000,
                )
              : "Imported from Anki",
          userId,
          created: true,
          tags: ["anki"],
          ankiTemplate: deck.template
            ? {
                presetId: "imported",
                fields: deck.template.fields,
                qfmt: deck.template.qfmt,
                afmt: deck.template.afmt,
                css: deck.template.css,
                isCloze: deck.template.isCloze,
              }
            : undefined,
        },
      });
      createdStudySetIds.push(studySet.id);

      await ctx.prisma.container.create({
        data: {
          userId,
          entityId: studySet.id,
          type: "StudySet",
          viewedAt: now,
        },
      });

      if (!firstSetId) firstSetId = studySet.id;
      if (!rootDeckId) {
        rootDeckId = studySet.id;
        rootDeckTitle = cleanTitle;
      }

      if (deck.cards.length === 0) {
        continue;
      }

      // Insert terms in batches of 400 with controlled concurrency (avoids 60s interactive tx timeouts & MySQL placeholder limits)
      const TERM_BATCH_SIZE = 400;
      const termChunks: Array<{
        offset: number;
        cards: typeof deck.cards;
      }> = [];
      for (let i = 0; i < deck.cards.length; i += TERM_BATCH_SIZE) {
        termChunks.push({
          offset: i,
          cards: deck.cards.slice(i, i + TERM_BATCH_SIZE),
        });
      }

      await runWithConcurrency(termChunks, 3, async ({ offset, cards }) => {
        await ctx.prisma.term.createMany({
          data: cards.map((c, idx) => {
            const firstImg = c.imageFiles[0];
            let assetUrl: string | null = null;
            if (firstImg) {
              const safeName = encodeURIComponent(
                sanitizeMediaFilename(firstImg),
              );
              const candidate = mediaBase
                ? `${mediaBase}/${safeName}`
                : `/api/anki/media/${safeName}`;
              assetUrl = candidate.length <= 255 ? candidate : null;
            }
            const rewrittenFront = rewriteMedia(c.front);
            const rewrittenBack = stripFrontSidePrefix(
              rewrittenFront,
              rewriteMedia(c.back),
            );
            const normalizedFields: Record<string, string> = {};
            for (const [fKey, fVal] of Object.entries(c.rawFields ?? {})) {
              normalizedFields[fKey] = sanitizeAnkiHtml(
                fVal,
                resolvedMediaPrefix,
              ).html;
            }
            const noteKey = buildApkgNoteKey(c.noteId);
            return {
              word: safeTruncate(rewrittenFront, 32000),
              definition: safeTruncate(rewrittenBack, 32000),
              wordRichText: {
                ankiFields: normalizedFields,
                ankiCardId: c.id,
                ankiNoteId: c.noteId,
                ...(c.ord !== undefined ? { ankiCardOrd: c.ord } : {}),
                ...(c.tags.length > 0 ? { ankiTags: c.tags } : {}),
                ...(c.clozeOrdinal !== undefined
                  ? { clozeOrdinal: c.clozeOrdinal }
                  : {}),
              },
              ankiNoteId: noteKey,
              ankiCardOrd: c.ord ?? null,
              ...(c.tags.length > 0 ? { ankiTags: c.tags } : {}),
              rank: offset + idx,
              studySetId: studySet.id,
              assetUrl,
            };
          }),
        });
      });

      if (importProgress) {
        const createdTerms = await ctx.prisma.term.findMany({
          where: { studySetId: studySet.id },
          select: { id: true, rank: true },
        });
        const rankToTermId = new Map<number, string>(
          createdTerms.map((t) => [t.rank, t.id]),
        );

        const scheduleRows: Array<{
          userId: string;
          termId: string;
          studySetId: string;
          ankiNoteId: string;
          queue:
            | "New"
            | "Learning"
            | "Review"
            | "DayLearn"
            | "Suspended"
            | "UserBuried"
            | "SchedBuried"
            | "PreviewRepeat";
          cardType: "New" | "Learning" | "Review" | "Relearning";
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

        for (let idx = 0; idx < deck.cards.length; idx++) {
          const c = deck.cards[idx]!;
          const termId = rankToTermId.get(idx);
          if (!termId) continue;

          cardIdToTerm.set(c.id, { termId, studySetId: studySet.id });

          const mappedSchedule = mapAnkiCardToSchedule({
            srs: c.srs,
            collectionCreatedAt: parsed.collectionCreatedAt,
            revlogSummary: revlogSummaryByCard.get(c.id),
            now,
            todayDayKey,
          });
          if (mappedSchedule) {
            scheduleRows.push({
              userId,
              termId,
              studySetId: studySet.id,
              ankiNoteId: buildApkgNoteKey(c.noteId),
              ...mappedSchedule,
            });
          }
        }

        if (scheduleRows.length > 0) {
          const SCHEDULE_BATCH_SIZE = 1000;
          const scheduleChunks: Array<typeof scheduleRows> = [];
          for (let i = 0; i < scheduleRows.length; i += SCHEDULE_BATCH_SIZE) {
            scheduleChunks.push(
              scheduleRows.slice(i, i + SCHEDULE_BATCH_SIZE),
            );
          }
          await runWithConcurrency(scheduleChunks, 4, async (chunk) => {
            await ctx.prisma.ankiCardSchedule.createMany({
              data: chunk,
              skipDuplicates: true,
            });
          });
          schedulesImported += scheduleRows.length;
        }
      }

      totalTerms += deck.cards.length;
    }

    if (importProgress && parsed.revlogs.length > 0 && cardIdToTerm.size > 0) {
      const REVLOG_BATCH_SIZE = 1500;
      type RevlogRow = {
        userId: string;
        termId: string;
        studySetId: string;
        rating: number;
        kind: "Learning" | "Review" | "Relearning" | "Filtered" | "Manual";
        interval: number;
        lastInterval: number;
        easeFactor: number;
        takenMillis: number;
        reviewedAt: Date;
      };
      const revlogChunks: RevlogRow[][] = [];
      let currentChunk: RevlogRow[] = [];

      for (const rawRev of parsed.revlogs) {
        const target = cardIdToTerm.get(rawRev.cardId);
        if (!target) continue;
        const mapped = mapAnkiRevlogToRecord(rawRev);
        if (!mapped) continue;

        currentChunk.push({
          userId,
          termId: target.termId,
          studySetId: target.studySetId,
          ...mapped,
        });
        revlogsImported += 1;

        if (currentChunk.length >= REVLOG_BATCH_SIZE) {
          revlogChunks.push(currentChunk);
          currentChunk = [];
        }
      }
      if (currentChunk.length > 0) {
        revlogChunks.push(currentChunk);
      }

      await runWithConcurrency(revlogChunks, 4, async (chunk) => {
        await ctx.prisma.ankiReviewLog.createMany({
          data: chunk,
          skipDuplicates: true,
        });
      });
    }

    return {
      createdSetId: rootDeckId || firstSetId,
      folderId: undefined as string | undefined,
      title: rootDeckTitle || orderedDecks[0]?.name || "Anki Deck",
      termsCount: totalTerms,
      decksCount: orderedDecks.length,
      schedulesImported,
      revlogsImported,
    };
  } catch (err) {
    if (createdStudySetIds.length > 0) {
      await ctx.prisma.studySet
        .deleteMany({
          where: { id: { in: createdStudySetIds }, userId },
        })
        .catch(() => {});
      await ctx.prisma.container
        .deleteMany({
          where: { entityId: { in: createdStudySetIds }, userId },
        })
        .catch(() => {});
    }
    throw err;
  }
}

export const importPackageHandler = async ({
  ctx,
  input,
}: ImportPackageOptions) => {
  let buffer: Buffer;
  if (input.collectionObjectKey) {
    buffer = await downloadAndDeleteTempCollection(input.collectionObjectKey);
  } else if (input.fileBase64) {
    buffer = Buffer.from(input.fileBase64, "base64");
  } else {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Missing Anki package payload.",
    });
  }

  return importAnkiBuffer(ctx, buffer, input.fileName, {
    mediaBaseOverride: input.mediaBaseOverride,
    importProgress: input.importProgress,
  });
};

export default importPackageHandler;
