import {
  excludeEarlierGatheredQueues,
  mergeBuryMode,
  restoreQueueFromType,
  type BuryMode,
} from "../burying";
import * as queueMod from "../queue";
import {
  cmpLearningByRepsThenDue,
  fnv1a64,
  gatherNewCards,
  intersperse,
  knuthSalt,
  LimitTreeMap,
  mergeDayLearning,
  mergeNew,
  requeueIntradayLearning,
  sortNewCards,
  sortReviewCards,
  type IntradayLearningEntry,
  type LimitDeckInput,
  type NewCardCandidate,
  type ReviewCardCandidate,
} from "../queue";
import {
  matchesAnkiSearchQuery,
  parseAnkiSearchQuery,
  type SearchableAnkiCard,
} from "../search-query";

describe("Anki v3 Queue Contract (queue.ts — parity with rslib/scheduler/queue & decks/limits)", () => {
  describe("Deterministic Hashing (fnv1a64 & knuthSalt)", () => {
    it("computes deterministic 64-bit unsigned FNV-1a hashes incorporating salt", () => {
      const h1 = fnv1a64("term-abc", 100);
      const h2 = fnv1a64("term-abc", 100);
      const h3 = fnv1a64("term-abc", 101);
      const h4 = fnv1a64("term-abd", 100);

      expect(typeof h1).toBe("bigint");
      expect(h1).toBe(h2);
      expect(h1).not.toBe(h3);
      expect(h1).not.toBe(h4);
      expect(h1).toBeGreaterThanOrEqual(BigInt(0));
      expect(h1).toBeLessThanOrEqual(BigInt("0xffffffffffffffff"));
    });

    it("computes unsigned 32-bit Knuth multiplicative salt", () => {
      expect(knuthSalt(0)).toBe(0);
      expect(knuthSalt(1)).toBe(2654435761);
      expect(knuthSalt(2)).toBe(Math.imul(2, 2654435761) >>> 0);
      expect(knuthSalt(12345)).toBe(Math.imul(12345, 2654435761) >>> 0);
      expect(knuthSalt(12345)).toBeGreaterThanOrEqual(0);
    });
  });

  describe("Intersperser & Two-Stage Merge (intersperser.rs:110-132)", () => {
    it("matches intersperser.rs exact outputs for equal, shorter, longer, and empty sequences", () => {
      const a = [1, 2, 3];
      expect(intersperse(a, [11, 22, 33])).toEqual([1, 11, 2, 22, 3, 33]);
      expect(intersperse(a, [11, 22])).toEqual([1, 11, 2, 22, 3]);
      expect(intersperse(a, [11, 22, 33, 44, 55, 66])).toEqual([
        11, 1, 22, 33, 2, 44, 55, 3, 66,
      ]);
      expect(intersperse(a, [11, 22, 33, 44, 55, 66, 77, 88])).toEqual([
        11, 22, 1, 33, 44, 2, 55, 66, 3, 77, 88,
      ]);
      expect(intersperse(a, [])).toEqual([1, 2, 3]);
      expect(intersperse([], [11, 22])).toEqual([11, 22]);
    });

    it("merges dayLearning and newCards in two stages matching Anki v3 mix modes", () => {
      const revs = ["R1", "R2", "R3"];
      const dayLearn = ["D1", "D2"];
      const news = ["N1", "N2"];

      expect(mergeDayLearning(revs, dayLearn, "after_reviews")).toEqual([
        "R1",
        "R2",
        "R3",
        "D1",
        "D2",
      ]);
      expect(mergeDayLearning(revs, dayLearn, "before_reviews")).toEqual([
        "D1",
        "D2",
        "R1",
        "R2",
        "R3",
      ]);
      expect(mergeDayLearning(revs, dayLearn, "mix")).toEqual([
        "R1",
        "D1",
        "R2",
        "D2",
        "R3",
      ]);

      const stage1 = mergeDayLearning(revs, dayLearn, "after_reviews");
      expect(mergeNew(stage1, news, "before_reviews")).toEqual([
        "N1",
        "N2",
        ...stage1,
      ]);
      expect(mergeNew(stage1, news, "after_reviews")).toEqual([
        ...stage1,
        "N1",
        "N2",
      ]);
      expect(mergeNew(stage1, news, "mix")).toEqual(intersperse(stage1, news));
    });
  });

  describe("LimitTreeMap (decks/limits.rs v3 parity)", () => {
    it("couples new and review limits when newCardsIgnoreReviewLimit is false (default) and lets DayLearn consume review limit", () => {
      const decks: LimitDeckInput[] = [
        {
          deckId: "root",
          parentDeckId: null,
          newLimit: 20,
          reviewLimit: 10,
          newStudiedToday: 4,
          reviewsStudiedToday: 3, // e.g. 2 Review + 1 DayLearn studied today
        },
      ];

      const tree = new LimitTreeMap(decks, {
        newCardsIgnoreReviewLimit: false,
      });

      // Anki v3 limits.rs: reviewRem = 10 - 3 = 7; newRem = min(20 - 4, 7) = 7
      // Studying New cards does NOT reduce reviewRem; studying Reviews reduces both.
      expect(tree.getRemaining("root", "Review")).toBe(7);
      expect(tree.getRemaining("root", "New")).toBe(7);

      // DayLearn card consumes Review limit -> drops Review to 6 and caps New to 6
      expect(tree.decrement("root", "Review")).toBe(true);
      expect(tree.getRemaining("root", "Review")).toBe(6);
      expect(tree.getRemaining("root", "New")).toBe(6);

      // Taking a New card reduces New to 5, while Review stays 6
      expect(tree.decrement("root", "New")).toBe(true);
      expect(tree.getRemaining("root", "New")).toBe(5);
      expect(tree.getRemaining("root", "Review")).toBe(6);

      // Exhaust remaining 6 reviews -> New also hits 0
      for (let i = 0; i < 6; i++) {
        expect(tree.decrement("root", "Review")).toBe(true);
      }
      expect(tree.canTake("root", "Review")).toBe(false);
      expect(tree.canTake("root", "New")).toBe(false);
      expect(tree.isRootLimitReached("Review")).toBe(true);
      expect(tree.isRootLimitReached("New")).toBe(true);
      expect(tree.decrement("root", "New")).toBe(false);
    });

    it("studying 20 New cards with reviewLimit: 20 and newCardsIgnoreReviewLimit: false leaves all 20 Review cards available", () => {
      const decks: LimitDeckInput[] = [
        {
          deckId: "root",
          parentDeckId: null,
          newLimit: 20,
          reviewLimit: 20,
          newStudiedToday: 0,
          reviewsStudiedToday: 0,
        },
      ];

      const tree = new LimitTreeMap(decks, {
        newCardsIgnoreReviewLimit: false,
      });

      for (let i = 0; i < 20; i++) {
        expect(tree.decrement("root", "New")).toBe(true);
      }
      expect(tree.getRemaining("root", "New")).toBe(0);
      expect(tree.getRemaining("root", "Review")).toBe(20);
      expect(tree.canTake("root", "Review")).toBe(true);
    });

    it("decouples new and review limits when newCardsIgnoreReviewLimit is true", () => {
      const decks: LimitDeckInput[] = [
        {
          deckId: "root",
          parentDeckId: null,
          newLimit: 20,
          reviewLimit: 10,
          newStudiedToday: 4,
          reviewsStudiedToday: 3,
        },
      ];

      const tree = new LimitTreeMap(decks, {
        newCardsIgnoreReviewLimit: true,
      });

      // reviewRem = 10 - 3 = 7; newRem = 20 - 4 = 16
      expect(tree.getRemaining("root", "Review")).toBe(7);
      expect(tree.getRemaining("root", "New")).toBe(16);

      for (let i = 0; i < 7; i++) {
        expect(tree.decrement("root", "Review")).toBe(true);
      }
      expect(tree.canTake("root", "Review")).toBe(false);
      expect(tree.canTake("root", "New")).toBe(true);
      expect(tree.getRemaining("root", "New")).toBe(16);
    });

    it("propagates parent exhaustion to siblings and enforces applyAllParentLimits", () => {
      const decks: LimitDeckInput[] = [
        {
          deckId: "root",
          parentDeckId: null,
          newLimit: 3,
          reviewLimit: 5,
          newStudiedToday: 0,
          reviewsStudiedToday: 0,
        },
        {
          deckId: "child-a",
          parentDeckId: "root",
          newLimit: 10,
          reviewLimit: 20,
          newStudiedToday: 0,
          reviewsStudiedToday: 0,
        },
        {
          deckId: "child-b",
          parentDeckId: "root",
          newLimit: 10,
          reviewLimit: 20,
          newStudiedToday: 0,
          reviewsStudiedToday: 0,
        },
      ];

      const tree = new LimitTreeMap(decks, {
        newCardsIgnoreReviewLimit: true,
        applyAllParentLimits: true,
      });

      // With applyAllParentLimits, child limits are capped by root immediately
      expect(tree.getRemaining("child-a", "New")).toBe(3);
      expect(tree.getRemaining("child-b", "Review")).toBe(5);

      // Taking 3 New cards from child-a exhausts root and blocks child-b
      expect(tree.decrement("child-a", "New")).toBe(true);
      expect(tree.decrement("child-a", "New")).toBe(true);
      expect(tree.decrement("child-a", "New")).toBe(true);
      expect(tree.canTake("child-a", "New")).toBe(false);
      expect(tree.canTake("child-b", "New")).toBe(false);
      expect(tree.isRootLimitReached("New")).toBe(true);
    });
  });

  describe("New Card Gather Orders (all 6 v3 orders) & New Sort Orders (all 5 v3 orders)", () => {
    const newCards: NewCardCandidate[] = [
      { termId: "d1-n2-c1", noteId: "n2", deckId: "d1", deckTreeIdx: 1, rank: 20, templateIndex: 1 },
      { termId: "d0-n1-c0", noteId: "n1", deckId: "d0", deckTreeIdx: 0, rank: 30, templateIndex: 0 },
      { termId: "d0-n1-c1", noteId: "n1", deckId: "d0", deckTreeIdx: 0, rank: 30, templateIndex: 1 },
      { termId: "d1-n2-c0", noteId: "n2", deckId: "d1", deckTreeIdx: 1, rank: 20, templateIndex: 0 },
      { termId: "d0-n3-c0", noteId: "n3", deckId: "d0", deckTreeIdx: 0, rank: 10, templateIndex: 0 },
      { termId: "d1-n4-c0", noteId: "n4", deckId: "d1", deckTreeIdx: 1, rank: 5, templateIndex: 0 },
    ];
    const daysElapsed = 42;

    it("supports all 6 gatherNewCards orders (+ legacy aliases)", () => {
      // 1. deck (and legacy sequential): deckTreeIdx ASC, rank ASC, templateIndex ASC
      const byDeck = gatherNewCards(newCards, "deck", daysElapsed);
      expect(byDeck.map((c) => c.termId)).toEqual([
        "d0-n3-c0",
        "d0-n1-c0",
        "d0-n1-c1",
        "d1-n4-c0",
        "d1-n2-c0",
        "d1-n2-c1",
      ]);
      expect(
        gatherNewCards(newCards, "sequential", daysElapsed).map((c) => c.termId),
      ).toEqual(byDeck.map((c) => c.termId));

      // 2. deck_random_notes: deckTreeIdx ASC, fnv(noteId, knuthSalt) ASC, templateIndex ASC
      const byDeckRandNotes = gatherNewCards(
        newCards,
        "deck_random_notes",
        daysElapsed,
      );
      expect(byDeckRandNotes.slice(0, 3).every((c) => c.deckTreeIdx === 0)).toBe(true);
      expect(byDeckRandNotes.slice(3, 6).every((c) => c.deckTreeIdx === 1)).toBe(true);
      // Siblings of n1 and n2 stay adjacent and ordered by templateIndex
      const n1Idx = byDeckRandNotes.findIndex((c) => c.termId === "d0-n1-c0");
      expect(byDeckRandNotes[n1Idx + 1]?.termId).toBe("d0-n1-c1");
      const n2Idx = byDeckRandNotes.findIndex((c) => c.termId === "d1-n2-c0");
      expect(byDeckRandNotes[n2Idx + 1]?.termId).toBe("d1-n2-c1");

      // 3. lowest_position: rank ASC, templateIndex ASC across all decks
      expect(
        gatherNewCards(newCards, "lowest_position", daysElapsed).map(
          (c) => c.termId,
        ),
      ).toEqual([
        "d1-n4-c0",
        "d0-n3-c0",
        "d1-n2-c0",
        "d1-n2-c1",
        "d0-n1-c0",
        "d0-n1-c1",
      ]);

      // 4. highest_position: rank DESC, templateIndex ASC across all decks
      expect(
        gatherNewCards(newCards, "highest_position", daysElapsed).map(
          (c) => c.termId,
        ),
      ).toEqual([
        "d0-n1-c0",
        "d0-n1-c1",
        "d1-n2-c0",
        "d1-n2-c1",
        "d0-n3-c0",
        "d1-n4-c0",
      ]);

      // 5. random_notes: deterministic fnv(noteId, knuthSalt) ASC, templateIndex ASC
      const randNotes = gatherNewCards(newCards, "random_notes", daysElapsed);
      expect(randNotes.map((c) => c.termId)).toEqual(
        gatherNewCards(newCards, "random_notes", daysElapsed).map(
          (c) => c.termId,
        ),
      );
      const salt = knuthSalt(daysElapsed);
      for (let i = 1; i < randNotes.length; i++) {
        const prev = randNotes[i - 1]!;
        const curr = randNotes[i]!;
        const hPrev = fnv1a64(prev.noteId, salt);
        const hCurr = fnv1a64(curr.noteId, salt);
        expect(hPrev <= hCurr).toBe(true);
        if (hPrev === hCurr) {
          expect(prev.templateIndex).toBeLessThanOrEqual(curr.templateIndex);
        }
      }

      // 6. random_cards (and legacy random): deterministic fnv(termId, knuthSalt) ASC
      const randCards = gatherNewCards(newCards, "random_cards", daysElapsed);
      expect(
        gatherNewCards(newCards, "random", daysElapsed).map((c) => c.termId),
      ).toEqual(randCards.map((c) => c.termId));
      for (let i = 1; i < randCards.length; i++) {
        expect(
          fnv1a64(randCards[i - 1]!.termId, salt) <=
            fnv1a64(randCards[i]!.termId, salt),
        ).toBe(true);
      }
    });

    it("supports all 5 sortNewCards orders", () => {
      // 1. gather: keeps input order unchanged
      expect(
        sortNewCards(newCards, "gather", daysElapsed).map((c) => c.termId),
      ).toEqual(newCards.map((c) => c.termId));

      // 2. card_type: stable sort by templateIndex ASC
      const byCardType = sortNewCards(newCards, "card_type", daysElapsed);
      expect(byCardType.map((c) => c.termId)).toEqual([
        "d0-n1-c0",
        "d1-n2-c0",
        "d0-n3-c0",
        "d1-n4-c0",
        "d1-n2-c1",
        "d0-n1-c1",
      ]);

      // 3. card_type_random: templateIndex ASC, then fnv(termId, daysElapsed) ASC
      const byCardTypeRand = sortNewCards(
        newCards,
        "card_type_random",
        daysElapsed,
      );
      for (let i = 1; i < byCardTypeRand.length; i++) {
        const prev = byCardTypeRand[i - 1]!;
        const curr = byCardTypeRand[i]!;
        expect(prev.templateIndex).toBeLessThanOrEqual(curr.templateIndex);
        if (prev.templateIndex === curr.templateIndex) {
          expect(
            fnv1a64(prev.termId, daysElapsed) <=
              fnv1a64(curr.termId, daysElapsed),
          ).toBe(true);
        }
      }

      // 4. random_note_card_type: fnv(noteId, daysElapsed) ASC, templateIndex ASC
      const byRandNoteType = sortNewCards(
        newCards,
        "random_note_card_type",
        daysElapsed,
      );
      for (let i = 1; i < byRandNoteType.length; i++) {
        const prev = byRandNoteType[i - 1]!;
        const curr = byRandNoteType[i]!;
        const hPrev = fnv1a64(prev.noteId, daysElapsed);
        const hCurr = fnv1a64(curr.noteId, daysElapsed);
        expect(hPrev <= hCurr).toBe(true);
        if (hPrev === hCurr) {
          expect(prev.templateIndex).toBeLessThanOrEqual(curr.templateIndex);
        }
      }

      // 5. random: fnv(termId, daysElapsed) ASC
      const byRand = sortNewCards(newCards, "random", daysElapsed);
      for (let i = 1; i < byRand.length; i++) {
        expect(
          fnv1a64(byRand[i - 1]!.termId, daysElapsed) <=
            fnv1a64(byRand[i]!.termId, daysElapsed),
        ).toBe(true);
      }
    });
  });

  describe("Review Card Sort Orders (all 12+ v3 orders)", () => {
    const reviews: ReviewCardCandidate[] = [
      {
        termId: "A",
        deckId: "d1",
        deckTreeIdx: 1,
        dueDay: 98, // 2 days late, ivl=2 -> SM-2 relOverdue = 1 + 2.001/2 = 2.0005 (HIGHEST)
        interval: 2,
        easeFactor: 2500,
        rank: 30,
        templateIndex: 0,
        updatedAtSec: 1000,
        stability: 2,
        difficulty: 8.5,
        desiredRetention: 0.9,
        decay: 0.1542,
        retrievability: 0.72,
      },
      {
        termId: "B",
        deckId: "d1",
        deckTreeIdx: 1,
        dueDay: 90, // 10 days late, ivl=100 -> SM-2 relOverdue = 1 + 10.001/100 = 1.10001
        interval: 100,
        easeFactor: 1500,
        rank: 10,
        templateIndex: 0,
        updatedAtSec: 2000,
        stability: 100,
        difficulty: 3.0,
        desiredRetention: 0.9,
        decay: 0.1542,
        retrievability: 0.89,
      },
      {
        termId: "C",
        deckId: "d0",
        deckTreeIdx: 0,
        dueDay: 98, // same dueDay as A, lower deckTreeIdx (0 < 1)
        interval: 20,
        easeFactor: 3000,
        rank: 20,
        templateIndex: 1,
        updatedAtSec: 3000,
        stability: 20,
        difficulty: 5.5,
        desiredRetention: 0.9,
        decay: 0.1542,
        retrievability: 0.82,
      },
    ];
    const daysElapsed = 100;

    it("sorts by due_asc, day_then_deck, deck_then_day, interval_asc, interval_desc, added, reverse_added, random", () => {
      expect(
        sortReviewCards(reviews, "due_asc", { daysElapsed })[0]?.termId,
      ).toBe("B");

      expect(
        sortReviewCards(reviews, "day_then_deck", { daysElapsed }).map(
          (c) => c.termId,
        ),
      ).toEqual(["B", "C", "A"]);

      expect(
        sortReviewCards(reviews, "deck_then_day", { daysElapsed }).map(
          (c) => c.termId,
        ),
      ).toEqual(["C", "B", "A"]);

      expect(
        sortReviewCards(reviews, "interval_asc", { daysElapsed }).map(
          (c) => c.termId,
        ),
      ).toEqual(["A", "C", "B"]);

      expect(
        sortReviewCards(reviews, "interval_desc", { daysElapsed }).map(
          (c) => c.termId,
        ),
      ).toEqual(["B", "C", "A"]);

      expect(
        sortReviewCards(reviews, "added", { daysElapsed }).map((c) => c.termId),
      ).toEqual(["B", "C", "A"]);

      expect(
        sortReviewCards(reviews, "reverse_added", { daysElapsed }).map(
          (c) => c.termId,
        ),
      ).toEqual(["A", "C", "B"]);

      // random is deterministic via fnv1a64(termId, updatedAtSec)
      const rand1 = sortReviewCards(reviews, "random", { daysElapsed });
      const rand2 = sortReviewCards(reviews, "random", { daysElapsed });
      expect(rand1.map((c) => c.termId)).toEqual(rand2.map((c) => c.termId));
      for (let i = 1; i < rand1.length; i++) {
        expect(
          fnv1a64(rand1[i - 1]!.termId, rand1[i - 1]!.updatedAtSec) <=
            fnv1a64(rand1[i]!.termId, rand1[i]!.updatedAtSec),
        ).toBe(true);
      }
    });

    it("sorts ease_asc/ease_desc by easeFactor in SM-2 and by inverse difficulty in FSRS", () => {
      // SM-2: easeFactor B(1500) < A(2500) < C(3000)
      expect(
        sortReviewCards(reviews, "ease_asc", {
          daysElapsed,
          fsrsEnabled: false,
        }).map((c) => c.termId),
      ).toEqual(["B", "A", "C"]);
      expect(
        sortReviewCards(reviews, "ease_desc", {
          daysElapsed,
          fsrsEnabled: false,
        }).map((c) => c.termId),
      ).toEqual(["C", "A", "B"]);

      // FSRS: ease_asc = hardest first = difficulty DESC: A(8.5) > C(5.5) > B(3.0)
      expect(
        sortReviewCards(reviews, "ease_asc", {
          daysElapsed,
          fsrsEnabled: true,
        }).map((c) => c.termId),
      ).toEqual(["A", "C", "B"]);
      // FSRS: ease_desc = easiest first = difficulty ASC: B(3.0) < C(5.5) < A(8.5)
      expect(
        sortReviewCards(reviews, "ease_desc", {
          daysElapsed,
          fsrsEnabled: true,
        }).map((c) => c.termId),
      ).toEqual(["B", "C", "A"]);
    });

    it("sorts retrievability_asc/desc in FSRS and falls back to due_asc when FSRS is disabled", () => {
      expect(
        sortReviewCards(reviews, "retrievability_asc", {
          daysElapsed,
          fsrsEnabled: true,
        }).map((c) => c.termId),
      ).toEqual(["A", "C", "B"]);

      expect(
        sortReviewCards(reviews, "retrievability_desc", {
          daysElapsed,
          fsrsEnabled: true,
        }).map((c) => c.termId),
      ).toEqual(["B", "C", "A"]);

      // Fallback to due_asc when FSRS is off (B dueDay=90 comes first)
      expect(
        sortReviewCards(reviews, "retrievability_asc", {
          daysElapsed,
          fsrsEnabled: false,
        })[0]?.termId,
      ).toBe("B");
    });

    it("sorts relative_overdueness in both SM-2 and FSRS modes", () => {
      // SM-2: A (2.0005) > B (1.10001) >= C (1.10005) => A first!
      const sm2Rel = sortReviewCards(reviews, "relative_overdueness", {
        daysElapsed,
        fsrsEnabled: false,
      });
      expect(sm2Rel[0]?.termId).toBe("A");

      // FSRS: lower R => higher overdueness ratio => A (0.72) > C (0.82) > B (0.89)
      const fsrsRel = sortReviewCards(reviews, "relative_overdueness", {
        daysElapsed,
        fsrsEnabled: true,
      });
      expect(fsrsRel.map((c) => c.termId)).toEqual(["A", "C", "B"]);
    });
  });

  describe("Intraday Learning Queue (cmpLearningByRepsThenDue & requeueIntradayLearning)", () => {
    it("prioritizes previously-attempted cards (reps > 0) before never-attempted (reps === 0), then dueMs ASC", () => {
      const entries: IntradayLearningEntry[] = [
        { termId: "unseen-early", dueMs: 1000, reps: 0 },
        { termId: "seen-late", dueMs: 5000, reps: 2 },
        { termId: "seen-early", dueMs: 2000, reps: 1 },
        { termId: "unseen-late", dueMs: 3000, reps: 0 },
      ];
      entries.sort(cmpLearningByRepsThenDue);
      expect(entries.map((e) => e.termId)).toEqual([
        "seen-early",
        "seen-late",
        "unseen-early",
        "unseen-late",
      ]);
    });

    it("applies +1s anti-immediate-repeat nudge when mainQueue is empty and respects currentLearningCutoff + learnAheadMs", () => {
      const cutoff = 1_000_000;
      const learnAhead = 1_200_000; // 20 min => aheadCutoff = 2_200_000
      const nextDay = 10_000_000;

      // Case 1: mainQueue empty, entry would appear before next card -> nudged to next.dueMs + 1000
      const q1: IntradayLearningEntry[] = [
        { termId: "c2", dueMs: 1_060_000, reps: 1 },
      ];
      const r1 = requeueIntradayLearning(
        q1,
        { termId: "c1", dueMs: 1_030_000, reps: 1 },
        {
          currentLearningCutoffMs: cutoff,
          learnAheadMs: learnAhead,
          mainQueueEmpty: true,
          nextDayAtMs: nextDay,
        },
      );
      expect(r1.nudged).toBe(true);
      expect(r1.inserted?.dueMs).toBe(1_061_000);
      expect(r1.queue.map((e) => e.termId)).toEqual(["c2", "c1"]);

      // Case 2: mainQueue NOT empty -> no nudge
      const q2: IntradayLearningEntry[] = [
        { termId: "c2", dueMs: 1_060_000, reps: 1 },
      ];
      const r2 = requeueIntradayLearning(
        q2,
        { termId: "c1", dueMs: 1_030_000, reps: 1 },
        {
          currentLearningCutoffMs: cutoff,
          learnAheadMs: learnAhead,
          mainQueueEmpty: false,
          nextDayAtMs: nextDay,
        },
      );
      expect(r2.nudged).toBe(false);
      expect(r2.inserted?.dueMs).toBe(1_030_000);
      expect(r2.queue.map((e) => e.termId)).toEqual(["c1", "c2"]);

      // Case 3: next.dueMs + 1000 >= aheadCutoff -> no nudge
      const q3: IntradayLearningEntry[] = [
        { termId: "c2", dueMs: 2_199_500, reps: 1 },
      ];
      const r3 = requeueIntradayLearning(
        q3,
        { termId: "c1", dueMs: 1_030_000, reps: 1 },
        {
          currentLearningCutoffMs: cutoff,
          learnAheadMs: learnAhead,
          mainQueueEmpty: true,
          nextDayAtMs: nextDay,
        },
      );
      expect(r3.nudged).toBe(false);
      expect(r3.inserted?.dueMs).toBe(1_030_000);

      // Case 4: dueMs >= nextDayAtMs -> not an intraday learning card, not inserted
      const q4: IntradayLearningEntry[] = [];
      const r4 = requeueIntradayLearning(
        q4,
        { termId: "day-card", dueMs: nextDay, reps: 1 },
        {
          currentLearningCutoffMs: cutoff,
          learnAheadMs: learnAhead,
          mainQueueEmpty: true,
          nextDayAtMs: nextDay,
        },
      );
      expect(r4.inserted).toBeNull();
      expect(r4.queue).toHaveLength(0);
    });
  });
});

