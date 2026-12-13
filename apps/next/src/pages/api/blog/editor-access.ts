import type { NextApiRequest, NextApiResponse } from "next";

import { getServerAuthSession } from "@pno/auth";

import {
  canEditBlog,
  isSanityWriteConfigured,
} from "../../../modules/blog/auth";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const session = await getServerAuthSession({ req, res });
  if (!session?.user) {
    return res.status(200).json({
      canEdit: false,
      writeConfigured: false,
    });
  }

  return res.status(200).json({
    canEdit: canEditBlog(session.user.email),
    writeConfigured: isSanityWriteConfigured(),
  });
}
