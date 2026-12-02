export function stripAnkiHtmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/\[sound:[^\]]+\]/gi, " ")
    .replace(/\[\[type:[^\]]+\]\]/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function foldAnkiSearchWithMap(s: string): {
  folded: string;
  map: number[];
} {
  let folded = "";
  const map: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const f = ch
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/œ/g, "oe")
      .replace(/æ/g, "ae");
    for (let j = 0; j < f.length; j++) {
      folded += f[j]!;
      map.push(i);
    }
  }
  return { folded, map };
}

export function foldAnkiSearchText(s: string): string {
  return foldAnkiSearchWithMap(s).folded;
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

export function splitHighlightSegments(
  text: string,
  query: string,
): HighlightSegment[] {
  const needle = foldAnkiSearchText(query.trim());
  if (!needle || !text) {
    return text ? [{ text, matched: false }] : [];
  }
  const { folded, map } = foldAnkiSearchWithMap(text);
  const out: HighlightSegment[] = [];
  let from = 0;
  let at = folded.indexOf(needle);
  while (at !== -1) {
    const start = map[at] ?? 0;
    const end = (map[at + needle.length - 1] ?? start) + 1;
    if (start > from) {
      out.push({ text: text.slice(from, start), matched: false });
    }
    out.push({ text: text.slice(start, end), matched: true });
    from = end;
    at = folded.indexOf(needle, at + needle.length);
  }
  if (from < text.length) {
    out.push({ text: text.slice(from), matched: false });
  }
  return out;
}

export interface TypeAnswerDiffToken {
  char: string;
  status: "correct" | "wrong" | "missing" | "extra";
}

/**
 * Compares user-typed answer against expected text using LCS alignment,
 * matching Anki Desktop's green/red/missing feedback.
 */
export function computeTypeAnswerDiff(
  typedRaw: string,
  expectedRaw: string,
): {
  isExactMatch: boolean;
  typedTokens: TypeAnswerDiffToken[];
  expectedTokens: TypeAnswerDiffToken[];
} {
  const typed = typedRaw.trim();
  const expected = expectedRaw.trim();
  const isExactMatch = typed === expected;

  const n = typed.length;
  const m = expected.length;

  // Guard LCS allocation for very long pasted text
  if (n * m > 40_000) {
    return {
      isExactMatch,
      typedTokens: Array.from(typed).map((char, idx) => ({
        char,
        status: expected[idx] === char ? "correct" : "wrong",
      })),
      expectedTokens: Array.from(expected).map((char, idx) => ({
        char,
        status: typed[idx] === char ? "correct" : "missing",
      })),
    };
  }

  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (typed[i] === expected[j]) {
        dp[i]![j] = 1 + dp[i + 1]![j + 1]!;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const typedTokens: TypeAnswerDiffToken[] = [];
  const expectedTokens: TypeAnswerDiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (typed[i] === expected[j]) {
      typedTokens.push({ char: typed[i]!, status: "correct" });
      expectedTokens.push({ char: expected[j]!, status: "correct" });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      typedTokens.push({ char: typed[i]!, status: "wrong" });
      i++;
    } else {
      expectedTokens.push({ char: expected[j]!, status: "missing" });
      j++;
    }
  }
  while (i < n) {
    typedTokens.push({ char: typed[i]!, status: "extra" });
    i++;
  }
  while (j < m) {
    expectedTokens.push({ char: expected[j]!, status: "missing" });
    j++;
  }

  return { isExactMatch, typedTokens, expectedTokens };
}
