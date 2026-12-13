import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { HEALTH_GUIDE_SLUG } from "../apps/next/src/modules/blog/fallback";
import {
  fetchAllBlogPosts,
  fetchAllBlogSlugs,
  fetchBlogPostBySlug,
  getSanityImageUrl,
  isSanityConfigured,
  mapSanityPostDetail,
  mapSanityPostSummary,
  type RawSanityPostDetail,
} from "../apps/next/src/modules/blog/sanity";

const ORIGINAL_PROJECT_ID = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
const ORIGINAL_DATASET = process.env.NEXT_PUBLIC_SANITY_DATASET;
const ORIGINAL_READ_TOKEN = process.env.SANITY_API_READ_TOKEN;

function restoreSanityEnv() {
  if (ORIGINAL_PROJECT_ID === undefined) {
    delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  } else {
    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = ORIGINAL_PROJECT_ID;
  }

  if (ORIGINAL_DATASET === undefined) {
    delete process.env.NEXT_PUBLIC_SANITY_DATASET;
  } else {
    process.env.NEXT_PUBLIC_SANITY_DATASET = ORIGINAL_DATASET;
  }

  if (ORIGINAL_READ_TOKEN === undefined) {
    delete process.env.SANITY_API_READ_TOKEN;
  } else {
    process.env.SANITY_API_READ_TOKEN = ORIGINAL_READ_TOKEN;
  }
}

