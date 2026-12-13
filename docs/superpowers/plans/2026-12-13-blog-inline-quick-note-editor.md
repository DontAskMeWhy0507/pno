# Inline Quick Note, Split-Screen Markdown Editor & Sticky TOC Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an inline Split-Screen Markdown Editor (`+ Quick Note`, `Edit`, `Delete`) with Live Preview directly inside `/blog` and `/blog/[slug]` backed by authenticated Next.js API routes writing to Sanity, and fix `overflow-x-hidden` on `<body>` so the sticky Table of Contents stays pinned while scrolling.

**Architecture:** Server-only `auth.ts` and `write.ts` encapsulate `BLOG_EDITOR_EMAILS` access control, Markdown slug/excerpt derivation, and Sanity write mutations (`SANITY_API_WRITE_TOKEN`) followed by immediate `res.revalidate`. The client loads editor permissions via `GET /api/blog/editor-access` (keeping `/blog` and `/blog/[slug]` statically cached via ISR) and opens `BlogQuickEditorModal` featuring a live `MarkdownGuideRenderer` preview and `localStorage` draft auto-save.

**Tech Stack:** Next.js 14 (Pages Router), React 18.2, Chakra UI, `@pno/auth` (`getServerAuthSession`), `@sanity/client`, `MarkdownGuideRenderer`, Bun test runner.

