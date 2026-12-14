import type { NextApiRequest, NextApiResponse } from "next";

import { BlogWriteError, type SanityWriteClient } from "./write";

const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB
const DATA_URL_REGEX =
  /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

export interface BlogUploadImageHandlerDeps {
  getSession: (
    req: NextApiRequest,
    res: NextApiResponse,
  ) => Promise<{ user?: { email?: string | null } | null } | null>;
  getClient: () => SanityWriteClient | null;
  isEditor: (email?: string | null) => boolean;
}

function sanitizeImageFilename(raw: unknown, contentType: string): string {
  const ext = MIME_TO_EXT[contentType] ?? "png";
  if (typeof raw !== "string" || !raw.trim()) {
    return `image.${ext}`;
  }
  const baseName = raw.trim().split(/[/\\]/).pop() ?? "";
  const cleaned = baseName
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|-+$/g, "");
  if (!cleaned) {
    return `image.${ext}`;
  }
  if (!/\.(png|jpe?g|webp|gif|avif)$/i.test(cleaned)) {
    return `${cleaned}.${ext}`;
  }
  return cleaned.slice(0, 120);
}

export function createBlogUploadImageHandler(deps: BlogUploadImageHandlerDeps) {
  return async function handler(req: NextApiRequest, res: NextApiResponse) {
    const method = req.method?.toUpperCase() ?? "";
    if (method !== "POST") {
      res.setHeader("Allow", "POST");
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
    if (!client?.assets?.upload) {
      return res.status(500).json({
        error: "Sanity write credentials are not configured.",
      });
    }

    const body =
      typeof req.body === "object" &&
      req.body !== null &&
      !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl.trim() : "";
    const match = DATA_URL_REGEX.exec(dataUrl);
    if (!match) {
      return res.status(400).json({
        error:
          "Invalid image payload. Supported formats: PNG, JPEG, WEBP, GIF, AVIF.",
      });
    }

    const contentType = match[1]!;
    const base64Data = match[2]!.replace(/\s+/g, "");
    const buffer = Buffer.from(base64Data, "base64");

    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      return res.status(400).json({
        error: "Image size must be between 1 byte and 6 MB.",
      });
    }

    const filename = sanitizeImageFilename(body.filename, contentType);

    try {
      const asset = await client.assets.upload("image", buffer, {
        filename,
        contentType,
      });
      if (!asset?._id || !asset?.url) {
        return res.status(500).json({
          error: "Sanity did not return an uploaded asset URL.",
        });
      }
      return res.status(201).json({
        assetId: asset._id,
        url: asset.url,
      });
    } catch (error) {
      if (error instanceof BlogWriteError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error("[blog/upload-image] Unexpected error:", error);
      return res.status(500).json({ error: "Failed to upload image." });
    }
  };
}
