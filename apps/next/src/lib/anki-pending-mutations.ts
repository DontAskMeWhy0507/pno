const pendingByStudySet = new Map<string, Set<Promise<unknown>>>();
const termChains = new Map<string, Promise<unknown>>();

function normalizeIds(studySetIds: string | string[]): string[] {
  const arr = Array.isArray(studySetIds) ? studySetIds : [studySetIds];
  return Array.from(new Set(arr.filter(Boolean)));
}

export function trackPendingAnkiMutation(
  studySetIds: string | string[],
  promise: Promise<unknown>,
): void {
  const ids = normalizeIds(studySetIds);
  if (ids.length === 0) return;

  // Absorb rejections on the tracker wrapper so callers don't hit unhandled rejections,
  // while keeping each studySetId marked pending until settlement.
  const settled = promise.catch(() => undefined);

  for (const id of ids) {
    let set = pendingByStudySet.get(id);
    if (!set) {
      set = new Set();
      pendingByStudySet.set(id, set);
    }
    set.add(settled);
    void settled.finally(() => {
      const current = pendingByStudySet.get(id);
      if (!current) return;
      current.delete(settled);
      if (current.size === 0) {
        pendingByStudySet.delete(id);
      }
    });
  }
}

export function hasPendingAnkiMutations(studySetId: string): boolean {
  const set = pendingByStudySet.get(studySetId);
  return Boolean(set && set.size > 0);
}

export async function waitForPendingAnkiMutations(
  studySetId: string,
): Promise<void> {
  while (true) {
    const set = pendingByStudySet.get(studySetId);
    if (!set || set.size === 0) return;
    await Promise.allSettled(Array.from(set));
  }
}

/**
 * Serializes mutations targeting the same termId in FIFO order while tracking
 * the resulting promise across all affected studySetIds (e.g. subdeck + root deck).
 */
export function enqueueSerializedAnkiMutation<T>(
  studySetIds: string | string[],
  termKey: string,
  task: () => Promise<T>,
): Promise<T> {
  const prev = termChains.get(termKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const tail = next.catch(() => undefined);
  termChains.set(termKey, tail);
  void tail.finally(() => {
    if (termChains.get(termKey) === tail) {
      termChains.delete(termKey);
    }
  });
  trackPendingAnkiMutation(studySetIds, next);
  return next;
}
