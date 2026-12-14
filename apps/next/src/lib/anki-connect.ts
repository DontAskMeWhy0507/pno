import type {
  AnkiConnectCardInfo,
  AnkiConnectCardReview,
  AnkiConnectDeckConfig,
} from "@pno/lib/src/anki/anki-connect-sync";

export const DEFAULT_ANKICONNECT_URL = "http://127.0.0.1:8765";
const STORAGE_URL_KEY = "pno_ankiconnect_url";
const STORAGE_API_KEY = "pno_ankiconnect_key";

export interface AnkiConnectConfig {
  url: string;
  apiKey?: string | null;
}

export interface AnkiConnectDeckStat {
  deck_id: number;
  name: string;
  new_count: number;
  learn_count: number;
  review_count: number;
  total_in_deck: number;
}

export interface AnkiConnectNoteInfo {
  noteId: number;
  modelName: string;
  tags: string[];
  fields: Record<string, { value: string; order: number }>;
  cards: number[];
}

export class AnkiConnectError extends Error {
  readonly code: "OFFLINE_OR_CORS" | "TIMEOUT" | "API_ERROR" | "HTTP_ERROR";

  constructor(
    message: string,
    code: "OFFLINE_OR_CORS" | "TIMEOUT" | "API_ERROR" | "HTTP_ERROR",
  ) {
    super(message);
    this.name = "AnkiConnectError";
    this.code = code;
  }
}

export function getAnkiConnectConfig(): AnkiConnectConfig {
  if (typeof window === "undefined") {
    return { url: DEFAULT_ANKICONNECT_URL, apiKey: null };
  }
  try {
    const url =
      window.localStorage.getItem(STORAGE_URL_KEY)?.trim() ||
      DEFAULT_ANKICONNECT_URL;
    const apiKey = window.localStorage.getItem(STORAGE_API_KEY)?.trim() || null;
    return { url, apiKey };
  } catch {
    return { url: DEFAULT_ANKICONNECT_URL, apiKey: null };
  }
}

export function saveAnkiConnectConfig(config: AnkiConnectConfig): void {
  if (typeof window === "undefined") return;
  try {
    const cleanUrl = config.url.trim() || DEFAULT_ANKICONNECT_URL;
    window.localStorage.setItem(STORAGE_URL_KEY, cleanUrl);
    if (config.apiKey?.trim()) {
      window.localStorage.setItem(STORAGE_API_KEY, config.apiKey.trim());
    } else {
      window.localStorage.removeItem(STORAGE_API_KEY);
    }
  } catch {
    // Ignore storage quota/security errors
  }
}

export async function invokeAnkiConnect<T = unknown>(
  action: string,
  params?: Record<string, unknown>,
  options?: Partial<AnkiConnectConfig> & { timeoutMs?: number },
): Promise<T> {
  const stored = getAnkiConnectConfig();
  const url = (options?.url || stored.url || DEFAULT_ANKICONNECT_URL).trim();
  const apiKey = options?.apiKey !== undefined ? options.apiKey : stored.apiKey;
  const timeoutMs = options?.timeoutMs ?? (action === "sync" ? 60_000 : 15_000);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const body: Record<string, unknown> = {
    action,
    version: 6,
  };
  if (params !== undefined) {
    body.params = params;
  }
  if (apiKey) {
    body.key = apiKey;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new AnkiConnectError(
        `AnkiConnect request "${action}" timed out after ${Math.round(timeoutMs / 1000)}s.`,
        "TIMEOUT",
      );
    }
    throw new AnkiConnectError(
      "Could not connect to AnkiConnect. Make sure Anki Desktop is open, add-on 2055492159 is installed, and this site is allowed in webCorsOriginList.",
      "OFFLINE_OR_CORS",
    );
  }
  clearTimeout(timer);

  if (!res.ok) {
    throw new AnkiConnectError(
      `AnkiConnect returned HTTP ${res.status}.`,
      "HTTP_ERROR",
    );
  }

  let data: { result: T; error: string | null };
  try {
    data = (await res.json()) as { result: T; error: string | null };
  } catch {
    throw new AnkiConnectError(
      "Invalid JSON response from AnkiConnect.",
      "API_ERROR",
    );
  }

  if (data.error) {
    throw new AnkiConnectError(data.error, "API_ERROR");
  }

  return data.result;
}

