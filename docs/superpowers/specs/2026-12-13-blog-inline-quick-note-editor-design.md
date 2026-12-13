# Design Specification: Inline Quick Note & Split-Screen Markdown Editor for PNO Blog

**Date:** 2026-12-13  
**Topic:** In-App Split-Screen Markdown Editor (`+ Quick Note`, `Edit`, `Delete`) with Live Preview, Auto-Metadata, and Sanity Write API  
**Status:** Ready for Review  

---

## 1. Executive Summary

While Sanity Studio (`https://pno-blog.sanity.studio/`) works well for structured CMS management, leaving PNO to open an external Studio form for quick note-taking or small edits creates unnecessary friction.

This design adds an **in-app Split-Screen Markdown Editor** directly inside `/blog` (`+ Quick Note`) and `/blog/[slug]` (`Edit` and `Delete`) for authorized editors:
- **Zero-friction authoring**: Only Title and Markdown body are required. `slug`, `excerpt`, and default `Notes` category are auto-generated if omitted; drafts auto-save locally to `localStorage`; `Ctrl+S` / `Cmd+S` publishes immediately.
- **WYSIWYG confidence via Live Preview**: Left pane offers a fast monospace Markdown editor (with toolbar snippets for H2, H3, Bold, Code, Math `$$`, Table, Checklist, Callout, `.md` drag-and-drop/file picker, and `Tab` indentation), while the right pane renders live using `MarkdownGuideRenderer`.
- **Secure server-side persistence & instant refresh**: Authenticated Next.js API routes (`POST`/`PATCH`/`DELETE /api/blog/posts`, `GET`/`POST /api/blog/categories`, `GET /api/blog/editor-access`) enforce `canEditBlog(email)`, write to Sanity using server-only `SANITY_API_WRITE_TOKEN`, and call `res.revalidate` immediately before returning.

---

## 2. Authorization & Environment Variables

### 2.1 Environment Variables (`packages/env/server/server.mjs` & `turbo.json`)

All new variables are `.optional()` so builds without write credentials still succeed:
- `SANITY_API_WRITE_TOKEN` (`z.string().optional()`): Sanity `editor` API token used strictly on the server for creating/updating/deleting posts and categories.
- `BLOG_EDITOR_EMAILS` (`z.string().optional()`): Comma-separated list of authorized editor email addresses (case-insensitive).

### 2.2 Editor Access Check (`apps/next/src/modules/blog/auth.ts`)

`canEditBlog(email?: string | null): boolean`:
1. Normalizes `email` (`trim().toLowerCase()`). Returns `false` if missing.
2. Parses `process.env.BLOG_EDITOR_EMAILS`:
   - If non-empty, returns `true` iff `normalized` is in that set.
   - If empty/unset, falls back to the workspace primary owner email (`tuantrung0705@gmail.com`, matching `DEFAULT_OWNER_FALLBACK_EMAIL` in `packages/auth/allowlist.ts`).

To preserve ISR speed on `/blog` and `/blog/[slug]` without exposing editor emails in static HTML or client JS:
- Client components fetch `GET /api/blog/editor-access` (which reads the NextAuth server session via `getServerAuthSession` and returns `{ canEdit: boolean, writeConfigured: boolean }`).
- Only when `canEdit && writeConfigured` are true do `+ Quick Note`, `Edit`, and `Delete` controls appear (if `canEdit && !writeConfigured`, a subtle tooltip/notice explains `SANITY_API_WRITE_TOKEN` is missing; if `!canEdit`, no edit controls render).

---

## 3. Server API Endpoints (`apps/next/src/pages/api/blog/`)

All mutating endpoints check `getServerAuthSession({ req, res })`:
- `401` if unauthenticated.
- `403` if `!canEditBlog(session.user?.email)`.
- `500` if `SANITY_API_WRITE_TOKEN` or `NEXT_PUBLIC_SANITY_PROJECT_ID` is not configured.

