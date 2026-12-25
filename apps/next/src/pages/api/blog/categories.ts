import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";

import {
  JournalError,
  createOrGetJournalCategory,
  deleteJournalCategory,
  listJournalCategories,
  updateJournalCategory,
} from "../../../modules/blog/journal";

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
  const userId = session?.user?.id;
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    if (method === "GET") {
      const categories = await listJournalCategories(userId);
      return res.status(200).json({ categories });
    }

    const body =
      typeof req.body === "object" && req.body !== null
        ? (req.body as Record<string, unknown>)
        : {};

    if (method === "POST") {
      const title = typeof body.title === "string" ? body.title : "";
      const color = typeof body.color === "string" ? body.color : undefined;
      const result = await createOrGetJournalCategory(userId, { title, color });
      return res
        .status(result.created ? 201 : 200)
        .json({ category: result.category });
    }

    if (method === "PATCH") {
      const id = typeof body.id === "string" ? body.id : "";
      const title = typeof body.title === "string" ? body.title : "";
      const color = typeof body.color === "string" ? body.color : undefined;
      const category = await updateJournalCategory(userId, {
        id,
        title,
        color,
      });
      return res.status(200).json({ category });
    }

    const queryId = typeof req.query.id === "string" ? req.query.id : undefined;
    const id = typeof body.id === "string" ? body.id : queryId ?? "";
    const deleted = await deleteJournalCategory(userId, id);
    return res.status(200).json({ deleted: true, ...deleted });
  } catch (error) {
    if (error instanceof JournalError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error("[blog/categories] Unexpected error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
}