describe("Anki v3 Sibling Burying Contract (burying.ts — parity with burying.rs & bury_and_suspend.rs)", () => {
  it("restoreQueueFromType maps cardType + due vs nextDayStart accurately", () => {
    const nextDayStart = new Date("2026-06-16T04:00:00.000Z");
    const todayDue = new Date("2026-06-15T18:00:00.000Z");
    const tomorrowDue = new Date("2026-06-16T04:00:00.000Z");

    expect(restoreQueueFromType("New", todayDue, nextDayStart)).toBe("New");
    expect(restoreQueueFromType("Review", todayDue, nextDayStart)).toBe("Review");
    expect(restoreQueueFromType("Learning", todayDue, nextDayStart)).toBe(
      "Learning",
    );
    expect(restoreQueueFromType("Learning", tomorrowDue, nextDayStart)).toBe(
      "DayLearn",
    );
    expect(restoreQueueFromType("Relearning", todayDue, nextDayStart)).toBe(
      "Learning",
    );
    expect(restoreQueueFromType("Relearning", tomorrowDue, nextDayStart)).toBe(
      "DayLearn",
    );
  });

  it("mergeBuryMode returns the PREVIOUS mode before bitwise-OR merging (burying.rs:75-93)", () => {
    const seen = new Map<string, BuryMode>();

    // First sibling: returns null so card never buries itself
    const prev1 = mergeBuryMode(seen, "note-1", {
      buryNew: true,
      buryReviews: false,
      buryInterdayLearning: false,
    });
    expect(prev1).toBeNull();
    expect(seen.get("note-1")).toEqual({
      buryNew: true,
      buryReviews: false,
      buryInterdayLearning: false,
    });

    // Second sibling (from subdeck with buryReviews=true): sees FIRST card's mode, then merges OR
    const prev2 = mergeBuryMode(seen, "note-1", {
      buryNew: false,
      buryReviews: true,
      buryInterdayLearning: false,
    });
    expect(prev2).toEqual({
      buryNew: true,
      buryReviews: false,
      buryInterdayLearning: false,
    });
    expect(seen.get("note-1")).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: false,
    });

    // Third sibling sees merged OR of first two
    const prev3 = mergeBuryMode(seen, "note-1", {
      buryNew: false,
      buryReviews: false,
      buryInterdayLearning: true,
    });
    expect(prev3).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: false,
    });
    expect(seen.get("note-1")).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: true,
    });
  });

  it("excludeEarlierGatheredQueues disables burying only for queues gathered before the answered queue", () => {
    const allEnabled: BuryMode = {
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: true,
    };

    expect(excludeEarlierGatheredQueues(allEnabled, "Learning")).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: true,
    });
    expect(excludeEarlierGatheredQueues(allEnabled, "DayLearn")).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: true,
    });
    expect(excludeEarlierGatheredQueues(allEnabled, "Review")).toEqual({
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: false,
    });
    expect(excludeEarlierGatheredQueues(allEnabled, "New")).toEqual({
      buryNew: true,
      buryReviews: false,
      buryInterdayLearning: false,
    });
  });
});

