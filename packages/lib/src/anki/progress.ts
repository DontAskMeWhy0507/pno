import type { RawAnkiRevlog } from "./extractor";
import type { ParsedCard } from "./parser";
import type { AnkiQueue } from "./srs";
import type { AnkiStatsReviewKind } from "./stats";

const DAY_MS = 86_400_000;
const YEAR_2000_MS = Date.UTC(2000, 0, 1);
const YEAR_2100_MS = Date.UTC(2100, 0, 1);
const YEAR_2150_MS = Date.UTC(2150, 0, 1);

export interface CardRevlogSummary {
  firstReviewMs: number;
  lastReviewMs: number;
}

export interface MappedAnkiScheduleInput {
  queue: AnkiQueue;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  lastReviewedAt: Date | null;
  createdAt: Date;
}

export interface MappedAnkiRevlogInput {
  rating: number;
  kind: AnkiStatsReviewKind;
  interval: number;
  lastInterval: number;
  easeFactor: number;
  takenMillis: number;
  reviewedAt: Date;
}

function isValidReviewMs(ms: number): boolean {
  return Number.isFinite(ms) && ms >= YEAR_2000_MS && ms <= YEAR_2100_MS;
}

function clampScheduleDate(ms: number, fallback: Date): Date {
  if (!Number.isFinite(ms) || ms < YEAR_2000_MS || ms > YEAR_2150_MS) {
    return fallback;
  }
  return new Date(ms);
}

/**
 * Summarizes earliest and latest review timestamps per Anki card ID.
 * Ignores Manual entries (type >= 4) for `lastReviewMs` when earlier real reviews exist.
 */
export function summarizeRevlogsByCard(
  revlogs: RawAnkiRevlog[],
): Map<string, CardRevlogSummary> {
  const tracked = new Map<
    string,
    { firstMs: number; lastAnyMs: number; lastRealMs: number | null }
  >();

  for (const r of revlogs) {
    if (!isValidReviewMs(r.id)) continue;
    const isReal = r.type >= 0 && r.type < 4;
    const existing = tracked.get(r.cardId);
    if (!existing) {
      tracked.set(r.cardId, {
        firstMs: r.id,
        lastAnyMs: r.id,
        lastRealMs: isReal ? r.id : null,
      });
    } else {
      if (r.id < existing.firstMs) existing.firstMs = r.id;
      if (r.id > existing.lastAnyMs) existing.lastAnyMs = r.id;
      if (
        isReal &&
        (existing.lastRealMs === null || r.id > existing.lastRealMs)
      ) {
        existing.lastRealMs = r.id;
      }
    }
  }

  const out = new Map<string, CardRevlogSummary>();
  for (const [cardId, entry] of tracked.entries()) {
    out.set(cardId, {
      firstReviewMs: entry.firstMs,
      lastReviewMs: entry.lastRealMs ?? entry.lastAnyMs,
    });
  }
  return out;
}

function mapQueueFromCardType(type: number, due: number): AnkiQueue {
  if (type === 2) return "Review";
  if (type === 1) return "Learning";
  if (type === 3) return due > 1_000_000_000 ? "Learning" : "DayLearn";
  return "New";
}

function mapAnkiQueue(rawQueue: number, rawType: number, due: number): AnkiQueue {
  switch (rawQueue) {
    case -1:
      return "Suspended";
    case 0:
      return "New";
    case 1:
      return "Learning";
    case 2:
      return "Review";
    case 3:
      return "DayLearn";
    case 4:
    case -2:
    case -3:
      return mapQueueFromCardType(rawType, due);
    default:
      return mapQueueFromCardType(rawType, due);
  }
}

/**
 * Converts a parsed Anki `cards` row + `col.crt` + revlog summary into an
 * `AnkiCardSchedule` create payload. Returns `null` for completely untouched New cards.
 */
