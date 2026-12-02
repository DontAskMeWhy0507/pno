import type { AnkiQueue } from "./srs";

const DAY_MS = 86_400_000;

export interface AnkiConnectCardInfo {
  cardId: number;
  note: number;
  deckName: string;
  modelName: string;
  question: string;
  answer: string;
  fields: Record<string, { value: string; order: number }>;
  queue: number;
  type: number;
  due: number;
  interval: number;
  factor: number;
  reps: number;
  lapses: number;
  left: number;
  mod: number;
}

export interface MappedAnkiConnectSchedule {
  queue: AnkiQueue;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  lastReviewedAt: Date | null;
}

/**
 * Maps an AnkiConnect `cardsInfo` card state into PNO's `AnkiCardSchedule` fields.
 */
export function mapAnkiConnectCardToSchedule(
  card: Pick<
    AnkiConnectCardInfo,
    "queue" | "type" | "interval" | "factor" | "reps" | "lapses" | "due" | "mod"
  >,
  nowMs = Date.now(),
): MappedAnkiConnectSchedule {
  let queue: AnkiQueue = "New";
  switch (card.queue) {
    case -1:
      queue = "Suspended";
      break;
    case 0:
      queue = "New";
      break;
    case 1:
      queue = "Learning";
      break;
    case 2:
      queue = "Review";
      break;
    case 3:
      queue = "DayLearn";
      break;
    default:
      if (card.type === 2) queue = "Review";
      else if (card.type === 1 || card.type === 3) queue = "Learning";
      else queue = "New";
      break;
  }

  const easeFactor =
    card.factor >= 1300 ? Math.min(5000, Math.max(1300, card.factor)) : 2500;
  const interval = Math.max(0, Math.trunc(card.interval || 0));
  const reps = Math.max(0, Math.trunc(card.reps || 0));
  const lapses = Math.max(0, Math.trunc(card.lapses || 0));

  let due: Date;
  if (queue === "Learning" || queue === "DayLearn") {
    due =
      card.due > 1_000_000_000
        ? new Date(card.due * 1000)
        : new Date(nowMs);
  } else if (queue === "Review") {
    if (card.mod > 0 && interval > 0) {
      due = new Date(card.mod * 1000 + interval * DAY_MS);
    } else {
      due = new Date(nowMs + Math.max(0, interval) * DAY_MS);
    }
  } else {
    due = new Date(nowMs);
  }

  const lastReviewedAt =
    reps > 0 && card.mod > 0 ? new Date(card.mod * 1000) : null;

  return {
    queue,
    step: 0,
    interval,
    easeFactor,
    reps,
    lapses,
    due,
    lastReviewedAt,
  };
}

/**
 * Computes non-negative whole days until `dueDate` from `nowMs`, for AnkiConnect `setDueDate`.
 */
export function computeDueDaysFromNow(
  dueDate: Date | string,
  nowMs = Date.now(),
): number {
  const dueMs =
    typeof dueDate === "string" ? Date.parse(dueDate) : dueDate.getTime();
  if (!Number.isFinite(dueMs)) return 0;
  return Math.max(0, Math.round((dueMs - nowMs) / DAY_MS));
}

/**
 * Extracts local Anki media filenames from `[sound:...]` tags and `<img src="...">` attributes.
 * External HTTP(S), data URIs, and `/api/...` URLs are excluded.
 */
export function extractMediaFilenamesFromHtml(html: string): string[] {
  if (!html) return [];
  const found = new Set<string>();

  const soundRe = /\[sound:([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = soundRe.exec(html)) !== null) {
    const raw = (m[1] ?? "").trim();
    if (raw && !isExternalOrApiUrl(raw)) {
      found.add(raw);
    }
  }

  const imgRe = /<img[^>]+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (raw && !isExternalOrApiUrl(raw)) {
      found.add(raw);
    }
  }

  return Array.from(found);
}

function isExternalOrApiUrl(src: string): boolean {
  const lower = src.toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:") ||
    lower.startsWith("/api/")
  );
}

/**
 * Normalizes HTML front content into a lowercase plain-text key for fallback card matching.
 */
export function normalizeFrontMatchKey(html: string): string {
  if (!html) return "";
  return html
    .replace(/\[sound:[^\]]+\]/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Determines whether an incoming AnkiConnect schedule should overwrite the existing PNO schedule.
 */
export function shouldPullAnkiSchedule(
  existing: { reps: number; lastReviewedAt: Date | null } | null,
  incoming: { reps: number; mod: number },
  forceOverwrite = false,
): boolean {
  if (forceOverwrite || !existing) return true;
  if (incoming.reps > existing.reps) return true;
  if (incoming.reps < existing.reps) return false;
  const existingModSec = existing.lastReviewedAt
    ? Math.floor(existing.lastReviewedAt.getTime() / 1000)
    : 0;
  return incoming.mod > existingModSec;
}

/**
 * Determines whether PNO's schedule is newer/more progressed than AnkiConnect's and should be pushed.
 */
export function shouldPushPnoSchedule(
  pno: {
    reps: number;
    lastReviewedAt: Date | string | null;
    queue: string;
  },
  anki: { reps: number; mod: number; queue: number },
): boolean {
  const pnoSuspended = pno.queue === "Suspended";
  const ankiSuspended = anki.queue === -1;
  if (pnoSuspended !== ankiSuspended) return true;
  if (pno.reps > anki.reps) return true;
  if (pno.reps < anki.reps) return false;
  if (pno.reps === 0 && pno.queue === "New") return false;
  const pnoLastMs = pno.lastReviewedAt
    ? typeof pno.lastReviewedAt === "string"
      ? Date.parse(pno.lastReviewedAt)
      : pno.lastReviewedAt.getTime()
    : 0;
  const pnoLastSec = Number.isFinite(pnoLastMs) ? Math.floor(pnoLastMs / 1000) : 0;
  return pnoLastSec > anki.mod;
}
