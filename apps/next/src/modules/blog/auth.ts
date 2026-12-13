const DEFAULT_BLOG_OWNER_EMAIL = "tuantrung0705@gmail.com";

function parseEditorAllowlist(): Set<string> {
  const raw = process.env.BLOG_EDITOR_EMAILS?.trim();
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Checks whether an authenticated user email is allowed to create/edit/delete
 * blog posts directly from the PNO UI. Defaults to the primary owner email when
 * `BLOG_EDITOR_EMAILS` is unset.
 */
export function canEditBlog(email?: string | null): boolean {
  if (typeof email !== "string") return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;

  const allowlist = parseEditorAllowlist();
  if (allowlist.size > 0) {
    return allowlist.has(normalized);
  }
  return normalized === DEFAULT_BLOG_OWNER_EMAIL;
}

export function isSanityWriteConfigured(): boolean {
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID?.trim() ?? "";
  const token = process.env.SANITY_API_WRITE_TOKEN?.trim() ?? "";
  return projectId.length > 0 && token.length > 0;
}
