import { prisma } from "@pno/prisma";

import type { BlogTocItem } from "./types";
import {
  estimateReadingTimeMinutes,
  extractTocFromMarkdown,
  isValidBlogSlug,
  resolveCategoryColorScheme,
} from "./utils";
import {
  deriveExcerptFromMarkdown,
  deriveSlugFromTitle,
  ensureUniqueSlug,
} from "./write";

export interface JournalCategoryDto {
  id: string;
  title: string;
  slug: string;
  color: string;
  noteCount?: number;
}

export interface JournalNoteSummary {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  coverImageUrl: string | null;
  category: JournalCategoryDto | null;
  tags: string[];
  pinned: boolean;
  showHealthVisuals: boolean;
  readingTimeMinutes: number;
  createdAt: string;
  updatedAt: string;
}

export interface JournalNoteDetail extends JournalNoteSummary {
  markdownContent: string;
  toc: BlogTocItem[];
}

export class JournalError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "JournalError";
    this.statusCode = statusCode;
  }
}

export function deriveJournalTitleFromMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const stripped = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>\s*(?:\[![A-Z]+\]\s*)?/, "")
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*_~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped) {
      return stripped.slice(0, 200);
    }
  }
  return "Untitled";
}

export function normalizeJournalTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of tags) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed.slice(0, 60));
  }
  return out.slice(0, 20);
}

