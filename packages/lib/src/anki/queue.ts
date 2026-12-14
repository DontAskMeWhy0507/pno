export type AnkiReviewMix = "mix" | "after_reviews" | "before_reviews";

export type AnkiNewGatherOrder =
  | "deck"
  | "deck_random_notes"
  | "lowest_position"
  | "highest_position"
  | "random_notes"
  | "random_cards"
  | "sequential"
  | "random";

export type AnkiNewSortOrder =
  | "gather"
  | "card_type"
  | "card_type_random"
  | "random_note_card_type"
  | "random";

export type AnkiReviewSortOrder =
  | "due_asc"
  | "day_then_deck"
  | "deck_then_day"
  | "interval_asc"
  | "interval_desc"
  | "ease_asc"
  | "ease_desc"
  | "retrievability_asc"
  | "retrievability_desc"
  | "relative_overdueness"
  | "random"
  | "added"
  | "reverse_added";

export type LimitKind = "Review" | "New";

const FNV1A_64_OFFSET_BASIS = BigInt("0xcbf29ce484222325");
const FNV1A_64_PRIME = BigInt("0x100000001b3");
const FNV1A_64_MASK = BigInt("0xffffffffffffffff");
const BIGINT_ZERO = BigInt(0);
const BIGINT_BYTE_MASK = BigInt(0xff);
const BIGINT_EIGHT = BigInt(8);
const DEFAULT_FSRS6_DECAY = 0.1542;
const DEFAULT_DESIRED_RETENTION = 0.9;

const textEncoder = new TextEncoder();

/**
 * Deterministic 64-bit unsigned FNV-1a hash over UTF-8 bytes of `input`
 * followed by 8 little-endian bytes of `salt`.
 */
export function fnv1a64(
  input: string,
  salt: bigint | number = BIGINT_ZERO,
): bigint {
  let hash = FNV1A_64_OFFSET_BASIS;
  const bytes = textEncoder.encode(input);
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]!);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }

  let saltU64 = BigInt.asUintN(
    64,
    typeof salt === "bigint" ? salt : BigInt(Math.trunc(salt)),
  );
  for (let i = 0; i < 8; i++) {
    hash ^= saltU64 & BIGINT_BYTE_MASK;
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
    saltU64 >>= BIGINT_EIGHT;
  }

  return hash;
}

/**
 * Exact Anki Desktop SQLite `fnvhash(a, b)` scalar (`rslib/src/storage/sqlite.rs`).
 * Hashes two 64-bit signed/unsigned integers (8 little-endian bytes each) with FNV-1a
 * and returns a signed 64-bit integer matching SQLite `ORDER BY fnvhash(...)`.
 */
export function fnvhashI64(
  a: bigint | number,
  b: bigint | number,
): bigint {
  let hash = FNV1A_64_OFFSET_BASIS;
  for (const raw of [a, b]) {
    let u = BigInt.asUintN(64, typeof raw === "bigint" ? raw : BigInt(Math.trunc(raw)));
    for (let i = 0; i < 8; i++) {
      hash ^= u & BIGINT_BYTE_MASK;
      hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
      u >>= BIGINT_EIGHT;
    }
  }
  return BigInt.asIntN(64, hash);
}

/**
 * Unsigned 32-bit Knuth multiplicative salt matching Anki's daily gather seed.
 */
export function knuthSalt(daysElapsed: number): number {
  return Math.imul(Math.trunc(daysElapsed), 2654435761) >>> 0;
}

/**
 * Exact Anki v3 intersperser (`rslib/src/scheduler/queue/builder/intersperser.rs`).
 * Evenly distributes `two` throughout `one` using `(oneLen + 1) / (twoLen + 1)`.
 */