export async function testAnkiConnect(
  config?: AnkiConnectConfig,
): Promise<number> {
  return invokeAnkiConnect<number>("version", undefined, {
    ...config,
    timeoutMs: 4000,
  });
}

export async function getDeckNames(
  config?: AnkiConnectConfig,
): Promise<string[]> {
  return invokeAnkiConnect<string[]>("deckNames", undefined, config);
}

export async function getDeckStats(
  decks: string[],
  config?: AnkiConnectConfig,
): Promise<Record<string, AnkiConnectDeckStat>> {
  if (decks.length === 0) return {};
  return invokeAnkiConnect<Record<string, AnkiConnectDeckStat>>(
    "getDeckStats",
    { decks },
    config,
  );
}

export async function findCards(
  query: string,
  config?: AnkiConnectConfig,
): Promise<number[]> {
  return invokeAnkiConnect<number[]>("findCards", { query }, config);
}

export async function cardsInfo(
  cards: number[],
  config?: AnkiConnectConfig,
): Promise<AnkiConnectCardInfo[]> {
  if (cards.length === 0) return [];
  const out: AnkiConnectCardInfo[] = [];
  const CHUNK_SIZE = 500;
  for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
    const chunk = cards.slice(i, i + CHUNK_SIZE);
    const res = await invokeAnkiConnect<AnkiConnectCardInfo[]>(
      "cardsInfo",
      { cards: chunk },
      { ...config, timeoutMs: 30_000 },
    );
    out.push(...res);
  }
  return out;
}

export async function getReviewsOfCards(
  cards: number[],
  config?: AnkiConnectConfig,
): Promise<Record<string, AnkiConnectCardReview[]>> {
  if (cards.length === 0) return {};
  const out: Record<string, AnkiConnectCardReview[]> = {};
  const CHUNK_SIZE = 250;
  for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
    const chunk = cards.slice(i, i + CHUNK_SIZE);
    const res = await invokeAnkiConnect<Record<string, AnkiConnectCardReview[]>>(
      "getReviewsOfCards",
      { cards: chunk },
      { ...config, timeoutMs: 30_000 },
    );
    if (res && typeof res === "object") {
      Object.assign(out, res);
    }
  }
  return out;
}

export async function notesInfo(
  notes: number[],
  config?: AnkiConnectConfig,
): Promise<AnkiConnectNoteInfo[]> {
  if (notes.length === 0) return [];
  const out: AnkiConnectNoteInfo[] = [];
  const CHUNK_SIZE = 500;
  for (let i = 0; i < notes.length; i += CHUNK_SIZE) {
    const chunk = notes.slice(i, i + CHUNK_SIZE);
    const res = await invokeAnkiConnect<AnkiConnectNoteInfo[]>(
      "notesInfo",
      { notes: chunk },
      { ...config, timeoutMs: 30_000 },
    );
    out.push(...res);
  }
  return out;
}

export async function modelStyling(
  modelName: string,
  config?: AnkiConnectConfig,
): Promise<{ css: string }> {
  return invokeAnkiConnect<{ css: string }>(
    "modelStyling",
    { modelName },
    config,
  );
}

export async function modelTemplates(
  modelName: string,
  config?: AnkiConnectConfig,
): Promise<Record<string, { Front: string; Back: string }>> {
  return invokeAnkiConnect<Record<string, { Front: string; Back: string }>>(
    "modelTemplates",
    { modelName },
    config,
  );
}

export async function retrieveMediaFile(
  filename: string,
  config?: AnkiConnectConfig,
): Promise<string | false> {
  return invokeAnkiConnect<string | false>(
    "retrieveMediaFile",
    { filename },
    { ...config, timeoutMs: 20_000 },
  );
}

