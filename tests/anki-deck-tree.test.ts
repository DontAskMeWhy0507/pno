import {
  buildAnkiDeckTree,
  compareDeckNames,
  computeSubtreeCardQuotas,
  disambiguateImportedDeckTitles,
  getAncestorDeckNames,
  getDeckParentName,
  getDeckShortName,
  isDescendantDeck,
  normalizeDeckName,
  type DeckCountInput,
} from "../packages/lib/src/anki/deck-tree";

describe("Anki deck tree helpers", () => {
  test("normalizes \\x1f and :: delimiters", () => {
    expect(normalizeDeckName("4000 Essential English Words\x1f1.Book")).toBe(
      "4000 Essential English Words::1.Book",
    );
    expect(normalizeDeckName("  A ::  B :: C  ")).toBe("A::B::C");
  });

  test("extracts short name, parent name, and ancestors", () => {
    expect(getDeckShortName("A::B::C")).toBe("C");
    expect(getDeckShortName("Root")).toBe("Root");
    expect(getDeckParentName("A::B::C")).toBe("A::B");
    expect(getDeckParentName("Root")).toBeNull();
    expect(getAncestorDeckNames("A::B::C")).toEqual(["A", "A::B"]);
    expect(isDescendantDeck("A::B::C", "A")).toBe(true);
    expect(isDescendantDeck("A::B", "A")).toBe(true);
    expect(isDescendantDeck("AB", "A")).toBe(false);
  });

  test("sorts numbered books naturally before Extra", () => {
    const names = ["Extra", "2.Book", "10.Book", "1.Book", "6.Book"];
    names.sort(compareDeckNames);
    expect(names).toEqual(["1.Book", "2.Book", "6.Book", "10.Book", "Extra"]);
  });
});

describe("Anki v3 cascading limits & subtree quotas", () => {
  const makeDeck = (
    overrides: Partial<DeckCountInput> & { id: string; title: string },
  ): DeckCountInput => ({
    totalOwnCards: 0,
    ownUnseenNew: 0,
    ownDueLearn: 0,
    ownDueReview: 0,
    ownNewStudiedToday: 0,
    ownReviewsStudiedToday: 0,
    effectiveNewLimit: 20,
    effectiveReviewLimit: 200,
    ...overrides,
  });

  test("caps parent new/review counts while summing learn counts (screenshot scenario)", () => {
    const inputs: DeckCountInput[] = [
      makeDeck({
        id: "root",
        title: "4000 Essential English Words",
        totalOwnCards: 1,
        effectiveNewLimit: 38,
        effectiveReviewLimit: 200,
      }),
      makeDeck({
        id: "b1",
        title: "4000 Essential English Words::1.Book",
        totalOwnCards: 601,
      }),
      makeDeck({
        id: "b2",
        title: "4000 Essential English Words::2.Book",
        totalOwnCards: 600,
        ownDueReview: 5,
      }),
      makeDeck({
        id: "b3",
        title: "4000 Essential English Words::3.Book",
        totalOwnCards: 600,
        ownDueReview: 20,
      }),
      makeDeck({
        id: "b4",
        title: "4000 Essential English Words::4.Book",
        totalOwnCards: 600,
        ownDueReview: 19,
      }),
      makeDeck({
        id: "b5",
        title: "4000 Essential English Words::5.Book",
        totalOwnCards: 600,
        ownDueLearn: 2,
        ownDueReview: 18,
      }),
      makeDeck({
        id: "b6",
        title: "4000 Essential English Words::6.Book",
        totalOwnCards: 600,
        ownUnseenNew: 18,
        ownDueLearn: 14,
        ownDueReview: 64,
        effectiveNewLimit: 20,
      }),
      makeDeck({
        id: "extra",
        title: "4000 Essential English Words::Extra",
        totalOwnCards: 271,
        ownUnseenNew: 50,
        ownDueReview: 5,
        effectiveNewLimit: 38,
      }),
    ];

    const tree = buildAnkiDeckTree(inputs);
    expect(tree).toHaveLength(1);
    const root = tree[0]!;
    expect(root.children.map((c) => c.shortName)).toEqual([
      "1.Book",
      "2.Book",
      "3.Book",
      "4.Book",
      "5.Book",
      "6.Book",
      "Extra",
    ]);

    // 6.Book has 18, Extra has 38, parent cap is 38 -> parent displays 38
    expect(root.newCount).toBe(38);
    expect(root.learnCount).toBe(16);
    expect(root.reviewCount).toBe(131);
    expect(root.totalCards).toBe(3873);

    // Quotas allocate 18 from 6.Book first, then remaining 20 from Extra (38 total)
    const quotas = computeSubtreeCardQuotas(root, false);
    const qMap = new Map(quotas.map((q) => [q.id, q]));
    expect(qMap.get("b6")?.newQuota).toBe(18);
    expect(qMap.get("extra")?.newQuota).toBe(20);
    expect(quotas.reduce((s, q) => s + q.newQuota, 0)).toBe(38);
    expect(quotas.reduce((s, q) => s + q.reviewQuota, 0)).toBe(131);
  });

  test("ignores daily limits when ignoreDailyLimit is true", () => {
    const inputs: DeckCountInput[] = [
      makeDeck({
        id: "root",
        title: "Parent",
        effectiveNewLimit: 5,
        effectiveReviewLimit: 5,
      }),
      makeDeck({
        id: "c1",
        title: "Parent::Child1",
        ownUnseenNew: 12,
        ownDueReview: 9,
        effectiveNewLimit: 5,
      }),
      makeDeck({
        id: "c2",
        title: "Parent::Child2",
        ownUnseenNew: 8,
        ownDueReview: 7,
        effectiveNewLimit: 5,
      }),
    ];
    const [root] = buildAnkiDeckTree(inputs);
    const unlimited = computeSubtreeCardQuotas(root!, true);
    expect(unlimited.map((q) => q.newQuota)).toEqual([0, 12, 8]);
    expect(unlimited.map((q) => q.reviewQuota)).toEqual([0, 9, 7]);
  });

  test("accounts for subtree studied today when computing remaining limits", () => {
    const inputs: DeckCountInput[] = [
      makeDeck({
        id: "root",
        title: "Parent",
        effectiveNewLimit: 20,
      }),
      makeDeck({
        id: "c1",
        title: "Parent::Child1",
        ownUnseenNew: 50,
        ownNewStudiedToday: 12,
        effectiveNewLimit: 20,
      }),
      makeDeck({
        id: "c2",
        title: "Parent::Child2",
        ownUnseenNew: 50,
        ownNewStudiedToday: 3,
        effectiveNewLimit: 20,
      }),
    ];
    const [root] = buildAnkiDeckTree(inputs);
    expect(root!.subtreeNewStudiedToday).toBe(15);
    expect(root!.newCount).toBe(5);
    const quotas = computeSubtreeCardQuotas(root!, false);
    expect(quotas.map((q) => q.newQuota)).toEqual([0, 5, 0]);
  });
});

