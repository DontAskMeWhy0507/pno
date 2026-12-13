import { type SanityClient, createClient } from "@sanity/client";

import { getFallbackBlogPostBySlug, getFallbackBlogPosts } from "./fallback";
import type {
  BlogCategory,
  BlogPostDetail,
  BlogPostSummary,
  PortableTextBlockNode,
  SanityImageValue,
} from "./types";
import {
  estimateReadingTimeMinutes,
  extractTocFromMarkdown,
  extractTocFromPortableText,
  isValidBlogSlug,
} from "./utils";

export { getSanityImageUrl } from "./image";

const SANITY_API_VERSION = "2024-12-01";
const DEFAULT_DATASET = "production";
const DEFAULT_CATEGORY_TITLE = "General";
const DEFAULT_CATEGORY_SLUG = "general";
const DEFAULT_CATEGORY_COLOR = "blue";

export interface RawSanityCategory {
  title?: string | null;
  slug?: string | null;
  color?: string | null;
  description?: string | null;
}

export interface RawSanityPost {
  _id: string;
  title: string;
  slug: string;
  excerpt?: string | null;
  coverImage?: SanityImageValue | null;
  category?: RawSanityCategory | null;
  tags?: Array<string | null> | null;
  publishedAt?: string | null;
  updatedAt?: string | null;
  _updatedAt?: string | null;
  featured?: boolean | null;
  showHealthVisuals?: boolean | null;
  contentFormat?: "markdown" | "portableText" | null;
  markdownContent?: string | null;
  markdownFileUrl?: string | null;
  body?: PortableTextBlockNode[] | null;
}

export interface RawSanityPostDetail extends RawSanityPost {
  body?: PortableTextBlockNode[] | null;
}

interface SanityConfig {
  projectId: string;
  dataset: string;
  token?: string;
}

interface SanityFetchClient {
  fetch<R = unknown>(
    query: string,
    params?: Record<string, unknown>,
  ): Promise<R>;
}

const PUBLISHED_POST_FILTER =
  '_type == "post" && !(_id in path("drafts.**")) && defined(slug.current)';

const POST_BASE_PROJECTION = `
  _id,
  title,
  "slug": slug.current,
  excerpt,
  coverImage,
  "category": category->{
    title,
    "slug": slug.current,
    color,
    description
  },
  tags,
  publishedAt,
  updatedAt,
  _updatedAt,
  featured,
  showHealthVisuals,
  contentFormat,
  markdownContent,
  "markdownFileUrl": markdownFile.asset->url
`;

const POST_SUMMARY_PROJECTION = `
  ${POST_BASE_PROJECTION},
  body[]{
    _type,
    style,
    children[]{ text },
    code,
    title,
    text,
    rows[]{ cells }
  }
`;

const POST_DETAIL_PROJECTION = `
  ${POST_BASE_PROJECTION},
  body
`;

const ALL_POSTS_QUERY = `*[${PUBLISHED_POST_FILTER}] | order(featured desc, publishedAt desc) {${POST_SUMMARY_PROJECTION}}`;
const ALL_POST_SLUGS_QUERY = `*[${PUBLISHED_POST_FILTER}] | order(featured desc, publishedAt desc).slug.current`;
const POST_BY_SLUG_QUERY = `*[${PUBLISHED_POST_FILTER} && slug.current == $slug][0] {${POST_DETAIL_PROJECTION}}`;

let cachedClientKey: string | null = null;
let cachedClient: SanityClient | null = null;

function getSanityConfig(): SanityConfig | null {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID?.trim() ?? "";
  if (!projectId) {
    return null;
  }

  const dataset =
    (process.env.NEXT_PUBLIC_SANITY_DATASET || DEFAULT_DATASET).trim() ||
    DEFAULT_DATASET;
  const token = process.env.SANITY_API_READ_TOKEN?.trim() || undefined;

  return {
    projectId,
    dataset,
    ...(token ? { token } : {}),
  };
}

function getSanityClient(): SanityClient | null {
  const config = getSanityConfig();
  if (!config) {
    return null;
  }

  const key = `${config.projectId}:${config.dataset}:${config.token ?? ""}`;
  if (cachedClient && cachedClientKey === key) {
    return cachedClient;
  }

  cachedClient = createClient({
    projectId: config.projectId,
    dataset: config.dataset,
    apiVersion: SANITY_API_VERSION,
    // Queries run server-side inside getStaticProps/getStaticPaths; bypass Sanity's
    // API CDN so on-demand webhook revalidation always fetches freshly published edits.
    useCdn: false,
    ...(config.token ? { token: config.token } : {}),
  });
  cachedClientKey = key;
  return cachedClient;
}

export function isSanityConfigured(): boolean {
  return getSanityConfig() !== null;
}

function mapCategory(rawCategory?: RawSanityCategory | null): BlogCategory {
  return {
    title: rawCategory?.title?.trim() || DEFAULT_CATEGORY_TITLE,
    slug: rawCategory?.slug?.trim() || DEFAULT_CATEGORY_SLUG,
    color: rawCategory?.color?.trim() || DEFAULT_CATEGORY_COLOR,
    description: rawCategory?.description ?? null,
  };
}

function normalizeTags(tags?: Array<string | null> | null): string[] {
  if (!Array.isArray(tags)) {
    return [];
  }

  return tags
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function resolveSanityPostFormat(
  raw: RawSanityPost,
): "markdown" | "portableText" {
  if (raw.contentFormat === "markdown" || raw.contentFormat === "portableText") {
    return raw.contentFormat;
  }
  if (
    (typeof raw.markdownContent === "string" &&
      raw.markdownContent.trim().length > 0) ||
    (typeof raw.markdownFileUrl === "string" &&
      raw.markdownFileUrl.trim().length > 0)
  ) {
    return "markdown";
  }
  return "portableText";
}

function isTrustedSanityCdnUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "cdn.sanity.io";
  } catch {
    return false;
  }
}

