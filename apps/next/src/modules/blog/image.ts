import imageUrlBuilder from "@sanity/image-url";
import type { SanityImageSource } from "@sanity/image-url/lib/types/types";

import type { SanityImageValue } from "./types";

const DEFAULT_DATASET = "production";

function getSanityImageConfig(): { projectId: string; dataset: string } | null {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID?.trim() ?? "";
  if (!projectId) {
    return null;
  }

  const dataset =
    (process.env.NEXT_PUBLIC_SANITY_DATASET || DEFAULT_DATASET).trim() ||
    DEFAULT_DATASET;

  return { projectId, dataset };
}

/**
 * Browser-safe Sanity image URL builder.
 * Does not import `@sanity/client` or server-only fallback loaders.
 */
export function getSanityImageUrl(
  source: SanityImageValue | null | undefined,
  width?: number,
): string | null {
  if (!source || !source.asset) {
    return null;
  }

  const hasRef =
    typeof source.asset._ref === "string" &&
    source.asset._ref.trim().length > 0;
  const directUrl =
    typeof source.asset.url === "string" && source.asset.url.trim().length > 0
      ? source.asset.url.trim()
      : null;

  if (!hasRef && !directUrl) {
    return null;
  }

  const config = getSanityImageConfig();
  if (!config) {
    return directUrl;
  }

  try {
    const builder = imageUrlBuilder({
      projectId: config.projectId,
      dataset: config.dataset,
    });
    let image = builder.image(source as SanityImageSource).auto("format");
    if (typeof width === "number" && Number.isFinite(width) && width > 0) {
      image = image.width(Math.round(width));
    }
    return image.url() || null;
  } catch {
    return directUrl;
  }
}
