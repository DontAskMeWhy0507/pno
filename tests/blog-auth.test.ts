import {
  canEditBlog,
  isSanityWriteConfigured,
} from "../apps/next/src/modules/blog/auth";

describe("blog editor auth helpers", () => {
  const originalProjectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  const originalWriteToken = process.env.SANITY_API_WRITE_TOKEN;
  const originalEditorEmails = process.env.BLOG_EDITOR_EMAILS;

  afterEach(() => {
    if (originalProjectId === undefined) {
      delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
    } else {
      process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = originalProjectId;
    }
    if (originalWriteToken === undefined) {
      delete process.env.SANITY_API_WRITE_TOKEN;
    } else {
      process.env.SANITY_API_WRITE_TOKEN = originalWriteToken;
    }
    if (originalEditorEmails === undefined) {
      delete process.env.BLOG_EDITOR_EMAILS;
    } else {
      process.env.BLOG_EDITOR_EMAILS = originalEditorEmails;
    }
  });

  test("canEditBlog defaults to primary owner email when BLOG_EDITOR_EMAILS is unset", () => {
    delete process.env.BLOG_EDITOR_EMAILS;
    expect(canEditBlog(null)).toBe(false);
    expect(canEditBlog(undefined)).toBe(false);
    expect(canEditBlog("")).toBe(false);
    expect(canEditBlog("stranger@example.com")).toBe(false);
    expect(canEditBlog("tuantrung0705@gmail.com")).toBe(true);
    expect(canEditBlog("  TuanTrung0705@GMAIL.com ")).toBe(true);
  });

  test("canEditBlog respects comma-separated BLOG_EDITOR_EMAILS when configured", () => {
    process.env.BLOG_EDITOR_EMAILS = "alice@example.com,  BOB@Example.com ";
    expect(canEditBlog("alice@example.com")).toBe(true);
    expect(canEditBlog("bob@example.com")).toBe(true);
    expect(canEditBlog("tuantrung0705@gmail.com")).toBe(false);
  });

  test("isSanityWriteConfigured requires both projectId and write token", () => {
    delete process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
    delete process.env.SANITY_API_WRITE_TOKEN;
    expect(isSanityWriteConfigured()).toBe(false);

    process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "480e3kzp";
    expect(isSanityWriteConfigured()).toBe(false);

    process.env.SANITY_API_WRITE_TOKEN = "sk-test";
    expect(isSanityWriteConfigured()).toBe(true);

    process.env.SANITY_API_WRITE_TOKEN = "   ";
    expect(isSanityWriteConfigured()).toBe(false);
  });
});