export async function createDeck(
  deck: string,
  config?: AnkiConnectConfig,
): Promise<number> {
  return invokeAnkiConnect<number>("createDeck", { deck }, config);
}

export async function addNotes(
  notes: Array<{
    deckName: string;
    modelName: string;
    fields: Record<string, string>;
    tags?: string[];
    options?: {
      allowDuplicate?: boolean;
      duplicateScope?: string;
    };
  }>,
  config?: AnkiConnectConfig,
): Promise<Array<number | null>> {
  if (notes.length === 0) return [];
  const out: Array<number | null> = [];
  const CHUNK_SIZE = 100;
  for (let i = 0; i < notes.length; i += CHUNK_SIZE) {
    const chunk = notes.slice(i, i + CHUNK_SIZE);
    const res = await invokeAnkiConnect<Array<number | null>>(
      "addNotes",
      { notes: chunk },
      { ...config, timeoutMs: 30_000 },
    );
    out.push(...res);
  }
  return out;
}

export async function setDueDate(
  cards: number[],
  days: string,
  config?: AnkiConnectConfig,
): Promise<boolean> {
  if (cards.length === 0) return true;
  return invokeAnkiConnect<boolean>("setDueDate", { cards, days }, config);
}

export async function setEaseFactors(
  cards: number[],
  easeFactors: number[],
  config?: AnkiConnectConfig,
): Promise<boolean[]> {
  if (cards.length === 0) return [];
  return invokeAnkiConnect<boolean[]>(
    "setEaseFactors",
    { cards, easeFactors },
    config,
  );
}

export async function suspendCards(
  cards: number[],
  config?: AnkiConnectConfig,
): Promise<boolean> {
  if (cards.length === 0) return true;
  return invokeAnkiConnect<boolean>("suspend", { cards }, config);
}

export async function unsuspendCards(
  cards: number[],
  config?: AnkiConnectConfig,
): Promise<boolean> {
  if (cards.length === 0) return true;
  return invokeAnkiConnect<boolean>("unsuspend", { cards }, config);
}

export async function triggerAnkiWebSync(
  config?: AnkiConnectConfig,
): Promise<null> {
  return invokeAnkiConnect<null>("sync", undefined, {
    ...config,
    timeoutMs: 60_000,
  });
}

export async function getDeckConfig(
  deck: string,
  config?: AnkiConnectConfig,
): Promise<AnkiConnectDeckConfig> {
  return invokeAnkiConnect<AnkiConnectDeckConfig>(
    "getDeckConfig",
    { deck },
    config,
  );
}

/**
 * Resolves Anki's current collection day counter (`today`, days since collection creation)
 * using `prop:due` when available, falling back to `is:due` / `-is:due` bracketing.
 */
