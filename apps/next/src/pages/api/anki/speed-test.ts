import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";
import {
  createPresignedMediaUploads,
  deleteTempSpeedTestPrefix,
  SPEED_TEST_PREFIX_PATTERN,
} from "@pno/images/server/media-storage";

export const config = {
  maxDuration: 60,
};

function buildSafeTestPrefix(rawTestId: unknown): string {
  const cleaned =
    typeof rawTestId === "string"
      ? rawTestId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 30)
      : "";
  const id =
    cleaned ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const prefix = `anki/imports/speedtest_${id}`;
  if (!SPEED_TEST_PREFIX_PATTERN.test(prefix)) {
    throw new Error("Invalid speed-test prefix.");
  }
  return prefix;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const session = await getServerAuthSession({ req, res });
  if (!session?.user) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const body = (req.body ?? {}) as {
    action?: "init" | "cleanup";
    mode?: "worker" | "presigned";
    testId?: string;
    filenames?: unknown;
  };

  let prefix: string;
  try {
    prefix = buildSafeTestPrefix(body.testId);
  } catch (err) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Invalid testId.",
    });
  }

  if (body.action === "cleanup") {
    const result = await deleteTempSpeedTestPrefix(prefix);
    return res.status(200).json({ prefix, ...result });
  }

  if (body.action !== "init") {
    return res.status(400).json({ error: "action must be 'init' or 'cleanup'." });
  }

  if (body.mode === "worker") {
    const workerConfigured = Boolean(
      process.env.MEDIA_WORKER_URL?.trim() &&
        process.env.MEDIA_WORKER_SECRET?.trim(),
    );
    const result = await createPresignedMediaUploads({
      filenames: ["probe.mp3"],
      prefix,
      skipQuotaCheck: true,
      preferWorker: true,
    });
    return res.status(200).json({
      prefix,
      workerConfigured,
      ...result,
    });
  }

  if (body.mode === "presigned") {
    if (
      !Array.isArray(body.filenames) ||
      body.filenames.length === 0 ||
      body.filenames.length > 500 ||
      !body.filenames.every((f) => typeof f === "string")
    ) {
      return res.status(400).json({
        error: "filenames must be a non-empty array of at most 500 strings.",
      });
    }

    const result = await createPresignedMediaUploads({
      filenames: body.filenames,
      prefix,
      skipQuotaCheck: true,
      forcePresigned: true,
    });
    return res.status(200).json({ prefix, ...result });
  }

  return res.status(400).json({ error: "mode must be 'worker' or 'presigned'." });
}
