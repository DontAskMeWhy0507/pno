import {
  computeTypeAnswerDiff,
  foldAnkiSearchText,
  splitHighlightSegments,
  stripAnkiHtmlToPlainText,
} from "../packages/lib/src/anki/card-browser";
import {
  ANKI_BROWSER_INITIAL_BATCH,
  ANKI_BROWSER_PAGE_SIZE,
  ANKI_BROWSER_TAIL_BATCH,
  clampAnkiBrowserPage,
  getAnkiBrowserGlobalIndex,
  getAnkiBrowserPageBounds,
  getAnkiBrowserShowingRange,
  mergeAnkiBrowserPageItems,
} from "../apps/next/src/modules/anki/anki-card-browser-pagination";

describe("Anki Card Browser helpers", () => {
  test("stripAnkiHtmlToPlainText removes sounds, HTML tags, and decodes entities", () => {
    const html =
      '<div><b>suede</b>&nbsp;[sound:suede.mp3]</div><br/>leather &amp; &#39;soft&#39; [[type:Word]]';
    expect(stripAnkiHtmlToPlainText(html)).toBe("suede leather & 'soft'");
  });

  test("foldAnkiSearchText normalizes accents and ligatures", () => {
    expect(foldAnkiSearchText("Café Cœur Æther")).toBe("cafe coeur aether");
    expect(foldAnkiSearchText("Tiếng Việt")).toBe("tieng viet");
  });

  test("splitHighlightSegments highlights accent-insensitive matches using original text slices", () => {
    const segs = splitHighlightSegments("Un café et une œuvre", "cafe");
    expect(segs).toEqual([
      { text: "Un ", matched: false },
      { text: "café", matched: true },
      { text: " et une œuvre", matched: false },
    ]);

    const ligature = splitHighlightSegments("Cœur de lion", "coeur");
    expect(ligature).toEqual([
      { text: "Cœur", matched: true },
      { text: " de lion", matched: false },
    ]);
  });
});

describe("computeTypeAnswerDiff", () => {
  test("marks exact match cleanly", () => {
    const res = computeTypeAnswerDiff("texture", "texture");
    expect(res.isExactMatch).toBe(true);
    expect(res.typedTokens.every((t) => t.status === "correct")).toBe(true);
    expect(res.expectedTokens.every((t) => t.status === "correct")).toBe(true);
  });

  test("identifies wrong, extra, and missing characters", () => {
    const res = computeTypeAnswerDiff("texturx", "texture");
    expect(res.isExactMatch).toBe(false);
    expect(res.typedTokens.map((t) => `${t.char}:${t.status}`)).toEqual([
      "t:correct",
      "e:correct",
      "x:correct",
      "t:correct",
      "u:correct",
      "r:correct",
      "x:wrong",
    ]);
    expect(res.expectedTokens.map((t) => `${t.char}:${t.status}`)).toEqual([
      "t:correct",
      "e:correct",
      "x:correct",
      "t:correct",
      "u:correct",
      "r:correct",
      "e:missing",
    ]);
  });
});

describe("Anki Card Browser 5 -> 15 -> Next pagination helpers", () => {
  test("computes 5 -> 15 -> Next page bounds for 3,873-card full deck", () => {
    expect(ANKI_BROWSER_PAGE_SIZE).toBe(15);
    expect(ANKI_BROWSER_INITIAL_BATCH).toBe(5);
    expect(ANKI_BROWSER_TAIL_BATCH).toBe(10);

    const p1 = getAnkiBrowserPageBounds(1, 3873);
    expect(p1).toEqual({
      clampedPage: 1,
      totalPages: 259,
      baseOffset: 0,
      headLimit: 5,
      tailOffset: 5,
      tailLimit: 10,
      itemsOnPageCount: 15,
      remainingAfterHead: 10,
    });

    const p2 = getAnkiBrowserPageBounds(2, 3873);
    expect(p2).toEqual({
      clampedPage: 2,
      totalPages: 259,
      baseOffset: 15,
      headLimit: 5,
      tailOffset: 20,
      tailLimit: 10,
      itemsOnPageCount: 15,
      remainingAfterHead: 10,
    });

    // Last page (259) has 3873 - 258 * 15 = 3 cards
    const pLast = getAnkiBrowserPageBounds(259, 3873);
    expect(pLast).toEqual({
      clampedPage: 259,
      totalPages: 259,
      baseOffset: 3870,
      headLimit: 5,
      tailOffset: 3875,
      tailLimit: 10,
      itemsOnPageCount: 3,
      remainingAfterHead: 0,
    });
  });

  test("handles <5, exact 5, and 6..14 card pages cleanly", () => {
    expect(getAnkiBrowserPageBounds(1, 3).remainingAfterHead).toBe(0);
    expect(getAnkiBrowserPageBounds(1, 5).remainingAfterHead).toBe(0);
    expect(getAnkiBrowserPageBounds(1, 6).remainingAfterHead).toBe(1);
    expect(getAnkiBrowserPageBounds(1, 14).remainingAfterHead).toBe(9);
  });

  test("computes global card index and showing range across pages", () => {
    expect(getAnkiBrowserGlobalIndex(1, 0)).toBe(1);
    expect(getAnkiBrowserGlobalIndex(1, 14)).toBe(15);
    expect(getAnkiBrowserGlobalIndex(2, 0)).toBe(16);
    expect(getAnkiBrowserGlobalIndex(2, 14)).toBe(30);
    expect(getAnkiBrowserGlobalIndex(259, 2)).toBe(3873);

    expect(getAnkiBrowserShowingRange(1, 5, 3873)).toEqual({ start: 1, end: 5 });
    expect(getAnkiBrowserShowingRange(1, 15, 3873)).toEqual({ start: 1, end: 15 });
    expect(getAnkiBrowserShowingRange(2, 5, 3873)).toEqual({ start: 16, end: 20 });
    expect(getAnkiBrowserShowingRange(259, 3, 3873)).toEqual({
      start: 3871,
      end: 3873,
    });
    expect(getAnkiBrowserShowingRange(1, 0, 0)).toEqual({ start: 0, end: 0 });
  });

  test("clamps page after deleting last item on last page and merges head/tail without duplicates", () => {
    expect(clampAnkiBrowserPage(259, 258)).toBe(258);
    expect(clampAnkiBrowserPage(2, 258)).toBe(2);
    expect(clampAnkiBrowserPage(0, 1)).toBe(1);

    const head = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
    const tail = [{ id: "c3" }, { id: "c4" }, { id: "c5" }];
    expect(mergeAnkiBrowserPageItems(head, tail, false)).toEqual(head);
    expect(mergeAnkiBrowserPageItems(head, tail, true)).toEqual([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
      { id: "c4" },
      { id: "c5" },
    ]);
  });
});
