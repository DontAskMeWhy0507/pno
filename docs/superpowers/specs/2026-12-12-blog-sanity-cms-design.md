# Design Specification: PNO Blog Powered by Sanity Headless CMS

**Date:** 2026-12-12  
**Topic:** Replace Static Health Guide with Multi-Article Blog Backed by Separate Sanity Studio (`apps/studio`) and Next.js Reader (`apps/next`)  
**Status:** Ready for Review  

---

## 1. Executive Summary

PNO currently serves a single static long-form guide at `/health` loaded at build time from `apps/next/src/modules/health/comprehensive-health-master-guide.md`. Adding new articles or editing content requires modifying files in the repository and redeploying `apps/next`.

This design replaces the single-guide `/health` entry with a multi-article **Blog** workspace (`/blog` and `/blog/[slug]`) powered by **Sanity** as a Headless CMS:
- **Separate Sanity Studio (`apps/studio`)**: Keeps `apps/next` (Next.js 14 Pages Router + React 18.2 with `esmExternals: false`) lightweight and avoids Sanity Studio React/ESM bundling conflicts. Authors write rich text (Portable Text) with drag-and-drop CDN images in Sanity Studio (`*.sanity.studio` or local Studio), with `/studio` on `apps/next` optionally redirecting to the Studio URL.
- **Next.js Blog Reader (`apps/next`)**: Fetches posts via `@sanity/client`, renders Portable Text via `@portabletext/react` with automatic sticky Table of Contents, reading progress bar, section search, code copy buttons, and Sanity CDN image optimization.
- **Zero-downtime content updates**: Uses Incremental Static Regeneration (`getStaticProps` / `getStaticPaths`) plus an authenticated on-demand revalidation webhook (`POST /api/blog/revalidate`) triggered by Sanity on publish/update/delete.
- **Health Guide preservation & graceful fallback**: Migrates `comprehensive-health-master-guide.md` into Sanity as the initial featured post (`health-longevity-nutrition-guide`) with `showHealthVisuals: true`, redirects `/health` to `/blog/health-longevity-nutrition-guide`, and provides a local Markdown fallback when Sanity env vars are unconfigured so local development and CI builds never fail.

---

## 2. Architecture & Monorepo Layout

### 2.1 Workspace Split

```text
f:\pno
├── apps/
│   ├── next/                      # Lightweight blog reader + API webhook
│   │   ├── src/
│   │   │   ├── modules/blog/      # Sanity client, queries, PortableText renderer, Blog UI
│   │   │   ├── pages/blog/
│   │   │   │   ├── index.tsx      # /blog catalog (featured + filter + search)
│   │   │   │   └── [slug].tsx     # /blog/[slug] reader (sticky TOC + progress + search)
│   │   │   ├── pages/studio.tsx   # Redirects to NEXT_PUBLIC_SANITY_STUDIO_URL (if set)
│   │   │   ├── pages/health.tsx   # Permanent redirect -> /blog/health-longevity-nutrition-guide
│   │   │   └── pages/api/blog/revalidate.ts  # Sanity webhook for on-demand ISR
│   └── studio/                    # Independent Sanity v3 Studio workspace
│       ├── sanity.config.ts
│       ├── sanity.cli.ts
│       ├── schemas/
│       │   ├── index.ts
│       │   ├── category.ts
│       │   └── post.ts
│       └── scripts/
│           └── seed-health-post.ts  # One-time Markdown -> Portable Text importer
```

### 2.2 Data Flow & Caching

1. **Authoring (`apps/studio` / `*.sanity.studio`)**:
   - Author creates/edits a `post` or `category` using Sanity's Portable Text editor and uploads images directly to Sanity's CDN (`cdn.sanity.io`).
2. **Publishing & On-Demand Revalidation**:
   - Sanity fires a webhook to `POST https://<domain>/api/blog/revalidate` with header `x-sanity-secret: <SANITY_REVALIDATE_SECRET>` and JSON payload `{ _type, slug }`.
   - `apps/next` verifies the secret using `crypto.timingSafeEqual`, revalidates `/blog`, and if `slug` is present (and valid), revalidates `/blog/${slug}`.
3. **Reading (`/blog`, `/blog/[slug]`)**:
   - Protected behind existing authentication middleware (`apps/next/src/middleware.ts`), matching `/home`, `/courses`, `/tracker`, and `/ielts`.
   - `getStaticProps` fetches published posts via GROQ with `revalidate: 300` as a background safety net alongside on-demand webhook revalidation.
   - `getStaticPaths` pre-renders known slugs and uses `fallback: "blocking"` so newly published Sanity posts work immediately without a rebuild.

