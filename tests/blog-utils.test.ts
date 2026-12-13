import {
  estimateReadingTimeMinutes,
  extractTocFromMarkdown,
  extractTocFromPortableText,
  isValidBlogSlug,
  sanitizeHref,
} from "../apps/next/src/modules/blog/utils";
import {
  HEALTH_GUIDE_SLUG,
  getFallbackBlogPostBySlug,
  getFallbackBlogPosts,
} from "../apps/next/src/modules/blog/fallback";

describe("blog utils", () => {
  test("extractTocFromPortableText extracts h2/h3 with deduplicated ids", () => {
    const blocks = [
      { _type: "block", style: "normal", children: [{ text: "Intro" }] },
      { _type: "block", style: "h2", children: [{ text: "Table of Contents" }] },
      { _type: "block", style: "h2", children: [{ text: "Sleep Protocol" }] },
      { _type: "block", style: "h3", children: [{ text: "Summary" }] },
      { _type: "block", style: "h2", children: [{ text: "Summary" }] },
    ];
    expect(extractTocFromPortableText(blocks)).toStrictEqual([
      { id: "sleep-protocol", level: 2, title: "Sleep Protocol" },
      { id: "summary", level: 3, title: "Summary" },
      { id: "summary-2", level: 2, title: "Summary" },
    ]);
  });

  test("estimateReadingTimeMinutes returns at least 1 minute", () => {
    expect(estimateReadingTimeMinutes("short text")).toBe(1);
    const words500 = Array.from({ length: 500 }, () => "word").join(" ");
    expect(estimateReadingTimeMinutes(words500)).toBe(3);
  });

  test("isValidBlogSlug accepts lowercase alphanumeric hyphens only", () => {
    expect(isValidBlogSlug("health-longevity-nutrition-guide")).toBe(true);
    expect(isValidBlogSlug("../api/auth")).toBe(false);
    expect(isValidBlogSlug("Hello World")).toBe(false);
  });

  test("sanitizeHref allows http/https/mailto and relative paths, rejects javascript:", () => {
    expect(sanitizeHref("https://example.com")).toBe("https://example.com");
    expect(sanitizeHref("/courses")).toBe("/courses");
    expect(sanitizeHref("javascript:alert(1)")).toBeNull();
  });

  test("fallback loader returns migrated health guide post", async () => {
    const posts = await getFallbackBlogPosts();
    expect(posts.length).toBe(1);
    expect(posts[0]?.slug).toBe(HEALTH_GUIDE_SLUG);

    const detail = await getFallbackBlogPostBySlug(HEALTH_GUIDE_SLUG);
    expect(detail?.format).toBe("markdown");
    expect(detail?.showHealthVisuals).toBe(true);
    expect(detail?.markdown?.length).toBeGreaterThan(100);
    expect(detail?.toc.length).toBeGreaterThan(0);

    expect(await getFallbackBlogPostBySlug("unknown-slug")).toBeNull();
  });

  test("estimateReadingTimeMinutes supports Portable Text blocks and sanitizeHref rejects data/protocol-relative URLs", () => {
    const blocks = [
      {
        _type: "block",
        style: "normal",
        children: [{ text: Array.from({ length: 401 }, () => "word").join(" ") }],
      },
    ];
    expect(estimateReadingTimeMinutes(blocks)).toBe(3);
    expect(sanitizeHref("mailto:team@example.com")).toBe("mailto:team@example.com");
    expect(sanitizeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeHref("//evil.example.com")).toBeNull();
    expect(sanitizeHref("/\\evil.example.com")).toBeNull();
  });

  test("extractTocFromMarkdown ignores headings inside fenced code blocks", () => {
    const md = [
      "## Table of Contents",
      "## Real Section",
      "```python",
      "## Fake Heading Inside Code",
      "```",
      "### Nested Detail",
      "~~~bash",
      "### Also Ignored",
      "~~~",
    ].join("\n");
    expect(extractTocFromMarkdown(md)).toStrictEqual([
      { id: "real-section", level: 2, title: "Real Section" },
      { id: "nested-detail", level: 3, title: "Nested Detail" },
    ]);
  });
});
