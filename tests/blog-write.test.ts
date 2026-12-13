import {
  BlogWriteError,
  type SanityWriteClient,
  createBlogPost,
  deleteBlogPost,
  deriveExcerptFromMarkdown,
  deriveSlugFromTitle,
  ensureUniqueSlug,
  updateBlogPost,
} from "../apps/next/src/modules/blog/write";

function createMockSanityWriteClient(seed?: {
  categories?: Array<{ _id: string; title: string; slug: string; color?: string }>;
  posts?: Array<{
    _id: string;
    title: string;
    slug: string;
    excerpt?: string;
    contentFormat?: string;
    body?: unknown[];
    markdownContent?: string;
    featured?: boolean;
    tags?: string[];
  }>;
}) {
  const categories = [...(seed?.categories ?? [])];
  const posts = [...(seed?.posts ?? [])];
  const createdDocs: unknown[] = [];
  const patchedDocs: Array<{ id: string; setData: Record<string, unknown> }> = [];
  const deletedIds: string[] = [];

  const client: SanityWriteClient = {
    fetch: async <R,>(query: string, params?: Record<string, unknown>): Promise<R> => {
      if (query.includes('_type == "category"') && query.includes("slug.current == $slug")) {
        const match = categories.find((c) => c.slug === params?.slug);
        return (match ?? null) as R;
      }
      if (query.includes('_type == "category"')) {
        return categories as unknown as R;
      }
      if (query.includes('_type == "post"') && query.includes("_id == $id")) {
        const match = posts.find((p) => p._id === params?.id);
        return (match ?? null) as R;
      }
      if (query.includes('_type == "post"') && query.includes("slug.current")) {
        if (params?.excludeId) {
          return posts
            .filter((p) => p._id !== params.excludeId)
            .map((p) => p.slug) as unknown as R;
        }
        return posts.map((p) => p.slug) as unknown as R;
      }
      return null as R;
    },
    create: async <R,>(doc: Record<string, unknown>): Promise<R> => {
      createdDocs.push(doc);
      if (doc._type === "category") {
        const slug = (doc.slug as { current: string }).current;
        const created = {
          _id: `cat-${categories.length + 1}`,
          title: String(doc.title),
          slug,
          color: typeof doc.color === "string" ? doc.color : "teal",
        };
        categories.push(created);
        return created as R;
      }
      const slug = (doc.slug as { current: string }).current;
      const created = {
        _id: `post-${posts.length + 1}`,
        title: String(doc.title),
        slug,
        contentFormat: String(doc.contentFormat ?? "markdown"),
        markdownContent: String(doc.markdownContent ?? ""),
      };
      posts.push(created);
      return created as R;
    },
    createIfNotExists: async <R,>(doc: Record<string, unknown>): Promise<R> => {
      const existing = categories.find((c) => c._id === doc._id);
      if (existing) return existing as R;
      const slug = (doc.slug as { current: string }).current;
      const created = {
        _id: String(doc._id),
        title: String(doc.title),
        slug,
        color: typeof doc.color === "string" ? doc.color : "teal",
      };
      categories.push(created);
      createdDocs.push(doc);
      return created as R;
    },
    patch: (id: string) => ({
      set: (data: Record<string, unknown>) => ({
        commit: async () => {
          patchedDocs.push({ id, setData: data });
          const idx = posts.findIndex((p) => p._id === id);
          if (idx >= 0) {
            const target = posts[idx]!;
            const nextSlug =
              data.slug && typeof data.slug === "object"
                ? (data.slug as { current: string }).current
                : target.slug;
            posts[idx] = {
              ...target,
              ...data,
              slug: nextSlug,
            };
          }
          return { _id: id };
        },
      }),
    }),
    delete: async (id: string) => {
      deletedIds.push(id);
      const idx = posts.findIndex((p) => p._id === id);
      if (idx >= 0) posts.splice(idx, 1);
      return {};
    },
  };

  return { client, categories, posts, createdDocs, patchedDocs, deletedIds };
}