### 2.3 Fallback Mode (Unconfigured Sanity Env)

If `NEXT_PUBLIC_SANITY_PROJECT_ID` is not configured (e.g., fresh local checkout or CI build without Sanity credentials):
- `isSanityConfigured()` returns `false`.
- `/blog` and `/blog/health-longevity-nutrition-guide` read `apps/next/src/modules/health/comprehensive-health-master-guide.md` and `.metadata.json` via a local fallback helper, converting the existing guide into the same `BlogPostSummary` / `BlogPostDetail` shape (`format: "markdown"`).
- `PortableTextRenderer` handles Portable Text (`format: "portableText"`), while `MarkdownGuideRenderer` remains available for the local fallback post (`format: "markdown"`), keeping the app 100% functional out of the box.

---

## 3. Sanity Content Schema (`apps/studio`)

### 3.1 `category` Document

| Field | Type | Validation / Notes |
|---|---|---|
| `title` | `string` | Required, e.g. `Health & Longevity`, `Data & Tech`, `Productivity`, `IELTS & Learning` |
| `slug` | `slug` | Required, sourced from `title` |
| `color` | `string` | Optional Chakra color token (`red`, `blue`, `teal`, `purple`, `orange`, `green`), default `blue` |
| `description` | `text` | Optional short description |

### 3.2 `post` Document

| Field | Type | Validation / Notes |
|---|---|---|
| `title` | `string` | Required |
| `slug` | `slug` | Required, sourced from `title` |
| `excerpt` | `text` | Required, 1–3 sentence summary shown on catalog cards & article header |
| `coverImage` | `image` | `hotspot: true`, includes nested `alt` (`string`) field |
| `category` | `reference` -> `category` | Required |
| `tags` | `array` of `string` | Optional tags for filtering & search |
| `publishedAt` | `datetime` | Required, defaults to current timestamp |
| `updatedAt` | `datetime` | Optional manual override; falls back to `_updatedAt` |
| `featured` | `boolean` | Default `false`; pinned at top of `/blog` |
| `showHealthVisuals` | `boolean` | Default `false`; enables `HealthAtAGlanceStrip` and section visual banners for the migrated Health Master Guide |
| `body` | `array` (Portable Text) | Required rich content blocks (see 3.3) |

### 3.3 Portable Text Block Types

- **Standard text blocks**: `normal`, `h2`, `h3`, `h4`, `blockquote` with decorators (`strong`, `em`, `code`, `underline`, `strike-through`) and link annotations (`href`, `openInNewTab`).
- **Lists**: bullet (`bullet`) and numbered (`number`).
- **Embedded Image (`image`)**: `hotspot: true`, optional `alt` and `caption`.
- **Code Block (`codeBlock`)**: custom object with `language` (`string`), `filename` (`string`), and `code` (`text`), rendered with syntax-friendly monospace block + Copy button.
- **Callout (`callout`)**: custom object with `tone` (`info` | `tip` | `warning`), `title` (`string`), and `text` (`text`).
- **Table (`simpleTable`)**: custom object with `rows` array of `{ cells: string[] }` (first row treated as header), rendered cleanly with Chakra responsive table overflow.

---

## 4. UI / UX & Navigation (`apps/next`)

All new blog pages use the full-width workspace container (`maxW="full" px={{ base: 4, md: 8 }}`) aligned with Navbar and Footer.

### 4.1 `/blog` Catalog (`apps/next/src/pages/blog/index.tsx`)

- **Header**: Page title (`PNO Blog`), short subtitle, optional **"Open Studio"** button when `NEXT_PUBLIC_SANITY_STUDIO_URL` is configured, and search bar (`Input` filtering title, excerpt, tags, category).
- **Category Filter Pills**: `All` + active categories from Sanity with article counts.
- **Featured Post Card**: Highlighted 2-column card (cover image + metadata + excerpt + Read CTA) when a featured post exists and no narrow filter hides it.
- **Article Grid**: `SimpleGrid columns={{ base: 1, md: 2, lg: 3, xl: 4 }} spacing={5}` displaying cover image (or category gradient fallback), category badge, date, estimated read time, title, excerpt, and tags.

### 4.2 `/blog/[slug]` Reader (`apps/next/src/pages/blog/[slug].tsx`)