describe("Anki Search Query Contract (search-query.ts)", () => {
  const sampleCard = (
    overrides?: Partial<SearchableAnkiCard>,
  ): SearchableAnkiCard => ({
    deckTitle: "Japanese::Kanji",
    tags: ["jlpt::n5", "verb", "leech"],
    queue: "Review",
    cardType: "Review",
    interval: 15,
    lapses: 4,
    easeFactor: 2100,
    reps: 12,
    dueDaysFromToday: 0,
    addedDaysAgo: 2,
    frontText: "食べる to eat",
    backText: "taberu hello world",
    recentRatings: [
      { daysAgo: 2, rating: 1 },
      { daysAgo: 5, rating: 3 },
    ],
    ...overrides,
  });

  it("matches deck: (exact & subdecks, quoted with spaces) without false prefix hits", () => {
    const card = sampleCard({ deckTitle: "Japanese::Kanji" });
    const deck2 = sampleCard({ deckTitle: "Japanese2::Grammar" });
    const spaced = sampleCard({ deckTitle: "My Deck::Sub Deck" });

    expect(matchesAnkiSearchQuery(card, "deck:Japanese")).toBe(true);
    expect(matchesAnkiSearchQuery(card, "deck:japanese::kanji")).toBe(true);
    expect(matchesAnkiSearchQuery(deck2, "deck:Japanese")).toBe(false);
    expect(matchesAnkiSearchQuery(spaced, 'deck:"My Deck"')).toBe(true);
    expect(matchesAnkiSearchQuery(spaced, 'deck:"My Deck::Sub Deck"')).toBe(true);
  });

  it("matches tag: (exact, hierarchical prefix, case-insensitive) and all is: states", () => {
    const reviewDue = sampleCard({ queue: "Review", dueDaysFromToday: 0 });
    const reviewFuture = sampleCard({ queue: "Review", dueDaysFromToday: 5 });
    const newCard = sampleCard({ queue: "New", cardType: "New", tags: [] });
    const learnCard = sampleCard({ queue: "Learning", cardType: "Learning", dueDaysFromToday: 0 });
    const dayLearnCard = sampleCard({ queue: "DayLearn", cardType: "Learning", dueDaysFromToday: 0 });
    const buriedCard = sampleCard({ queue: "SchedBuried" });
    const userBuried = sampleCard({ queue: "UserBuried" });
    const suspendedCard = sampleCard({ queue: "Suspended" });

    expect(matchesAnkiSearchQuery(reviewDue, "tag:jlpt")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "tag:JLPT::N5")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "tag:verb")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "tag:noun")).toBe(false);

    expect(matchesAnkiSearchQuery(newCard, "is:new")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "is:new")).toBe(false);

    expect(matchesAnkiSearchQuery(learnCard, "is:learn")).toBe(true);
    expect(matchesAnkiSearchQuery(dayLearnCard, "is:learn")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "is:learn")).toBe(false);

    expect(matchesAnkiSearchQuery(reviewDue, "is:review")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "is:due")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewFuture, "is:due")).toBe(false);

    expect(matchesAnkiSearchQuery(buriedCard, "is:buried")).toBe(true);
    expect(matchesAnkiSearchQuery(userBuried, "is:buried")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "is:buried")).toBe(false);

    expect(matchesAnkiSearchQuery(suspendedCard, "is:suspended")).toBe(true);
    expect(matchesAnkiSearchQuery(reviewDue, "is:leech")).toBe(true);
    expect(matchesAnkiSearchQuery(newCard, "is:leech")).toBe(false);
  });

  it("matches prop:, rated:, and added: filters", () => {
    const card = sampleCard({
      interval: 15,
      lapses: 4,
      dueDaysFromToday: 2,
      addedDaysAgo: 2,
      recentRatings: [{ daysAgo: 2, rating: 1 }],
    });

    expect(matchesAnkiSearchQuery(card, "prop:ivl>=10")).toBe(true);
    expect(matchesAnkiSearchQuery(card, "prop:ivl>=20")).toBe(false);
    expect(matchesAnkiSearchQuery(card, "prop:lapses>=3")).toBe(true);
    expect(matchesAnkiSearchQuery(card, "prop:lapses<4")).toBe(false);
    expect(matchesAnkiSearchQuery(card, "prop:due<=2")).toBe(true);

    expect(matchesAnkiSearchQuery(card, "rated:7:1")).toBe(true);
    expect(matchesAnkiSearchQuery(card, "rated:7:4")).toBe(false);
    expect(matchesAnkiSearchQuery(card, "rated:1:1")).toBe(false);

    expect(matchesAnkiSearchQuery(card, "added:3")).toBe(true);
    expect(
      matchesAnkiSearchQuery(sampleCard({ addedDaysAgo: 10 }), "added:3"),
    ).toBe(false);
  });

  it("supports negation (-), OR, parentheses, quoted phrases, and pre-parsed AST reuse", () => {
    const card = sampleCard({
      queue: "Review",
      tags: ["verb"],
      frontText: "食べる to eat",
      backText: "taberu hello world",
    });
    const suspended = sampleCard({ queue: "Suspended", tags: ["verb"] });
    const newCard = sampleCard({ queue: "New", tags: ["noun"] });

    const ast = parseAnkiSearchQuery(
      '(is:new OR is:due) -is:suspended "hello world"',
    );
    expect(matchesAnkiSearchQuery(card, ast)).toBe(true);
    expect(matchesAnkiSearchQuery(suspended, ast)).toBe(false);
    expect(matchesAnkiSearchQuery(newCard, ast)).toBe(true);

    expect(matchesAnkiSearchQuery(card, '-tag:leech "to eat"')).toBe(true);
    expect(matchesAnkiSearchQuery(card, '"goodbye world"')).toBe(false);
    expect(matchesAnkiSearchQuery(card, "-(is:new OR is:suspended)")).toBe(true);
    expect(matchesAnkiSearchQuery(suspended, "-(is:new OR is:suspended)")).toBe(
      false,
    );
    expect(matchesAnkiSearchQuery(card, "")).toBe(true);
  });
});

