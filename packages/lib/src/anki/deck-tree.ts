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
  ownDueReview: number;
  ownNewStudiedToday: number;
  ownReviewsStudiedToday: number;
  effectiveNewLimit: number;
  effectiveReviewLimit: number;
  options?: Partial<AnkiDeckOptions> | null;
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
): AnkiDeckTreeNode[] {
  const nodeById = new Map<string, AnkiDeckTreeNode>();
  const nodeByTitle = new Map<string, AnkiDeckTreeNode>();

  for (const item of inputs) {
    const title = normalizeDeckName(item.title) || item.title.trim();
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

  function finalizeNode(node: AnkiDeckTreeNode): void {
    node.children.sort(
      (a, b) =>
        compareDeckNames(a.shortName, b.shortName) ||
        compareDeckNames(a.title, b.title),
    );

    let childNewSum = 0;
    let childLearnSum = 0;
    let childReviewSum = 0;
    let childTotalCards = 0;
    let childNewStudiedToday = 0;
    let childReviewsStudiedToday = 0;

    for (const child of node.children) {
      finalizeNode(child);
      childNewSum += child.newCount;
      childLearnSum += child.learnCount;
      childReviewSum += child.reviewCount;
      childTotalCards += child.totalCards;
      childNewStudiedToday += child.subtreeNewStudiedToday;
      childReviewsStudiedToday += child.subtreeReviewsStudiedToday;
    }

    node.subtreeNewStudiedToday = node.ownNewStudiedToday + childNewStudiedToday;
    node.subtreeReviewsStudiedToday =
      node.ownReviewsStudiedToday + childReviewsStudiedToday;

    const remainingNewLimit = Math.max(
      0,
      node.effectiveNewLimit - node.subtreeNewStudiedToday,
    );
    const remainingReviewLimit = Math.max(
      0,
      node.effectiveReviewLimit - node.subtreeReviewsStudiedToday,
    );

    node.newCount = Math.min(
      node.ownUnseenNew + childNewSum,
      remainingNewLimit,
    );
    node.reviewCount = Math.min(
      node.ownDueReview + childReviewSum,
      remainingReviewLimit,
    );
    node.learnCount = node.ownDueLearn + childLearnSum;
    node.totalCards = node.totalOwnCards + childTotalCards;
  }

  roots.sort(
    (a, b) =>
      compareDeckNames(a.shortName, b.shortName) ||
      compareDeckNames(a.title, b.title),
  );
  for (const root of roots) {
    finalizeNode(root);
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
