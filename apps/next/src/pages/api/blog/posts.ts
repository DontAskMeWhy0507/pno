import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";

import {
  JournalError,
  createJournalNote,
  deleteJournalNote,
  getJournalNoteById,
  getJournalNoteBySlug,
  listJournalWorkspace,
  updateJournalNote,
} from "../../../modules/blog/journal";

function asBody(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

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
      const idParam = typeof req.query.id === "string" ? req.query.id : "";
      const slugParam =
        typeof req.query.slug === "string" ? req.query.slug : "";

      if (idParam) {
        const note = await getJournalNoteById(userId, idParam);
        if (!note) return res.status(404).json({ error: "Note not found." });
        return res.status(200).json({ note });
      }
      if (slugParam) {
        const note = await getJournalNoteBySlug(userId, slugParam);
        if (!note) return res.status(404).json({ error: "Note not found." });
        return res.status(200).json({ note });
      }

      const workspace = await listJournalWorkspace(userId);
      return res.status(200).json(workspace);
    }

    const body = asBody(req.body);

    if (method === "POST") {
      const note = await createJournalNote(userId, {
        title: typeof body.title === "string" ? body.title : undefined,
        markdownContent:
          typeof body.markdownContent === "string"
            ? body.markdownContent
            : undefined,
        slug: typeof body.slug === "string" ? body.slug : undefined,
        excerpt: typeof body.excerpt === "string" ? body.excerpt : undefined,
        categoryId:
          body.categoryId === null || typeof body.categoryId === "string"
            ? body.categoryId
            : undefined,
        coverImageUrl:
          body.coverImageUrl === null || typeof body.coverImageUrl === "string"
            ? body.coverImageUrl
            : undefined,
        tags: body.tags,
        pinned:
          typeof body.pinned === "boolean"
            ? body.pinned
            : typeof body.featured === "boolean"
              ? body.featured
              : undefined,
      });
      return res.status(201).json({ id: note.id, slug: note.slug, note });
    }

    if (method === "PATCH") {
      const id = typeof body.id === "string" ? body.id : "";
      const note = await updateJournalNote(userId, {
        id,
        title: typeof body.title === "string" ? body.title : undefined,
        markdownContent:
          typeof body.markdownContent === "string"
            ? body.markdownContent
            : undefined,
        slug: typeof body.slug === "string" ? body.slug : undefined,
        excerpt:
          body.excerpt === null || typeof body.excerpt === "string"
            ? body.excerpt
            : undefined,
        categoryId:
          body.categoryId === null || typeof body.categoryId === "string"
            ? body.categoryId
            : undefined,
        coverImageUrl:
          body.coverImageUrl === null || typeof body.coverImageUrl === "string"
            ? body.coverImageUrl
            : undefined,
        tags: body.tags,
        pinned:
          typeof body.pinned === "boolean"
            ? body.pinned
            : typeof body.featured === "boolean"
              ? body.featured
              : undefined,
      });
      return res.status(200).json({ id: note.id, slug: note.slug, note });
    }

    const queryId = typeof req.query.id === "string" ? req.query.id : undefined;
    const id = typeof body.id === "string" ? body.id : queryId ?? "";
    const deleted = await deleteJournalNote(userId, id);
    return res.status(200).json({ deleted: true, ...deleted });
  } catch (error) {
    if (error instanceof JournalError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error("[blog/posts] Unexpected error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
}
