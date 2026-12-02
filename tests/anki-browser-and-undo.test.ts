import {
  computeTypeAnswerDiff,
  foldAnkiSearchText,
  splitHighlightSegments,
  stripAnkiHtmlToPlainText,
} from "../packages/lib/src/anki/card-browser";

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
