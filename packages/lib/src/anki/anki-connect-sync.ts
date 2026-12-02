import type { AnkiDeckOptions, AnkiQueue } from "./srs";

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

export interface AnkiConnectDeckConfig {
  id?: number;
  name?: string;
  new?: {
    perDay?: number;
    delays?: number[];
    ints?: number[];
    initialFactor?: number;
  };
  rev?: {
    perDay?: number;
    maxIvl?: number;
    ivlFct?: number;
    ease4?: number;
    hardFactor?: number;
  };
  lapse?: {
    delays?: number[];
    mult?: number;
    minInt?: number;
    leechFails?: number;
    leechAction?: number;
  };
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
  createdAt: Date;
}

export interface MapAnkiConnectScheduleOptions {
  nowMs?: number;
  dayStartMs?: number;
  ankiToday?: number | null;
  introducedToday?: boolean;
  ratedToday?: boolean;
}

/**
 * Converts an AnkiConnect `getDeckConfig` payload into partial PNO `AnkiDeckOptions`.
 */
export function mapAnkiConnectDeckConfigToOptions(
  cfg: AnkiConnectDeckConfig | null | undefined,
): Partial<AnkiDeckOptions> {
  if (!cfg || typeof cfg !== "object") return {};
  const out: Partial<AnkiDeckOptions> = {};

  if (typeof cfg.new?.perDay === "number" && Number.isFinite(cfg.new.perDay)) {
    out.newCardsPerDay = Math.max(0, Math.min(9999, Math.trunc(cfg.new.perDay)));
  }
  if (
    Array.isArray(cfg.new?.delays) &&
    cfg.new.delays.length > 0 &&
    cfg.new.delays.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
  ) {
    out.learningStepsMinutes = cfg.new.delays.map((n) => Number(n));
  }
  if (Array.isArray(cfg.new?.ints)) {
    if (typeof cfg.new.ints[0] === "number" && cfg.new.ints[0] > 0) {
      out.graduatingIntervalDays = Math.trunc(cfg.new.ints[0]);
    }
    if (typeof cfg.new.ints[1] === "number" && cfg.new.ints[1] > 0) {
      out.easyIntervalDays = Math.trunc(cfg.new.ints[1]);
    }
  }
  if (
    typeof cfg.new?.initialFactor === "number" &&
    cfg.new.initialFactor >= 1300
  ) {
    out.startingEaseFactor = Math.min(5000, Math.trunc(cfg.new.initialFactor));
  }

  if (typeof cfg.rev?.perDay === "number" && Number.isFinite(cfg.rev.perDay)) {
    out.maxReviewsPerDay = Math.max(
      0,
      Math.min(9999, Math.trunc(cfg.rev.perDay)),
    );
  }
  if (typeof cfg.rev?.maxIvl === "number" && cfg.rev.maxIvl > 0) {
    out.maxIntervalDays = Math.trunc(cfg.rev.maxIvl);
  }
  if (typeof cfg.rev?.ivlFct === "number" && cfg.rev.ivlFct > 0) {
    out.intervalModifier = Number(cfg.rev.ivlFct);
  }
  if (typeof cfg.rev?.ease4 === "number" && cfg.rev.ease4 > 0) {
    out.easyIntervalBonus = Number(cfg.rev.ease4);
  }
  if (typeof cfg.rev?.hardFactor === "number" && cfg.rev.hardFactor > 0) {
    out.hardIntervalMultiplier = Number(cfg.rev.hardFactor);
  }

  if (
    Array.isArray(cfg.lapse?.delays) &&
    cfg.lapse.delays.length > 0 &&
    cfg.lapse.delays.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)
  ) {
    out.relearningStepsMinutes = cfg.lapse.delays.map((n) => Number(n));
  }
  if (typeof cfg.lapse?.mult === "number" && cfg.lapse.mult >= 0) {
    out.lapseNewIntervalMultiplier = Number(cfg.lapse.mult);
  }
  if (typeof cfg.lapse?.minInt === "number" && cfg.lapse.minInt > 0) {
    out.minimumLapseIntervalDays = Math.trunc(cfg.lapse.minInt);
  }
  if (typeof cfg.lapse?.leechFails === "number" && cfg.lapse.leechFails > 0) {
    out.leechThreshold = Math.trunc(cfg.lapse.leechFails);
  }
  if (typeof cfg.lapse?.leechAction === "number") {
    out.leechAction = cfg.lapse.leechAction === 1 ? "tag_only" : "suspend";
  }

  return out;
}

/**
 * Maps an AnkiConnect `cardsInfo` card state into PNO's `AnkiCardSchedule` fields.
 */