export function intersperse<T>(one: readonly T[], two: readonly T[]): T[] {
  const oneLen = one.length;
  const twoLen = two.length;
  if (oneLen === 0) return [...two];
  if (twoLen === 0) return [...one];

  const ratio = (oneLen + 1) / (twoLen + 1);
  let oneIdx = 0;
  let twoIdx = 0;
  const out: T[] = [];
  out.length = 0;

  while (oneIdx < oneLen || twoIdx < twoLen) {
    if (oneIdx < oneLen && twoIdx < twoLen) {
      if ((twoIdx + 1) * ratio < oneIdx + 1) {
        out.push(two[twoIdx++]!);
      } else {
        out.push(one[oneIdx++]!);
      }
    } else if (oneIdx < oneLen) {
      out.push(one[oneIdx++]!);
    } else {
      out.push(two[twoIdx++]!);
    }
  }

  return out;
}

/**
 * Stage 1 of Anki v3 main queue merge: combines `reviews` and `dayLearning`.
 */
export function mergeDayLearning<T>(
  reviews: readonly T[],
  dayLearning: readonly T[],
  mix: AnkiReviewMix,
): T[] {
  switch (mix) {
    case "before_reviews":
      return [...dayLearning, ...reviews];
    case "after_reviews":
      return [...reviews, ...dayLearning];
    case "mix":
      return intersperse(reviews, dayLearning);
  }
}

/**
 * Stage 2 of Anki v3 main queue merge: combines Stage 1 (`reviewsAndDayLearn`) and `newCards`.
 */
export function mergeNew<T>(
  reviewsAndDayLearn: readonly T[],
  newCards: readonly T[],
  mix: AnkiReviewMix,
): T[] {
  switch (mix) {
    case "before_reviews":
      return [...newCards, ...reviewsAndDayLearn];
    case "after_reviews":
      return [...reviewsAndDayLearn, ...newCards];
    case "mix":
      return intersperse(reviewsAndDayLearn, newCards);
  }
}

export interface LimitDeckInput {
  deckId: string;
  parentDeckId: string | null;
  newLimit: number;
  reviewLimit: number;
  newStudiedToday: number;
  reviewsStudiedToday: number;
}

export interface LimitTreeOptions {
  newCardsIgnoreReviewLimit?: boolean;
  applyAllParentLimits?: boolean;
}

interface LimitNodeState {
  deckId: string;
  parentDeckId: string | null;
  review: number;
  new: number;
}

/**
 * Anki v3 hierarchical daily limit tracker (`rslib/src/decks/limits.rs`).
 * Supports coupled new/review limits (`!newCardsIgnoreReviewLimit`),
 * `DayLearn` sharing the `Review` limit, and top-down `applyAllParentLimits`.
 */
export class LimitTreeMap {
  private readonly nodes = new Map<string, LimitNodeState>();
  private readonly children = new Map<string, string[]>();
  private readonly roots: string[] = [];
  private readonly capNewToReview: boolean;
  private readonly applyAllParentLimits: boolean;

  constructor(
    decks: readonly LimitDeckInput[],
    options?: LimitTreeOptions,
  ) {
    this.capNewToReview = !(options?.newCardsIgnoreReviewLimit ?? false);
    this.applyAllParentLimits = options?.applyAllParentLimits ?? false;

    for (const deck of decks) {
      const reviewRem = deck.reviewLimit - deck.reviewsStudiedToday;
      let newRem = deck.newLimit - deck.newStudiedToday;

      if (this.capNewToReview) {
        newRem = Math.min(newRem, reviewRem);
      }

      this.nodes.set(deck.deckId, {
        deckId: deck.deckId,
        parentDeckId: deck.parentDeckId,
        review: Math.max(0, reviewRem),
        new: Math.max(0, newRem),
      });
      this.children.set(deck.deckId, []);
    }

    for (const deck of decks) {
      if (deck.parentDeckId !== null && this.nodes.has(deck.parentDeckId)) {
        this.children.get(deck.parentDeckId)!.push(deck.deckId);
      } else {
        this.roots.push(deck.deckId);
      }
    }

    if (this.applyAllParentLimits) {
      for (const rootId of this.roots) {
        this.propagateCapsDown(rootId);
      }
    } else {
      // Even without applyAllParentLimits, a zeroed ancestor still blocks descendants.
      for (const rootId of this.roots) {
        this.propagateZeroCapsDown(rootId);
      }
    }
  }

