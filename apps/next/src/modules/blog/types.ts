export interface BlogCategory {
  title: string;
  slug: string;
  color: string;
  description?: string | null;
}

export interface BlogTocItem {
  id: string;
  level: number;
  title: string;
}

export interface SanityImageAssetRef {
  _ref?: string;
  _type?: string;
  url?: string;
}

export interface SanityImageValue {
  _type?: string;
  _key?: string;
  asset?: SanityImageAssetRef | null;
  alt?: string;
  caption?: string;
  hotspot?: {
    x: number;
    y: number;
    height: number;
    width: number;
  };
  crop?: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
  [key: string]: unknown;
}

export interface PortableTextSpanNode {
  _type?: string;
  _key?: string;
  text?: string;
  marks?: string[];
}

export interface PortableTextMarkDef {
  _key?: string;
  _type?: string;
  href?: string;
  openInNewTab?: boolean;
  [key: string]: unknown;
}

export interface PortableTextBlockNode {
  _type: string;
  _key?: string;
  style?: string;
  listItem?: string;
  level?: number;
  children?: PortableTextSpanNode[];
  markDefs?: PortableTextMarkDef[];
  [key: string]: unknown;
}

export interface CodeBlockValue {
  _type?: string;
  _key?: string;
  language?: string;
  filename?: string;
  code: string;
}

export interface CalloutValue {
  _type?: string;
  _key?: string;
  tone?: "info" | "tip" | "warning";
  title?: string;
  text: string;
}

export interface SimpleTableRow {
  _key?: string;
  cells: string[];
}

export interface SimpleTableValue {
  _type?: string;
  _key?: string;
  rows?: SimpleTableRow[];
}

export type BlogPostFormat = "portableText" | "markdown";

export interface BlogPostSummary {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  coverImage: SanityImageValue | null;
  category: BlogCategory;
  tags: string[];
  publishedAt: string;
  updatedAt: string;
  featured: boolean;
  showHealthVisuals: boolean;
  readingTimeMinutes: number;
  format: BlogPostFormat;
}

export interface BlogPostDetail extends BlogPostSummary {
  toc: BlogTocItem[];
  body?: PortableTextBlockNode[];
  markdown?: string;
}