describe("disambiguateImportedDeckTitles", () => {
  test("keeps imported titles unchanged when there is no collision", () => {
    const remap = disambiguateImportedDeckTitles(
      [
        "4000 Essential English Words",
        "4000 Essential English Words::1.Book",
        "4000 Essential English Words::Extra",
      ],
      ["Spanish", "Japanese::N3"],
    );
    expect(remap.get("4000 Essential English Words")).toBe(
      "4000 Essential English Words",
    );
    expect(remap.get("4000 Essential English Words::1.Book")).toBe(
      "4000 Essential English Words::1.Book",
    );
    expect(remap.get("4000 Essential English Words::Extra")).toBe(
      "4000 Essential English Words::Extra",
    );
  });

  test("rewrites colliding root and all subdecks to Root (2)", () => {
    const remap = disambiguateImportedDeckTitles(
      [
        "4000 Essential English Words",
        "4000 Essential English Words::1.Book",
        "4000 Essential English Words::2.Book",
      ],
      [
        "4000 Essential English Words",
        "4000 Essential English Words::1.Book",
      ],
    );
    expect(remap.get("4000 Essential English Words")).toBe(
      "4000 Essential English Words (2)",
    );
    expect(remap.get("4000 Essential English Words::1.Book")).toBe(
      "4000 Essential English Words (2)::1.Book",
    );
    expect(remap.get("4000 Essential English Words::2.Book")).toBe(
      "4000 Essential English Words (2)::2.Book",
    );
  });

  test("skips Root (2) if both Root and Root (2) already exist", () => {
    const remap = disambiguateImportedDeckTitles(
      ["Deck", "Deck::Unit 1"],
      ["Deck::Old", "Deck (2)"],
    );
    expect(remap.get("Deck")).toBe("Deck (3)");
    expect(remap.get("Deck::Unit 1")).toBe("Deck (3)::Unit 1");
  });
});
