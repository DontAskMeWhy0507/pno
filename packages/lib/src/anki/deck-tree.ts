import type { AnkiDeckOptions } from "./srs";

export function normalizeDeckName(raw: string): string {
  return raw
    .replace(/\x1f/g, "::")
    .split("::")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join("::");
}

export function getDeckShortName(fullName: string): string {
  const normalized = normalizeDeckName(fullName);
  if (!normalized) return fullName.trim();
  const idx = normalized.lastIndexOf("::");
  return idx === -1 ? normalized : normalized.slice(idx + 2);
}

export function getDeckParentName(fullName: string): string | null {
  const normalized = normalizeDeckName(fullName);
  const idx = normalized.lastIndexOf("::");
  return idx === -1 ? null : normalized.slice(0, idx);
}

export function getAncestorDeckNames(fullName: string): string[] {
  const normalized = normalizeDeckName(fullName);
  const parts = normalized.split("::").filter(Boolean);
  const ancestors: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    ancestors.push(parts.slice(0, i).join("::"));
  }
  return ancestors;
}

export function isDescendantDeck(
  candidateTitle: string,
  parentTitle: string,
): boolean {
  const normCandidate = normalizeDeckName(candidateTitle);
  const normParent = normalizeDeckName(parentTitle);
  if (!normCandidate || !normParent) return false;
  return normCandidate.startsWith(`${normParent}::`);
}

export function compareDeckNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

export interface DeckCountInput {
  id: string;
  title: string;
  description?: string;
  totalOwnCards: number;
  ownUnseenNew: number;
  ownDueLearn: number;
  ownIntradayLearn?: number;
  ownInterdayLearn?: number;
  ownDueReview: number;
  ownNewStudiedToday: number;
  ownReviewsStudiedToday: number;
  effectiveNewLimit: number;
  effectiveReviewLimit: number;
  options?: Partial<AnkiDeckOptions> | null;
}

export interface BuildAnkiDeckTreeConfig {
  newCardsIgnoreReviewLimit?: boolean;
  applyAllParentLimits?: boolean;
}

export interface AnkiDeckTreeNode {
  id: string;
  title: string;
  shortName: string;
  parentName: string | null;
  description: string;
  totalOwnCards: number;
  totalCards: number;
  ownUnseenNew: number;
  ownDueLearn: number;
  ownIntradayLearn: number;
  ownInterdayLearn: number;
  ownDueReview: number;
  ownNewStudiedToday: number;
  ownReviewsStudiedToday: number;
  effectiveNewLimit: number;
  effectiveReviewLimit: number;
  subtreeNewStudiedToday: number;
  subtreeReviewsStudiedToday: number;
  newCount: number;
  learnCount: number;
  reviewCount: number;
  options?: Partial<AnkiDeckOptions> | null;
  children: AnkiDeckTreeNode[];
}

