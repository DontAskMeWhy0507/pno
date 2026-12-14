import { type SanityClient, createClient } from "@sanity/client";

import { isValidBlogSlug } from "./utils";

const SANITY_API_VERSION = "2024-12-01";
const DEFAULT_DATASET = "production";
const DEFAULT_NOTES_CATEGORY_ID = "category-notes";

export interface BlogCategoryItem {
  id: string;
  title: string;
  slug: string;
  color: string;
}

export interface SanityWriteClient {
  fetch<R = unknown>(
    query: string,
    params?: Record<string, unknown>,
  ): Promise<R>;
  create<R = Record<string, unknown>>(
    document: Record<string, unknown>,
  ): Promise<R>;
  createIfNotExists<R = Record<string, unknown>>(
    document: Record<string, unknown>,
  ): Promise<R>;
  patch(id: string): {
    set(data: Record<string, unknown>): {
      commit(): Promise<unknown>;
    };
    unset(keys: string[]): {
      commit(): Promise<unknown>;
    };
  };
  delete(id: string): Promise<unknown>;
  assets?: {
    upload(
      assetType: "image",
      body: Buffer,
      options?: { filename?: string; contentType?: string },
    ): Promise<{ _id: string; url: string }>;
  };
}

export class BlogWriteError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "BlogWriteError";
    this.statusCode = statusCode;
  }
}

export function deriveSlugFromTitle(title: string): string {
  const normalized = title
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)
    .replace(/-+$/g, "");

  return normalized || "note";
}

export function ensureUniqueSlug(
  baseSlug: string,
  existingSlugs: Set<string>,
): string {
  const cleanBase = isValidBlogSlug(baseSlug)
    ? baseSlug
    : deriveSlugFromTitle(baseSlug);

  if (!existingSlugs.has(cleanBase)) {
    return cleanBase;
  }

  let suffix = 2;
  while (existingSlugs.has(`${cleanBase}-${suffix}`)) {
    suffix += 1;
  }
  return `${cleanBase}-${suffix}`;
}