export function sanitizeCoverImageUrl(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    return trimmed.slice(0, 1024);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed.slice(0, 1024);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseTagsJson(value: unknown): string[] {
  return normalizeJournalTags(value);
}

type RawCategory = {
  id: string;
  title: string;
  slug: string;
  color: string;
};

type RawNote = {
  id: string;
  title: string;
  slug: string;
  markdownContent: string;
  excerpt: string | null;
  coverImageUrl: string | null;
  tags: unknown;
  pinned: boolean;
  showHealthVisuals: boolean;
  createdAt: Date;
  updatedAt: Date;
  category: RawCategory | null;
};

function mapCategory(cat: RawCategory | null): JournalCategoryDto | null {
  if (!cat) return null;
  return {
    id: cat.id,
    title: cat.title,
    slug: cat.slug,
    color: resolveCategoryColorScheme(cat.color),
  };
}

function mapNoteSummary(note: RawNote): JournalNoteSummary {
  return {
    id: note.id,
    title: note.title,
    slug: note.slug,
    excerpt: note.excerpt ?? deriveExcerptFromMarkdown(note.markdownContent),
    coverImageUrl: note.coverImageUrl ?? null,
    category: mapCategory(note.category),
    tags: parseTagsJson(note.tags),
    pinned: note.pinned,
    showHealthVisuals: note.showHealthVisuals,
    readingTimeMinutes: estimateReadingTimeMinutes(note.markdownContent),
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
  };
}

function mapNoteDetail(note: RawNote): JournalNoteDetail {
  return {
    ...mapNoteSummary(note),
    markdownContent: note.markdownContent,
    toc: extractTocFromMarkdown(note.markdownContent),
  };
}

const NOTE_SELECT = {
  id: true,
  title: true,
  slug: true,
  markdownContent: true,
  excerpt: true,
  coverImageUrl: true,
  tags: true,
  pinned: true,
  showHealthVisuals: true,
  createdAt: true,
  updatedAt: true,
  category: {
    select: {
      id: true,
      title: true,
      slug: true,
      color: true,
    },
  },
} as const;

async function resolveUniqueUserSlug(
  userId: string,
  desiredBase: string,
  excludeId?: string,
): Promise<string> {
  const rows = await prisma.journalNote.findMany({
    where: {
      userId,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { slug: true },
  });
  const existing = new Set(rows.map((r) => r.slug));
  const cleanBase = isValidBlogSlug(desiredBase)
    ? desiredBase
    : deriveSlugFromTitle(desiredBase);
  return ensureUniqueSlug(cleanBase || "note", existing);
}

async function assertUserCategory(
  userId: string,
  categoryId: string,
): Promise<string> {
  const cat = await prisma.journalCategory.findFirst({
    where: { id: categoryId, userId },
    select: { id: true },
  });
  if (!cat) {
    throw new JournalError("Selected category does not exist.", 400);
  }
  return cat.id;
}

export async function listJournalCategories(
  userId: string,
): Promise<JournalCategoryDto[]> {
  const rows = await prisma.journalCategory.findMany({
    where: { userId },
    orderBy: { title: "asc" },
    select: {
      id: true,
      title: true,
      slug: true,
      color: true,
      _count: { select: { notes: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    slug: r.slug,
    color: resolveCategoryColorScheme(r.color),
    noteCount: r._count.notes,
  }));
}

export async function listJournalWorkspace(userId: string): Promise<{
  notes: JournalNoteSummary[];
  categories: JournalCategoryDto[];
}> {
  const [notes, categories] = await Promise.all([
    prisma.journalNote.findMany({
      where: { userId },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      select: NOTE_SELECT,
    }),
    listJournalCategories(userId),
  ]);

  return {
    notes: notes.map(mapNoteSummary),
    categories,
  };
}

export async function getJournalNoteById(
  userId: string,
  id: string,
): Promise<JournalNoteDetail | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const note = await prisma.journalNote.findFirst({
    where: { id: cleanId, userId },
    select: NOTE_SELECT,
  });
  return note ? mapNoteDetail(note) : null;
}

export async function getJournalNoteBySlug(
  userId: string,
  slug: string,
): Promise<JournalNoteDetail | null> {
  const cleanSlug = slug.trim();
  if (!cleanSlug) return null;
  const note = await prisma.journalNote.findFirst({
    where: { slug: cleanSlug, userId },
    select: NOTE_SELECT,
  });
  return note ? mapNoteDetail(note) : null;
}

export interface CreateJournalNoteInput {
  title?: string;
  markdownContent?: string;
  slug?: string;
  excerpt?: string;
  categoryId?: string | null;
  coverImageUrl?: string | null;
  tags?: unknown;
  pinned?: boolean;
  showHealthVisuals?: boolean;
}

export async function createJournalNote(
  userId: string,
  input: CreateJournalNoteInput,
): Promise<JournalNoteDetail> {
  const markdownContent = (input.markdownContent ?? "").replace(/\r\n/g, "\n");
  const explicitTitle = input.title?.trim() ?? "";
  const title = (
    explicitTitle || deriveJournalTitleFromMarkdown(markdownContent)
  ).slice(0, 255);

  if (!markdownContent.trim() && !explicitTitle) {
    throw new JournalError("Note content cannot be empty.", 400);
  }

  const baseSlug = input.slug?.trim() || deriveSlugFromTitle(title);
  const slug = await resolveUniqueUserSlug(userId, baseSlug);

  let categoryId: string | null = null;
  if (typeof input.categoryId === "string" && input.categoryId.trim()) {
    categoryId = await assertUserCategory(userId, input.categoryId.trim());
  }

  const coverImageUrl = sanitizeCoverImageUrl(input.coverImageUrl) ?? null;
  const excerpt = (
    input.excerpt?.trim() ||
    deriveExcerptFromMarkdown(markdownContent) ||
    ""
  ).slice(0, 600);
  const tags = normalizeJournalTags(input.tags);

  const created = await prisma.journalNote.create({
    data: {
      userId,
      categoryId,
      title,
      slug,
      markdownContent,
      excerpt: excerpt || null,
      coverImageUrl,
      tags,
      pinned: Boolean(input.pinned),
      showHealthVisuals: Boolean(input.showHealthVisuals),
    },
    select: NOTE_SELECT,
  });

  return mapNoteDetail(created);
}

export interface UpdateJournalNoteInput {
  id: string;
  title?: string;
  markdownContent?: string;
  slug?: string;
  excerpt?: string | null;
  categoryId?: string | null;
  coverImageUrl?: string | null;
  tags?: unknown;
  pinned?: boolean;
}

export async function updateJournalNote(
  userId: string,
  input: UpdateJournalNoteInput,
): Promise<JournalNoteDetail> {
  const id = input.id?.trim() ?? "";
  if (!id) {
    throw new JournalError("Note id is required.", 400);
  }

  const existing = await prisma.journalNote.findFirst({
    where: { id, userId },
    select: {
      id: true,
      title: true,
      slug: true,
      markdownContent: true,
    },
  });
  if (!existing) {
    throw new JournalError("Note not found.", 404);
  }

  const data: Record<string, unknown> = {};

  const nextMarkdown =
    input.markdownContent !== undefined
      ? input.markdownContent.replace(/\r\n/g, "\n")
      : existing.markdownContent;

  if (input.markdownContent !== undefined) {
    data.markdownContent = nextMarkdown;
    if (input.excerpt === undefined) {
      data.excerpt = deriveExcerptFromMarkdown(nextMarkdown).slice(0, 600) || null;
    }
  }

  if (input.title !== undefined) {
    const cleanTitle = input.title.trim();
    data.title = (cleanTitle || deriveJournalTitleFromMarkdown(nextMarkdown)).slice(
      0,
      255,
    );
  }

  if (input.excerpt !== undefined) {
    data.excerpt =
      input.excerpt === null
        ? deriveExcerptFromMarkdown(nextMarkdown).slice(0, 600) || null
        : input.excerpt.trim().slice(0, 600) || null;
  }

  if (input.slug !== undefined) {
    const requested = input.slug.trim();
    if (requested) {
      if (!isValidBlogSlug(requested)) {
        throw new JournalError(
          "Slug must contain only lowercase letters, numbers, and hyphens.",
          400,
        );
      }
      data.slug = await resolveUniqueUserSlug(userId, requested, id);
    }
  }

  if (input.categoryId !== undefined) {
    if (!input.categoryId || !input.categoryId.trim()) {
      data.categoryId = null;
    } else {
      data.categoryId = await assertUserCategory(
        userId,
        input.categoryId.trim(),
      );
    }
  }

  const sanitizedCover = sanitizeCoverImageUrl(input.coverImageUrl);
  if (sanitizedCover !== undefined) {
    data.coverImageUrl = sanitizedCover;
  }

  if (input.tags !== undefined) {
    data.tags = normalizeJournalTags(input.tags);
  }

  if (input.pinned !== undefined) {
    data.pinned = Boolean(input.pinned);
  }

  const updated = await prisma.journalNote.update({
    where: { id },
    data,
    select: NOTE_SELECT,
  });

  return mapNoteDetail(updated);
}

export async function deleteJournalNote(
  userId: string,
  id: string,
): Promise<{ id: string; slug: string }> {
  const cleanId = id.trim();
  if (!cleanId) {
    throw new JournalError("Note id is required.", 400);
  }

  const existing = await prisma.journalNote.findFirst({
    where: { id: cleanId, userId },
    select: { id: true, slug: true },
  });
  if (!existing) {
    throw new JournalError("Note not found.", 404);
  }

  await prisma.journalNote.delete({ where: { id: cleanId } });
  return existing;
}

export async function createOrGetJournalCategory(
  userId: string,
  input: { title: string; color?: string },
): Promise<{ category: JournalCategoryDto; created: boolean }> {
  const title = input.title?.trim() ?? "";
  if (title.length < 1 || title.length > 120) {
    throw new JournalError("Category name must be 1–120 characters.", 400);
  }

  const slug = deriveSlugFromTitle(title);
  const existing = await prisma.journalCategory.findUnique({
    where: { userId_slug: { userId, slug } },
    select: { id: true, title: true, slug: true, color: true },
  });
  if (existing) {
    return {
      category: {
        ...existing,
        color: resolveCategoryColorScheme(existing.color),
      },
      created: false,
    };
  }

  const color = resolveCategoryColorScheme(input.color);
  const created = await prisma.journalCategory.create({
    data: { userId, title, slug, color },
    select: { id: true, title: true, slug: true, color: true },
  });
  return {
    category: { ...created, color: resolveCategoryColorScheme(created.color), noteCount: 0 },
    created: true,
  };
}

export async function updateJournalCategory(
  userId: string,
  input: { id: string; title: string; color?: string },
): Promise<JournalCategoryDto> {
  const id = input.id?.trim() ?? "";
  const title = input.title?.trim() ?? "";
  if (!id) throw new JournalError("Category id is required.", 400);
  if (title.length < 1 || title.length > 120) {
    throw new JournalError("Category name must be 1–120 characters.", 400);
  }

  const existing = await prisma.journalCategory.findFirst({
    where: { id, userId },
    select: { id: true, color: true },
  });
  if (!existing) throw new JournalError("Category not found.", 404);

  const desiredSlug = deriveSlugFromTitle(title);
  const others = await prisma.journalCategory.findMany({
    where: { userId, id: { not: id } },
    select: { slug: true },
  });
  const slug = ensureUniqueSlug(
    desiredSlug,
    new Set(others.map((o) => o.slug)),
  );
  const color = input.color
    ? resolveCategoryColorScheme(input.color)
    : existing.color;

  const updated = await prisma.journalCategory.update({
    where: { id },
    data: { title, slug, color },
    select: { id: true, title: true, slug: true, color: true },
  });
  return { ...updated, color: resolveCategoryColorScheme(updated.color) };
}

export async function deleteJournalCategory(
  userId: string,
  id: string,
): Promise<{ id: string }> {
  const cleanId = id.trim();
  if (!cleanId) throw new JournalError("Category id is required.", 400);

  const existing = await prisma.journalCategory.findFirst({
    where: { id: cleanId, userId },
    select: { id: true },
  });
  if (!existing) throw new JournalError("Category not found.", 404);

  // Explicit detach because MySQL relationMode="prisma" has no DB-level ON DELETE SET NULL
  await prisma.journalNote.updateMany({
    where: { userId, categoryId: cleanId },
    data: { categoryId: null },
  });
  await prisma.journalCategory.delete({ where: { id: cleanId } });
  return { id: cleanId };
}