export function mapAnkiConnectCardToSchedule(
  card: Pick<
    AnkiConnectCardInfo,
    "queue" | "type" | "interval" | "factor" | "reps" | "lapses" | "due" | "mod"
  >,
  nowOrOptions: number | MapAnkiConnectScheduleOptions = Date.now(),
): MappedAnkiConnectSchedule {
  const opts: MapAnkiConnectScheduleOptions =
    typeof nowOrOptions === "number" ? { nowMs: nowOrOptions } : nowOrOptions;
  const nowMs = opts.nowMs ?? Date.now();
  const dayStartMs = opts.dayStartMs ?? nowMs - (nowMs % DAY_MS);
  const ankiToday =
    typeof opts.ankiToday === "number" && Number.isFinite(opts.ankiToday)
      ? Math.trunc(opts.ankiToday)
      : null;

  const isBuried = card.queue === -2 || card.queue === -3;

  let queue: AnkiQueue = "New";
  if (isBuried) {
    if (card.type === 2) queue = "Review";
    else if (card.type === 1 || card.type === 3) queue = "Learning";
    else queue = "New";
  } else {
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
  }

  const easeFactor =
    card.factor >= 1300 ? Math.min(5000, Math.max(1300, card.factor)) : 2500;
  const interval = Math.max(0, Math.trunc(card.interval || 0));
  const reps = Math.max(0, Math.trunc(card.reps || 0));
  const lapses = Math.max(0, Math.trunc(card.lapses || 0));

  let due: Date;
  if (isBuried) {
    // Postpone buried cards to tomorrow so PNO does not count them as due today
    due = new Date(dayStartMs + DAY_MS);
  } else if (queue === "Learning") {
    due =
      card.due > 1_000_000_000
        ? new Date(card.due * 1000)
        : new Date(nowMs);
  } else if (queue === "Review" || queue === "DayLearn") {
    if (ankiToday !== null) {
      const daysFromToday = card.due - ankiToday;
      due =
        daysFromToday <= 0
          ? new Date(dayStartMs)
          : new Date(dayStartMs + daysFromToday * DAY_MS);
    } else if (queue === "DayLearn") {
      due =
        card.due > 1_000_000_000
          ? new Date(card.due * 1000)
          : new Date(nowMs);
    } else if (card.mod > 0 && interval > 0) {
      due = new Date(card.mod * 1000 + interval * DAY_MS);
    } else {
      due = new Date(nowMs + Math.max(0, interval) * DAY_MS);
    }
  } else {
    due = new Date(nowMs);
  }

  const createdAt =
    opts.introducedToday === true
      ? new Date(nowMs)
      : new Date(dayStartMs - DAY_MS);

  let lastReviewedAt: Date | null = null;
  if (opts.ratedToday === true || opts.introducedToday === true) {
    lastReviewedAt = new Date(nowMs);
  } else if (reps > 0 && card.mod > 0) {
    const modMs = card.mod * 1000;
    lastReviewedAt =
      opts.ratedToday === false
        ? new Date(Math.min(modMs, dayStartMs - 1000))
        : new Date(modMs);
  }

  return {
    queue,
    step: 0,
    interval,
    easeFactor,
    reps,
    lapses,
    due,
    lastReviewedAt,
    createdAt,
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
 * Removes Anki Desktop inline `[anki:play:q:0]` audio tokens that leak into `cardsInfo` HTML.
 */
export function stripAnkiPlayPlaceholders(html: string): string {
  if (!html) return "";
  return html.replace(/\[anki:play:[^\]]+\]/gi, "").trim();
}

/**
 * Normalizes HTML front content into a lowercase plain-text key for fallback card matching.
 */
export function normalizeFrontMatchKey(html: string): string {
  if (!html) return "";
  return html
    .replace(/\[sound:[^\]]+\]/gi, " ")
    .replace(/\[anki:play:[^\]]+\]/gi, " ")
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

const PRIMARY_FIELD_NAMES = ["word", "front", "expression", "term", "question"];

/**
 * Extracts and normalizes the primary text field from an `ankiFields` map for fallback matching.
 */
export function extractPrimaryFieldKey(
  fields: Record<string, string> | null | undefined,
): string {
  if (!fields || typeof fields !== "object") return "";
  const entries = Object.entries(fields);
  if (entries.length === 0) return "";

  for (const preferred of PRIMARY_FIELD_NAMES) {
    const found = entries.find(
      ([key, val]) =>
        key.trim().toLowerCase() === preferred &&
        normalizeFrontMatchKey(val).length > 0,
    );
    if (found) {
      return normalizeFrontMatchKey(found[1]);
    }
  }

  for (const [, val] of entries) {
    const normalized = normalizeFrontMatchKey(val);
    if (normalized.length > 0) {
      return normalized;
    }
  }

  return "";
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
