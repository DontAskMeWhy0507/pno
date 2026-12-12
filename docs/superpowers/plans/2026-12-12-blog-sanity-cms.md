# PNO Blog Powered by Sanity Headless CMS — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the static `/health` guide with a multi-article `/blog` & `/blog/[slug]` workspace backed by an independent Sanity v3 Studio (`apps/studio`), migrating the Health Master Guide as the first featured post with a permanent `/health` redirect and local Markdown fallback.

**Architecture:** `apps/studio` hosts Sanity v3 schemas (`post`, `category`) and a one-time Markdown-to-Portable-Text seed script, keeping `apps/next` (Next.js 14 Pages Router + React 18.2 + `esmExternals: false`) completely free of Sanity Studio dependencies. `apps/next` reads published posts via `@sanity/client`, renders Portable Text with `@portabletext/react` alongside sticky TOC and section search, refreshes on publish via `POST /api/blog/revalidate`, and falls back seamlessly to local Health Guide Markdown when Sanity environment variables are unset.

**Tech Stack:** Next.js 14 (Pages Router), React 18.2, TypeScript, Chakra UI, `@sanity/client`, `@sanity/image-url`, `@portabletext/react`, Sanity v3 (`apps/studio`), Bun test runner.

**Spec:** [docs/superpowers/specs/2026-12-12-blog-sanity-cms-design.md](file:///f:/pno/docs/superpowers/specs/2026-12-12-blog-sanity-cms-design.md)

## Global Constraints

- `apps/next` runs Next.js 14 Pages Router + React `18.2.0` + `esmExternals: false`; NEVER install `sanity` Studio packages inside `apps/next`.
- All Sanity env vars (`NEXT_PUBLIC_SANITY_PROJECT_ID`, `NEXT_PUBLIC_SANITY_DATASET`, `NEXT_PUBLIC_SANITY_STUDIO_URL`, `SANITY_API_READ_TOKEN`, `SANITY_REVALIDATE_SECRET`) MUST be `.optional()` in `packages/env`.
- `/blog`, `/blog/[slug]`, and `/studio` remain protected by `apps/next/src/middleware.ts` (authenticated users only); `/api/blog/revalidate` stays under `/api` (public prefix) and validates `x-sanity-secret` with `crypto.timingSafeEqual`.
- All Blog pages use full-width workspace layout: `<Container maxW="full" px={{ base: 4, md: 8 }}>`.
- When Sanity is unconfigured (`!NEXT_PUBLIC_SANITY_PROJECT_ID`), `/blog` and `/blog/health-longevity-nutrition-guide` fall back cleanly to `comprehensive-health-master-guide.md`.

## Review Focus

- Missing or empty `NEXT_PUBLIC_SANITY_PROJECT_ID` during local build / CI: must fall back cleanly to the local Health Guide without throwing at build time.
- Malformed or path-traversal `slug` in `POST /api/blog/revalidate` (e.g. `../api/auth` or missing header): must return `400`/`401` and never call `res.revalidate` with an arbitrary path.
- Duplicate heading titles in a Portable Text post (e.g. two `## Summary` sections): TOC extraction and heading anchors must produce unique IDs (`summary`, `summary-2`).
- External links in Portable Text annotations with `javascript:` or `data:` URLs: must be rejected/stripped so unsafe links never render as clickable anchors.
- Long-form Markdown structures in `seed-health-post.ts` (code fences, tables, blockquotes, nested lists): must convert cleanly to Portable Text blocks without dropping text.

---

### Task 1: Env Configuration, Image Domain & Next.js Blog Dependencies

**Files:**
- Modify: `packages/env/client/client.mjs`
- Modify: `packages/env/server/server.mjs`
- Modify: `turbo.json`
- Modify: `.env.example`
- Modify: `apps/next/next.config.mjs:35-46`
- Modify: `apps/next/package.json`

**Interfaces:**
- Produces: Optional env fields `env.NEXT_PUBLIC_SANITY_PROJECT_ID`, `env.NEXT_PUBLIC_SANITY_DATASET`, `env.NEXT_PUBLIC_SANITY_STUDIO_URL` (client) and `env.SANITY_API_READ_TOKEN`, `env.SANITY_REVALIDATE_SECRET` (server).

- [ ] **Step 1: Add optional Sanity env fields to `packages/env/client/client.mjs` and `packages/env/server/server.mjs`**

Add `NEXT_PUBLIC_SANITY_PROJECT_ID`, `NEXT_PUBLIC_SANITY_DATASET`, `NEXT_PUBLIC_SANITY_STUDIO_URL` to `client` + `runtimeEnv` in `packages/env/client/client.mjs`, and `SANITY_API_READ_TOKEN`, `SANITY_REVALIDATE_SECRET` to `server` in `packages/env/server/server.mjs`.

- [ ] **Step 2: Register env vars in `turbo.json` and document them in `.env.example`**

Add the 3 `NEXT_PUBLIC_SANITY_*` vars to `globalEnv` and the 2 server vars to `@pno/next#build.env` in `turbo.json`. Append commented examples to `.env.example`.

- [ ] **Step 3: Allow `cdn.sanity.io` in `apps/next/next.config.mjs`**

Add `"cdn.sanity.io"` to `const domains = [...]` at line 35 of `apps/next/next.config.mjs`.

- [ ] **Step 4: Install lightweight Sanity reader packages in `apps/next`**

Run: `bun add --cwd apps/next @sanity/client @sanity/image-url @portabletext/react`
Expected: Packages added to `apps/next/package.json` without upgrading React 18 or adding `sanity` Studio.

- [ ] **Step 5: Verify `apps/next` type-check passes**

Run: `bun run --cwd apps/next type-check`
Expected: Exit code 0.

- [ ] **Step 6: Commit**

```bash
git add packages/env/client/client.mjs packages/env/server/server.mjs turbo.json .env.example apps/next/next.config.mjs apps/next/package.json bun.lockb
git commit -m "chore(blog): configure optional Sanity env vars and reader deps"
```

---

### Task 2: Blog Types, TOC/Read-Time Helpers & Local Health Guide Fallback

**Files:**
- Create: `apps/next/src/modules/blog/types.ts`
- Create: `apps/next/src/modules/blog/utils.ts`
- Create: `apps/next/src/modules/blog/fallback.ts`
- Test: `tests/blog-utils.test.ts`

**Interfaces:**
- Produces in `types.ts`: `BlogCategory`, `BlogTocItem`, `BlogPostSummary`, `BlogPostDetail`, `PortableTextBlockNode`, `CodeBlockValue`, `CalloutValue`, `SimpleTableValue`, `SanityImageValue`.
- Produces in `utils.ts`:
  - `slugifyHeading(text: string): string`
  - `extractTocFromPortableText(blocks: unknown[]): BlogTocItem[]`
  - `estimateReadingTimeMinutes(textOrBlocks: string | unknown[]): number`
  - `isValidBlogSlug(slug: string): boolean`
  - `sanitizeHref(href: string | undefined): string | null`
- Produces in `fallback.ts`:
  - `HEALTH_GUIDE_SLUG = "health-longevity-nutrition-guide"`
  - `getFallbackBlogPosts(): Promise<BlogPostSummary[]>`
  - `getFallbackBlogPostBySlug(slug: string): Promise<BlogPostDetail | null>`

- [ ] **Step 1: Write failing tests in `tests/blog-utils.test.ts`**

```ts
import {
  estimateReadingTimeMinutes,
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
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-utils.test.ts`
Expected: FAIL (cannot resolve modules).

- [ ] **Step 3: Implement `types.ts`, `utils.ts`, and `fallback.ts`**

Create `types.ts` with interfaces matching Section 3 of the spec (`format: "portableText" | "markdown"`), `utils.ts` with deterministic heading deduplication (track seen counts in a `Map<string, number>`), word-count estimation (`200` wpm, min `1`), strict slug regex `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, and safe URL check. Create `fallback.ts` reading `apps/next/src/modules/health/comprehensive-health-master-guide.md` and `.metadata.json` via `fs.promises.readFile`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/blog-utils.test.ts`
Expected: PASS (all 5 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/modules/blog/types.ts apps/next/src/modules/blog/utils.ts apps/next/src/modules/blog/fallback.ts tests/blog-utils.test.ts
git commit -m "feat(blog): add blog types, TOC/reading-time utilities, and local fallback"
```

---

### Task 3: Sanity Client, GROQ Queries & Post Fetchers

**Files:**
- Create: `apps/next/src/modules/blog/sanity.ts`
- Test: `tests/blog-sanity.test.ts`

**Interfaces:**
- Consumes: `types.ts`, `utils.ts`, `fallback.ts`.
- Produces in `sanity.ts`:
  - `isSanityConfigured(): boolean`
  - `getSanityImageUrl(source: SanityImageValue | null | undefined, width?: number): string | null`
  - `mapSanityPostSummary(raw: RawSanityPost): BlogPostSummary`
  - `mapSanityPostDetail(raw: RawSanityPostDetail): BlogPostDetail`
  - `fetchAllBlogPosts(): Promise<BlogPostSummary[]>`
  - `fetchAllBlogSlugs(): Promise<string[]>`
  - `fetchBlogPostBySlug(slug: string): Promise<BlogPostDetail | null>`

- [ ] **Step 1: Write failing tests in `tests/blog-sanity.test.ts`**

Test:
1. `mapSanityPostSummary` & `mapSanityPostDetail` compute `readingTimeMinutes`, default `category.color` to `"blue"`, extract `toc` from `body`, and set `format: "portableText"`.
2. `getSanityImageUrl(null)` returns `null`.
3. When `NEXT_PUBLIC_SANITY_PROJECT_ID` is unset, `isSanityConfigured()` returns `false`, `fetchAllBlogPosts()` returns fallback posts, and `fetchBlogPostBySlug(HEALTH_GUIDE_SLUG)` returns fallback detail.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-sanity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `apps/next/src/modules/blog/sanity.ts`**

Read `process.env.NEXT_PUBLIC_SANITY_PROJECT_ID`, `NEXT_PUBLIC_SANITY_DATASET ?? "production"`, and `SANITY_API_READ_TOKEN`. Use `@sanity/client` with `apiVersion: "2024-12-01"`, `useCdn: !token`. Query published posts (`!(_id in path("drafts.**"))`) ordered by `featured desc, publishedAt desc`. Fall back cleanly to `fallback.ts` when `!isSanityConfigured()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/blog-sanity.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/modules/blog/sanity.ts tests/blog-sanity.test.ts
git commit -m "feat(blog): add Sanity GROQ client, post mappers, and fallback behavior"
```

---

### Task 4: On-Demand ISR Revalidation Webhook (`/api/blog/revalidate`)

**Files:**
- Create: `apps/next/src/modules/blog/revalidate.ts`
- Create: `apps/next/src/pages/api/blog/revalidate.ts`
- Test: `tests/blog-revalidate.test.ts`

**Interfaces:**
- Consumes: `isValidBlogSlug` from `utils.ts`.
- Produces in `revalidate.ts`:
  - `verifyWebhookSecret(provided: string | string[] | undefined, expected: string | undefined): boolean`
  - `getPathsToRevalidate(payload: unknown): { paths: string[]; invalidSlug: boolean }`

- [ ] **Step 1: Write failing tests in `tests/blog-revalidate.test.ts`**

Test:
1. `verifyWebhookSecret` returns `true` for exact match, `false` for mismatch, empty, array header, or different length (using `crypto.timingSafeEqual`).
2. `getPathsToRevalidate({ _type: "post", slug: { current: "my-new-post" } })` returns `{ paths: ["/blog", "/blog/my-new-post"], invalidSlug: false }`.
3. `getPathsToRevalidate({ _type: "post", slug: { current: "../secret" } })` returns `{ paths: [], invalidSlug: true }`.
4. `getPathsToRevalidate({ _type: "category" })` returns `{ paths: ["/blog"], invalidSlug: false }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-revalidate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `revalidate.ts` and `apps/next/src/pages/api/blog/revalidate.ts`**

API route rejects non-POST (`405`), returns `500` if `SANITY_REVALIDATE_SECRET` is unset, `401` if secret check fails, `400` if `invalidSlug`, and calls `await Promise.all(paths.map((p) => res.revalidate(p)))`, returning `{ revalidated: true, paths }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test tests/blog-revalidate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/modules/blog/revalidate.ts apps/next/src/pages/api/blog/revalidate.ts tests/blog-revalidate.test.ts
git commit -m "feat(blog): add authenticated Sanity ISR revalidation webhook"
```

---

### Task 5: Portable Text Renderer & Blog UI Pages (`/blog`, `/blog/[slug]`)

**Files:**
- Create: `apps/next/src/modules/blog/PortableTextRenderer.tsx`
- Create: `apps/next/src/modules/blog/BlogCatalogApp.tsx`
- Create: `apps/next/src/modules/blog/BlogPostApp.tsx`
- Create: `apps/next/src/pages/blog/index.tsx`
- Create: `apps/next/src/pages/blog/[slug].tsx`

**Interfaces:**
- Consumes: `types.ts`, `utils.ts` (`slugifyHeading`, `sanitizeHref`), `sanity.ts` (`fetchAllBlogPosts`, `fetchAllBlogSlugs`, `fetchBlogPostBySlug`, `getSanityImageUrl`), `MarkdownGuideRenderer` & `HealthAtAGlanceStrip` / `SectionVisualBanner` from `../health/`.
- Produces: Next.js pages `/blog` and `/blog/[slug]` wrapped with `MainLayout` (`getLayout`), `PageWrapper`, and `WithFooter`.

- [ ] **Step 1: Build `PortableTextRenderer.tsx`**

Render Portable Text blocks with Chakra UI components matching `MarkdownGuideRenderer` aesthetics:
- `h2` / `h3` / `h4` with deterministic deduplicated `#id` matching `extractTocFromPortableText` and `scrollMarginTop="90px"`.
- `blockquote`, bullet/numbered lists, inline `code`, sanitized `link` marks (`sanitizeHref` + `target="_blank" rel="noopener noreferrer"`).
- Custom `image` block using `getSanityImageUrl` + caption.
- Custom `codeBlock` with language/filename header + copy-to-clipboard button.
- Custom `callout` (`Alert` with `info` | `tip` -> `success` | `warning`).
- Custom `simpleTable` inside `TableContainer`.

- [ ] **Step 2: Build `BlogCatalogApp.tsx` and `apps/next/src/pages/blog/index.tsx`**

- `BlogCatalogApp`: Full-width `<Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: 6, md: 8 }}>`. Displays Hero header, optional "Open Studio" button (if `studioUrl`), search input, category filter pills with counts, featured post banner (when not filtered out), and responsive `SimpleGrid columns={{ base: 1, md: 2, lg: 3, xl: 4 }} spacing={5}` of article cards.
- `pages/blog/index.tsx`: `getStaticProps` fetching `fetchAllBlogPosts()`, `revalidate: 300`, passing `studioUrl: process.env.NEXT_PUBLIC_SANITY_STUDIO_URL ?? null`.

- [ ] **Step 3: Build `BlogPostApp.tsx` and `apps/next/src/pages/blog/[slug].tsx`**

- `BlogPostApp`: Full-width `<Container maxW="full" px={{ base: 4, md: 8 }} py={{ base: 6, md: 10 }}>`.
- Fixed 3px top reading progress bar, back-to-blog link, metadata badges (category, date, reading time), cover image, optional `HealthAtAGlanceStrip` when `post.showHealthVisuals`, 2-column grid (`280px` sticky desktop TOC + mobile TOC select/quick-search + `1fr` body), rendering `PortableTextRenderer` for `format === "portableText"` and `MarkdownGuideRenderer` for `format === "markdown"`. Section search filters TOC items and highlights/filters matching headings smoothly.
- `pages/blog/[slug].tsx`: `getStaticPaths` with `fallback: "blocking"` and `getStaticProps` returning `notFound: true` when slug doesn't exist, `revalidate: 300`.

- [ ] **Step 4: Run `apps/next` type-check**

Run: `bun run --cwd apps/next type-check`
Expected: Exit code 0.

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/modules/blog/PortableTextRenderer.tsx apps/next/src/modules/blog/BlogCatalogApp.tsx apps/next/src/modules/blog/BlogPostApp.tsx apps/next/src/pages/blog/index.tsx apps/next/src/pages/blog/[slug].tsx
git commit -m "feat(blog): add Blog catalog, PortableText reader, and /blog routes"
```

---

### Task 6: Update Navigation, Portal Landing, `/health` Redirect & `/studio` Route

**Files:**
- Modify: `apps/next/src/components/navbar/left-nav.tsx:54-103`
- Modify: `apps/next/src/components/navbar/mobile-menu.tsx:130-140,280-296`
- Modify: `apps/next/src/pages/index.tsx:180-206`
- Modify: `apps/next/src/pages/health.tsx`
- Create: `apps/next/src/pages/studio.tsx`

- [ ] **Step 1: Update `left-nav.tsx` and `mobile-menu.tsx`**

Replace the `"Health"` workspace link (`/health`, `isHealth`, `IconHeartbeat`) with `"Blog"` (`/blog`, `isBlog = router.pathname.startsWith("/blog")`, `IconArticle`) and update `isQuiz` exclusion accordingly.

- [ ] **Step 2: Update Landing Portal (`apps/next/src/pages/index.tsx`)**

Update the `"health"` workspace card in `WORKSPACES` to `"blog"` (`title: "PNO Blog"`, `href: "/blog"`, `ctaLabel: "Open Blog"`, multi-topic badge & features covering Health, Tech & Productivity).

- [ ] **Step 3: Convert `apps/next/src/pages/health.tsx` to permanent redirect**

Replace `getStaticProps` + `HealthGuideApp` render with `getServerSideProps` returning `{ redirect: { destination: "/blog/health-longevity-nutrition-guide", permanent: true } }`.

- [ ] **Step 4: Create `apps/next/src/pages/studio.tsx`**

If `process.env.NEXT_PUBLIC_SANITY_STUDIO_URL` is configured, `getServerSideProps` redirects to it (`permanent: false`); otherwise render a clean Chakra setup card explaining how to launch/deploy `apps/studio` and set `NEXT_PUBLIC_SANITY_STUDIO_URL`.

- [ ] **Step 5: Run `apps/next` type-check**

Run: `bun run --cwd apps/next type-check`
Expected: Exit code 0.

- [ ] **Step 6: Commit**

```bash
git add apps/next/src/components/navbar/left-nav.tsx apps/next/src/components/navbar/mobile-menu.tsx apps/next/src/pages/index.tsx apps/next/src/pages/health.tsx apps/next/src/pages/studio.tsx
git commit -m "feat(blog): switch navigation to /blog, redirect /health, and add /studio"
```

---

### Task 7: Standalone Sanity Studio (`apps/studio`), Health Seed Script & End-to-End Verification

**Files:**
- Create: `apps/studio/package.json`
- Create: `apps/studio/tsconfig.json`
- Create: `apps/studio/sanity.config.ts`
- Create: `apps/studio/sanity.cli.ts`
- Create: `apps/studio/schemas/category.ts`
- Create: `apps/studio/schemas/post.ts`
- Create: `apps/studio/schemas/index.ts`
- Create: `apps/studio/src/markdown-to-portable-text.ts`
- Create: `apps/studio/scripts/seed-health-post.ts`
- Test: `tests/blog-seed-converter.test.ts`

**Interfaces:**
- Produces in `apps/studio/src/markdown-to-portable-text.ts`:
  - `markdownToPortableText(markdown: string): PortableTextSeedBlock[]`

- [ ] **Step 1: Write failing tests in `tests/blog-seed-converter.test.ts`**

Test `markdownToPortableText` converts:
1. `# Title`, `## Section`, `### Subsection` -> blocks with `style: "h1" | "h2" | "h3"`.
2. Inline `**bold**`, `*italic*`, `` `code` ``, `[text](https://...)` -> spans with `marks` and `markDefs`.
3. Bullet/numbered lists -> `listItem: "bullet" | "number"`.
4. Fenced code blocks -> `{ _type: "codeBlock", language, code }`.
5. Markdown tables & blockquotes -> `{ _type: "simpleTable", rows }` and `style: "blockquote"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-seed-converter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Scaffold `apps/studio` and implement schemas, converter, and seed script**

Create `apps/studio` with `sanity` v3 (`^3.68.0`), `@sanity/client`, `react@^18.2.0`, `react-dom@^18.2.0`, `typescript`. Define `category` and `post` schemas matching Section 3 of the spec, `markdownToPortableText`, and `seed-health-post.ts` (idempotent `createOrReplace` for category `health-longevity` and post `health-longevity-nutrition-guide` with `showHealthVisuals: true`).

- [ ] **Step 4: Install `apps/studio` deps & run tests + type-checks**

Run:
1. `bun install`
2. `bun test tests/blog-utils.test.ts tests/blog-sanity.test.ts tests/blog-revalidate.test.ts tests/blog-seed-converter.test.ts`
3. `bun run --cwd apps/next type-check`
4. `bun run --cwd apps/studio type-check`
Expected: All unit tests PASS and both `tsc --noEmit` checks exit 0.

- [ ] **Step 5: Commit `apps/studio` and converter tests**

```bash
git add apps/studio tests/blog-seed-converter.test.ts bun.lockb
git commit -m "feat(studio): add standalone Sanity v3 Studio schemas and health post seed"
```