async function fetchSanityMarkdownFile(url: string): Promise<string | null> {
  if (!isTrustedSanityCdnUrl(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    return await res.text();
  } catch (error) {
    console.warn("[blog/sanity] Failed to fetch attached .md file.", error);
    return null;
  }
}

export function mapSanityPostSummary(raw: RawSanityPost): BlogPostSummary {
  const publishedAt = raw.publishedAt ?? raw._updatedAt ?? "";
  const updatedAt = raw.updatedAt ?? raw._updatedAt ?? raw.publishedAt ?? "";
  const format = resolveSanityPostFormat(raw);
  const body = Array.isArray(raw.body) ? raw.body : [];
  const markdownText =
    typeof raw.markdownContent === "string" ? raw.markdownContent : "";

  return {
    id: raw._id,
    title: raw.title,
    slug: raw.slug,
    excerpt: raw.excerpt ?? "",
    coverImage: raw.coverImage ?? null,
    category: mapCategory(raw.category),
    tags: normalizeTags(raw.tags),
    publishedAt,
    updatedAt,
    featured: Boolean(raw.featured),
    showHealthVisuals: Boolean(raw.showHealthVisuals),
    readingTimeMinutes:
      format === "markdown" && markdownText.trim().length > 0
        ? estimateReadingTimeMinutes(markdownText)
        : estimateReadingTimeMinutes(body),
    format,
  };
}

export function mapSanityPostDetail(
  raw: RawSanityPostDetail,
  resolvedMarkdown?: string | null,
): BlogPostDetail {
  const summary = mapSanityPostSummary(raw);
  if (summary.format === "markdown") {
    const markdown =
      resolvedMarkdown ??
      (typeof raw.markdownContent === "string" ? raw.markdownContent : "");
    return {
      ...summary,
      readingTimeMinutes: estimateReadingTimeMinutes(markdown),
      toc: extractTocFromMarkdown(markdown),
      markdown,
    };
  }

  const body = Array.isArray(raw.body) ? raw.body : [];
  return {
    ...summary,
    toc: extractTocFromPortableText(body),
    body,
  };
}

async function getFallbackBlogSlugs(): Promise<string[]> {
  const fallbackPosts = await getFallbackBlogPosts();
  return fallbackPosts.map((post) => post.slug);
}

export async function fetchAllBlogPosts(
  clientOverride?: SanityFetchClient,
): Promise<BlogPostSummary[]> {
  const client = clientOverride ?? getSanityClient();
  if (!client) {
    return getFallbackBlogPosts();
  }

  try {
    const rawPosts = await client.fetch<RawSanityPost[]>(ALL_POSTS_QUERY);
    const validPosts = Array.isArray(rawPosts)
      ? rawPosts.filter(
          (post) =>
            Boolean(post) &&
            typeof post.slug === "string" &&
            isValidBlogSlug(post.slug),
        )
      : [];
    if (validPosts.length === 0) {
      return getFallbackBlogPosts();
    }
    return validPosts.map(mapSanityPostSummary);
  } catch (error) {
    console.warn(
      "[blog/sanity] Failed to fetch blog posts; falling back to local guide.",
      error,
    );
    return getFallbackBlogPosts();
  }
}

export async function fetchAllBlogSlugs(): Promise<string[]> {
  const client = getSanityClient();
  if (!client) {
    return getFallbackBlogSlugs();
  }

  try {
    const rawSlugs = await client.fetch<unknown[]>(ALL_POST_SLUGS_QUERY);
    const validSlugs = Array.isArray(rawSlugs)
      ? rawSlugs.filter(
          (slug): slug is string =>
            typeof slug === "string" && isValidBlogSlug(slug),
        )
      : [];

    if (validSlugs.length === 0) {
      return getFallbackBlogSlugs();
    }

    return validSlugs;
  } catch (error) {
    console.warn(
      "[blog/sanity] Failed to fetch blog slugs; falling back to local guide.",
      error,
    );
    return getFallbackBlogSlugs();
  }
}

export async function fetchBlogPostBySlug(
  slug: string,
): Promise<BlogPostDetail | null> {
  if (!isValidBlogSlug(slug)) {
    return null;
  }

  const client = getSanityClient();
  if (!client) {
    return getFallbackBlogPostBySlug(slug);
  }

  try {
    const rawPost = await client.fetch<RawSanityPostDetail | null>(
      POST_BY_SLUG_QUERY,
      { slug },
    );
    if (!rawPost) {
      return getFallbackBlogPostBySlug(slug);
    }
    let resolvedMarkdown =
      typeof rawPost.markdownContent === "string"
        ? rawPost.markdownContent
        : "";
    if (
      resolveSanityPostFormat(rawPost) === "markdown" &&
      !resolvedMarkdown.trim() &&
      rawPost.markdownFileUrl
    ) {
      resolvedMarkdown =
        (await fetchSanityMarkdownFile(rawPost.markdownFileUrl)) ?? "";
    }
    return mapSanityPostDetail(rawPost, resolvedMarkdown);
  } catch (error) {
    console.warn(
      `[blog/sanity] Failed to fetch blog post "${slug}"; checking fallback.`,
      error,
    );
    return getFallbackBlogPostBySlug(slug);
  }
}