describe("blog write helpers", () => {
  test("deriveSlugFromTitle normalizes Vietnamese diacritics and falls back to note", () => {
    expect(deriveSlugFromTitle("Kỷ luật & Năng suất (2026)!")).toBe(
      "ky-luat-nang-suat-2026",
    );
    expect(deriveSlugFromTitle("Đọc sách mỗi ngày")).toBe("doc-sach-moi-ngay");
    expect(deriveSlugFromTitle("!!!")).toBe("note");
  });

  test("ensureUniqueSlug appends numeric suffixes on collision", () => {
    expect(ensureUniqueSlug("my-note", new Set(["other"]))).toBe("my-note");
    expect(ensureUniqueSlug("my-note", new Set(["my-note", "my-note-2"]))).toBe(
      "my-note-3",
    );
  });

  test("deriveExcerptFromMarkdown strips headings, callouts, code, and formatting", () => {
    const md = [
      "# Heading",
      "",
      "> [!NOTE]",
      "> Ignored callout",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "**Bold** intro sentence with `code` and [link](https://x.com).",
    ].join("\n");

    expect(deriveExcerptFromMarkdown(md)).toBe(
      "Bold intro sentence with code and link.",
    );
  });

  test("createBlogPost creates default Notes category, deduplicates slug, and sets markdown format", async () => {
    const mock = createMockSanityWriteClient({
      posts: [
        {
          _id: "post-existing",
          title: "Daily Note",
          slug: "daily-note",
          contentFormat: "markdown",
          markdownContent: "Existing",
        },
      ],
    });

    const created = await createBlogPost(
      {
        title: "Daily Note",
        markdownContent: "## Quick thoughts\n\nFirst **real** takeaway today.",
      },
      mock.client,
    );

    expect(created.slug).toBe("daily-note-2");
    expect(mock.categories.some((c) => c.slug === "notes")).toBe(true);
    const savedDoc = mock.createdDocs.find(
      (d) => (d as { _type?: string })._type === "post",
    ) as Record<string, unknown>;
    expect(savedDoc.contentFormat).toBe("markdown");
    expect(savedDoc.excerpt).toBe("First real takeaway today.");
  });

  test("updateBlogPost blocks overwriting portableText post without opt-in and updates markdown post", async () => {
    const mock = createMockSanityWriteClient({
      posts: [
        {
          _id: "post-pt",
          title: "Health Guide",
          slug: "health-guide",
          contentFormat: "portableText",
          body: [{ _type: "block" }],
        },
        {
          _id: "post-md",
          title: "Discipline",
          slug: "discipline",
          contentFormat: "markdown",
          markdownContent: "Old body",
        },
      ],
    });

    let errCaught: unknown = null;
    try {
      await updateBlogPost(
        {
          id: "post-pt",
          title: "Health Guide",
          markdownContent: "Overwrite attempt",
        },
        mock.client,
      );
    } catch (err) {
      errCaught = err;
    }
    expect(errCaught).toBeInstanceOf(BlogWriteError);
    expect((errCaught as BlogWriteError).statusCode).toBe(400);

    const updated = await updateBlogPost(
      {
        id: "post-md",
        title: "Discipline Updated",
        slug: "discipline-v2",
        markdownContent: "New **markdown** body.",
      },
      mock.client,
    );
    expect(updated).toStrictEqual({
      id: "post-md",
      slug: "discipline-v2",
      previousSlug: "discipline",
    });
  });

  test("deleteBlogPost deletes published document and draft document", async () => {
    const mock = createMockSanityWriteClient({
      posts: [
        {
          _id: "post-del",
          title: "Temp Note",
          slug: "temp-note",
          contentFormat: "markdown",
          markdownContent: "bye",
        },
      ],
    });

    const result = await deleteBlogPost("post-del", mock.client);
    expect(result).toStrictEqual({ id: "post-del", slug: "temp-note" });
    expect(mock.deletedIds).toContain("post-del");
    expect(mock.deletedIds).toContain("drafts.post-del");
  });
});