export async function resolveAnkiToday(
  sampleReviewCards: Array<
    Pick<AnkiConnectCardInfo, "cardId" | "due" | "queue"> & { odid?: number }
  > = [],
  config?: AnkiConnectConfig,
): Promise<number | null> {
  const isValidHomeReview = (c: {
    queue?: number;
    due?: number;
    odid?: number;
  }): boolean =>
    c.queue === 2 &&
    typeof c.due === "number" &&
    Number.isFinite(c.due) &&
    c.due >= 0 &&
    c.due < 1_000_000 &&
    !(typeof c.odid === "number" && c.odid > 0);

  // Stage 1: Direct lookup for cards due today (`prop:due=0`)
  try {
    const dueZeroIds = await findCards(
      "prop:due=0 is:review -is:suspended -is:buried",
      config,
    );
    if (dueZeroIds.length > 0) {
      const info = await cardsInfo(dueZeroIds.slice(0, 20), config);
      const validZero = info.find(isValidHomeReview);
      if (validZero) {
        return validZero.due;
      }
    }
  } catch {
    // Ignore prop:due errors and fall through to Stage 2
  }

  // Stage 2: Bracket using standard `is:due` / `-is:due` search (no `prop:due` needed)
  let stage2IsDueCards: Array<
    Pick<AnkiConnectCardInfo, "cardId" | "due" | "queue"> & { odid?: number }
  > = [];
  try {
    const [isDueIds, notDueIds] = await Promise.all([
      findCards("is:due is:review -is:suspended -is:buried", config),
      findCards("-is:due is:review -is:suspended -is:buried", config),
    ]);

    const isDueSet = new Set(isDueIds);
    const notDueSet = new Set(notDueIds);

    const sampleValid = sampleReviewCards.filter(isValidHomeReview);
    let isDueCards = sampleValid.filter((c) => isDueSet.has(c.cardId));
    let notDueCards = sampleValid.filter((c) => notDueSet.has(c.cardId));

    const fetchTasks: Array<Promise<void>> = [];
    if (isDueCards.length === 0 && isDueIds.length > 0) {
      fetchTasks.push(
        cardsInfo(isDueIds.slice(0, 500), config).then((info) => {
          isDueCards = info.filter(isValidHomeReview);
        }),
      );
    }
    if (notDueCards.length === 0 && notDueIds.length > 0) {
      fetchTasks.push(
        cardsInfo(notDueIds.slice(0, 500), config).then((info) => {
          notDueCards = info.filter(isValidHomeReview);
        }),
      );
    }
    if (fetchTasks.length > 0) {
      await Promise.all(fetchTasks);
    }

    stage2IsDueCards = isDueCards;

    if (isDueCards.length > 0 && notDueCards.length > 0) {
      let maxDueInIsDue = -Infinity;
      for (const c of isDueCards) {
        if (c.due > maxDueInIsDue) maxDueInIsDue = c.due;
      }
      let minDueInNotDue = Infinity;
      for (const c of notDueCards) {
        if (c.due < minDueInNotDue) minDueInNotDue = c.due;
      }

      if (
        Number.isFinite(maxDueInIsDue) &&
        Number.isFinite(minDueInNotDue) &&
        maxDueInIsDue < minDueInNotDue
      ) {
        if (maxDueInIsDue + 1 === minDueInNotDue) {
          return maxDueInIsDue;
        }

        const anchor = isDueCards[0]!;
        let narrowed: number | null = null;
        try {
          let lo = maxDueInIsDue;
          let hi = minDueInNotDue - 1;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            const hits = await findCards(
              `cid:${anchor.cardId} prop:due<=${anchor.due - mid}`,
              config,
            );
            if (hits.length > 0) {
              lo = mid;
            } else {
              hi = mid - 1;
            }
          }
          narrowed = lo;
        } catch {
          narrowed = null;
        }

        if (narrowed !== null) {
          return narrowed;
        }

        if (sampleReviewCards.length > 0) {
          return maxDueInIsDue;
        }
      }
    }
  } catch {
    // Ignore Stage 2 errors and fall through to Stage 3
  }

  // Stage 3: Binary search via `cid:<id> prop:due<=k`
  try {
    let sample:
      | (Pick<AnkiConnectCardInfo, "cardId" | "due" | "queue"> & { odid?: number })
      | null =
      sampleReviewCards.find((c) => isValidHomeReview(c)) ??
      stage2IsDueCards.find((c) => isValidHomeReview(c)) ??
      null;

    if (!sample) {
      const reviewIds = await findCards(
        "is:review -is:suspended -is:buried",
        config,
      );
      if (reviewIds.length === 0) return null;
      const info = await cardsInfo(reviewIds.slice(0, 20), config);
      sample = info.find(isValidHomeReview) ?? null;
    }
    if (!sample) return null;

    const matchesLe = async (k: number) => {
      const hits = await findCards(
        `cid:${sample!.cardId} prop:due<=${k}`,
        config,
      );
      return hits.length > 0;
    };

    let lo = -10_000;
    let hi = 10_000;
    if (!(await matchesLe(hi))) return null;
    if (await matchesLe(lo)) return null;

    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (await matchesLe(mid)) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }

    return sample.due - lo;
  } catch {
    return null;
  }
}