export function mapAnkiCardToSchedule(params: {
  srs?: ParsedCard["srs"] | null;
  collectionCreatedAt: number;
  revlogSummary?: CardRevlogSummary;
  now?: Date;
}): MappedAnkiScheduleInput | null {
  const srs = params.srs;
  if (!srs) return null;

  const now = params.now ?? new Date();
  const isUntouchedNew =
    srs.queue === 0 && srs.type === 0 && srs.reps === 0 && srs.lapses === 0;
  if (isUntouchedNew) {
    return null;
  }

  const crtMs =
    Number.isFinite(params.collectionCreatedAt) && params.collectionCreatedAt > 0
      ? params.collectionCreatedAt * 1000
      : now.getTime();

  const queue = mapAnkiQueue(srs.queue, srs.type, srs.due);
  const isRelearning =
    (queue === "Learning" || queue === "DayLearn") && srs.type === 3;

  let interval = 0;
  if (queue === "Review") {
    interval = Math.max(1, Math.round(srs.interval));
  } else if (isRelearning) {
    // srs.ts `isRelearningCard()` requires interval >= 1 on Learning/DayLearn
    interval = Math.max(1, Math.round(srs.interval));
  } else if (queue === "Suspended") {
    interval = Math.max(0, Math.round(srs.interval));
  }

  // Handle FSRS decks where cards.factor can be 0 or below SM-2 minimum
  const easeFactor =
    Number.isFinite(srs.factor) && srs.factor >= 1300
      ? Math.min(5000, Math.round(srs.factor))
      : 2500;

  let step = 0;
  if ((queue === "Learning" || queue === "DayLearn") && !isRelearning) {
    const remainingToday = srs.left > 0 ? srs.left % 1000 : 0;
    step = remainingToday === 1 ? 1 : 0;
  }

  let dueMs = now.getTime();
  if (queue === "Review" || queue === "DayLearn") {
    dueMs =
      srs.due > 1_000_000_000
        ? srs.due * 1000
        : crtMs + srs.due * DAY_MS;
  } else if (queue === "Learning") {
    if (srs.due > 1_000_000_000) {
      dueMs = srs.due * 1000;
    } else if (srs.due > 0 && srs.due < 100_000) {
      dueMs = crtMs + srs.due * DAY_MS;
    }
  } else if (queue === "Suspended") {
    if (srs.due > 1_000_000_000) {
      dueMs = srs.due * 1000;
    } else if (srs.type === 2 && Number.isFinite(srs.due)) {
      dueMs = crtMs + srs.due * DAY_MS;
    }
  }
  const due = clampScheduleDate(dueMs, now);

  let lastReviewedAt: Date | null = null;
  if (params.revlogSummary) {
    lastReviewedAt = new Date(params.revlogSummary.lastReviewMs);
  } else if (srs.reps > 0 && srs.mod > 1_000_000_000) {
    lastReviewedAt = clampScheduleDate(srs.mod * 1000, now);
  }

  // Backfill createdAt so previously studied/suspended cards do not exhaust today's new quota
  let createdAtMs: number;
  if (params.revlogSummary) {
    createdAtMs = params.revlogSummary.firstReviewMs;
  } else {
    const modMs = srs.mod > 1_000_000_000 ? srs.mod * 1000 : crtMs;
    createdAtMs = Math.min(modMs, now.getTime() - DAY_MS);
  }
  const createdAt = clampScheduleDate(
    createdAtMs,
    new Date(now.getTime() - DAY_MS),
  );

  return {
    queue,
    step,
    interval,
    easeFactor,
    reps: Math.max(0, Math.round(srs.reps)),
    lapses: Math.max(0, Math.round(srs.lapses)),
    due,
    lastReviewedAt,
    createdAt,
  };
}

function mapRevlogKind(type: number): AnkiStatsReviewKind {
  switch (type) {
    case 0:
      return "Learning";
    case 1:
      return "Review";
    case 2:
      return "Relearning";
    case 3:
      return "Filtered";
    default:
      return "Manual";
  }
}

/**
 * Converts a raw Anki `revlog` row into an `AnkiReviewLog` payload.
 * Returns `null` if the revlog timestamp (`id`) is outside the valid range.
 */
export function mapAnkiRevlogToRecord(
  raw: RawAnkiRevlog,
): MappedAnkiRevlogInput | null {
  if (!isValidReviewMs(raw.id)) return null;

  const rating = Math.max(1, Math.min(4, Math.round(raw.ease || 3)));
  const takenMillis = Math.max(0, Math.min(3_600_000, Math.round(raw.time || 0)));
  const easeFactor =
    Number.isFinite(raw.factor) && raw.factor >= 1300
      ? Math.min(5000, Math.round(raw.factor))
      : 2500;

  return {
    rating,
    kind: mapRevlogKind(raw.type),
    interval: Math.round(raw.interval || 0),
    lastInterval: Math.round(raw.lastInterval || 0),
    easeFactor,
    takenMillis,
    reviewedAt: new Date(raw.id),
  };
}