  private propagateCapsDown(deckId: string, visited = new Set<string>()): void {
    if (visited.has(deckId)) return;
    visited.add(deckId);

    const parent = this.nodes.get(deckId);
    if (!parent) return;

    const childIds = this.children.get(deckId) ?? [];
    for (const childId of childIds) {
      const child = this.nodes.get(childId);
      if (!child) continue;
      child.review = Math.min(child.review, parent.review);
      child.new = Math.min(child.new, parent.new);
      if (this.capNewToReview) {
        child.new = Math.min(child.new, child.review);
      }
      this.propagateCapsDown(childId, visited);
    }
  }

  private propagateZeroCapsDown(
    deckId: string,
    visited = new Set<string>(),
  ): void {
    if (visited.has(deckId)) return;
    visited.add(deckId);

    const parent = this.nodes.get(deckId);
    if (!parent) return;

    const childIds = this.children.get(deckId) ?? [];
    for (const childId of childIds) {
      const child = this.nodes.get(childId);
      if (!child) continue;
      if (parent.review <= 0) {
        child.review = 0;
      }
      if (parent.new <= 0) {
        child.new = 0;
      }
      if (this.capNewToReview) {
        child.new = Math.min(child.new, child.review);
      }
      this.propagateZeroCapsDown(childId, visited);
    }
  }

  private getAncestorChain(deckId: string): LimitNodeState[] {
    const chain: LimitNodeState[] = [];
    const visited = new Set<string>();
    let currentId: string | null = deckId;

    while (currentId !== null && !visited.has(currentId)) {
      const node = this.nodes.get(currentId);
      if (!node) break;
      visited.add(currentId);
      chain.push(node);
      currentId = node.parentDeckId;
    }

    return chain;
  }

  getRemaining(deckId: string, kind: LimitKind): number {
    const node = this.nodes.get(deckId);
    if (!node) return 0;
    return kind === "Review" ? node.review : node.new;
  }

  canTake(deckId: string, kind: LimitKind): boolean {
    const chain = this.getAncestorChain(deckId);
    if (chain.length === 0) return false;
    for (const node of chain) {
      const rem = kind === "Review" ? node.review : node.new;
      if (rem <= 0) return false;
    }
    return true;
  }

  decrement(deckId: string, kind: LimitKind): boolean {
    if (!this.canTake(deckId, kind)) return false;

    const chain = this.getAncestorChain(deckId);
    const zeroedRoots: string[] = [];

    for (const node of chain) {
      if (kind === "Review") {
        node.review = Math.max(0, node.review - 1);
        if (this.capNewToReview) {
          node.new = Math.min(node.new, node.review);
        }
      } else {
        node.new = Math.max(0, node.new - 1);
      }

      if (node.review === 0 || node.new === 0) {
        zeroedRoots.push(node.deckId);
      }
    }

    if (this.applyAllParentLimits) {
      const topNode = chain[chain.length - 1];
      if (topNode) {
        this.propagateCapsDown(topNode.deckId);
      }
    } else if (zeroedRoots.length > 0) {
      // Propagate from the highest zeroed ancestor downwards.
      const highestZeroed = zeroedRoots[zeroedRoots.length - 1]!;
      this.propagateZeroCapsDown(highestZeroed);
    }

    return true;
  }

  isRootLimitReached(kind: LimitKind): boolean {
    if (this.roots.length === 0) return true;
    for (const rootId of this.roots) {
      if (this.getRemaining(rootId, kind) > 0) {
        return false;
      }
    }
    return true;
  }
}

function cmpBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface NewCardCandidate {
  termId: string;
  noteId: string;
  ankiNoteId?: number | null;
  ankiCardId?: number | null;
  deckId: string;
  deckTreeIdx: number;
  rank: number;
  templateIndex: number;
}

/**
 * Orders new card candidates according to Anki v3's 6 gather priorities
 * (plus legacy `"sequential"` and `"random"` aliases).
 */
export function gatherNewCards<T extends NewCardCandidate>(
  cards: readonly T[],
  order: AnkiNewGatherOrder,
  daysElapsed: number,
): T[] {
  const out = [...cards];
  if (out.length <= 1) return out;

  const salt = knuthSalt(daysElapsed);

  switch (order) {
    case "deck":
    case "sequential":
      return out.sort(
        (a, b) =>
          a.deckTreeIdx - b.deckTreeIdx ||
          a.rank - b.rank ||
          a.templateIndex - b.templateIndex,
      );

    case "deck_random_notes": {
      const noteHash = new Map<string, bigint>();
      const getNoteHash = (c: T): bigint => {
        const key = c.ankiNoteId != null ? `n:${c.ankiNoteId}` : `s:${c.noteId}`;
        let h = noteHash.get(key);
        if (h === undefined) {
          h =
            c.ankiNoteId != null
              ? fnvhashI64(c.ankiNoteId, salt)
              : fnv1a64(c.noteId, salt);
          noteHash.set(key, h);
        }
        return h;
      };
      return out.sort(
        (a, b) =>
          a.deckTreeIdx - b.deckTreeIdx ||
          cmpBigInt(getNoteHash(a), getNoteHash(b)) ||
          a.templateIndex - b.templateIndex,
      );
    }

    case "lowest_position":
      return out.sort(
        (a, b) => a.rank - b.rank || a.templateIndex - b.templateIndex,
      );

    case "highest_position":
      return out.sort(
        (a, b) => b.rank - a.rank || a.templateIndex - b.templateIndex,
      );

    case "random_notes": {
      const noteHash = new Map<string, bigint>();
      const getNoteHash = (c: T): bigint => {
        const key = c.ankiNoteId != null ? `n:${c.ankiNoteId}` : `s:${c.noteId}`;
        let h = noteHash.get(key);
        if (h === undefined) {
          h =
            c.ankiNoteId != null
              ? fnvhashI64(c.ankiNoteId, salt)
              : fnv1a64(c.noteId, salt);
          noteHash.set(key, h);
        }
        return h;
      };
      return out.sort(
        (a, b) =>
          cmpBigInt(getNoteHash(a), getNoteHash(b)) ||
          a.templateIndex - b.templateIndex,
      );
    }

    case "random_cards":
    case "random": {
      const cardHash = new Map<string, bigint>();
      const getCardHash = (c: T): bigint => {
        const key = c.ankiCardId != null ? `c:${c.ankiCardId}` : `s:${c.termId}`;
        let h = cardHash.get(key);
        if (h === undefined) {
          h =
            c.ankiCardId != null
              ? fnvhashI64(c.ankiCardId, salt)
              : fnv1a64(c.termId, salt);
          cardHash.set(key, h);
        }
        return h;
      };
      return out.sort((a, b) => cmpBigInt(getCardHash(a), getCardHash(b)));
    }
  }
}

/**
 * Sorts gathered new cards according to Anki v3's 5 display sort orders
 * (applied after gathering up to limits, before interspersing).
 */
