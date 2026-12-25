import type { NextApiRequest, NextApiResponse } from "next";
import { nanoid } from "nanoid";

import { getServerAuthSession } from "@pno/auth";
import {
  sanitizeMediaFileName,
  uploadSingleMediaWithFailover,
} from "@pno/images/server/media-storage";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "10mb",
    },
  },
};

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const DATA_URL_REGEX =
  /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method?.toUpperCase() !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerAuthSession({ req, res });
  const userId = session?.user?.id;
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const body =
    typeof req.body === "object" &&
    req.body !== null &&
    !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl.trim() : "";
  const match = DATA_URL_REGEX.exec(dataUrl);
  if (!match || !match[1] || !match[2]) {
    return res.status(400).json({
      error:
        "Invalid image payload. Supported formats: PNG, JPEG, WEBP, GIF, AVIF.",
    });
  }

  const contentType = match[1];
  const ext = MIME_TO_EXT[contentType] ?? "png";
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    return res.status(400).json({
      error: "Image size must be between 1 byte and 6 MB.",
    });
  }

  const rawName = typeof body.filename === "string" ? body.filename : `image.${ext}`;
  const cleanedName = sanitizeMediaFileName(
    /\.(png|jpe?g|webp|gif|avif)$/i.test(rawName)
      ? rawName
      : `${rawName}.${ext}`,
  );
  const safeUserId = userId.replace(/[^a-zA-Z0-9_-]/g, "");
  const key = `journal/images/${safeUserId}/${Date.now()}-${nanoid(6)}-${cleanedName}`;

  try {
    const uploaded = await uploadSingleMediaWithFailover(
      { name: cleanedName, content: buffer },
      key,
    );
    if (!uploaded?.url) {
      return res.status(500).json({
        error: "Storage upload is not configured.",
      });
    }
    return res.status(201).json({
      assetId: key,
      url: uploaded.url,
    });
  } catch (error) {
    console.error("[blog/upload-image] Unexpected error:", error);
    return res.status(500).json({ error: "Failed to upload image." });
  }
}
