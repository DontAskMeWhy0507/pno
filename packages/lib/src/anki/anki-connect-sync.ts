import {
  getFsrsDecay,
  replayRevlogToMemoryState,
  type FsrsRevlogEntry,
  type FsrsRevlogKind,
} from "./fsrs";
import {
  getAnkiDayKey,
  type AnkiCardType,
  type AnkiDeckOptions,
  type AnkiNewGatherOrder,
  type AnkiNewSortOrder,
  type AnkiQueue,
  type AnkiReviewMix,
  type AnkiReviewSortOrder,
} from "./srs";

const DAY_MS = 86_400_000;
const FSRS_SYNC_EPSILON = 0.01;

export interface AnkiConnectCardInfo {
  cardId: number;
  note: number;
  ord?: number;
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
  stability?: number | null;
  difficulty?: number | null;
  desiredRetention?: number | null;
  decay?: number | null;
  data?: string | { s?: number; d?: number; dr?: number; decay?: number } | null;
  lastReviewedAtMs?: number | null;
}

export interface AnkiConnectCardReview {
  id: number;
  usn: number;
  ease: number;
  ivl: number;
  lastIvl: number;
  factor: number;
  time: number;
  type: number;
}

export interface AnkiConnectDeckConfig {
  id?: number;
  name?: string;
  new?: {
    perDay?: number;
    delays?: number[];
    ints?: number[];
    initialFactor?: number;
    bury?: boolean;
  };
  rev?: {
    perDay?: number;
    maxIvl?: number;
    ivlFct?: number;
    ease4?: number;
    hardFactor?: number;
    bury?: boolean;
  };
  lapse?: {
    delays?: number[];
    mult?: number;
    minInt?: number;
    leechFails?: number;
    leechAction?: number;
  };
  buryInterdayLearning?: boolean;
  newMix?: number;
  interdayLearningMix?: number;
  reviewOrder?: number;
  newSortOrder?: number;
  newGatherPriority?: number;
  fsrsParams6?: number[];
  fsrsParams5?: number[];
  fsrsWeights?: number[];
  desiredRetention?: number;
  sm2Retention?: number;
  maxTaken?: number;
  autoplay?: boolean;
  timer?: number | boolean;
}

export interface MappedAnkiConnectSchedule {
  queue: AnkiQueue;
  cardType: AnkiCardType;
  newPosition: number | null;
  step: number;
  interval: number;
  easeFactor: number;
  reps: number;
  lapses: number;
  due: Date;
  lastReviewedAt: Date | null;
  createdAt: Date;
  buriedDayKey: string | null;
  stability: number | null;
  difficulty: number | null;
  desiredRetention: number | null;
  decay: number | null;
}

export interface MapAnkiConnectScheduleOptions {
  nowMs?: number;
  dayStartMs?: number;
  ankiToday?: number | null;
  todayDayKey?: string;
  introducedToday?: boolean;
  ratedToday?: boolean;
  learningStepsCount?: number;
  relearningStepsCount?: number;
}

const ANKI_REVIEW_MIX_MAP: Record<number, AnkiReviewMix> = {
  0: "mix",
  1: "after_reviews",
  2: "before_reviews",
};

const ANKI_REVIEW_ORDER_MAP: Record<number, AnkiReviewSortOrder> = {
  0: "due_asc",
  1: "day_then_deck",
  2: "deck_then_day",
  3: "interval_asc",
  4: "interval_desc",
  5: "ease_asc",
  6: "ease_desc",
  7: "retrievability_asc",
  8: "random",
  9: "added",
  10: "reverse_added",
  11: "retrievability_desc",
  12: "relative_overdueness",
};

const ANKI_NEW_SORT_ORDER_MAP: Record<number, AnkiNewSortOrder> = {
  0: "card_type",
  1: "gather",
  2: "card_type_random",
  3: "random_note_card_type",
  4: "random",
};

const ANKI_NEW_GATHER_PRIORITY_MAP: Record<number, AnkiNewGatherOrder> = {
  0: "deck",
  1: "lowest_position",
  2: "highest_position",
  3: "random_notes",
  4: "random_cards",
  5: "deck_random_notes",
};