export function sortNewCards<T extends NewCardCandidate>(
  cards: readonly T[],
  order: AnkiNewSortOrder,
  daysElapsed: number,
): T[] {
  const out = [...cards];
  if (out.length <= 1 || order === "gather") return out;

  switch (order) {
    case "card_type":
      return out.sort((a, b) => a.templateIndex - b.templateIndex);

    case "card_type_random": {
      const cardHash = new Map<string, bigint>();
      const getCardHash = (c: T): bigint => {
        const key = c.ankiCardId != null ? `c:${c.ankiCardId}` : `s:${c.termId}`;
        let h = cardHash.get(key);
        if (h === undefined) {
          h =
            c.ankiCardId != null
              ? fnvhashI64(c.ankiCardId, daysElapsed)
              : fnv1a64(c.termId, daysElapsed);
          cardHash.set(key, h);
        }
        return h;
      };
      return out.sort(
        (a, b) =>
          a.templateIndex - b.templateIndex ||
          cmpBigInt(getCardHash(a), getCardHash(b)),
      );
    }

    case "random_note_card_type": {
      const noteHash = new Map<string, bigint>();
      const getNoteHash = (c: T): bigint => {
        const key = c.ankiNoteId != null ? `n:${c.ankiNoteId}` : `s:${c.noteId}`;
        let h = noteHash.get(key);
        if (h === undefined) {
          h =
            c.ankiNoteId != null
              ? fnvhashI64(c.ankiNoteId, daysElapsed)
              : fnv1a64(c.noteId, daysElapsed);
          noteHash.set(key, h);
        }
        return h;
      };
      return out.sort(
        (a, b) =>
          cmpBigInt(getNoteHash(a), getNoteHash(b)) ||
          a.templateIndex - b.templateIndex,
      );
    }

    case "random": {
      const cardHash = new Map<string, bigint>();
      const getCardHash = (c: T): bigint => {
        const key = c.ankiCardId != null ? `c:${c.ankiCardId}` : `s:${c.termId}`;
        let h = cardHash.get(key);
        if (h === undefined) {
          h =
            c.ankiCardId != null
              ? fnvhashI64(c.ankiCardId, daysElapsed)
              : fnv1a64(c.termId, daysElapsed);
          cardHash.set(key, h);
        }
        return h;
      };
      return out.sort((a, b) => cmpBigInt(getCardHash(a), getCardHash(b)));
    }
  }
}

export interface ReviewCardCandidate {
  termId: string;
  ankiCardId?: number | null;
  deckId: string;
  deckTreeIdx: number;
  dueDay: number;
  interval: number;
  easeFactor: number;
  rank: number;
  templateIndex: number;
  updatedAtSec: number;
  stability?: number | null;
  difficulty?: number | null;
  desiredRetention?: number | null;
  decay?: number | null;
  retrievability?: number | null;
}

export interface SortReviewCardsOptions {
  daysElapsed: number;
  fsrsEnabled?: boolean;
}

function getCardRetrievability(
  card: ReviewCardCandidate,
  daysElapsed: number,
): number | null {
  if (
    typeof card.retrievability === "number" &&
    Number.isFinite(card.retrievability)
  ) {
    return card.retrievability;
  }
  if (
    typeof card.stability === "number" &&
    Number.isFinite(card.stability) &&
    card.stability > 0
  ) {
    const decay =
      typeof card.decay === "number" &&
      Number.isFinite(card.decay) &&
      card.decay > 0
        ? card.decay
        : DEFAULT_FSRS6_DECAY;
    const factor = Math.pow(0.9, -1 / decay) - 1;
    const elapsedDays = Math.max(
      0,
      daysElapsed - card.dueDay + Math.max(0, card.interval),
    );
    return Math.pow(1 + (factor * elapsedDays) / card.stability, -decay);
  }
  return null;
}

/**
 * Computes relative overdueness for SM-2 or FSRS (higher = more overdue).
 */
