import fs from "fs";
import { renderAnkiCard, RenderedCard } from "./template";
import {
  extractCollection,
  type RawAnkiRevlog,
  type RawExtractedCollection,
} from "./extractor";

export { decodeProtobufMedia } from "./extractor";
export type { RawAnkiRevlog, RawExtractedCollection } from "./extractor";

export interface ParsedCard {
  id: string;
  noteId: string;
  deckId: string;
  ord?: number;
  front: string;
  back: string;
  rawFields: Record<string, string>;
  audioFiles: string[];
  imageFiles: string[];
  tags: string[];
  clozeOrdinal?: number;
  srs?: {
    type: number;
    queue: number;
    interval: number;
    factor: number;
    reps: number;
    lapses: number;
    due: number;
    left: number;
    mod: number;
    data?: string | { s?: number; d?: number; dr?: number; decay?: number } | null;
  };
}

export interface ParsedDeckTemplate {
  fields: string[];
  qfmt: string;
  afmt: string;
  css: string;
  isCloze?: boolean;
}

export interface ParsedDeck {
  id: string;
  name: string;
  parentName?: string;
  template?: ParsedDeckTemplate;
  cards: ParsedCard[];
}

export interface ParseApkgResult {
  collectionCreatedAt: number;
  decks: ParsedDeck[];
  revlogs: RawAnkiRevlog[];
  mediaMap: Record<string, string>; // zipEntryName -> originalFilename
}

export async function parseAnkiPackage(
  apkgInput: Buffer | string,
  options?: { mediaUrlPrefix?: string; includeRevlog?: boolean }
): Promise<ParseApkgResult> {
  const buffer = Buffer.isBuffer(apkgInput)
    ? apkgInput
    : fs.readFileSync(apkgInput);

  // Extraction runs in-process (TypeScript port of extractor.py) so imports
  // work in serverless runtimes where no Python binary exists.
  const rawData: RawExtractedCollection = await extractCollection(buffer, {
    includeRevlog: options?.includeRevlog,
  });

  const deckMap = new Map<string, ParsedDeck>();
  for (const [did, rawDname] of Object.entries(rawData.decks)) {
    // Normalize \x1f or :: into clean hierarchy
    const dname = rawDname.replace(/\x1f/g, "::");
    let parentName: string | undefined = undefined;
    if (dname.includes("::")) {
      const parts = dname.split("::");
      parentName = parts.slice(0, -1).join("::");
    }
    deckMap.set(did, {
      id: did,
      name: dname,
      parentName,
      cards: [],
    });
  }

  const prefix = options?.mediaUrlPrefix ?? "";

  // Process and render cards
  for (const card of rawData.cards) {
    const note = rawData.notes[card.noteId];
    if (!note) continue;

    const notetype = rawData.notetypes[note.mid];
    const tmpl =
      notetype?.templates[card.ord] ??
      notetype?.templates[0] ??
      notetype?.templates["0"] ?? {
        name: "Default",
        qfmt: "{{Front}}",
        afmt: "{{Back}}",
      };

    const clozeOrdinal = card.ord + 1;
    const rendered: RenderedCard = renderAnkiCard({
      qfmt: tmpl.qfmt,
      afmt: tmpl.afmt,
      fields: note.fields,
      clozeOrdinal,
      mediaUrlPrefix: prefix,
    });

    // Route filtered-deck cards (odid != 0) back to their home deck with original due
    const hasHomeDeck =
      typeof card.odid === "number" &&
      card.odid !== 0 &&
      deckMap.has(String(card.odid));
    const targetDeckId = hasHomeDeck ? String(card.odid) : card.deckId;
    const effectiveDue =
      hasHomeDeck && typeof card.odue === "number" ? card.odue : card.due;

    const parsedCard: ParsedCard = {
      id: card.id,
      noteId: card.noteId,
      deckId: targetDeckId,
      ord: card.ord,
      front: rendered.questionHtml,
      back: rendered.answerHtml,
      rawFields: note.fields,
      audioFiles: rendered.audioFiles,
      imageFiles: rendered.imageFiles,
      tags: note.tags,
      clozeOrdinal,
      srs: {
        type: card.type,
        queue: card.queue,
        interval: card.interval,
        factor: card.factor,
        reps: card.reps,
        lapses: card.lapses,
        due: effectiveDue,
        left: card.left,
        mod: card.mod,
        data: card.data,
      },
    };

    const deck = deckMap.get(targetDeckId);
    if (deck) {
      if (!deck.template && notetype) {
        deck.template = {
          fields: notetype.fields,
          qfmt: tmpl.qfmt,
          afmt: tmpl.afmt,
          css: notetype.css ?? "",
          isCloze: tmpl.qfmt.includes("{{cloze:"),
        };
      }
      deck.cards.push(parsedCard);
    }
  }

  // Filter out empty Default deck if other populated decks exist
  const decks = Array.from(deckMap.values()).filter(
    (d) => d.cards.length > 0 || d.name !== "Default"
  );

  return {
    collectionCreatedAt: rawData.collectionCreatedAt,
    decks,
    revlogs: rawData.revlogs,
    mediaMap: rawData.mediaMap,
  };
}
