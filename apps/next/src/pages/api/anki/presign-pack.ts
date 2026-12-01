import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";
import { createPresignedPackUploadPlan } from "@pno/images/server/media-storage";

export const config = {
  maxDuration: 60,
};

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

  const { importId, estimatedTotalBytes, packCount } = (req.body ?? {}) as {
    importId?: string;
    estimatedTotalBytes?: number;
    packCount?: number;
  };

  const safeImportId =
    typeof importId === "string"
      ? importId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40)
      : "";

  const plan = await createPresignedPackUploadPlan({
    importId:
      safeImportId ||
      `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    estimatedTotalBytes:
      typeof estimatedTotalBytes === "number" ? estimatedTotalBytes : undefined,
    packCount: typeof packCount === "number" ? packCount : undefined,
  });

  return res.status(200).json(plan);
}