export function buildAnkiDeckTree(
  inputs: DeckCountInput[],
  config?: BuildAnkiDeckTreeConfig,
): AnkiDeckTreeNode[] {
  const capNewToReview = !(config?.newCardsIgnoreReviewLimit ?? false);
  const applyAllParentLimits = config?.applyAllParentLimits ?? false;
  const nodeById = new Map<string, AnkiDeckTreeNode>();
  const nodeByTitle = new Map<string, AnkiDeckTreeNode>();

  for (const item of inputs) {
    const title = normalizeDeckName(item.title) || item.title.trim();
    const hasSplitLearn =
      item.ownIntradayLearn !== undefined || item.ownInterdayLearn !== undefined;
    const ownIntradayLearn = hasSplitLearn
      ? (item.ownIntradayLearn ?? 0)
      : item.ownDueLearn;
    const ownInterdayLearn = hasSplitLearn ? (item.ownInterdayLearn ?? 0) : 0;

    const node: AnkiDeckTreeNode = {
      id: item.id,
      title,
      shortName: getDeckShortName(title),
      parentName: getDeckParentName(title),
      description: item.description ?? "",
      totalOwnCards: item.totalOwnCards,
      totalCards: item.totalOwnCards,
      ownUnseenNew: item.ownUnseenNew,
      ownDueLearn: item.ownDueLearn,
      ownIntradayLearn,
      ownInterdayLearn,
      ownDueReview: item.ownDueReview,
      ownNewStudiedToday: item.ownNewStudiedToday,
      ownReviewsStudiedToday: item.ownReviewsStudiedToday,
      effectiveNewLimit: item.effectiveNewLimit,
      effectiveReviewLimit: item.effectiveReviewLimit,
      subtreeNewStudiedToday: item.ownNewStudiedToday,
      subtreeReviewsStudiedToday: item.ownReviewsStudiedToday,
      newCount: 0,
      learnCount: 0,
      reviewCount: 0,
      options: item.options ?? null,
      children: [],
    };
    nodeById.set(node.id, node);
    if (!nodeByTitle.has(title)) {
      nodeByTitle.set(title, node);
    }
  }

  const roots: AnkiDeckTreeNode[] = [];
  for (const node of Array.from(nodeById.values())) {
    const ancestors = getAncestorDeckNames(node.title);
    let attached = false;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const ancestorNode = nodeByTitle.get(ancestors[i]!);
      if (ancestorNode && ancestorNode.id !== node.id) {
        ancestorNode.children.push(node);
        attached = true;
        break;
      }
    }
    if (!attached) {
      roots.push(node);
    }
  }

  // Pass 1 (bottom-up): sort children and aggregate subtree studied counts & total cards.
  function aggregateSubtreeStats(node: AnkiDeckTreeNode): void {
    node.children.sort(
      (a, b) =>
        compareDeckNames(a.shortName, b.shortName) ||
        compareDeckNames(a.title, b.title),
    );

    let childTotalCards = 0;
    let childNewStudiedToday = 0;
    let childReviewsStudiedToday = 0;

    for (const child of node.children) {
      aggregateSubtreeStats(child);
      childTotalCards += child.totalCards;
      childNewStudiedToday += child.subtreeNewStudiedToday;
      childReviewsStudiedToday += child.subtreeReviewsStudiedToday;
    }

    node.subtreeNewStudiedToday = node.ownNewStudiedToday + childNewStudiedToday;
    node.subtreeReviewsStudiedToday =
      node.ownReviewsStudiedToday + childReviewsStudiedToday;
    node.totalCards = node.totalOwnCards + childTotalCards;
  }

  interface RemainingLimits {
    newLimit: number;
    reviewLimit: number;
  }

  interface CappedSubtreeCounts {
    intradayLearn: number;
    interdayLearn: number;
    review: number;
    newCards: number;
  }

  // Pass 2 (top-down limits, bottom-up capped counts matching Anki v3 NodeCountsV3.capped).
  function finalizeNode(
    node: AnkiDeckTreeNode,
    parentLimits: RemainingLimits | null,
  ): CappedSubtreeCounts {
    let reviewLimit = node.effectiveReviewLimit - node.subtreeReviewsStudiedToday;
    let newLimit = node.effectiveNewLimit - node.subtreeNewStudiedToday;
    if (capNewToReview) {
      reviewLimit -= node.subtreeNewStudiedToday;
      newLimit = Math.min(newLimit, reviewLimit);
    }
    reviewLimit = Math.max(0, reviewLimit);
    newLimit = Math.max(0, newLimit);

    if (applyAllParentLimits && parentLimits !== null) {
      reviewLimit = Math.min(reviewLimit, parentLimits.reviewLimit);
      newLimit = Math.min(newLimit, parentLimits.newLimit);
      if (capNewToReview) {
        newLimit = Math.min(newLimit, reviewLimit);
      }
    }

    const effectiveLimits: RemainingLimits = { newLimit, reviewLimit };

    let sumIntradayLearn = node.ownIntradayLearn;
    let sumInterdayLearn = node.ownInterdayLearn;
    let sumReview = node.ownDueReview;
    let sumNew = node.ownUnseenNew;

    for (const child of node.children) {
      const childCounts = finalizeNode(
        child,
        applyAllParentLimits ? effectiveLimits : null,
      );
      sumIntradayLearn += childCounts.intradayLearn;
      sumInterdayLearn += childCounts.interdayLearn;
      sumReview += childCounts.review;
      sumNew += childCounts.newCards;
    }

    let remReview = effectiveLimits.reviewLimit;
    const cappedInterday = Math.min(sumInterdayLearn, remReview);
    remReview = Math.max(0, remReview - cappedInterday);

    const cappedReview = Math.min(sumReview, remReview);
    remReview = Math.max(0, remReview - cappedReview);

    let cappedNew = Math.min(sumNew, effectiveLimits.newLimit);
    if (capNewToReview) {
      cappedNew = Math.min(cappedNew, remReview);
    }

    const cappedIntraday = sumIntradayLearn;

    node.learnCount = cappedIntraday + cappedInterday;
    node.reviewCount = cappedReview;
    node.newCount = cappedNew;

    return {
      intradayLearn: cappedIntraday,
      interdayLearn: cappedInterday,
      review: cappedReview,
      newCards: cappedNew,
    };
  }

  roots.sort(
    (a, b) =>
      compareDeckNames(a.shortName, b.shortName) ||
      compareDeckNames(a.title, b.title),
  );
  for (const root of roots) {
    aggregateSubtreeStats(root);
    finalizeNode(root, null);
  }

  return roots;
}

