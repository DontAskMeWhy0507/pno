import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";

import { canEditBlog } from "../../../modules/blog/auth";
import {
  BlogWriteError,
  createOrGetSanityCategory,
  deleteSanityCategory,
  getSanityWriteClient,
  listSanityCategories,
  updateSanityCategory,
} from "../../../modules/blog/write";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const method = req.method?.toUpperCase() ?? "";
  if (
    method !== "GET" &&
    method !== "POST" &&
    method !== "PATCH" &&
    method !== "DELETE"
  ) {
    res.setHeader("Allow", "GET, POST, PATCH, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerAuthSession({ req, res });
  if (!session?.user) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (
    (method === "POST" || method === "PATCH" || method === "DELETE") &&
    !canEditBlog(session.user.email)
  ) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const client = getSanityWriteClient();
  if (!client) {
    if (method === "GET") {
      return res.status(200).json({ categories: [] });
    }
    return res
      .status(500)
      .json({ error: "Sanity write credentials are not configured." });
  }

  try {
    if (method === "GET") {
      const categories = await listSanityCategories(client);
      return res.status(200).json({ categories });
    }

    const body =
      typeof req.body === "object" && req.body !== null
        ? (req.body as Record<string, unknown>)
        : {};

    if (method === "POST") {
      const title = typeof body.title === "string" ? body.title : "";
      const color = typeof body.color === "string" ? body.color : undefined;

      const result = await createOrGetSanityCategory({ title, color }, client);
      try {
        await res.revalidate("/blog");
      } catch (err) {
        console.warn("[blog/categories] Failed to revalidate /blog:", err);
      }
      return res
        .status(result.created ? 201 : 200)
        .json({ category: result.category });
    }

    if (method === "PATCH") {
      const id = typeof body.id === "string" ? body.id : "";
      const title = typeof body.title === "string" ? body.title : "";
      const color = typeof body.color === "string" ? body.color : undefined;

      const category = await updateSanityCategory({ id, title, color }, client);
      try {
        await res.revalidate("/blog");
      } catch (err) {
        console.warn("[blog/categories] Failed to revalidate /blog:", err);
      }
      return res.status(200).json({ category });
    }

    const queryId = typeof req.query.id === "string" ? req.query.id : undefined;
    const id = typeof body.id === "string" ? body.id : queryId ?? "";
    const deleted = await deleteSanityCategory(id, client);
    try {
      await res.revalidate("/blog");
    } catch (err) {
      console.warn("[blog/categories] Failed to revalidate /blog:", err);
    }
    return res.status(200).json({ deleted: true, ...deleted });
  } catch (error) {
    if (error instanceof BlogWriteError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error("[blog/categories] Unexpected error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
}