function isFiniteNumberArray(val: unknown): val is number[] {
  return (
    Array.isArray(val) &&
    val.length > 0 &&
    val.every((n) => typeof n === "number" && Number.isFinite(n))
  );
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
  if (typeof cfg.new?.bury === "boolean") {
    out.buryNew = cfg.new.bury;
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
  if (typeof cfg.rev?.bury === "boolean") {
    out.buryReviews = cfg.rev.bury;
  }

  if (
    Array.isArray(cfg.lapse?.delays) &&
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

  if (typeof cfg.buryInterdayLearning === "boolean") {
    out.buryInterdayLearning = cfg.buryInterdayLearning;
  }

  if (typeof cfg.newMix === "number" && ANKI_REVIEW_MIX_MAP[cfg.newMix]) {
    out.newMix = ANKI_REVIEW_MIX_MAP[cfg.newMix];
  }
  if (
    typeof cfg.interdayLearningMix === "number" &&
    ANKI_REVIEW_MIX_MAP[cfg.interdayLearningMix]
  ) {
    out.interdayLearnMix = ANKI_REVIEW_MIX_MAP[cfg.interdayLearningMix];
  }
  if (
    typeof cfg.reviewOrder === "number" &&
    ANKI_REVIEW_ORDER_MAP[cfg.reviewOrder]
  ) {
    out.reviewSortOrder = ANKI_REVIEW_ORDER_MAP[cfg.reviewOrder];
  }
  if (
    typeof cfg.newSortOrder === "number" &&
    ANKI_NEW_SORT_ORDER_MAP[cfg.newSortOrder]
  ) {
    out.newCardSortOrder = ANKI_NEW_SORT_ORDER_MAP[cfg.newSortOrder];
  }
  if (
    typeof cfg.newGatherPriority === "number" &&
    ANKI_NEW_GATHER_PRIORITY_MAP[cfg.newGatherPriority]
  ) {
    out.newCardGatherOrder = ANKI_NEW_GATHER_PRIORITY_MAP[cfg.newGatherPriority];
  }

  const rawFsrsWeights = isFiniteNumberArray(cfg.fsrsParams6)
    ? cfg.fsrsParams6
    : isFiniteNumberArray(cfg.fsrsParams5)
      ? cfg.fsrsParams5
      : isFiniteNumberArray(cfg.fsrsWeights)
        ? cfg.fsrsWeights
        : null;
  if (rawFsrsWeights) {
    out.fsrsWeights = rawFsrsWeights.map((n) => Number(n));
    out.schedulerAlgorithm = "fsrs";
  }

  if (
    typeof cfg.desiredRetention === "number" &&
    Number.isFinite(cfg.desiredRetention) &&
    cfg.desiredRetention > 0 &&
    cfg.desiredRetention < 1
  ) {
    out.fsrsDesiredRetention = Number(cfg.desiredRetention);
  }
  if (
    typeof cfg.sm2Retention === "number" &&
    Number.isFinite(cfg.sm2Retention) &&
    cfg.sm2Retention > 0 &&
    cfg.sm2Retention < 1
  ) {
    out.fsrsHistoricalRetention = Number(cfg.sm2Retention);
  }

  if (typeof cfg.maxTaken === "number" && Number.isFinite(cfg.maxTaken) && cfg.maxTaken > 0) {
    out.capAnswerTimeSecs = Math.max(5, Math.min(3600, Math.trunc(cfg.maxTaken)));
  }
  if (typeof cfg.autoplay === "boolean") {
    out.disableAutoplay = !cfg.autoplay;
  }
  if (typeof cfg.timer === "number" || typeof cfg.timer === "boolean") {
    out.showTimer = Boolean(cfg.timer);
  }

  return out;
}

function mapCardType(rawType: number): AnkiCardType {
  switch (rawType) {
    case 0:
      return "New";
    case 1:
      return "Learning";
    case 2:
      return "Review";
    case 3:
      return "Relearning";
    default:
      return "New";
  }
}

function parseOptionalFsrsData(
  card: Pick<
    AnkiConnectCardInfo,
    "stability" | "difficulty" | "desiredRetention" | "decay" | "data"
  >,
): {
  stability: number | null;
  difficulty: number | null;
  desiredRetention: number | null;
  decay: number | null;
} {
  let parsed: Record<string, unknown> | null = null;
  if (typeof card.data === "string" && card.data.trim()) {
    try {
      const obj = JSON.parse(card.data) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
  } else if (card.data && typeof card.data === "object" && !Array.isArray(card.data)) {
    parsed = card.data as Record<string, unknown>;
  }

  const pick = (direct: unknown, fallback: unknown): number | null => {
    if (typeof direct === "number" && Number.isFinite(direct)) return direct;
    if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
    return null;
  };

  return {
    stability: pick(card.stability, parsed?.s),
    difficulty: pick(card.difficulty, parsed?.d),
    desiredRetention: pick(card.desiredRetention, parsed?.dr),
    decay: pick(card.decay, parsed?.decay),
  };
}

/**
 * Maps an AnkiConnect `cardsInfo` card state into PNO's `AnkiCardSchedule` fields.
 */
export function mapAnkiConnectCardToSchedule(
  card: Pick<
    AnkiConnectCardInfo,
    "queue" | "type" | "interval" | "factor" | "reps" | "lapses" | "due" | "mod"
  > &
    Partial<
      Pick<
        AnkiConnectCardInfo,
        "left" | "stability" | "difficulty" | "desiredRetention" | "decay" | "data" | "lastReviewedAtMs"
      >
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

  const cardType = mapCardType(card.type);
  const isBuried = card.queue === -2 || card.queue === -3;

  let queue: AnkiQueue = "New";
  switch (card.queue) {
    case -3:
      queue = "UserBuried";
      break;
    case -2:
      queue = "SchedBuried";
      break;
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
    case 4:
      queue = "PreviewRepeat";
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

  // Determine underlying scheduling queue for due calculation (buried/suspended preserve original due!)
  const effectiveDueQueue: AnkiQueue =
    isBuried || queue === "Suspended"
      ? card.type === 2
        ? "Review"
        : card.type === 1 || card.type === 3
          ? card.due > 1_000_000_000
            ? "Learning"
            : "DayLearn"
          : "New"
      : queue;

  let due: Date;
  if (effectiveDueQueue === "Learning") {
    due =
      card.due > 1_000_000_000
        ? new Date(card.due * 1000)
        : new Date(nowMs);
  } else if (effectiveDueQueue === "Review" || effectiveDueQueue === "DayLearn") {
    if (ankiToday !== null) {
      const daysFromToday = card.due - ankiToday;
      due = new Date(dayStartMs + daysFromToday * DAY_MS);
    } else if (effectiveDueQueue === "DayLearn") {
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
  if (
    typeof card.lastReviewedAtMs === "number" &&
    Number.isFinite(card.lastReviewedAtMs) &&
    card.lastReviewedAtMs > 0
  ) {
    lastReviewedAt = new Date(card.lastReviewedAtMs);
  } else if (opts.ratedToday === true || opts.introducedToday === true) {
    lastReviewedAt = new Date(nowMs);
  } else if (reps > 0 && card.mod > 0) {
    const modMs = card.mod * 1000;
    lastReviewedAt =
      opts.ratedToday === false
        ? new Date(Math.min(modMs, dayStartMs - 1000))
        : new Date(modMs);
  }

  const buriedDayKey = isBuried
    ? (opts.todayDayKey ?? getAnkiDayKey(new Date(nowMs)))
    : null;
  const fsrs = parseOptionalFsrsData(card);

  const newPosition =
    effectiveDueQueue === "New" &&
    typeof card.due === "number" &&
    Number.isFinite(card.due) &&
    card.due >= 0
      ? Math.min(2_147_483_647, Math.trunc(card.due))
      : null;

  let step = 0;
  if (
    (cardType === "Learning" || cardType === "Relearning") &&
    typeof card.left === "number" &&
    Number.isFinite(card.left) &&
    card.left > 0
  ) {
    const remaining = Math.trunc(card.left) % 1000;
    const totalSteps =
      cardType === "Relearning"
        ? opts.relearningStepsCount
        : opts.learningStepsCount;
    if (typeof totalSteps === "number" && totalSteps > 0) {
      step = Math.min(Math.max(0, totalSteps - remaining), totalSteps - 1);
    } else if (remaining > 0) {
      step = cardType === "Relearning" ? 0 : remaining === 1 ? 1 : 0;
    }
  }

  return {
    queue,
    cardType,
    newPosition,
    step,
    interval,
    easeFactor,
    reps,
    lapses,
    due,
    lastReviewedAt,
    createdAt,
    buriedDayKey,
    stability: fsrs.stability,
    difficulty: fsrs.difficulty,
    desiredRetention: fsrs.desiredRetention,
    decay: fsrs.decay,
  };
}

/**
 * Computes non-negative whole days until `dueDate` from `dayStartMs` (when provided)
 * or `nowMs`, for AnkiConnect `setDueDate`.
 */
export function computeDueDaysFromNow(
  dueDate: Date | string,
  nowMs = Date.now(),
  opts?: { dayStartMs?: number },
): number {
  const dueMs =
    typeof dueDate === "string" ? Date.parse(dueDate) : dueDate.getTime();
  if (!Number.isFinite(dueMs)) return 0;
  const anchorMs =
    typeof opts?.dayStartMs === "number" && Number.isFinite(opts.dayStartMs)
      ? opts.dayStartMs
      : nowMs;
  return Math.max(0, Math.round((dueMs - anchorMs) / DAY_MS));
}

/**
 * Builds the `setDueDate` argument string for AnkiConnect Push without clobbering
 * existing Review `interval` or converting Learning/DayLearn cards into Review cards.
 */
export function buildAnkiConnectDueSpec(
  queue: string,
  days: number,
  interval: number,
): string | null {
  if (queue === "Learning" || queue === "DayLearn") {
    return null;
  }
  if (queue !== "Review") {
    return null;
  }
  const safeDays = Math.max(0, Math.trunc(days));
  const safeInterval = Math.max(0, Math.trunc(interval));
  if (safeDays > 0 && safeDays === safeInterval) {
    return `${safeDays}!`;
  }
  return `${safeDays}`;
}

/**
 * Checks whether stored card content references external media URLs (`<img src="http...">`,
 * `data-anki-sound="http..."`, `[sound:http...]`, or `assetUrl`), ignoring plain web hyperlinks.
 */
export function hasExternalMediaReference(
  word: string,
  definition: string,
  assetUrl: string | null | undefined,
): boolean {
  if (assetUrl && /^https?:\/\//i.test(assetUrl)) {
    return true;
  }
  const checkHtml = (html: string): boolean => {
    if (!html) return false;
    if (
      /<img\b[^>]*\bsrc\s*=\s*(?:"https?:\/\/|'https?:\/\/|https?:\/\/)/i.test(
        html,
      )
    ) {
      return true;
    }
    if (
      /\bdata-anki-sound\s*=\s*(?:"https?:\/\/|'https?:\/\/|https?:\/\/)/i.test(
        html,
      )
    ) {
      return true;
    }
    if (/\[sound:\s*https?:\/\//i.test(html)) {
      return true;
    }
    return false;
  };
  return checkHtml(word) || checkHtml(definition);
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
  existing: {
    reps: number;
    lastReviewedAt: Date | null;
    queue?: string;
  } | null,
  incoming: { reps: number; mod: number; queue?: number },
  forceOverwrite = false,
): boolean {
  if (forceOverwrite || !existing) return true;
  if (incoming.reps > existing.reps) return true;
  if (incoming.reps < existing.reps) return false;
  if (
    (existing.queue === "Suspended" || existing.queue === "UserBuried") &&
    existing.lastReviewedAt == null &&
    incoming.queue !== undefined &&
    incoming.queue !== -1 &&
    incoming.queue !== -3
  ) {
    return false;
  }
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
    stability?: number | null;
    difficulty?: number | null;
  },
  anki: {
    reps: number;
    mod: number;
    queue: number;
    stability?: number | null;
    difficulty?: number | null;
  },
): boolean {
  const pnoSuspended = pno.queue === "Suspended";
  const ankiSuspended = anki.queue === -1;
  if (pnoSuspended !== ankiSuspended) return true;

  const pnoBuryKind =
    pno.queue === "UserBuried"
      ? -3
      : pno.queue === "SchedBuried"
        ? -2
        : 0;
  const ankiBuryKind =
    anki.queue === -3 ? -3 : anki.queue === -2 ? -2 : 0;
  if (pnoBuryKind !== ankiBuryKind) return true;

  if (pno.reps > anki.reps) return true;
  if (pno.reps < anki.reps) return false;
  if (pno.reps === 0 && pno.queue === "New") return false;

  const hasPnoStability =
    typeof pno.stability === "number" && Number.isFinite(pno.stability);
  const hasAnkiStability =
    typeof anki.stability === "number" && Number.isFinite(anki.stability);
  if (hasPnoStability) {
    if (!hasAnkiStability) return true;
    if (Math.abs(pno.stability! - anki.stability!) > FSRS_SYNC_EPSILON) {
      return true;
    }
  }

  const hasPnoDifficulty =
    typeof pno.difficulty === "number" && Number.isFinite(pno.difficulty);
  const hasAnkiDifficulty =
    typeof anki.difficulty === "number" && Number.isFinite(anki.difficulty);
  if (hasPnoDifficulty) {
    if (!hasAnkiDifficulty) return true;
    if (Math.abs(pno.difficulty! - anki.difficulty!) > FSRS_SYNC_EPSILON) {
      return true;
    }
  }

  const pnoLastMs = pno.lastReviewedAt
    ? typeof pno.lastReviewedAt === "string"
      ? Date.parse(pno.lastReviewedAt)
      : pno.lastReviewedAt.getTime()
    : 0;
  const pnoLastSec = Number.isFinite(pnoLastMs) ? Math.floor(pnoLastMs / 1000) : 0;
  return pnoLastSec > anki.mod;
}

export interface ComputeFsrsFromReviewsOptions {
  weights?: readonly number[];
  desiredRetention?: number;
  historicalRetention?: number;
  rolloverHour?: number;
  timezoneOffsetMinutes?: number;
  fallbackCard?: {
    interval: number;
    easeFactor: number;
    cardType: AnkiCardType;
  } | null;
}

export interface ComputedFsrsFromReviews {
  stability: number;
  difficulty: number;
  desiredRetention: number;
  decay: number;
  lastReviewedAtMs: number | null;
}

function mapAnkiRevlogKind(
  type: number,
  ease: number,
  ivl: number,
): FsrsRevlogKind {
  switch (type) {
    case 0:
      return "Learning";
    case 1:
      return "Review";
    case 2:
      return "Relearning";
    case 3:
      return "Filtered";
    case 4:
      return ease === 0 && ivl === 0 ? "Reset" : "Manual";
    case 5:
      return "Rescheduled";
    default:
      return "Manual";
  }
}

/**
 * Reconstructs current FSRS-6 memory state (`stability`, `difficulty`, `desiredRetention`, `decay`)
 * and true `lastReviewedAtMs` from AnkiConnect `getReviewsOfCards` entries.
 */
export function computeFsrsStateFromAnkiReviews(
  reviews: readonly AnkiConnectCardReview[],
  options?: ComputeFsrsFromReviewsOptions,
): ComputedFsrsFromReviews | null {
  const entries: FsrsRevlogEntry[] = [];
  let maxSchedulingReviewMs: number | null = null;

  for (const r of reviews) {
    if (
      !r ||
      typeof r.id !== "number" ||
      !Number.isFinite(r.id) ||
      r.id <= 0
    ) {
      continue;
    }
    const kind = mapAnkiRevlogKind(r.type, r.ease, r.ivl);
    const isSchedulingKind =
      kind === "Learning" || kind === "Review" || kind === "Relearning";
    if (isSchedulingKind && (maxSchedulingReviewMs === null || r.id > maxSchedulingReviewMs)) {
      maxSchedulingReviewMs = r.id;
    }

    // Clamp rating to valid 1..4 for scheduling logs; non-scheduling logs (Reset/Manual/Filtered/Rescheduled)
    // only use `kind` and `reviewedAt` in replayRevlogToMemoryState.
    const rawEase = Math.trunc(r.ease);
    if (isSchedulingKind && (rawEase < 1 || rawEase > 4)) {
      continue;
    }
    const rating = Math.min(4, Math.max(1, rawEase || 3)) as 1 | 2 | 3 | 4;

    entries.push({
      rating,
      kind,
      reviewedAt: new Date(r.id),
      interval: Math.trunc(r.ivl || 0),
      easeFactor: Math.trunc(r.factor || 2500),
    });
  }

  const mem = replayRevlogToMemoryState(entries, {
    weights: options?.weights,
    historicalRetention: options?.historicalRetention ?? 0.9,
    rolloverHour: options?.rolloverHour ?? 4,
    timezoneOffsetMinutes: options?.timezoneOffsetMinutes ?? 0,
    fallbackCard: options?.fallbackCard,
  });

  if (!mem) return null;

  const desiredRetention =
    typeof options?.desiredRetention === "number" &&
    Number.isFinite(options.desiredRetention) &&
    options.desiredRetention > 0 &&
    options.desiredRetention < 1
      ? options.desiredRetention
      : 0.9;

  return {
    stability: mem.stability,
    difficulty: mem.difficulty,
    desiredRetention,
    decay: getFsrsDecay(options?.weights),
    lastReviewedAtMs: maxSchedulingReviewMs,
  };
}