**Spec:** [docs/superpowers/specs/2026-12-13-blog-inline-quick-note-editor-design.md](file:///f:/pno/docs/superpowers/specs/2026-12-13-blog-inline-quick-note-editor-design.md)

## Global Constraints

- `SANITY_API_WRITE_TOKEN` and `BLOG_EDITOR_EMAILS` MUST be `.optional()` in `packages/env/server/server.mjs` and NEVER exposed to client bundles.
- All mutating endpoints (`/api/blog/posts`, `POST /api/blog/categories`) MUST enforce `getServerAuthSession({ req, res })` + `canEditBlog(session.user?.email)` (`401` unauthenticated, `403` non-editor).
- `PATCH /api/blog/posts` MUST reject accidental overwrite of a `portableText` post unless `allowConvertToMarkdown: true` is explicitly passed (`400`).
- `/blog` and `/blog/[slug]` MUST remain ISR (`getStaticProps` + `getStaticPaths`); editor capability is queried via `GET /api/blog/editor-access`.
- `_document.tsx` `<body>` MUST use `overflow-x-clip` instead of `overflow-x-hidden` so `position="sticky"` works across `/blog/[slug]` and workspace sidebars.

## Review Focus

- Vietnamese diacritics and symbols in Quick Note titles (e.g. `"Kỷ luật & Năng suất (2026)"`) when generating slugs: must normalize cleanly (`ky-luat-nang-suat-2026`) and fall back to `"note"` if all chars strip out.
- Colliding auto-generated slugs when creating multiple notes with the same title: must deduplicate (`note`, `note-2`, `note-3`) against Sanity without failing on unique conflicts.
- `PATCH` attempted on a legacy `portableText` post (such as Health Master Guide): must return `400` instead of wiping its `body` blocks unless explicitly flagged.
- Non-editor authenticated user calling `POST`/`PATCH`/`DELETE /api/blog/posts` directly: must receive `403` and never touch Sanity or trigger `res.revalidate`.
- Editing a post slug via `PATCH`: must revalidate `/blog`, `/blog/${oldSlug}`, and `/blog/${newSlug}` so stale ISR pages don't linger.

---

### Task 1: Env Vars, Editor Auth Helper & Sticky TOC Fix

**Files:**
- Modify: `packages/env/server/server.mjs`
- Modify: `turbo.json`
- Modify: `.env.example`
- Create: `apps/next/src/modules/blog/auth.ts`
- Modify: `apps/next/src/pages/_document.tsx:55-57`
- Modify: `apps/next/src/modules/blog/BlogPostApp.tsx:447-452`
- Test: `tests/blog-auth.test.ts`

**Interfaces:**
- Produces in `apps/next/src/modules/blog/auth.ts`:
  - `canEditBlog(email?: string | null): boolean`
  - `isSanityWriteConfigured(): boolean`

- [ ] **Step 1: Write failing tests in `tests/blog-auth.test.ts`**

Test:
1. `canEditBlog` returns `false` for `null`, `undefined`, `""`, and non-owner email when `BLOG_EDITOR_EMAILS` is unset.
2. `canEditBlog("tuantrung0705@gmail.com")` and `canEditBlog("  TuanTrung0705@GMAIL.com ")` return `true` when `BLOG_EDITOR_EMAILS` is unset.
3. When `BLOG_EDITOR_EMAILS="alice@example.com, bob@example.com"`, `canEditBlog` allows `alice@example.com` and `BOB@example.com`, and rejects `tuantrung0705@gmail.com`.
4. `isSanityWriteConfigured()` returns `true` only when both `NEXT_PUBLIC_SANITY_PROJECT_ID` and `SANITY_API_WRITE_TOKEN` are non-empty.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-auth.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement env vars, `auth.ts`, and Sticky TOC fix**

1. Add `SANITY_API_WRITE_TOKEN: z.string().optional()` and `BLOG_EDITOR_EMAILS: z.string().optional()` to `packages/env/server/server.mjs`, `turbo.json` (`@pno/next#build.env`), and `.env.example`.
2. Implement `apps/next/src/modules/blog/auth.ts`.
3. In `apps/next/src/pages/_document.tsx:56`, replace `overflow-x-hidden` with `overflow-x-clip`.
4. In `apps/next/src/modules/blog/BlogPostApp.tsx:450-451`, change `top="92px"` / `maxH="calc(100vh - 112px)"` to `top="20px"` / `maxH="calc(100vh - 40px)"`.

- [ ] **Step 4: Run tests and type-check**

Run: `bun test tests/blog-auth.test.ts` and `bun run --cwd apps/next type-check`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add packages/env/server/server.mjs turbo.json .env.example apps/next/src/modules/blog/auth.ts apps/next/src/pages/_document.tsx apps/next/src/modules/blog/BlogPostApp.tsx tests/blog-auth.test.ts
git commit -m "feat(blog): add editor auth helper, write env vars, and fix sticky TOC overflow"
```

---

### Task 2: Sanity Write Module (`write.ts`) & Markdown Metadata Helpers

**Files:**
- Create: `apps/next/src/modules/blog/write.ts`
- Test: `tests/blog-write.test.ts`

**Interfaces:**
- Consumes: `isValidBlogSlug` from `./utils`.
- Produces in `apps/next/src/modules/blog/write.ts`:
  - `deriveSlugFromTitle(title: string): string`
  - `ensureUniqueSlug(baseSlug: string, existingSlugs: Set<string>): string`
  - `deriveExcerptFromMarkdown(markdown: string, maxLength?: number): string`
  - `getSanityWriteClient(): SanityClient | null`
  - `listSanityCategories(clientOverride?): Promise<BlogCategoryItem[]>`
  - `createOrGetSanityCategory(input, clientOverride?): Promise<BlogCategoryItem>`
  - `createBlogPost(input, clientOverride?): Promise<{ id: string; slug: string }>`
  - `updateBlogPost(input, clientOverride?): Promise<{ id: string; slug: string; previousSlug: string }>`
  - `deleteBlogPost(id: string, clientOverride?): Promise<{ id: string; slug: string | null }>`

- [ ] **Step 1: Write failing tests in `tests/blog-write.test.ts`**

Test:
1. `deriveSlugFromTitle("Kỷ luật & Năng suất (2026)!")` → `"ky-luat-nang-suat-2026"`; `"!!!"` → `"note"`.
2. `ensureUniqueSlug("my-note", new Set(["my-note", "my-note-2"]))` → `"my-note-3"`.
3. `deriveExcerptFromMarkdown("# Heading\n\n> [!NOTE]\n> Ignored\n\n**Bold** intro sentence with `code` and [link](https://x.com).")` → `"Bold intro sentence with code and link."`.
4. `createBlogPost` creates default `"Notes"` category when `categoryId` omitted, deduplicates slug, and sets `contentFormat: "markdown"`.
5. `updateBlogPost` throws a `400` `BlogWriteError` when targeting a `portableText` document without `allowConvertToMarkdown: true`, and succeeds for a `markdown` document returning `{ id, slug, previousSlug }`.
6. `deleteBlogPost` deletes both published ID and `drafts.${id}` and returns `{ id, slug }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-write.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `apps/next/src/modules/blog/write.ts`**

Implement pure helpers (`deriveSlugFromTitle`, `ensureUniqueSlug`, `deriveExcerptFromMarkdown`, `BlogWriteError` with `statusCode`) and Sanity write operations using `createClient({ projectId, dataset, apiVersion: "2024-12-01", useCdn: false, token })`.

- [ ] **Step 4: Run test and type-check**

Run: `bun test tests/blog-write.test.ts` and `bun run --cwd apps/next type-check`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/modules/blog/write.ts tests/blog-write.test.ts
git commit -m "feat(blog): add Sanity write helpers and slug/excerpt derivation"
```

---

### Task 3: Authenticated API Endpoints (`/api/blog/editor-access`, `/api/blog/categories`, `/api/blog/posts`)

**Files:**
- Create: `apps/next/src/pages/api/blog/editor-access.ts`
- Create: `apps/next/src/pages/api/blog/categories.ts`
- Create: `apps/next/src/pages/api/blog/posts.ts`
- Modify: `tests/blog-write.test.ts`

**Interfaces:**
- Consumes: `getServerAuthSession` from `@pno/auth`, `canEditBlog` & `isSanityWriteConfigured` from `../../../modules/blog/auth`, `write.ts` operations + `BlogWriteError`.
- Produces:
  - `GET /api/blog/editor-access` → `{ canEdit: boolean, writeConfigured: boolean }`
  - `GET / POST /api/blog/categories`
  - `POST / PATCH / DELETE /api/blog/posts` (exports testable `createBlogPostsHandler` alongside Next default handler, calling `res.revalidate("/blog")` and affected `/blog/[slug]` paths on success).

- [ ] **Step 1: Add failing API handler tests to `tests/blog-write.test.ts`**

Test `createBlogPostsHandler`:
1. Unauthenticated (`session = null`) → `401`.
2. Non-editor authenticated user (`canEditBlog` false) → `403` (never touches client or `revalidate`).
3. Valid `POST` → `201` and revalidates `["/blog", "/blog/<slug>"]`.
4. Valid `PATCH` changing slug `old-slug` → `new-slug` → `200` and revalidates `["/blog", "/blog/new-slug", "/blog/old-slug"]`.
5. Valid `DELETE` → `200` and revalidates `["/blog", "/blog/<slug>"]`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/blog-write.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `editor-access.ts`, `categories.ts`, and `posts.ts`**

Implement all 3 API routes with strict method checks (`Allow` header on `405`), session + `canEditBlog` enforcement, JSON body validation, `BlogWriteError` status mapping, and `await Promise.all(paths.map((p) => res.revalidate(p)))`.

- [ ] **Step 4: Run tests and type-check**

Run: `bun test tests/blog-write.test.ts` and `bun run --cwd apps/next type-check`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add apps/next/src/pages/api/blog/editor-access.ts apps/next/src/pages/api/blog/categories.ts apps/next/src/pages/api/blog/posts.ts tests/blog-write.test.ts
git commit -m "feat(blog): add authenticated blog editor API routes with instant ISR revalidation"
```

---

### Task 4: Split-Screen Quick Note Editor Modal & `/blog` / `/blog/[slug]` UI Integration

**Files:**
- Create: `apps/next/src/modules/blog/BlogQuickEditorModal.tsx`
- Modify: `apps/next/src/modules/blog/BlogCatalogApp.tsx`
- Modify: `apps/next/src/modules/blog/BlogPostApp.tsx`
- Modify: `apps/next/src/pages/blog/[slug].tsx`

**Interfaces:**
- Consumes: `/api/blog/editor-access`, `/api/blog/categories`, `/api/blog/posts`, `MarkdownGuideRenderer` from `../health/MarkdownGuideRenderer`.
- Produces:
  - `BlogQuickEditorModal` (`isOpen`, `onClose`, `initialPost?`, `onSaved: (result: { id: string; slug: string }) => void`).
  - `+ Quick Note` button on `/blog` when `canEdit && writeConfigured`.
  - `Edit` + `Delete` (with Chakra `AlertDialog` confirmation) on `/blog/[slug]` for `markdown` posts when `canEdit && writeConfigured`, and `Open in Studio` for `portableText` posts.

- [ ] **Step 1: Build `BlogQuickEditorModal.tsx`**

Full-screen Chakra `Modal` (`size="full"`):
- Top bar: Title input (`autoFocus` on new post), Category select + inline `+` category creator popover, **Options** popover (`Slug`, `Excerpt`, `Tags`, `Featured`), local draft badge, `Save (Ctrl+S)` button.
- Quick Markdown toolbar inserting snippets at cursor (`H2`, `H3`, `Bold`, `Italic`, `Code`, `Math $$`, `Table`, `Checklist`, `Callout`, `Import .md` file button).
- Split layout (`base`: Write/Preview tabs; `lg+`: 50/50 split):
  - Left: drag-and-drop `.md` support + monospace `<Textarea>` with `Tab` → 2 spaces, `Ctrl+S`/`Cmd+S` save shortcut, `localStorage` draft persistence (`pno:blog-draft:${initialPost?.id ?? "new"}`) cleared on successful save.
  - Right: `<MarkdownGuideRenderer markdown={markdownContent} />` live preview.

- [ ] **Step 2: Wire `+ Quick Note` in `BlogCatalogApp.tsx` and `Edit` / `Delete` in `BlogPostApp.tsx` & `pages/blog/[slug].tsx`**

- Fetch `/api/blog/editor-access` once on mount in `BlogCatalogApp` & `BlogPostApp` (ignoring abort/errors gracefully).
- `BlogCatalogApp`: render `+ Quick Note` button when `canEdit && writeConfigured`; on save navigate to `/blog/${saved.slug}`.
- `pages/blog/[slug].tsx`: pass `studioUrl={studioUrl}` into `<BlogPostApp>`.
- `BlogPostApp`: render `Edit` & `Delete` (`AlertDialog`) for `post.format === "markdown"` when `canEdit && writeConfigured` (on save, `router.replace(router.asPath)` or `/blog/${saved.slug}` to display updated ISR content immediately; on delete, navigate to `/blog`), and `Open in Studio` for `portableText` posts when `studioUrl` is set.

- [ ] **Step 3: Run tests, type-check, and ESLint**

Run:
- `bun test tests/blog-*.test.ts`
- `bun run --cwd apps/next type-check`
- `bunx --cwd apps/next eslint src/modules/blog/BlogQuickEditorModal.tsx src/modules/blog/BlogCatalogApp.tsx src/modules/blog/BlogPostApp.tsx src/pages/blog/[slug].tsx src/modules/blog/auth.ts src/modules/blog/write.ts src/pages/api/blog/editor-access.ts src/pages/api/blog/categories.ts src/pages/api/blog/posts.ts src/pages/_document.tsx`
Expected: All pass with 0 errors.

- [ ] **Step 4: Commit**

```bash
git add apps/next/src/modules/blog/BlogQuickEditorModal.tsx apps/next/src/modules/blog/BlogCatalogApp.tsx apps/next/src/modules/blog/BlogPostApp.tsx apps/next/src/pages/blog/[slug].tsx
git commit -m "feat(blog): add inline split-screen quick note editor with live preview"
```

---

### Task 5: Provision Sanity Write Token, Full Verification, Push & Production Deploy

**Files:**
- Local gitignored `.env` and `apps/next/.env` (updated via script, never committed)

- [ ] **Step 1: Provision `SANITY_API_WRITE_TOKEN` (`editor` role) on Sanity & Vercel**

Create Sanity token `"pno-web-editor"` (`--role=editor`), add `SANITY_API_WRITE_TOKEN` to Vercel (`production,preview` via stdin `--sensitive --force --yes`) and local `.env` / `apps/next/.env` without ever printing the secret.

- [ ] **Step 2: Run full test suite, type-check, and production build**

Run:
1. `bun test`
2. `bun run --cwd apps/next type-check`
3. `bun run --cwd apps/next build`
Expected: All tests pass, `tsc --noEmit` exits 0, `next build` succeeds cleanly.

- [ ] **Step 3: Push `main` to GitHub and deploy to Vercel Production**

Run:
1. `git -c http.sslBackend=openssl push origin main`
2. `vercel deploy --prod --yes`
Expected: `main` pushed cleanly and Vercel production reports `readyState: READY` on `https://pno-app.vercel.app`.