export function computeRelativeOverdueness(
  card: ReviewCardCandidate,
  daysElapsed: number,
  fsrsEnabled = false,
): number {
  if (fsrsEnabled) {
    const retrievability = getCardRetrievability(card, daysElapsed);
    if (retrievability !== null) {
      const decay =
        typeof card.decay === "number" &&
        Number.isFinite(card.decay) &&
        card.decay > 0
          ? card.decay
          : DEFAULT_FSRS6_DECAY;
      const desiredR =
        typeof card.desiredRetention === "number" &&
        Number.isFinite(card.desiredRetention) &&
        card.desiredRetention > 0 &&
        card.desiredRetention < 1
          ? card.desiredRetention
          : DEFAULT_DESIRED_RETENTION;
      const clampedR = Math.max(retrievability, 0.0001);
      const clampedDr = Math.max(desiredR, 0.0001);
      const numerator = Math.pow(clampedR, -1 / decay) - 1;
      const denominator = Math.pow(clampedDr, -1 / decay) - 1;
      if (denominator > 0 && Number.isFinite(numerator / denominator)) {
        return numerator / denominator;
      }
    }
  }

  return 1 + (daysElapsed - card.dueDay + 0.001) / Math.max(1, card.interval);
}

/**
 * Sorts review cards globally according to Anki v3's review sort orders,
 * with deterministic tie-breaker `fnv1a64(termId, updatedAtSec) ASC`.
 */
export function sortReviewCards<T extends ReviewCardCandidate>(
  cards: readonly T[],
  order: AnkiReviewSortOrder,
  options?: SortReviewCardsOptions,
): T[] {
  const out = [...cards];
  if (out.length <= 1) return out;

  const daysElapsed = options?.daysElapsed ?? 0;
  const fsrsEnabled = options?.fsrsEnabled ?? false;

  const tieHash = new Map<string, bigint>();
  const getTieHash = (card: T): bigint => {
    const key =
      card.ankiCardId != null
        ? `c:${card.ankiCardId}\0${card.updatedAtSec}`
        : `s:${card.termId}\0${card.updatedAtSec}`;
    let h = tieHash.get(key);
    if (h === undefined) {
      h =
        card.ankiCardId != null
          ? fnvhashI64(card.ankiCardId, card.updatedAtSec)
          : fnv1a64(card.termId, card.updatedAtSec);
      tieHash.set(key, h);
    }
    return h;
  };

  const tieBreak = (a: T, b: T): number =>
    cmpBigInt(getTieHash(a), getTieHash(b));

  const effectiveOrder: AnkiReviewSortOrder =
    !fsrsEnabled &&
    (order === "retrievability_asc" || order === "retrievability_desc")
      ? "due_asc"
      : order;

  switch (effectiveOrder) {
    case "due_asc":
      return out.sort((a, b) => a.dueDay - b.dueDay || tieBreak(a, b));

    case "day_then_deck":
      return out.sort(
        (a, b) =>
          a.dueDay - b.dueDay ||
          a.deckTreeIdx - b.deckTreeIdx ||
          tieBreak(a, b),
      );

    case "deck_then_day":
      return out.sort(
        (a, b) =>
          a.deckTreeIdx - b.deckTreeIdx ||
          a.dueDay - b.dueDay ||
          tieBreak(a, b),
      );

    case "interval_asc":
      return out.sort((a, b) => a.interval - b.interval || tieBreak(a, b));

    case "interval_desc":
      return out.sort((a, b) => b.interval - a.interval || tieBreak(a, b));

    case "ease_asc":
      if (fsrsEnabled) {
        return out.sort(
          (a, b) =>
            (b.difficulty ?? 5) - (a.difficulty ?? 5) || tieBreak(a, b),
        );
      }
      return out.sort((a, b) => a.easeFactor - b.easeFactor || tieBreak(a, b));

    case "ease_desc":
      if (fsrsEnabled) {
        return out.sort(
          (a, b) =>
            (a.difficulty ?? 5) - (b.difficulty ?? 5) || tieBreak(a, b),
        );
      }
      return out.sort((a, b) => b.easeFactor - a.easeFactor || tieBreak(a, b));

    case "retrievability_asc": {
      const rMap = new Map<T, number>();
      for (const c of out) {
        rMap.set(c, getCardRetrievability(c, daysElapsed) ?? 1);
      }
      return out.sort((a, b) => rMap.get(a)! - rMap.get(b)! || tieBreak(a, b));
    }

    case "retrievability_desc": {
      const rMap = new Map<T, number>();
      for (const c of out) {
        rMap.set(c, getCardRetrievability(c, daysElapsed) ?? 1);
      }
      return out.sort((a, b) => rMap.get(b)! - rMap.get(a)! || tieBreak(a, b));
    }

    case "relative_overdueness": {
      const overMap = new Map<T, number>();
      for (const c of out) {
        overMap.set(
          c,
          computeRelativeOverdueness(c, daysElapsed, fsrsEnabled),
        );
      }
      return out.sort(
        (a, b) => overMap.get(b)! - overMap.get(a)! || tieBreak(a, b),
      );
    }

    case "random":
      return out.sort(tieBreak);

    case "added":
      return out.sort(
        (a, b) =>
          a.rank - b.rank ||
          a.templateIndex - b.templateIndex ||
          tieBreak(a, b),
      );

    case "reverse_added":
      return out.sort(
        (a, b) =>
          b.rank - a.rank ||
          a.templateIndex - b.templateIndex ||
          tieBreak(a, b),
      );
  }
}

