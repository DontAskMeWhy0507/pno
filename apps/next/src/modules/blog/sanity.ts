import { createClient, type SanityClient } from "@sanity/client";
import imageUrlBuilder from "@sanity/image-url";
import type { SanityImageSource } from "@sanity/image-url/lib/types/types";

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
  extractTocFromPortableText,
  isValidBlogSlug,
} from "./utils";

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
  _updatedAt?: string | null;
  featured?: boolean | null;
  showHealthVisuals?: boolean | null;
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

const PUBLISHED_POST_FILTER =
  '_type == "post" && !(_id in path("drafts.**")) && defined(slug.current)';

const POST_SUMMARY_PROJECTION = `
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
  _updatedAt,
  featured,
  showHealthVisuals,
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
  _updatedAt,
  featured,
  showHealthVisuals,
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
    useCdn: !config.token,
    ...(config.token ? { token: config.token } : {}),
  });
  cachedClientKey = key;
  return cachedClient;
}

export function isSanityConfigured(): boolean {
  return getSanityConfig() !== null;
}

export function getSanityImageUrl(
  source: SanityImageValue | null | undefined,
  width?: number
): string | null {
  if (!source || !source.asset) {
    return null;
  }

  const hasRef =
    typeof source.asset._ref === "string" && source.asset._ref.trim().length > 0;
  const directUrl =
    typeof source.asset.url === "string" && source.asset.url.trim().length > 0
      ? source.asset.url.trim()
      : null;

  if (!hasRef && !directUrl) {
    return null;
  }

  const config = getSanityConfig();
  if (!config) {
    return directUrl;
  }

  try {
    const builder = imageUrlBuilder({
      projectId: config.projectId,
      dataset: config.dataset,
    });
    let image = builder.image(source as SanityImageSource).auto("format");
    if (typeof width === "number" && Number.isFinite(width) && width > 0) {
      image = image.width(Math.round(width));
    }
    return image.url() || null;
  } catch {
    return directUrl;
  }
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

export function mapSanityPostSummary(raw: RawSanityPost): BlogPostSummary {
  const publishedAt = raw.publishedAt ?? raw._updatedAt ?? "";
  const updatedAt = raw._updatedAt ?? raw.publishedAt ?? "";
  const body = Array.isArray(raw.body) ? raw.body : [];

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
    readingTimeMinutes: estimateReadingTimeMinutes(body),
    format: "portableText",
  };
}

export function mapSanityPostDetail(raw: RawSanityPostDetail): BlogPostDetail {
  const body = Array.isArray(raw.body) ? raw.body : [];

  return {
    ...mapSanityPostSummary({ ...raw, body }),
    toc: extractTocFromPortableText(body),
    body,
  };
}

async function getFallbackBlogSlugs(): Promise<string[]> {
  const fallbackPosts = await getFallbackBlogPosts();
  return fallbackPosts.map((post) => post.slug);
}

export async function fetchAllBlogPosts(): Promise<BlogPostSummary[]> {
  const client = getSanityClient();
  if (!client) {
    return getFallbackBlogPosts();
  }

  try {
    const rawPosts = await client.fetch<RawSanityPost[]>(ALL_POSTS_QUERY);
    if (!Array.isArray(rawPosts) || rawPosts.length === 0) {
      return getFallbackBlogPosts();
    }
    return rawPosts.map(mapSanityPostSummary);
  } catch (error) {
    console.warn(
      "[blog/sanity] Failed to fetch blog posts; falling back to local guide.",
      error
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
            typeof slug === "string" && isValidBlogSlug(slug)
        )
      : [];

    if (validSlugs.length === 0) {
      return getFallbackBlogSlugs();
    }

    return validSlugs;
  } catch (error) {
    console.warn(
      "[blog/sanity] Failed to fetch blog slugs; falling back to local guide.",
      error
    );
    return getFallbackBlogSlugs();
  }
}

export async function fetchBlogPostBySlug(
  slug: string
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
      { slug }
    );
    if (!rawPost) {
      return getFallbackBlogPostBySlug(slug);
    }
    return mapSanityPostDetail(rawPost);
  } catch (error) {
    console.warn(
      `[blog/sanity] Failed to fetch blog post "${slug}"; checking fallback.`,
      error
    );
    return getFallbackBlogPostBySlug(slug);
  }
}
