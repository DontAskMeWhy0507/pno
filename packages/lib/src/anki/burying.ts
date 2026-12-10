export type AnkiCardType = "New" | "Learning" | "Review" | "Relearning";

export type AnkiQueue =
  | "New"
  | "Learning"
  | "Review"
  | "DayLearn"
  | "Suspended"
  | "UserBuried"
  | "SchedBuried"
  | "PreviewRepeat";

export type RestorableAnkiQueue = "New" | "Learning" | "Review" | "DayLearn";

export interface BuryMode {
  buryNew: boolean;
  buryReviews: boolean;
  buryInterdayLearning: boolean;
}

/**
 * Restores a card's active queue from its persistent `cardType` and `due`
 * timestamp relative to `nextDayStart` (parity with `rslib/src/scheduler/filtered/card.rs:11-25`).
 */
export function restoreQueueFromType(
  cardType: AnkiCardType,
  due: Date,
  nextDayStart: Date,
): RestorableAnkiQueue {
  switch (cardType) {
    case "New":
      return "New";
    case "Review":
      return "Review";
    case "Learning":
    case "Relearning":
      return due.getTime() >= nextDayStart.getTime() ? "DayLearn" : "Learning";
  }
}

/**
 * Merges a deck's `BuryMode` into `seenNoteIds` via bitwise OR and returns the
 * PREVIOUS mode recorded for `noteId` (or `null` if this is the first sibling seen).
 * Parity with `rslib/src/scheduler/queue/builder/burying.rs:75-93`.
 */
export function mergeBuryMode(
  seenNoteIds: Map<string, BuryMode>,
  noteId: string,
  newMode: BuryMode,
): BuryMode | null {
  const existing = seenNoteIds.get(noteId);
  if (!existing) {
    seenNoteIds.set(noteId, {
      buryNew: newMode.buryNew,
      buryReviews: newMode.buryReviews,
      buryInterdayLearning: newMode.buryInterdayLearning,
    });
    return null;
  }

  const previous: BuryMode = {
    buryNew: existing.buryNew,
    buryReviews: existing.buryReviews,
    buryInterdayLearning: existing.buryInterdayLearning,
  };

  seenNoteIds.set(noteId, {
    buryNew: existing.buryNew || newMode.buryNew,
    buryReviews: existing.buryReviews || newMode.buryReviews,
    buryInterdayLearning:
      existing.buryInterdayLearning || newMode.buryInterdayLearning,
  });

  return previous;
}

function getGatherOrd(queue: AnkiQueue): number {
  switch (queue) {
    case "Learning":
    case "PreviewRepeat":
      return 0;
    case "DayLearn":
      return 1;
    case "Review":
      return 2;
    case "New":
      return 3;
    case "Suspended":
    case "UserBuried":
    case "SchedBuried":
      return 4;
  }
}

/**
 * Disables burying for queues that are gathered earlier than `answeredQueue`
 * (parity with `rslib/src/scheduler/queue/bury_and_suspend.rs:148-165`).
 * Gather order: Learning/PreviewRepeat (0) -> DayLearn (1) -> Review (2) -> New (3).
 */
export function excludeEarlierGatheredQueues(
  mode: BuryMode,
  answeredQueue: AnkiQueue,
): BuryMode {
  const ord = getGatherOrd(answeredQueue);
  return {
    buryNew: mode.buryNew && ord <= 3,
    buryReviews: mode.buryReviews && ord <= 2,
    buryInterdayLearning: mode.buryInterdayLearning && ord <= 1,
  };
}
