import { createBlogPostsHandler } from "../apps/next/src/modules/blog/posts-handler";
import { createBlogUploadImageHandler } from "../apps/next/src/modules/blog/upload-image-handler";
import {
  BlogWriteError,
  type SanityWriteClient,
  createBlogPost,
  deleteBlogPost,
  deleteSanityCategory,
  deriveExcerptFromMarkdown,
  deriveSlugFromTitle,
  ensureUniqueSlug,
  updateBlogPost,
  updateSanityCategory,
} from "../apps/next/src/modules/blog/write";

function createMockSanityWriteClient(seed?: {
  categories?: Array<{
    _id: string;
    title: string;
    slug: string;
    color?: string;
  }>;
  posts?: Array<{
    _id: string;
    title: string;
    slug: string;
    excerpt?: string;
    categoryRef?: string;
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
  const patchedDocs: Array<{ id: string; setData: Record<string, unknown> }> =
    [];
  const unsetDocs: Array<{ id: string; keys: string[] }> = [];
  const deletedIds: string[] = [];
  const uploadedAssets: Array<{
    filename?: string;
    contentType?: string;
    size: number;
  }> = [];

  const client: SanityWriteClient = {
    fetch: async <R>(
      query: string,
      params?: Record<string, unknown>,
    ): Promise<R> => {
      if (query.includes('count(*[_type == "post" && category._ref == $id])')) {
        const count = posts.filter((p) => p.categoryRef === params?.id).length;
        return count as unknown as R;
      }
      if (
        query.includes('_type == "category"') &&
        query.includes("_id == $id")
      ) {
        const match = categories.find((c) => c._id === params?.id);
        return (match ?? null) as R;
      }
      if (
        query.includes('_type == "category"') &&
        query.includes("slug.current == $slug")
      ) {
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
    create: async <R>(doc: Record<string, unknown>): Promise<R> => {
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
    createIfNotExists: async <R>(doc: Record<string, unknown>): Promise<R> => {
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
          const catIdx = categories.findIndex((c) => c._id === id);
          if (catIdx >= 0) {
            const target = categories[catIdx]!;
            const nextSlug =
              data.slug && typeof data.slug === "object"
                ? (data.slug as { current: string }).current
                : target.slug;
            categories[catIdx] = {
              ...target,
              title: typeof data.title === "string" ? data.title : target.title,
              slug: nextSlug,
              color: typeof data.color === "string" ? data.color : target.color,
            };
          }
          return { _id: id };
        },
      }),
      unset: (keys: string[]) => ({
        commit: async () => {
          unsetDocs.push({ id, keys });
          return { _id: id };
        },
      }),
    }),
    delete: async (id: string) => {
      deletedIds.push(id);
      const idx = posts.findIndex((p) => p._id === id);
      if (idx >= 0) posts.splice(idx, 1);
      const catIdx = categories.findIndex((c) => c._id === id);
      if (catIdx >= 0) categories.splice(catIdx, 1);
      return {};
    },
    assets: {
      upload: async (_type, buffer, options) => {
        uploadedAssets.push({
          filename: options?.filename,
          contentType: options?.contentType,
          size: buffer.length,
        });
        return {
          _id: `image-asset-${uploadedAssets.length}`,
          url: `https://cdn.sanity.io/images/480e3kzp/production/test-${uploadedAssets.length}.png`,
        };
      },
    },
  };

  return {
    client,
    categories,
    posts,
    createdDocs,
    patchedDocs,
    unsetDocs,
    deletedIds,
    uploadedAssets,
  };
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

    // Reverting categoryId to empty string resolves default Notes category
    const reverted = await updateBlogPost(
      {
        id: "post-md",
        title: "Discipline Reverted",
        markdownContent: "Updated markdown.",
        categoryId: "",
      },
      mock.client,
    );
    expect(reverted.id).toBe("post-md");
    const lastPatch = mock.patchedDocs.at(-1);
    expect(lastPatch?.setData.category).toStrictEqual({
      _type: "reference",
      _ref: "category-notes",
    });

    // Rejects nonexistent categoryId with 400
    let missingCatErr: unknown = null;
    try {
      await createBlogPost(
        {
          title: "Bad Category Note",
          markdownContent: "Test content",
          categoryId: "nonexistent-cat-id",
        },
        mock.client,
      );
    } catch (err) {
      missingCatErr = err;
    }
    expect(missingCatErr).toBeInstanceOf(BlogWriteError);
    expect((missingCatErr as BlogWriteError).statusCode).toBe(400);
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

  test("blog posts handler enforces auth (401/403), validates method (405), mutates Sanity, and revalidates paths", async () => {
    const mock = createMockSanityWriteClient({
      posts: [
        {
          _id: "post-1",
          title: "Initial",
          slug: "old-slug",
          contentFormat: "markdown",
          markdownContent: "Old content",
        },
      ],
    });
    const revalidated: string[] = [];

    const runRequest = async (opts: {
      method: string;
      email?: string | null;
      body?: Record<string, unknown>;
      query?: Record<string, string>;
    }) => {
      let statusCode = 200;
      let jsonBody: unknown = null;
      const headers: Record<string, string> = {};

      const handler = createBlogPostsHandler({
        getSession: async () =>
          opts.email ? { user: { email: opts.email } } : null,
        getClient: () => mock.client,
        isEditor: (email) => email === "editor@example.com",
      });

      await handler(
        {
          method: opts.method,
          body: opts.body ?? {},
          query: opts.query ?? {},
        } as never,
        {
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          status: (code: number) => {
            statusCode = code;
            return {
              json: (payload: unknown) => {
                jsonBody = payload;
                return undefined;
              },
            };
          },
          revalidate: async (path: string) => {
            revalidated.push(path);
          },
        } as never,
      );

      return { statusCode, jsonBody, headers };
    };

    const unauth = await runRequest({ method: "POST", email: null });
    expect(unauth.statusCode).toBe(401);

    const forbidden = await runRequest({
      method: "POST",
      email: "reader@example.com",
      body: { title: "Hi", markdownContent: "Hello" },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(revalidated).toStrictEqual([]);

    const badMethod = await runRequest({
      method: "GET",
      email: "editor@example.com",
    });
    expect(badMethod.statusCode).toBe(405);
    expect(badMethod.headers.Allow).toBe("POST, PATCH, DELETE");

    const created = await runRequest({
      method: "POST",
      email: "editor@example.com",
      body: { title: "Quick Note", markdownContent: "Hello **world**" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.jsonBody).toMatchObject({ slug: "quick-note" });
    expect(revalidated).toStrictEqual(["/blog", "/blog/quick-note"]);

    revalidated.length = 0;
    const updated = await runRequest({
      method: "PATCH",
      email: "editor@example.com",
      body: {
        id: "post-1",
        title: "Updated",
        slug: "new-slug",
        markdownContent: "Updated text",
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.jsonBody).toMatchObject({
      id: "post-1",
      slug: "new-slug",
    });
    expect(revalidated).toStrictEqual([
      "/blog",
      "/blog/new-slug",
      "/blog/old-slug",
    ]);

    revalidated.length = 0;
    const deleted = await runRequest({
      method: "DELETE",
      email: "editor@example.com",
      body: { id: "post-1" },
    });
    expect(deleted.statusCode).toBe(200);
    expect(revalidated).toStrictEqual(["/blog", "/blog/new-slug"]);
  });

  test("createBlogPost & updateBlogPost set and remove coverImageAssetId", async () => {
    const mock = createMockSanityWriteClient({
      posts: [
        {
          _id: "post-cover",
          title: "Cover Note",
          slug: "cover-note",
          contentFormat: "markdown",
          markdownContent: "Body",
        },
      ],
    });

    await createBlogPost(
      {
        title: "With Cover",
        markdownContent: "Body",
        coverImageAssetId: "image-asset-1",
      },
      mock.client,
    );
    const createdPost = mock.createdDocs.find(
      (d) => (d as { _type?: string })._type === "post",
    ) as Record<string, unknown>;
    expect(createdPost.coverImage).toStrictEqual({
      _type: "image",
      asset: { _type: "reference", _ref: "image-asset-1" },
    });

    await updateBlogPost(
      {
        id: "post-cover",
        title: "Cover Note",
        markdownContent: "Updated body",
        coverImageAssetId: "image-asset-2",
      },
      mock.client,
    );
    expect(mock.patchedDocs.at(-1)?.setData.coverImage).toStrictEqual({
      _type: "image",
      asset: { _type: "reference", _ref: "image-asset-2" },
    });

    await updateBlogPost(
      {
        id: "post-cover",
        title: "Cover Note",
        markdownContent: "Removed cover",
        coverImageAssetId: null,
      },
      mock.client,
    );
    expect(mock.unsetDocs.at(-1)).toStrictEqual({
      id: "post-cover",
      keys: ["coverImage"],
    });
  });

  test("updateSanityCategory & deleteSanityCategory rename, delete, and block deletion when posts reference category", async () => {
    const mock = createMockSanityWriteClient({
      categories: [
        { _id: "cat-used", title: "In Use", slug: "in-use", color: "blue" },
        { _id: "cat-free", title: "Temp Cat", slug: "temp-cat", color: "teal" },
      ],
      posts: [
        {
          _id: "post-using",
          title: "Assigned Note",
          slug: "assigned-note",
          categoryRef: "cat-used",
          contentFormat: "markdown",
          markdownContent: "Hello",
        },
      ],
    });

    const renamed = await updateSanityCategory(
      { id: "cat-free", title: "Đổi Tên Mới" },
      mock.client,
    );
    expect(renamed).toStrictEqual({
      id: "cat-free",
      title: "Đổi Tên Mới",
      slug: "doi-ten-moi",
      color: "teal",
    });

    let errInUse: unknown = null;
    try {
      await deleteSanityCategory("cat-used", mock.client);
    } catch (err) {
      errInUse = err;
    }
    expect(errInUse).toBeInstanceOf(BlogWriteError);
    expect((errInUse as BlogWriteError).statusCode).toBe(400);

    const deleted = await deleteSanityCategory("cat-free", mock.client);
    expect(deleted).toStrictEqual({ id: "cat-free" });
    expect(mock.deletedIds).toContain("cat-free");
  });

  test("createBlogUploadImageHandler enforces auth (401/403), MIME/size validation (400), and uploads (201)", async () => {
    const mock = createMockSanityWriteClient();

    const runUpload = async (opts: {
      method?: string;
      email?: string | null;
      body?: Record<string, unknown>;
    }) => {
      let statusCode = 200;
      let jsonBody: unknown = null;

      const handler = createBlogUploadImageHandler({
        getSession: async () =>
          opts.email ? { user: { email: opts.email } } : null,
        getClient: () => mock.client,
        isEditor: (email) => email === "editor@example.com",
      });

      await handler(
        {
          method: opts.method ?? "POST",
          body: opts.body ?? {},
        } as never,
        {
          setHeader: () => undefined,
          status: (code: number) => {
            statusCode = code;
            return {
              json: (payload: unknown) => {
                jsonBody = payload;
                return undefined;
              },
            };
          },
        } as never,
      );

      return { statusCode, jsonBody };
    };

    expect((await runUpload({ email: null })).statusCode).toBe(401);
    expect((await runUpload({ email: "user@example.com" })).statusCode).toBe(
      403,
    );

    const badMime = await runUpload({
      email: "editor@example.com",
      body: {
        dataUrl: "data:text/plain;base64,SGVsbG8=",
        filename: "note.txt",
      },
    });
    expect(badMime.statusCode).toBe(400);

    const oversized = Buffer.alloc(6 * 1024 * 1024 + 10, 1).toString("base64");
    const tooBig = await runUpload({
      email: "editor@example.com",
      body: {
        dataUrl: `data:image/png;base64,${oversized}`,
        filename: "big.png",
      },
    });
    expect(tooBig.statusCode).toBe(400);

    const validBase64 = Buffer.from("fake-png-bytes").toString("base64");
    const ok = await runUpload({
      email: "editor@example.com",
      body: {
        dataUrl: `data:image/png;base64,${validBase64}`,
        filename: "../screenshot.png",
      },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.jsonBody).toStrictEqual({
      assetId: "image-asset-1",
      url: "https://cdn.sanity.io/images/480e3kzp/production/test-1.png",
    });
    expect(mock.uploadedAssets[0]?.contentType).toBe("image/png");
    expect(mock.uploadedAssets[0]?.filename).toBe("screenshot.png");
  });
});
