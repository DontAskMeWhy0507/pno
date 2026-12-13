import { promises as fs } from "fs";
import path from "path";

import type { BlogCategory, BlogPostDetail, BlogPostSummary } from "./types";
import {
  HEALTH_GUIDE_SLUG,
  estimateReadingTimeMinutes,
  extractTocFromMarkdown,
} from "./utils";

export { HEALTH_GUIDE_SLUG };

const HEALTH_GUIDE_MD_FILENAME = "comprehensive-health-master-guide.md";
const HEALTH_GUIDE_META_FILENAME =
  "comprehensive-health-master-guide.metadata.json";
const DEFAULT_HEALTH_GUIDE_TITLE =
  "Comprehensive Master Guide: Health, Longevity, Nutrition & Behavioral Psychology";

const DEFAULT_HEALTH_CATEGORY: BlogCategory = {
  title: "Health & Longevity",
  slug: "health-longevity",
  color: "teal",
  description:
    "Evidence-based protocols across sleep, circadian rhythm, nutrition, fitness, and longevity.",
};

const DEFAULT_HEALTH_TAGS = [
  "Sleep",
  "Circadian Rhythm",
  "Nutrition",
  "Fitness",
  "Longevity",
  "Behavioral Psychology",
];

interface HealthGuideMetadataFile {
  summary?: string;
  updatedAt?: string;
  userFacing?: boolean;
}

async function readHealthModuleFile(filename: string): Promise<string> {
  const candidates = [
    path.join(process.cwd(), "src", "modules", "health", filename),
    path.join(
      process.cwd(),
      "apps",
      "next",
      "src",
      "modules",
      "health",
      filename,
    ),
  ];

  if (typeof __dirname !== "undefined") {
    candidates.push(path.resolve(__dirname, "..", "health", filename));
  }

  for (const candidate of candidates) {
    try {
      return await fs.readFile(candidate, "utf-8");
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: string }).code
          : undefined;
      if (code === "ENOENT") continue;
      throw error;
    }
  }

  throw new Error(
    `Could not locate health guide file "${filename}" in any expected path.`,
  );
}

function extractTitleFromMarkdown(markdown: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match?.[1]?.trim() || DEFAULT_HEALTH_GUIDE_TITLE;
}

async function loadFallbackHealthGuide(): Promise<{
  summary: BlogPostSummary;
  detail: BlogPostDetail;
}> {
  const [markdown, metadataRaw] = await Promise.all([
    readHealthModuleFile(HEALTH_GUIDE_MD_FILENAME),
    readHealthModuleFile(HEALTH_GUIDE_META_FILENAME),
  ]);

  const metadata = JSON.parse(metadataRaw) as HealthGuideMetadataFile;
  const title = extractTitleFromMarkdown(markdown);
  const updatedAt = metadata.updatedAt ?? new Date(0).toISOString();
  const excerpt =
    metadata.summary ??
    "Complete master guide consolidating health, sleep, nutrition, fitness, longevity, and behavioral psychology.";

  const summary: BlogPostSummary = {
    id: HEALTH_GUIDE_SLUG,
    title,
    slug: HEALTH_GUIDE_SLUG,
    excerpt,
    coverImage: null,
    category: DEFAULT_HEALTH_CATEGORY,
    tags: DEFAULT_HEALTH_TAGS,
    publishedAt: updatedAt,
    updatedAt,
    featured: true,
    showHealthVisuals: true,
    readingTimeMinutes: estimateReadingTimeMinutes(markdown),
    format: "markdown",
  };

  const detail: BlogPostDetail = {
    ...summary,
    toc: extractTocFromMarkdown(markdown),
    markdown,
  };

  return { summary, detail };
}

export async function getFallbackBlogPosts(): Promise<BlogPostSummary[]> {
  const { summary } = await loadFallbackHealthGuide();
  return [summary];
}

export async function getFallbackBlogPostBySlug(
  slug: string,
): Promise<BlogPostDetail | null> {
  if (slug !== HEALTH_GUIDE_SLUG) {
    return null;
  }

  const { detail } = await loadFallbackHealthGuide();
  return detail;
}