export function deriveExcerptFromMarkdown(
  markdown: string,
  maxLength = 220,
): string {
  const lines = markdown.split(/\r?\n/);
  const cleanLines: string[] = [];
  let inFence = false;
  let inMathBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (trimmed.startsWith("$$")) {
      if (!(trimmed.endsWith("$$") && trimmed.length > 4)) {
        inMathBlock = !inMathBlock;
      }
      continue;
    }
    if (inMathBlock) continue;

    if (
      !trimmed ||
      /^#{1,6}\s+/.test(trimmed) ||
      /^---+$/.test(trimmed) ||
      trimmed.startsWith(">") ||
      /^\|[\s:|-]+\|?$/.test(trimmed)
    ) {
      continue;
    }

    const plain = trimmed
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\|/g, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/_([^_]+)_/g, "$1")
      .replace(/\$([^$]+)\$/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

    if (plain) {
      cleanLines.push(plain);
    }
    if (cleanLines.join(" ").length >= maxLength) {
      break;
    }
  }

  const joined = cleanLines.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  if (joined.length <= maxLength) return joined;
  return `${joined.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

let cachedWriteClientKey: string | null = null;
let cachedWriteClient: SanityClient | null = null;

export function getSanityWriteClient(): SanityClient | null {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID?.trim() ?? "";
  const token = process.env.SANITY_API_WRITE_TOKEN?.trim() ?? "";
  if (!projectId || !token) {
    return null;
  }

  const dataset =
    (process.env.NEXT_PUBLIC_SANITY_DATASET || DEFAULT_DATASET).trim() ||
    DEFAULT_DATASET;

  const key = `${projectId}:${dataset}:${token}`;
  if (cachedWriteClient && cachedWriteClientKey === key) {
    return cachedWriteClient;
  }

  cachedWriteClient = createClient({
    projectId,
    dataset,
    apiVersion: SANITY_API_VERSION,
    useCdn: false,
    token,
  });
  cachedWriteClientKey = key;
  return cachedWriteClient;
}

function requireWriteClient(
  clientOverride?: SanityWriteClient,
): SanityWriteClient {
  const client = clientOverride ?? getSanityWriteClient();
  if (!client) {
    throw new BlogWriteError(
      "Sanity write credentials are not configured on this server.",
      500,
    );
  }
  return client;
}

function normalizeTagsList(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

export async function listSanityCategories(
  clientOverride?: SanityWriteClient,
): Promise<BlogCategoryItem[]> {
  const client = requireWriteClient(clientOverride);
  const rows = await client.fetch<
    Array<{ _id: string; title: string; slug: string; color?: string | null }>
  >(
    '*[_type == "category" && !(_id in path("drafts.**")) && defined(slug.current)] | order(title asc) { _id, title, "slug": slug.current, color }',
  );
  return (rows ?? []).map((row) => ({
    id: row._id,
    title: row.title,
    slug: row.slug,
    color: row.color || "blue",
  }));
}

export async function createOrGetSanityCategory(
  input: { title: string; color?: string },
  clientOverride?: SanityWriteClient,
): Promise<{ category: BlogCategoryItem; created: boolean }> {
  const client = requireWriteClient(clientOverride);
  const title = input.title?.trim() ?? "";
  if (title.length < 2) {
    throw new BlogWriteError(
      "Category title must be at least 2 characters.",
      400,
    );
  }

  const slug = deriveSlugFromTitle(title);
  const existing = await client.fetch<{
    _id: string;
    title: string;
    slug: string;
    color?: string | null;
  } | null>(
    '*[_type == "category" && !(_id in path("drafts.**")) && slug.current == $slug][0]{ _id, title, "slug": slug.current, color }',
    { slug },
  );

  if (existing) {
    return {
      category: {
        id: existing._id,
        title: existing.title,
        slug: existing.slug,
        color: existing.color || "blue",
      },
      created: false,
    };
  }

  const color = input.color?.trim() || "blue";
  const created = await client.create<{
    _id: string;
    title: string;
    color?: string | null;
  }>({
    _type: "category",
    title,
    slug: { _type: "slug", current: slug },
    color,
  });

  return {
    category: {
      id: created._id,
      title: created.title,
      slug,
      color: created.color || color,
    },
    created: true,
  };
}

export async function updateSanityCategory(
  input: { id: string; title: string; color?: string },
  clientOverride?: SanityWriteClient,
): Promise<BlogCategoryItem> {
  const client = requireWriteClient(clientOverride);
  const id = input.id?.trim() ?? "";
  const title = input.title?.trim() ?? "";
  if (!id) {
    throw new BlogWriteError("Category id is required.", 400);
  }
  if (title.length < 2) {
    throw new BlogWriteError(
      "Category title must be at least 2 characters.",
      400,
    );
  }

  const existing = await client.fetch<{
    _id: string;
    color?: string | null;
  } | null>('*[_type == "category" && _id == $id][0]{ _id, color }', { id });
  if (!existing?._id) {
    throw new BlogWriteError("Category not found.", 404);
  }

  const slug = deriveSlugFromTitle(title);
  const color = input.color?.trim() || existing.color || "blue";

  await client
    .patch(id)
    .set({
      title,
      slug: { _type: "slug", current: slug },
      color,
    })
    .commit();

  return { id, title, slug, color };
}

export async function deleteSanityCategory(
  id: string,
  clientOverride?: SanityWriteClient,
): Promise<{ id: string }> {
  const client = requireWriteClient(clientOverride);
  const cleanId = id?.trim() ?? "";
  if (!cleanId) {
    throw new BlogWriteError("Category id is required.", 400);
  }

  const existing = await client.fetch<{ _id: string } | null>(
    '*[_type == "category" && _id == $id][0]{ _id }',
    { id: cleanId },
  );
  if (!existing?._id) {
    throw new BlogWriteError("Category not found.", 404);
  }

  const usedCount = await client.fetch<number>(
    'count(*[_type == "post" && category._ref == $id])',
    { id: cleanId },
  );
  if (typeof usedCount === "number" && usedCount > 0) {
    throw new BlogWriteError(
      "Cannot delete a category that is still used by posts.",
      400,
    );
  }

  await client.delete(cleanId);
  try {
    await client.delete(`drafts.${cleanId}`);
  } catch {
    // Ignore missing draft document
  }

  return { id: cleanId };
}

async function assertCategoryExists(
  client: SanityWriteClient,
  categoryId: string,
): Promise<string> {
  const cleanId = categoryId.trim();
  const existing = await client.fetch<{ _id: string } | null>(
    '*[_type == "category" && !(_id in path("drafts.**")) && _id == $id][0]{ _id }',
    { id: cleanId },
  );
  if (!existing?._id) {
    throw new BlogWriteError("Selected category does not exist.", 400);
  }
  return existing._id;
}

async function resolveDefaultNotesCategoryId(
  client: SanityWriteClient,
): Promise<string> {
  const existing = await client.fetch<{ _id: string } | null>(
    '*[_type == "category" && !(_id in path("drafts.**")) && slug.current == "notes"][0]{ _id }',
  );
  if (existing?._id) {
    return existing._id;
  }

  const created = await client.createIfNotExists<{ _id: string }>({
    _id: DEFAULT_NOTES_CATEGORY_ID,
    _type: "category",
    title: "Notes",
    slug: { _type: "slug", current: "notes" },
    color: "teal",
    description: "Quick notes and study memos.",
  });
  return created._id || DEFAULT_NOTES_CATEGORY_ID;
}

export interface CreateBlogPostInput {
  title: string;
  markdownContent: string;
  slug?: string;
  excerpt?: string;
  categoryId?: string;
  coverImageAssetId?: string | null;
  tags?: string[];
  featured?: boolean;
}

export async function createBlogPost(
  input: CreateBlogPostInput,
  clientOverride?: SanityWriteClient,
): Promise<{ id: string; slug: string }> {
  const client = requireWriteClient(clientOverride);
  const title = input.title?.trim() ?? "";
  const markdownContent = input.markdownContent?.replace(/\r\n/g, "\n") ?? "";

  if (title.length < 3 || title.length > 200) {
    throw new BlogWriteError(
      "Title must be between 3 and 200 characters.",
      400,
    );
  }
  if (!markdownContent.trim()) {
    throw new BlogWriteError("Markdown content cannot be empty.", 400);
  }

  const requestedSlug = input.slug?.trim();
  if (requestedSlug && !isValidBlogSlug(requestedSlug)) {
    throw new BlogWriteError(
      "Slug must contain only lowercase letters, numbers, and hyphens.",
      400,
    );
  }

  const existingSlugsRaw = await client.fetch<string[]>(
    '*[_type == "post" && defined(slug.current)].slug.current',
  );
  const existingSlugs = new Set(
    (existingSlugsRaw ?? []).filter((s): s is string => typeof s === "string"),
  );
  const baseSlug = requestedSlug || deriveSlugFromTitle(title);
  const slug = ensureUniqueSlug(baseSlug, existingSlugs);

  const excerpt =
    input.excerpt?.trim() ||
    deriveExcerptFromMarkdown(markdownContent) ||
    title;

  const categoryId = input.categoryId?.trim()
    ? await assertCategoryExists(client, input.categoryId)
    : await resolveDefaultNotesCategoryId(client);

  const now = new Date().toISOString();
  const coverImageAssetId =
    typeof input.coverImageAssetId === "string"
      ? input.coverImageAssetId.trim()
      : "";
  const created = await client.create<{ _id: string }>({
    _type: "post",
    title,
    slug: { _type: "slug", current: slug },
    excerpt: excerpt.slice(0, 600),
    category: { _type: "reference", _ref: categoryId },
    ...(coverImageAssetId
      ? {
          coverImage: {
            _type: "image",
            asset: { _type: "reference", _ref: coverImageAssetId },
          },
        }
      : {}),
    tags: normalizeTagsList(input.tags),
    publishedAt: now,
    updatedAt: now,
    featured: Boolean(input.featured),
    showHealthVisuals: false,
    contentFormat: "markdown",
    markdownContent,
  });

  return { id: created._id, slug };
}

export interface UpdateBlogPostInput {
  id: string;
  title: string;
  markdownContent: string;
  slug?: string;
  excerpt?: string;
  categoryId?: string;
  coverImageAssetId?: string | null;
  tags?: string[];
  featured?: boolean;
  allowConvertToMarkdown?: boolean;
}

export async function updateBlogPost(
  input: UpdateBlogPostInput,
  clientOverride?: SanityWriteClient,
): Promise<{ id: string; slug: string; previousSlug: string }> {
  const client = requireWriteClient(clientOverride);
  const id = input.id?.trim() ?? "";
  const title = input.title?.trim() ?? "";
  const markdownContent = input.markdownContent?.replace(/\r\n/g, "\n") ?? "";

  if (!id) {
    throw new BlogWriteError("Post id is required.", 400);
  }
  if (title.length < 3 || title.length > 200) {
    throw new BlogWriteError(
      "Title must be between 3 and 200 characters.",
      400,
    );
  }
  if (!markdownContent.trim()) {
    throw new BlogWriteError("Markdown content cannot be empty.", 400);
  }

  const existing = await client.fetch<{
    _id: string;
    slug?: string | null;
    contentFormat?: string | null;
    markdownContent?: string | null;
    body?: unknown[] | null;
    excerpt?: string | null;
  } | null>(
    '*[_type == "post" && _id == $id][0]{ _id, "slug": slug.current, contentFormat, markdownContent, body, excerpt }',
    { id },
  );

  if (!existing) {
    throw new BlogWriteError("Post not found.", 404);
  }

  const isLegacyPortableText =
    existing.contentFormat === "portableText" ||
    (!existing.contentFormat &&
      !existing.markdownContent &&
      Array.isArray(existing.body) &&
      existing.body.length > 0);

  if (isLegacyPortableText && !input.allowConvertToMarkdown) {
    throw new BlogWriteError(
      "This post uses Portable Text blocks. Edit it in Sanity Studio or pass allowConvertToMarkdown.",
      400,
    );
  }

  const previousSlug = existing.slug || deriveSlugFromTitle(title);
  const requestedSlug = input.slug?.trim();
  if (requestedSlug && !isValidBlogSlug(requestedSlug)) {
    throw new BlogWriteError(
      "Slug must contain only lowercase letters, numbers, and hyphens.",
      400,
    );
  }

  const otherSlugsRaw = await client.fetch<string[]>(
    '*[_type == "post" && _id != $excludeId && defined(slug.current)].slug.current',
    { excludeId: id },
  );
  const otherSlugs = new Set(
    (otherSlugsRaw ?? []).filter((s): s is string => typeof s === "string"),
  );
  const nextSlug = ensureUniqueSlug(requestedSlug || previousSlug, otherSlugs);

  const excerpt =
    input.excerpt?.trim() ||
    deriveExcerptFromMarkdown(markdownContent) ||
    existing.excerpt ||
    title;

  const setPayload: Record<string, unknown> = {
    title,
    slug: { _type: "slug", current: nextSlug },
    excerpt: excerpt.slice(0, 600),
    contentFormat: "markdown",
    markdownContent,
    updatedAt: new Date().toISOString(),
  };

  if (input.categoryId !== undefined) {
    const resolvedCategoryId = input.categoryId.trim()
      ? await assertCategoryExists(client, input.categoryId)
      : await resolveDefaultNotesCategoryId(client);
    setPayload.category = {
      _type: "reference",
      _ref: resolvedCategoryId,
    };
  }
  if (
    typeof input.coverImageAssetId === "string" &&
    input.coverImageAssetId.trim()
  ) {
    setPayload.coverImage = {
      _type: "image",
      asset: { _type: "reference", _ref: input.coverImageAssetId.trim() },
    };
  }
  if (input.tags !== undefined) {
    setPayload.tags = normalizeTagsList(input.tags);
  }
  if (input.featured !== undefined) {
    setPayload.featured = Boolean(input.featured);
  }

  await client.patch(id).set(setPayload).commit();
  if (input.coverImageAssetId === null) {
    await client.patch(id).unset(["coverImage"]).commit();
  }

  return { id, slug: nextSlug, previousSlug };
}

export async function deleteBlogPost(
  id: string,
  clientOverride?: SanityWriteClient,
): Promise<{ id: string; slug: string | null }> {
  const client = requireWriteClient(clientOverride);
  const cleanId = id.trim();
  if (!cleanId) {
    throw new BlogWriteError("Post id is required.", 400);
  }

  const existing = await client.fetch<{
    _id: string;
    slug?: string | null;
  } | null>(
    '*[_type == "post" && _id == $id][0]{ _id, "slug": slug.current }',
    {
      id: cleanId,
    },
  );

  if (!existing) {
    throw new BlogWriteError("Post not found.", 404);
  }

  await client.delete(cleanId);
  try {
    await client.delete(`drafts.${cleanId}`);
  } catch {
    // Ignore missing draft document
  }

  return { id: cleanId, slug: existing.slug ?? null };
}