export interface IntradayLearningEntry {
  termId: string;
  dueMs: number;
  reps: number;
}

/**
 * Comparator for Anki v3 intraday learning queue (`rslib/src/scheduler/queue/learning.rs`):
 * previously-attempted cards (`reps > 0`) precede never-attempted (`reps === 0`),
 * then earliest `dueMs` ascending.
 */
export function cmpLearningByRepsThenDue(
  a: IntradayLearningEntry,
  b: IntradayLearningEntry,
): number {
  const aUnseen = a.reps === 0 ? 1 : 0;
  const bUnseen = b.reps === 0 ? 1 : 0;
  if (aUnseen !== bUnseen) return aUnseen - bUnseen;
  return a.dueMs - b.dueMs;
}

export interface RequeueIntradayLearningOptions {
  currentLearningCutoffMs: number;
  learnAheadMs: number;
  mainQueueEmpty: boolean;
  nextDayAtMs: number;
}

export interface RequeueIntradayLearningResult<
  T extends IntradayLearningEntry,
> {
  queue: T[];
  inserted: T | null;
  nudged: boolean;
}

/**
 * Re-inserts a rated intraday learning card into the sorted learning queue,
 * applying Anki's +1s anti-immediate-repeat nudge when `mainQueueEmpty` is true
 * and the next queued card fits within `currentLearningCutoffMs + learnAheadMs`.
 */
export function requeueIntradayLearning<T extends IntradayLearningEntry>(
  queue: readonly T[],
  entry: T,
  opts: RequeueIntradayLearningOptions,
): RequeueIntradayLearningResult<T> {
  const nextQueue = queue
    .filter((item) => item.termId !== entry.termId)
    .sort(cmpLearningByRepsThenDue);

  if (entry.dueMs >= opts.nextDayAtMs) {
    return {
      queue: nextQueue,
      inserted: null,
      nudged: false,
    };
  }

  const aheadCutoff = opts.currentLearningCutoffMs + opts.learnAheadMs;
  let inserted: T = { ...entry };
  let nudged = false;

  if (inserted.dueMs <= aheadCutoff && opts.mainQueueEmpty) {
    const next = nextQueue[0];
    if (
      next &&
      next.dueMs >= inserted.dueMs &&
      next.dueMs + 1000 < aheadCutoff
    ) {
      inserted = { ...inserted, dueMs: next.dueMs + 1000 };
      nudged = true;
    }
  }

  let lo = 0;
  let hi = nextQueue.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmpLearningByRepsThenDue(nextQueue[mid]!, inserted) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  nextQueue.splice(lo, 0, inserted);

  return {
    queue: nextQueue,
    inserted,
    nudged,
  };
}
