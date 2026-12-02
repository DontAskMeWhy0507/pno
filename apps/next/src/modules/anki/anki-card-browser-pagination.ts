export const ANKI_BROWSER_PAGE_SIZE = 15;
export const ANKI_BROWSER_INITIAL_BATCH = 5;
export const ANKI_BROWSER_TAIL_BATCH = 10;

export interface AnkiBrowserPageBounds {
  clampedPage: number;
  totalPages: number;
  baseOffset: number;
  headLimit: number;
  tailOffset: number;
  tailLimit: number;
  itemsOnPageCount: number;
  remainingAfterHead: number;
}

export function getAnkiBrowserPageBounds(
  currentPage: number,
  totalCount: number,
  pageSize = ANKI_BROWSER_PAGE_SIZE,
): AnkiBrowserPageBounds {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const safeTotalCount = Math.max(0, Math.floor(totalCount));
  const totalPages = Math.max(1, Math.ceil(safeTotalCount / safePageSize));
  const clampedPage = clampAnkiBrowserPage(currentPage, totalPages);
  const baseOffset = (clampedPage - 1) * safePageSize;
  const itemsOnPageCount = Math.max(
    0,
    Math.min(safePageSize, safeTotalCount - baseOffset),
  );
  const remainingAfterHead = Math.max(
    0,
    itemsOnPageCount - ANKI_BROWSER_INITIAL_BATCH,
  );

  return {
    clampedPage,
    totalPages,
    baseOffset,
    headLimit: ANKI_BROWSER_INITIAL_BATCH,
    tailOffset: baseOffset + ANKI_BROWSER_INITIAL_BATCH,
    tailLimit: ANKI_BROWSER_TAIL_BATCH,
    itemsOnPageCount,
    remainingAfterHead,
  };
}

export function clampAnkiBrowserPage(
  currentPage: number,
  totalPages: number,
): number {
  const safeTotalPages = Math.max(1, Math.floor(totalPages));
  const safeCurrentPage = Math.max(1, Math.floor(currentPage));
  return Math.min(safeCurrentPage, safeTotalPages);
}

export function getAnkiBrowserGlobalIndex(
  currentPage: number,
  indexOnPage: number,
  pageSize = ANKI_BROWSER_PAGE_SIZE,
): number {
  const safePage = Math.max(1, Math.floor(currentPage));
  const safePageSize = Math.max(1, Math.floor(pageSize));
  return (safePage - 1) * safePageSize + indexOnPage + 1;
}

export function mergeAnkiBrowserPageItems<T extends { id: string }>(
  headItems: T[],
  tailItems: T[],
  includeTail: boolean,
): T[] {
  if (!includeTail || tailItems.length === 0) {
    return headItems;
  }
  const seen = new Set(headItems.map((item) => item.id));
  const merged = [...headItems];
  for (const item of tailItems) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export function getAnkiBrowserShowingRange(
  currentPage: number,
  loadedOnPageCount: number,
  totalCount: number,
  pageSize = ANKI_BROWSER_PAGE_SIZE,
): { start: number; end: number } {
  if (totalCount <= 0 || loadedOnPageCount <= 0) {
    return { start: 0, end: 0 };
  }
  const safePage = Math.max(1, Math.floor(currentPage));
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const start = (safePage - 1) * safePageSize + 1;
  const end = Math.min(totalCount, start + loadedOnPageCount - 1);
  return { start, end };
}
