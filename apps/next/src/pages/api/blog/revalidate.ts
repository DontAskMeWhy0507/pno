import type { NextApiRequest, NextApiResponse } from "next";

import {
  getPathsToRevalidate,
  verifyWebhookSecret,
} from "../../../modules/blog/revalidate";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const expectedSecret = process.env.SANITY_REVALIDATE_SECRET;
  if (!expectedSecret) {
    return res
      .status(500)
      .json({ error: "SANITY_REVALIDATE_SECRET is not configured" });
  }

  if (!verifyWebhookSecret(req.headers["x-sanity-secret"], expectedSecret)) {
    return res.status(401).json({ error: "Invalid webhook secret" });
  }

  const { paths, invalidSlug } = getPathsToRevalidate(req.body);
  if (invalidSlug) {
    return res.status(400).json({ error: "Invalid blog slug" });
  }

  try {
    await Promise.all(paths.map((path) => res.revalidate(path)));
    return res.status(200).json({ revalidated: true, paths });
  } catch (error) {
    console.error("[api/blog/revalidate] Revalidation failed:", error);
    return res.status(500).json({ error: "Failed to revalidate blog paths" });
  }
}
