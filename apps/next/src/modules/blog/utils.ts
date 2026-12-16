import type { BlogTocItem } from "./types";

export const HEALTH_GUIDE_SLUG = "health-longevity-nutrition-guide";

const BLOG_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WORDS_PER_MINUTE = 200;
const CHAKRA_COLOR_SCHEMES = new Set([
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "cyan",
  "purple",
  "pink",
]);

export function resolveCategoryColorScheme(color?: string | null): string {
  const normalized =
    typeof color === "string" ? color.trim().toLowerCase() : "";
  return CHAKRA_COLOR_SCHEMES.has(normalized) ? normalized : "blue";
}

export function formatBlogDate(dateStr?: string | null): string {
  if (!dateStr) return "";
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function slugifyHeading(text: string): string {
  return text
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function deduplicateHeadingId(
  baseId: string,
  seen: Map<string, number>,
  usedIds: Set<string>,
): string {
  const normalizedBase = baseId || "section";
  let count = (seen.get(normalizedBase) ?? 0) + 1;
  let candidate = count === 1 ? normalizedBase : `${normalizedBase}-${count}`;

  while (usedIds.has(candidate)) {
    count += 1;
    candidate = `${normalizedBase}-${count}`;
  }

  seen.set(normalizedBase, count);
  usedIds.add(candidate);
  return candidate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractBlockPlainText(block: Record<string, unknown>): string {
  if (!Array.isArray(block.children)) return "";
  return block.children
    .map((child) =>
      isRecord(child) && typeof child.text === "string" ? child.text : "",
    )
    .join("");
}

export function extractTocFromPortableText(blocks: unknown[]): BlogTocItem[] {
  if (!Array.isArray(blocks)) return [];

  const items: BlogTocItem[] = [];
  const seen = new Map<string, number>();
  const usedIds = new Set<string>();

  for (const block of blocks) {
    if (!isRecord(block) || block._type !== "block") continue;
    if (block.style !== "h2" && block.style !== "h3") continue;

    const title = extractBlockPlainText(block).trim();
    if (
      !title ||
      title.replace(/\s+/g, " ").toLowerCase() === "table of contents"
    ) {
      continue;
    }

    const level = block.style === "h2" ? 2 : 3;
    const id = deduplicateHeadingId(slugifyHeading(title), seen, usedIds);

    items.push({ id, level, title });
  }

  return items;
}

export function extractTocFromMarkdown(markdown: string): BlogTocItem[] {
  const items: BlogTocItem[] = [];
  const seen = new Map<string, number>();
  const usedIds = new Set<string>();
  const lines = markdown.split(/\r?\n/);
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = /^(#{2,3})\s+(.+)$/.exec(trimmed);
    if (!match || !match[1] || !match[2]) continue;

    const level = match[1].length;
    const rawTitle = match[2].trim();
    if (rawTitle.replace(/\s+/g, " ").toLowerCase() === "table of contents") {
      continue;
    }

    const title = rawTitle.replace(/[`*_]/g, "");
    const id = deduplicateHeadingId(slugifyHeading(rawTitle), seen, usedIds);

    items.push({ id, level, title });
  }

  return items;
}

function collectTextFromPortableTextBlocks(blocks: unknown[]): string {
  const parts: string[] = [];

  for (const block of blocks) {
    if (!isRecord(block)) continue;

    if (block._type === "block") {
      const text = extractBlockPlainText(block);
      if (text) parts.push(text);
    } else if (block._type === "codeBlock") {
      if (typeof block.code === "string") parts.push(block.code);
    } else if (block._type === "callout") {
      if (typeof block.title === "string") parts.push(block.title);
      if (typeof block.text === "string") parts.push(block.text);
    } else if (block._type === "simpleTable" && Array.isArray(block.rows)) {
      for (const row of block.rows) {
        if (isRecord(row) && Array.isArray(row.cells)) {
          for (const cell of row.cells) {
            if (typeof cell === "string") parts.push(cell);
          }
        }
      }
    }
  }

  return parts.join(" ");
}

export function estimateReadingTimeMinutes(
  textOrBlocks: string | unknown[],
): number {
  const rawText =
    typeof textOrBlocks === "string"
      ? textOrBlocks
      : Array.isArray(textOrBlocks)
        ? collectTextFromPortableTextBlocks(textOrBlocks)
        : "";

  const trimmed = rawText.trim();
  if (!trimmed) return 1;

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(wordCount / WORDS_PER_MINUTE));
}

export function isValidBlogSlug(slug: string): boolean {
  return typeof slug === "string" && BLOG_SLUG_REGEX.test(slug);
}

export function sanitizeHref(href: string | undefined): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  if (
    (trimmed.startsWith("/") &&
      !trimmed.startsWith("//") &&
      !trimmed.startsWith("/\\")) ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}
