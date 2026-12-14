import type { NextApiRequest, NextApiResponse } from "next";

import { isValidBlogSlug } from "./utils";
import {
  BlogWriteError,
  type SanityWriteClient,
  createBlogPost,
  deleteBlogPost,
  updateBlogPost,
} from "./write";

export interface BlogPostsHandlerDeps {
  getSession: (
    req: NextApiRequest,
    res: NextApiResponse,
  ) => Promise<{ user?: { email?: string | null } | null } | null>;
  getClient: () => SanityWriteClient | null;
  isEditor: (email?: string | null) => boolean;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asOptionalCoverAssetId(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function asOptionalTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function asBodyRecord(body: unknown): Record<string, unknown> {
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  return {};
}

async function revalidateBlogPaths(
  res: NextApiResponse,
  paths: string[],
): Promise<void> {
  const unique = Array.from(new Set(paths));
  await Promise.all(
    unique.map(async (path) => {
      try {
        await res.revalidate(path);
      } catch (err) {
        console.warn(`[blog/posts] Failed to revalidate ${path}:`, err);
      }
    }),
  );
}

export function createBlogPostsHandler(deps: BlogPostsHandlerDeps) {
  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    const method = req.method?.toUpperCase() ?? "";
    if (method !== "POST" && method !== "PATCH" && method !== "DELETE") {
      res.setHeader("Allow", "POST, PATCH, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }

    const session = await deps.getSession(req, res);
    if (!session?.user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!deps.isEditor(session.user.email)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const client = deps.getClient();
    if (!client) {
      return res.status(500).json({
        error: "Sanity write credentials are not configured.",
      });
    }

    const body = asBodyRecord(req.body);

    try {
      if (method === "POST") {
        const result = await createBlogPost(
          {
            title: asOptionalString(body.title) ?? "",
            markdownContent: asOptionalString(body.markdownContent) ?? "",
            slug: asOptionalString(body.slug),
            excerpt: asOptionalString(body.excerpt),
            categoryId: asOptionalString(body.categoryId),
            coverImageAssetId: asOptionalCoverAssetId(body.coverImageAssetId),
            tags: asOptionalTags(body.tags),
            featured:
              typeof body.featured === "boolean" ? body.featured : undefined,
          },
          client,
        );

        await revalidateBlogPaths(res, [
          "/blog",
          ...(isValidBlogSlug(result.slug) ? [`/blog/${result.slug}`] : []),
        ]);
        return res.status(201).json(result);
      }

      if (method === "PATCH") {
        const result = await updateBlogPost(
          {
            id: asOptionalString(body.id) ?? "",
            title: asOptionalString(body.title) ?? "",
            markdownContent: asOptionalString(body.markdownContent) ?? "",
            slug: asOptionalString(body.slug),
            excerpt: asOptionalString(body.excerpt),
            categoryId: asOptionalString(body.categoryId),
            coverImageAssetId: asOptionalCoverAssetId(body.coverImageAssetId),
            tags: asOptionalTags(body.tags),
            featured:
              typeof body.featured === "boolean" ? body.featured : undefined,
            allowConvertToMarkdown: body.allowConvertToMarkdown === true,
          },
          client,
        );

        const paths = ["/blog"];
        if (isValidBlogSlug(result.slug)) {
          paths.push(`/blog/${result.slug}`);
        }
        if (
          result.previousSlug &&
          result.previousSlug !== result.slug &&
          isValidBlogSlug(result.previousSlug)
        ) {
          paths.push(`/blog/${result.previousSlug}`);
        }

        await revalidateBlogPaths(res, paths);
        return res.status(200).json({ id: result.id, slug: result.slug });
      }

      const queryId =
        typeof req.query.id === "string" ? req.query.id : undefined;
      const id = asOptionalString(body.id) ?? queryId ?? "";
      const result = await deleteBlogPost(id, client);

      const paths = ["/blog"];
      if (result.slug && isValidBlogSlug(result.slug)) {
        paths.push(`/blog/${result.slug}`);
      }
      await revalidateBlogPaths(res, paths);
      return res.status(200).json({ deleted: true, ...result });
    } catch (error) {
      if (error instanceof BlogWriteError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error("[blog/posts] Unexpected error:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}