describe("blog sanity module", () => {
  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
    delete process.env.NEXT_PUBLIC_SANITY_DATASET;
    delete process.env.SANITY_API_READ_TOKEN;
  });

  afterEach(() => {
    restoreSanityEnv();
  });

  test("mapSanityPostSummary & mapSanityPostDetail compute readingTimeMinutes, default category.color, extract toc, and set portableText format", () => {
    const longParagraph = Array.from({ length: 420 }, () => "longevity").join(
      " "
    );
    const raw: RawSanityPostDetail = {
      _id: "post-123",
      title: "Circadian Optimization",
      slug: "circadian-optimization",
      excerpt: "Practical light and sleep timing protocols.",
      coverImage: null,
      category: {
        title: "Sleep Science",
        slug: "sleep-science",
        color: null,
        description: null,
      },
      tags: ["Sleep", "Circadian"],
      publishedAt: "2026-12-01T00:00:00.000Z",
      _updatedAt: "2026-12-05T12:00:00.000Z",
      featured: true,
      showHealthVisuals: false,
      body: [
        {
          _type: "block",
          _key: "b1",
          style: "h2",
          children: [{ _type: "span", text: "Morning Light" }],
        },
        {
          _type: "block",
          _key: "b2",
          style: "normal",
          children: [{ _type: "span", text: longParagraph }],
        },
        {
          _type: "block",
          _key: "b3",
          style: "h3",
          children: [{ _type: "span", text: "Evening Cutoff" }],
        },
      ],
    };

    const summary = mapSanityPostSummary(raw);
    expect(summary).toStrictEqual({
      id: "post-123",
      title: "Circadian Optimization",
      slug: "circadian-optimization",
      excerpt: "Practical light and sleep timing protocols.",
      coverImage: null,
      category: {
        title: "Sleep Science",
        slug: "sleep-science",
        color: "blue",
        description: null,
      },
      tags: ["Sleep", "Circadian"],
      publishedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-05T12:00:00.000Z",
      featured: true,
      showHealthVisuals: false,
      readingTimeMinutes: 3,
      format: "portableText",
    });

    const detail = mapSanityPostDetail(raw);
    expect(detail.format).toBe("portableText");
    expect(detail.readingTimeMinutes).toBe(3);
    expect(detail.category.color).toBe("blue");
    expect(detail.toc).toStrictEqual([
      { id: "morning-light", level: 2, title: "Morning Light" },
      { id: "evening-cutoff", level: 3, title: "Evening Cutoff" },
    ]);
    expect(detail.body).toHaveLength(3);
  });

  test("getSanityImageUrl returns null for null/empty sources and builds CDN URL when configured", () => {
    expect(getSanityImageUrl(null)).toBeNull();
    expect(getSanityImageUrl(undefined)).toBeNull();
    expect(getSanityImageUrl({ _type: "image", asset: null })).toBeNull();

    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "proj1234";
    process.env.NEXT_PUBLIC_SANITY_DATASET = "";

    const url = getSanityImageUrl(
      {
        _type: "image",
        asset: {
          _ref: "image-Tb9Ew8CXIwaY6R1kjMvI0uRR-2000x3000-jpg",
          _type: "reference",
        },
      },
      800
    );

    expect(url).toContain(
      "https://cdn.sanity.io/images/proj1234/production/Tb9Ew8CXIwaY6R1kjMvI0uRR-2000x3000.jpg"
    );
    expect(url).toContain("w=800");
  });

  test("falls back to local health guide when NEXT_PUBLIC_SANITY_PROJECT_ID is unset or empty", async () => {
    expect(isSanityConfigured()).toBe(false);

    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "   ";
    expect(isSanityConfigured()).toBe(false);

    const posts = await fetchAllBlogPosts();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.slug).toBe(HEALTH_GUIDE_SLUG);

    const slugs = await fetchAllBlogSlugs();
    expect(slugs).toStrictEqual([HEALTH_GUIDE_SLUG]);

    const detail = await fetchBlogPostBySlug(HEALTH_GUIDE_SLUG);
    expect(detail).not.toBeNull();
    expect(detail?.slug).toBe(HEALTH_GUIDE_SLUG);
    expect(detail?.format).toBe("markdown");
    expect(detail?.showHealthVisuals).toBe(true);

    expect(await fetchBlogPostBySlug("non-existent-slug")).toBeNull();

    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "abc12345";
    expect(isSanityConfigured()).toBe(true);
  });

  test("handles invalid slugs and missing optional fields safely", async () => {
    expect(await fetchBlogPostBySlug("../etc/passwd")).toBeNull();
    expect(await fetchBlogPostBySlug("Invalid Slug")).toBeNull();

    const minimalSummary = mapSanityPostSummary({
      _id: "post-min",
      title: "Minimal Post",
      slug: "minimal-post",
      category: null,
      tags: ["Focus", null, "  "],
      body: [],
    });

    expect(minimalSummary.category).toStrictEqual({
      title: "General",
      slug: "general",
      color: "blue",
      description: null,
    });
    expect(minimalSummary.tags).toStrictEqual(["Focus"]);
    expect(minimalSummary.readingTimeMinutes).toBe(1);
    expect(minimalSummary.excerpt).toBe("");
    expect(minimalSummary.featured).toBe(false);
    expect(minimalSummary.showHealthVisuals).toBe(false);

    const minimalDetail = mapSanityPostDetail({
      _id: "post-min",
      title: "Minimal Post",
      slug: "minimal-post",
      body: null,
    });
    expect(minimalDetail.toc).toStrictEqual([]);
    expect(minimalDetail.body).toStrictEqual([]);
  });

  test("mapSanityPostSummary prefers manual updatedAt over _updatedAt and publishedAt", () => {
    const manualOverride = mapSanityPostSummary({
      _id: "post-upd",
      title: "Manual Updated Date",
      slug: "manual-updated-date",
      publishedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z",
      _updatedAt: "2026-12-12T15:00:00.000Z",
      body: [],
    });
    expect(manualOverride.updatedAt).toBe("2026-12-10T09:00:00.000Z");

    const systemFallback = mapSanityPostSummary({
      _id: "post-sys",
      title: "System Updated Date",
      slug: "system-updated-date",
      publishedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: null,
      _updatedAt: "2026-12-12T15:00:00.000Z",
      body: [],
    });
    expect(systemFallback.updatedAt).toBe("2026-12-12T15:00:00.000Z");
  });

  test("fetchAllBlogPosts filters invalid slugs, projects updatedAt, and falls back when zero valid posts remain", async () => {
    let capturedQuery = "";
    const filteredPosts = await fetchAllBlogPosts({
      fetch: async <R,>(query: string): Promise<R> => {
        capturedQuery = query;
        return [
          {
            _id: "post-valid",
            title: "Valid Post",
            slug: "valid-post-1",
            publishedAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-11T00:00:00.000Z",
            _updatedAt: "2026-12-12T00:00:00.000Z",
            body: [],
          },
          {
            _id: "post-bad-1",
            title: "Bad Traversal",
            slug: "../etc/passwd",
            body: [],
          },
          {
            _id: "post-bad-2",
            title: "Bad Spaces",
            slug: "Invalid Slug",
            body: [],
          },
        ] as unknown as R;
      },
    });

    expect(capturedQuery).toContain("updatedAt");
    expect(capturedQuery).toContain("_updatedAt");
    expect(filteredPosts).toHaveLength(1);
    expect(filteredPosts[0]?.slug).toBe("valid-post-1");
    expect(filteredPosts[0]?.updatedAt).toBe("2026-12-11T00:00:00.000Z");

    const fallbackWhenAllInvalid = await fetchAllBlogPosts({
      fetch: async <R,>(): Promise<R> =>
        [
          {
            _id: "post-bad-only",
            title: "Bad Only",
            slug: "Not A Valid Slug",
            body: [],
          },
        ] as unknown as R,
    });

    expect(fallbackWhenAllInvalid).toHaveLength(1);
    expect(fallbackWhenAllInvalid[0]?.slug).toBe(HEALTH_GUIDE_SLUG);
  });

  test("mapSanityPostSummary and mapSanityPostDetail support Sanity Markdown posts", () => {
    const md = [
      "## Part 1: Mindset",
      "",
      Array.from({ length: 420 }, () => "discipline").join(" "),
      "",
      "### 1. Identity Change",
    ].join("\n");

    const summary = mapSanityPostSummary({
      _id: "post-md-1",
      title: "Discipline",
      slug: "discipline",
      contentFormat: "markdown",
      markdownContent: md,
    });
    expect(summary.format).toBe("markdown");
    expect(summary.readingTimeMinutes).toBe(3);

    const detail = mapSanityPostDetail({
      _id: "post-md-1",
      title: "Discipline",
      slug: "discipline",
      contentFormat: "markdown",
      markdownContent: md,
    });
    expect(detail.format).toBe("markdown");
    expect(detail.markdown).toBe(md);
    expect(detail.toc).toStrictEqual([
      { id: "part-1-mindset", level: 2, title: "Part 1: Mindset" },
      { id: "1-identity-change", level: 3, title: "1. Identity Change" },
    ]);

    const inferredSummary = mapSanityPostSummary({
      _id: "post-md-2",
      title: "Inferred Markdown",
      slug: "inferred-markdown",
      markdownContent: "## Hello\nWorld",
    });
    expect(inferredSummary.format).toBe("markdown");
  });
});