### 3.1 `GET /api/blog/editor-access`

- Requires GET (`405` otherwise).
- Reads `getServerAuthSession({ req, res })`, computes `canEdit = Boolean(session?.user?.email && canEditBlog(session.user.email))`, and returns `{ canEdit, writeConfigured: isSanityWriteConfigured() }`.

### 3.2 `GET / POST /api/blog/categories`

- `GET`: Authenticated users fetch `{ categories: Array<{ id, title, slug, color }> }` directly from Sanity (`useCdn: false`) ordered by `title asc`.
- `POST`: Editor-gated (`canEditBlog`). Creates a new category (`title`, auto-slugified `slug`, optional `color` defaulting to `"blue"`), returning `{ category }` (`201`) or reusing an existing category with matching slug (`200`).

### 3.3 `POST / PATCH / DELETE /api/blog/posts`

Helper logic lives in a pure, unit-testable module `apps/next/src/modules/blog/write.ts`:
- `deriveSlugFromTitle(title: string): string` — normalizes Unicode/Vietnamese diacritics (`NFD` + strip combining marks + replace `đ`/`Đ` -> `d`), lowercases, replaces non-alphanumerics with `-`, falls back to `"note"` if empty.
- `ensureUniqueSlug(baseSlug: string, existingSlugs: Set<string>): string` — appends `-2`, `-3`, ... on collision.
- `deriveExcerptFromMarkdown(markdown: string, maxLength = 220): string` — strips headings, code fences, math blocks, markdown formatting tokens (`*`, `_`, `` ` ``, `|`, `>`), and returns the first clean 1–2 sentences (fallback: title if empty).
- **Default `"Notes"` category**: When `POST` omits `categoryId`, `write.ts` looks up category slug `"notes"` (or creates `category-notes` with `title: "Notes"`, `color: "teal"`) and attaches its reference.
- **`POST` (Create Markdown Post)**:
  - Validates non-empty `title` and `markdownContent`.
  - Resolves unique valid slug (`isValidBlogSlug`), auto-generates `excerpt` if blank, sets `contentFormat: "markdown"`, `publishedAt: now`, `updatedAt: now`, `featured`, `tags`.
  - Creates document in Sanity (`useCdn: false`), immediately calls `res.revalidate("/blog")` and `res.revalidate("/blog/" + slug)`, returns `201` with `{ id, slug }`.
- **`PATCH` (Update Post)**:
  - Requires `id` (non-empty Sanity document ID) plus `title` and `markdownContent`.
  - Validates existing document exists in Sanity (`404` if missing), refuses accidental overwrite if existing post has `contentFormat !== "markdown"` and `body` Portable Text unless explicitly intended (here: refuses Portable Text downgrade with `400` unless `allowConvertToMarkdown: true`, preserving Health Master Guide integrity).
  - Resolves slug change safely (validates `isValidBlogSlug` and uniqueness excluding current `id`), updates `title`, `slug`, `excerpt` (auto-derived if empty), `markdownContent`, `contentFormat: "markdown"`, `category`, `tags`, `featured`, `updatedAt: now`.
  - Revalidates `/blog`, `/blog/${newSlug}`, and `/blog/${oldSlug}` (if slug changed), returns `200` with `{ id, slug }`.
- **`DELETE` (Delete Post)**:
  - Requires `id` in JSON body or query. Fetches existing slug first (`404` if missing), deletes document from Sanity (and draft `drafts.${id}` if any), revalidates `/blog` and `/blog/${slug}`, returns `200` with `{ deleted: true, id, slug }`.

---

## 4. Inline Split-Screen Editor UI (`apps/next/src/modules/blog/BlogQuickEditorModal.tsx`)

### 4.1 Entry Points

- **`BlogCatalogApp.tsx` (`/blog`)**:
  - Shows a primary **`+ Quick Note`** button (`colorScheme="blue"`) next to (or replacing prominence over) `"Open Studio"` when `canEdit && writeConfigured`.
  - On successful save, navigates directly to `/blog/${savedSlug}` (or refreshes `/blog`).
- **`BlogPostApp.tsx` (`/blog/[slug]`)**:
  - When `canEdit && writeConfigured` and `post.format === "markdown"`: shows **`Edit`** button (opens `BlogQuickEditorModal` prefilled with `post`) and **`Delete`** button (opens Chakra `AlertDialog` confirmation before calling `DELETE /api/blog/posts` and redirecting to `/blog`).
  - When `post.format === "portableText"`: keeps `"Open in Studio"` link if `studioUrl` is set (preventing accidental loss of rich Portable Text blocks/images).

### 4.2 Split-Screen Modal UX

- Full-screen / near-full-screen Chakra `Modal` (`size="full"`).
- **Top Header Bar**:
  - Editable `Title` input (auto-focused on new Quick Note).
  - Compact `Category` selector + inline `+` button to create a new category on the fly.
  - **More Options** popover (`Slug` optional auto-preview, `Excerpt` optional, `Tags` comma-separated, `Featured` switch).
  - Local draft status badge (`Draft saved` / `Unsaved`) + **`Save (Ctrl+S)`** button with loading state and error toast.
- **Markdown Quick Toolbar**:
  - One-click snippet buttons inserting at cursor position: `H2`, `H3`, `Bold`, `Italic`, `Code`, `Math $$`, `Table`, `Checklist`, `Callout`, and **`Import .md`** file button.
  - Drag-and-drop `.md` / `.markdown` / `.txt` directly onto the textarea to load file contents.
  - `Tab` key inserts 2 spaces instead of jumping focus; `Ctrl+S` / `Cmd+S` triggers save.
- **Split View (Desktop `lg+`) / Tab Switcher (Mobile)**:
  - **Left Pane**: Monospace `<Textarea>` synced with `localStorage` draft key (`pno:blog-draft:${post?.id ?? "new"}`), cleared upon successful save.
  - **Right Pane**: Live `<MarkdownGuideRenderer markdown={markdownContent} />` inside a scrollable paper card matching `/blog/[slug]` typography, tables, code blocks, and math formulas.

### 4.3 Fix Sticky Table of Contents (`_document.tsx` & `BlogPostApp.tsx`)

- In `apps/next/src/pages/_document.tsx`, replace `overflow-x-hidden` on `<body>` with `overflow-x-clip` (matching `html { overflow-x: clip; }` in `globals.css`) so CSS `position: sticky` is not broken by an ancestor scroll container.
- In `apps/next/src/modules/blog/BlogPostApp.tsx`, adjust the desktop sticky TOC offset from `top="92px"` / `maxH="calc(100vh - 112px)"` to `top="20px"` / `maxH="calc(100vh - 40px)"` (since `Navbar` scrolls with the page rather than staying fixed).

---

## 5. Testing & Verification

- **Unit tests (`bun test`)**:
  - `tests/blog-auth.test.ts`: `canEditBlog` with custom `BLOG_EDITOR_EMAILS` list, case/whitespace normalization, fallback to owner email when unset.
  - `tests/blog-write.test.ts`: `deriveSlugFromTitle` (Vietnamese diacritics, punctuation, empty fallback), `ensureUniqueSlug` (`-2`, `-3`), `deriveExcerptFromMarkdown` (strips markdown syntax cleanly, truncates cleanly), and `/api/blog/posts` handler validation (`401` unauth, `403` non-editor, `400` invalid slug/Portable Text guard, `POST` / `PATCH` / `DELETE` Sanity mutations + `res.revalidate` calls via mock client).
- **Static & Build checks**:
  - `bun run --cwd apps/next type-check`, ESLint on modified files, `bun test`, and `bun run --cwd apps/next build`.