export interface SubtreeDeckQuota {
  id: string;
  title: string;
  shortName: string;
  newQuota: number;
  reviewQuota: number;
}

/**
 * Computes per-deck new & review card quotas in Anki v3 tree pre-order.
 * Each deck's contribution is capped by its own remaining daily limit AND
 * the remaining daily limit of every ancestor up to `rootNode`.
 */
export function computeSubtreeCardQuotas(
  rootNode: AnkiDeckTreeNode,
  ignoreDailyLimit: boolean,
): SubtreeDeckQuota[] {
  const result: SubtreeDeckQuota[] = [];

  interface AllowanceFrame {
    remainingNew: number;
    remainingReview: number;
  }

  function walk(node: AnkiDeckTreeNode, ancestorFrames: AllowanceFrame[]): void {
    const frame: AllowanceFrame = ignoreDailyLimit
      ? { remainingNew: node.ownUnseenNew, remainingReview: node.ownDueReview }
      : {
          remainingNew: Math.max(
            0,
            node.effectiveNewLimit - node.subtreeNewStudiedToday,
          ),
          remainingReview: Math.max(
            0,
            node.effectiveReviewLimit - node.subtreeReviewsStudiedToday,
          ),
        };

    const chain = [...ancestorFrames, frame];

    const newQuota = ignoreDailyLimit
      ? node.ownUnseenNew
      : Math.min(
          node.ownUnseenNew,
          ...chain.map((f) => f.remainingNew),
        );
    const reviewQuota = ignoreDailyLimit
      ? node.ownDueReview
      : Math.min(
          node.ownDueReview,
          ...chain.map((f) => f.remainingReview),
        );

    if (!ignoreDailyLimit) {
      for (const f of chain) {
        f.remainingNew = Math.max(0, f.remainingNew - newQuota);
        f.remainingReview = Math.max(0, f.remainingReview - reviewQuota);
      }
    }

    result.push({
      id: node.id,
      title: node.title,
      shortName: node.shortName,
      newQuota,
      reviewQuota,
    });

    for (const child of node.children) {
      walk(child, chain);
    }
  }

  walk(rootNode, []);
  return result;
}

export function flattenAnkiDeckTree(
  nodes: AnkiDeckTreeNode[],
): AnkiDeckTreeNode[] {
  const flat: AnkiDeckTreeNode[] = [];
  function walk(node: AnkiDeckTreeNode) {
    flat.push(node);
    for (const child of node.children) {
      walk(child);
    }
  }
  for (const root of nodes) {
    walk(root);
  }
  return flat;
}

/**
 * Prevents newly imported deck trees from colliding with existing deck titles.
 * If an imported top-level root (or any `root::*` subdeck) already exists,
 * rewrites that root to `Root (2)`, `Root (3)`, etc. across the whole imported subtree.
 */
export function disambiguateImportedDeckTitles(
  importedTitles: string[],
  existingTitles: string[],
): Map<string, string> {
  const occupied = new Set<string>();
  for (const rawExisting of existingTitles) {
    const norm = normalizeDeckName(rawExisting) || rawExisting.trim();
    if (!norm) continue;
    occupied.add(norm);
    for (const anc of getAncestorDeckNames(norm)) {
      occupied.add(anc);
    }
  }

  const collides = (candidateRoot: string): boolean => {
    if (occupied.has(candidateRoot)) return true;
    const prefix = `${candidateRoot}::`;
    for (const existing of Array.from(occupied)) {
      if (existing.startsWith(prefix)) return true;
    }
    return false;
  };

  const importedByRoot = new Map<string, string[]>();
  const rootOrder: string[] = [];
  for (const raw of importedTitles) {
    const norm = normalizeDeckName(raw) || raw.trim() || "Anki Deck";
    const root = norm.split("::")[0]!;
    if (!importedByRoot.has(root)) {
      importedByRoot.set(root, []);
      rootOrder.push(root);
    }
    importedByRoot.get(root)!.push(norm);
  }

  const remapped = new Map<string, string>();
  for (const root of rootOrder) {
    let targetRoot = root;
    if (collides(root)) {
      let suffix = 2;
      while (collides(`${root} (${suffix})`)) {
        suffix += 1;
      }
      targetRoot = `${root} (${suffix})`;
    }

    occupied.add(targetRoot);
    for (const norm of importedByRoot.get(root) ?? []) {
      const nextNorm =
        targetRoot === root
          ? norm
          : `${targetRoot}${norm.slice(root.length)}`;
      remapped.set(norm, nextNorm);
      occupied.add(nextNorm);
      for (const anc of getAncestorDeckNames(nextNorm)) {
        occupied.add(anc);
      }
    }
  }

  return remapped;
}