- **Top Reading Progress Bar**: Fixed 3px gradient progress indicator tracking scroll position.
- **Article Hero**: Back link to `/blog`, category badge, updated/published date, estimated reading time, title, excerpt, tags, cover image (if present), and an inline **Quick Search / Filter Sections** input for long articles.
- **2-Column Layout (`280px` Sticky TOC + `1fr` Article Body)**:
  - Left sticky sidebar (desktop) / collapsible drawer or mobile select: Table of Contents automatically extracted from `h2` and `h3` blocks in `body`, with active section highlighting.
  - Right body: Renders `PortableTextRenderer` (or `MarkdownGuideRenderer` in local fallback mode). When `post.showHealthVisuals` is `true`, renders `HealthAtAGlanceStrip` above the body and `SectionVisualBanner` per matching section slug, preserving the original Health Guide experience.
- **Back-to-top floating button** after scrolling past 400px.

### 4.3 Navigation & Route Updates

- [left-nav.tsx](file:///f:/pno/apps/next/src/components/navbar/left-nav.tsx) & [mobile-menu.tsx](file:///f:/pno/apps/next/src/components/navbar/mobile-menu.tsx):
  - Rename workspace item `"Health"` (`/health`) to `"Blog"` (`/blog`, active on `router.pathname.startsWith("/blog")`).
- [index.tsx](file:///f:/pno/apps/next/src/pages/index.tsx):
  - Replace the `"Health Guide"` workspace card with `"PNO Blog"` pointing to `/blog`, showcasing multi-topic articles (Health & Longevity, Data & Tech, Productivity, Learning).
- [health.tsx](file:///f:/pno/apps/next/src/pages/health.tsx):
  - Redirect `/health` to `/blog/health-longevity-nutrition-guide` via Next.js `getServerSideProps` (`redirect: { destination: "/blog/health-longevity-nutrition-guide", permanent: true }`) so existing links/bookmarks never break.
- [studio.tsx](file:///f:/pno/apps/next/src/pages/studio.tsx):
  - If `NEXT_PUBLIC_SANITY_STUDIO_URL` is set, redirects to that URL; otherwise renders a clear setup notice pointing to `apps/studio` setup instructions.

---

## 5. Environment Variables, Security & Testing

### 5.1 Environment Variables (`packages/env`)

All Sanity variables are `.optional()` so builds and local dev without Sanity keys continue working cleanly:

- **Client (`packages/env/client/client.mjs`):**
  - `NEXT_PUBLIC_SANITY_PROJECT_ID` (`z.string().optional()`)
  - `NEXT_PUBLIC_SANITY_DATASET` (`z.string().optional()`)
  - `NEXT_PUBLIC_SANITY_STUDIO_URL` (`z.string().url().optional()`)
- **Server (`packages/env/server/server.mjs`):**
  - `SANITY_API_READ_TOKEN` (`z.string().optional()`)
  - `SANITY_REVALIDATE_SECRET` (`z.string().optional()`)

Also add `"cdn.sanity.io"` to image `domains` in [next.config.mjs](file:///f:/pno/apps/next/next.config.mjs).

### 5.2 Security

- **Authentication**: `/blog`, `/blog/[slug]`, and `/studio` remain protected by [middleware.ts](file:///f:/pno/apps/next/src/middleware.ts) (authenticated users only).
- **Webhook Verification (`POST /api/blog/revalidate`)**:
  - Rejects non-POST methods with `405`.
  - Rejects requests when `SANITY_REVALIDATE_SECRET` is unset (`500`) or when `x-sanity-secret` header does not match using `crypto.timingSafeEqual` (`401`).
  - Validates `slug` format (`/^[a-z0-9-]+$/`) before calling `res.revalidate("/blog/" + slug)` to prevent path injection.
- **XSS / Link Safety**: Portable Text renderer uses React elements (no raw HTML injection) and sanitizes external links (`rel="noopener noreferrer"` when opening in a new tab).

### 5.3 Testing & Verification

- **Unit tests (`bun test`)**:
  - `extractTocFromPortableText` (extracts `h2`/`h3`, generates stable unique IDs, ignores non-heading blocks).
  - `estimateReadingTimeMinutes` (calculates read time from Portable Text & Markdown).
  - `markdownToPortableText` converter used by `seed-health-post.ts` (headings, lists, code fences, blockquotes, tables, inline marks).
  - `revalidate` handler secret validation & slug sanitization logic.
- **Static & Build Checks**:
  - `bun run --cwd apps/next type-check` (`tsc --noEmit`).
  - `apps/studio` TypeScript check (`tsc --noEmit` inside `apps/studio`).
  - Verify `/blog`, `/blog/health-longevity-nutrition-guide`, and `/health` redirect behavior cleanly under fallback mode.
