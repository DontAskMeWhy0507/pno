import { createClient } from "@sanity/client";
import fs from "fs";
import path from "path";

import { markdownToPortableText } from "../src/markdown-to-portable-text";

const CATEGORY_DOC_ID = "category-health-longevity";
const CATEGORY_SLUG = "health-longevity";
const POST_DOC_ID = "post-health-longevity-nutrition-guide";
const POST_SLUG = "health-longevity-nutrition-guide";
const DEFAULT_TITLE =
  "Comprehensive Master Guide: Health, Longevity, Nutrition & Behavioral Psychology";
const DEFAULT_TAGS = [
  "Sleep",
  "Circadian Rhythm",
  "Nutrition",
  "Fitness",
  "Longevity",
  "Behavioral Psychology",
];

interface HealthMetadataFile {
  summary?: string;
  updatedAt?: string;
}

function resolveHealthFilePath(filename: string): string {
  const candidates = [
    path.resolve(
      __dirname,
      "..",
      "..",
      "next",
      "src",
      "modules",
      "health",
      filename,
    ),
    path.resolve(
      process.cwd(),
      "apps",
      "next",
      "src",
      "modules",
      "health",
      filename,
    ),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find "${filename}" in expected health module paths.`,
  );
}

export function prepareHealthMarkdownForSeed(markdown: string): {
  title: string;
  bodyMarkdown: string;
} {
  const lines = markdown.split(/\r?\n/);
  let title = DEFAULT_TITLE;
  let strippedH1 = false;
  let inTocSection = false;
  const keptLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    if (!strippedH1) {
      const h1Match = /^#\s+(.+)$/.exec(trimmed);
      if (h1Match?.[1]) {
        title = h1Match[1].trim();
        strippedH1 = true;
        continue;
      }
    }

    if (!inTocSection && /^##\s+table of contents\s*$/i.test(trimmed)) {
      inTocSection = true;
      continue;
    }

    if (inTocSection) {
      if (/^##\s+/.test(trimmed)) {
        inTocSection = false;
      } else {
        continue;
      }
    }

    keptLines.push(line);
  }

  return {
    title,
    bodyMarkdown: keptLines.join("\n").trim(),
  };
}

export async function seedHealthPost(): Promise<void> {
  const projectId = (
    process.env.SANITY_PROJECT_ID ||
    process.env.SANITY_STUDIO_PROJECT_ID ||
    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ||
    ""
  ).trim();
  const dataset = (
    process.env.SANITY_DATASET ||
    process.env.SANITY_STUDIO_DATASET ||
    process.env.NEXT_PUBLIC_SANITY_DATASET ||
    "production"
  ).trim();
  const token = (process.env.SANITY_API_WRITE_TOKEN || "").trim();

  if (!projectId || !token) {
    throw new Error(
      "Missing required environment variables: SANITY_PROJECT_ID and SANITY_API_WRITE_TOKEN must be set.",
    );
  }

  const mdPath = resolveHealthFilePath("comprehensive-health-master-guide.md");
  const metaPath = resolveHealthFilePath(
    "comprehensive-health-master-guide.metadata.json",
  );

  const markdown = fs.readFileSync(mdPath, "utf-8");
  const metadata = JSON.parse(
    fs.readFileSync(metaPath, "utf-8"),
  ) as HealthMetadataFile;

  const { title, bodyMarkdown } = prepareHealthMarkdownForSeed(markdown);
  const excerpt =
    metadata.summary?.trim() ||
    "Complete master guide consolidating health, sleep, nutrition, fitness, longevity, and behavioral psychology.";
  const publishedAt = metadata.updatedAt?.trim() || new Date().toISOString();
  const body = markdownToPortableText(bodyMarkdown);

  const client = createClient({
    projectId,
    dataset,
    apiVersion: "2024-12-01",
    token,
    useCdn: false,
  });

  await client.createOrReplace({
    _id: CATEGORY_DOC_ID,
    _type: "category",
    title: "Health & Longevity",
    slug: {
      _type: "slug",
      current: CATEGORY_SLUG,
    },
    color: "teal",
    description:
      "Evidence-based protocols across sleep, circadian rhythm, nutrition, fitness, and longevity.",
  });

  await client.createOrReplace({
    _id: POST_DOC_ID,
    _type: "post",
    title,
    slug: {
      _type: "slug",
      current: POST_SLUG,
    },
    excerpt,
    category: {
      _type: "reference",
      _ref: CATEGORY_DOC_ID,
    },
    tags: DEFAULT_TAGS,
    publishedAt,
    updatedAt: publishedAt,
    featured: true,
    showHealthVisuals: true,
    body,
  });

  console.log(
    `Seeded category "${CATEGORY_SLUG}" and post "${POST_SLUG}" (${body.length} Portable Text blocks) to ${projectId}/${dataset}.`,
  );
}

const isMain =
  typeof import.meta !== "undefined" &&
  "main" in import.meta &&
  Boolean((import.meta as { main?: boolean }).main);

if (isMain) {
  seedHealthPost().catch((err) => {
    console.error("[seed-health-post] Failed:", err);
    process.exit(1);
  });
}
