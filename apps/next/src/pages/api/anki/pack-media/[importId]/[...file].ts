import type { NextApiRequest, NextApiResponse } from "next";

import { readPackMediaSliceFromS3 } from "@pno/images/server/media-storage";

export const config = {
  maxDuration: 60,
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", ["GET", "HEAD"]);
    return res.status(405).end();
  }

  const rawImportId = req.query.importId;
  const rawFileSegments = req.query.file;

  const importId = typeof rawImportId === "string" ? rawImportId : "";
  const fileName = Array.isArray(rawFileSegments)
    ? rawFileSegments.join("/")
    : typeof rawFileSegments === "string"
      ? rawFileSegments
      : "";

  if (!importId || !fileName) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(400).json({ error: "Invalid pack media path." });
  }

  const rangeHeader =
    typeof req.headers.range === "string" ? req.headers.range : undefined;

  const result = await readPackMediaSliceFromS3({
    importId,
    filename: fileName,
    rangeHeader,
    headOnly: req.method === "HEAD",
  });

  if (result.kind === "not_found") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(404).json({ error: "Media not found" });
  }

  if (result.kind === "range_not_satisfiable") {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Range", `bytes */${result.totalLength}`);
    return res.status(416).end();
  }

  res.setHeader("Content-Type", result.contentType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (result.contentType === "image/svg+xml") {
    res.setHeader(
      "Content-Security-Policy",
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
  }
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");

  if (req.method === "HEAD") {
    res.setHeader("Content-Length", result.totalLength);
    return res.status(200).end();
  }

  if (result.isPartial) {
    res.status(206);
    res.setHeader(
      "Content-Range",
      `bytes ${result.start}-${result.end}/${result.totalLength}`,
    );
    res.setHeader("Content-Length", result.end - result.start + 1);
  } else {
    res.status(200);
    res.setHeader("Content-Length", result.totalLength);
  }

  return res.send(result.bytes);
}
