import crypto from "crypto";

import { isValidBlogSlug } from "./utils";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Compares the incoming `x-sanity-secret` header against the configured secret
 * using a constant-time comparison.
 */
export function verifyWebhookSecret(
  provided: string | string[] | undefined,
  expected: string | undefined
): boolean {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }

  if (provided.length === 0 || expected.length === 0) {
    return false;
  }

  const providedBuffer = Buffer.from(provided, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

/**
 * Resolves the Next.js routes to revalidate for a Sanity webhook payload.
 * Returns `invalidSlug: true` and an empty `paths` list when a post payload
 * carries a malformed or unsafe slug so `res.revalidate` is never called with it.
 */
export function getPathsToRevalidate(payload: unknown): {
  paths: string[];
  invalidSlug: boolean;
} {
  if (!isRecord(payload)) {
    return { paths: ["/blog"], invalidSlug: false };
  }

  if (payload._type === "post") {
    const rawSlug = payload.slug;

    if (rawSlug === undefined || rawSlug === null) {
      return { paths: ["/blog"], invalidSlug: false };
    }

    if (!isRecord(rawSlug)) {
      return { paths: [], invalidSlug: true };
    }

    const currentSlug = rawSlug.current;
    if (currentSlug === undefined || currentSlug === null) {
      return { paths: ["/blog"], invalidSlug: false };
    }

    if (typeof currentSlug !== "string" || !isValidBlogSlug(currentSlug)) {
      return { paths: [], invalidSlug: true };
    }

    return { paths: ["/blog", `/blog/${currentSlug}`], invalidSlug: false };
  }

  return { paths: ["/blog"], invalidSlug: false };
}
