import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { NextApiRequest, NextApiResponse } from "next";

import {
  getPathsToRevalidate,
  verifyWebhookSecret,
} from "../apps/next/src/modules/blog/revalidate";
import handler from "../apps/next/src/pages/api/blog/revalidate";

const ORIGINAL_SECRET = process.env.SANITY_REVALIDATE_SECRET;

function restoreSecretEnv() {
  if (ORIGINAL_SECRET === undefined) {
    delete process.env.SANITY_REVALIDATE_SECRET;
  } else {
    process.env.SANITY_REVALIDATE_SECRET = ORIGINAL_SECRET;
  }
}

function createMockResponse() {
  const revalidatedPaths: string[] = [];
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown;

  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
    async revalidate(path: string) {
      revalidatedPaths.push(path);
    },
  } as unknown as NextApiResponse;

  return {
    res,
    getHeader: (name: string) => headers[name.toLowerCase()],
    getStatusCode: () => statusCode,
    getJsonBody: () => jsonBody,
    revalidatedPaths,
  };
}

function createMockRequest(options: {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
}): NextApiRequest {
  return {
    method: options.method ?? "POST",
    headers: options.headers ?? {},
    body: options.body,
  } as unknown as NextApiRequest;
}

describe("blog revalidate module", () => {
  beforeEach(() => {
    delete process.env.SANITY_REVALIDATE_SECRET;
  });

  afterEach(() => {
    restoreSecretEnv();
  });

  test("verifyWebhookSecret returns true only for exact non-empty string matches", () => {
    expect(verifyWebhookSecret("super-secret-token", "super-secret-token")).toBe(
      true
    );
    expect(verifyWebhookSecret("super-secret-token", "wrong-secret-token")).toBe(
      false
    );
    expect(verifyWebhookSecret("", "super-secret-token")).toBe(false);
    expect(verifyWebhookSecret("super-secret-token", "")).toBe(false);
    expect(verifyWebhookSecret("", "")).toBe(false);
    expect(verifyWebhookSecret(undefined, "super-secret-token")).toBe(false);
    expect(verifyWebhookSecret("super-secret-token", undefined)).toBe(false);
    expect(
      verifyWebhookSecret(["super-secret-token"], "super-secret-token")
    ).toBe(false);
    expect(verifyWebhookSecret("short", "much-longer-secret")).toBe(false);
    expect(verifyWebhookSecret("é", "a")).toBe(false);
  });

  test("getPathsToRevalidate resolves /blog and /blog/[slug] for valid post payloads", () => {
    expect(
      getPathsToRevalidate({
        _type: "post",
        slug: { current: "my-new-post" },
      })
    ).toStrictEqual({
      paths: ["/blog", "/blog/my-new-post"],
      invalidSlug: false,
    });
  });

  test("getPathsToRevalidate flags invalid post slugs and returns empty paths", () => {
    expect(
      getPathsToRevalidate({
        _type: "post",
        slug: { current: "../secret" },
      })
    ).toStrictEqual({
      paths: [],
      invalidSlug: true,
    });

    expect(
      getPathsToRevalidate({
        _type: "post",
        slug: { current: "" },
      })
    ).toStrictEqual({
      paths: [],
      invalidSlug: true,
    });
  });

  test("getPathsToRevalidate returns /blog for category and non-post payloads", () => {
    expect(getPathsToRevalidate({ _type: "category" })).toStrictEqual({
      paths: ["/blog"],
      invalidSlug: false,
    });

    expect(getPathsToRevalidate(null)).toStrictEqual({
      paths: ["/blog"],
      invalidSlug: false,
    });
  });

  test("API handler enforces POST, secret configuration, auth, slug validation, and revalidates paths", async () => {
    const getRes = createMockResponse();
    await handler(createMockRequest({ method: "GET" }), getRes.res);
    expect(getRes.getStatusCode()).toBe(405);
    expect(getRes.getHeader("allow")).toBe("POST");

    const unsetRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "POST",
        headers: { "x-sanity-secret": "my-secret" },
        body: { _type: "post", slug: { current: "my-new-post" } },
      }),
      unsetRes.res
    );
    expect(unsetRes.getStatusCode()).toBe(500);

    process.env.SANITY_REVALIDATE_SECRET = "my-secret";

    const badSecretRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "POST",
        headers: { "x-sanity-secret": "wrong-secret" },
        body: { _type: "post", slug: { current: "my-new-post" } },
      }),
      badSecretRes.res
    );
    expect(badSecretRes.getStatusCode()).toBe(401);
    expect(badSecretRes.revalidatedPaths).toStrictEqual([]);

    const invalidSlugRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "POST",
        headers: { "x-sanity-secret": "my-secret" },
        body: { _type: "post", slug: { current: "../secret" } },
      }),
      invalidSlugRes.res
    );
    expect(invalidSlugRes.getStatusCode()).toBe(400);
    expect(invalidSlugRes.revalidatedPaths).toStrictEqual([]);

    const okRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "POST",
        headers: { "x-sanity-secret": "my-secret" },
        body: { _type: "post", slug: { current: "my-new-post" } },
      }),
      okRes.res
    );
    expect(okRes.getStatusCode()).toBe(200);
    expect(okRes.revalidatedPaths).toStrictEqual(["/blog", "/blog/my-new-post"]);
    expect(okRes.getJsonBody()).toStrictEqual({
      revalidated: true,
      paths: ["/blog", "/blog/my-new-post"],
    });
  });
});
