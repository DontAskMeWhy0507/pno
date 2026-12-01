import { z } from "zod";

const TEMP_COLLECTION_KEY_REGEX =
  /^anki\/tmp\/[a-zA-Z0-9_-]{1,40}\/collection\.zip$/;

export const ZImportPackageSchema = z
  .object({
    fileBase64: z.string().min(1).max(70_000_000).optional(),
    collectionObjectKey: z
      .string()
      .regex(TEMP_COLLECTION_KEY_REGEX, "Invalid collection object key")
      .optional(),
    fileName: z.string().max(255).default("anki_deck.apkg"),
    mediaBaseOverride: z.string().url().optional(),
    importProgress: z.boolean().default(true),
  })
  .refine((data) => Boolean(data.fileBase64 || data.collectionObjectKey), {
    message: "Either fileBase64 or collectionObjectKey must be provided.",
  });

export type TImportPackageSchema = z.infer<typeof ZImportPackageSchema>;