describe("Anki Desktop SQLite fnvhash(id, salt) Parity (queue.ts)", () => {
  function refFnvHashI64(a: bigint, b: bigint): bigint {
    let hash = BigInt("0xcbf29ce484222325");
    const prime = BigInt("0x100000001b3");
    const mask = BigInt("0xffffffffffffffff");
    const byteMask = BigInt(0xff);
    const eight = BigInt(8);
    for (const val of [a, b]) {
      let u = BigInt.asUintN(64, val);
      for (let i = 0; i < 8; i++) {
        hash ^= u & byteMask;
        hash = (hash * prime) & mask;
        u >>= eight;
      }
    }
    return BigInt.asIntN(64, hash);
  }

  it("fnvhashI64 matches Rust fnv::FnvHasher over 2x little-endian i64 as signed 64-bit integer", () => {
    const fnvhashI64 = (
      queueMod as unknown as {
        fnvhashI64?: (a: bigint | number, b: bigint | number) => bigint;
      }
    ).fnvhashI64;
    expect(typeof fnvhashI64).toBe("function");

    const salt = BigInt(knuthSalt(500));
    const h = fnvhashI64!(1712345678901n, salt);
    expect(h).toBe(refFnvHashI64(1712345678901n, salt));
    expect(h).toBeGreaterThanOrEqual(-(BigInt(1) << BigInt(63)));
    expect(h).toBeLessThan(BigInt(1) << BigInt(63));
  });

  it("gatherNewCards and sortNewCards use numeric ankiNoteId / ankiCardId with fnvhashI64 when available", () => {
    const ankiDays = 500;
    const salt = BigInt(knuthSalt(ankiDays));
    const candidates: Array<
      NewCardCandidate & { ankiNoteId?: number | null; ankiCardId?: number | null }
    > = [
      {
        termId: "pno-uuid-1",
        noteId: "ac:1712345678001",
        ankiNoteId: 1712345678001,
        ankiCardId: 1712345679001,
        deckId: "d1",
        deckTreeIdx: 0,
        rank: 1,
        templateIndex: 0,
      },
      {
        termId: "pno-uuid-2",
        noteId: "ac:1712345678002",
        ankiNoteId: 1712345678002,
        ankiCardId: 1712345679002,
        deckId: "d1",
        deckTreeIdx: 0,
        rank: 2,
        templateIndex: 0,
      },
      {
        termId: "pno-uuid-3",
        noteId: "ac:1712345678003",
        ankiNoteId: 1712345678003,
        ankiCardId: 1712345679003,
        deckId: "d1",
        deckTreeIdx: 0,
        rank: 3,
        templateIndex: 0,
      },
    ];

    const expectedByNoteGather = [...candidates]
      .sort((a, b) => {
        const ha = refFnvHashI64(BigInt(a.ankiNoteId!), salt);
        const hb = refFnvHashI64(BigInt(b.ankiNoteId!), salt);
        return ha < hb ? -1 : ha > hb ? 1 : 0;
      })
      .map((c) => c.termId);

    expect(
      gatherNewCards(candidates, "random_notes", ankiDays).map((c) => c.termId),
    ).toEqual(expectedByNoteGather);
    expect(
      gatherNewCards(candidates, "deck_random_notes", ankiDays).map(
        (c) => c.termId,
      ),
    ).toEqual(expectedByNoteGather);

    const expectedByCardGather = [...candidates]
      .sort((a, b) => {
        const ha = refFnvHashI64(BigInt(a.ankiCardId!), salt);
        const hb = refFnvHashI64(BigInt(b.ankiCardId!), salt);
        return ha < hb ? -1 : ha > hb ? 1 : 0;
      })
      .map((c) => c.termId);

    expect(
      gatherNewCards(candidates, "random_cards", ankiDays).map((c) => c.termId),
    ).toEqual(expectedByCardGather);

    const expectedByCardSort = [...candidates]
      .sort((a, b) => {
        const ha = refFnvHashI64(BigInt(a.ankiCardId!), BigInt(ankiDays));
        const hb = refFnvHashI64(BigInt(b.ankiCardId!), BigInt(ankiDays));
        return ha < hb ? -1 : ha > hb ? 1 : 0;
      })
      .map((c) => c.termId);

    expect(
      sortNewCards(candidates, "random", ankiDays).map((c) => c.termId),
    ).toEqual(expectedByCardSort);
  });

  it("sortReviewCards random tie-breaker uses numeric ankiCardId with fnvhashI64 when available", () => {
    const reviews: Array<ReviewCardCandidate & { ankiCardId?: number | null }> = [
      {
        termId: "pno-rev-1",
        ankiCardId: 1712345680001,
        deckId: "d1",
        deckTreeIdx: 0,
        dueDay: 500,
        interval: 10,
        easeFactor: 2500,
        rank: 1,
        templateIndex: 0,
        updatedAtSec: 1700000101,
      },
      {
        termId: "pno-rev-2",
        ankiCardId: 1712345680002,
        deckId: "d1",
        deckTreeIdx: 0,
        dueDay: 500,
        interval: 10,
        easeFactor: 2500,
        rank: 2,
        templateIndex: 0,
        updatedAtSec: 1700000202,
      },
      {
        termId: "pno-rev-3",
        ankiCardId: 1712345680003,
        deckId: "d1",
        deckTreeIdx: 0,
        dueDay: 500,
        interval: 10,
        easeFactor: 2500,
        rank: 3,
        templateIndex: 0,
        updatedAtSec: 1700000303,
      },
    ];

    const expected = [...reviews]
      .sort((a, b) => {
        const ha = refFnvHashI64(
          BigInt(a.ankiCardId!),
          BigInt(a.updatedAtSec),
        );
        const hb = refFnvHashI64(
          BigInt(b.ankiCardId!),
          BigInt(b.updatedAtSec),
        );
        return ha < hb ? -1 : ha > hb ? 1 : 0;
      })
      .map((c) => c.termId);

    expect(sortReviewCards(reviews, "random").map((c) => c.termId)).toEqual(
      expected,
    );
  });
});
