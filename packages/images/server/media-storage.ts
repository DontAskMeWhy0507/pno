import crypto from "crypto";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  MAX_PACK_COUNT,
  parseHttpByteRange,
  resolvePackEntry,
  type PackIndexManifest,
} from "@pno/lib/src/anki/media-pack";

export interface MediaFileInput {
  name: string;
  content: Buffer;
}

export interface MediaS3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
  maxBytes: number;
  maxObjects: number;
  isR2: boolean;
}

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: "BYTE_QUOTA_REACHED" | "OBJECT_QUOTA_REACHED";
  projectedBytes: number;
  projectedObjects: number;
}

export interface MediaBatchUploadResult {
  mediaBase: string;
  provider: "s3" | "github";
  fallbackUsed: boolean;
  reason?: string;
}

export interface SingleMediaUploadResult {
  url: string;
  provider: "s3" | "github";
  fallbackUsed: boolean;
  reason?: string;
}

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const QUOTA_CACHE_TTL_MS = 10 * 60 * 1000;
const S3_CONCURRENCY = 16;
const GH_BLOB_CONCURRENCY = 16;

let cachedS3Usage: {
  key: string;
  totalBytes: number;
  objectCount: number;
  fetchedAt: number;
} | null = null;

let cachedS3Client: {
  key: string;
  client: S3Client;
} | null = null;

export function sanitizeMediaFileName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "media";
  return base.replace(INVALID_FILENAME_CHARS, "_").slice(0, 180) || "media";
}

export function detectMediaContentType(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "m4a":
      return "audio/mp4";
    case "ogg":
      return "audio/ogg";
    case "webm":
      return "audio/webm";
    case "mp4":
      return "video/mp4";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

export function formatSafeStorageError(err: unknown): string {
  if (!err || typeof err !== "object") {
    return typeof err === "string" ? err.slice(0, 200) : "Unknown storage error";
  }
  const e = err as {
    name?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const status = e.$metadata?.httpStatusCode
    ? ` [HTTP ${e.$metadata.httpStatusCode}]`
    : "";
  const raw = `${e.name ?? "Error"}: ${e.message ?? "Storage request failed"}${status}`;
  // Strip signed query parameters or credential-like substrings if present
  return raw
    .replace(/X-Amz-[A-Za-z0-9-]+=[A-Za-z0-9%._~/-]+/g, "X-Amz-*=[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 300);
}

export function evaluateS3QuotaHeadroom(params: {
  currentBytes: number;
  currentObjects: number;
  incomingBytes: number;
  incomingObjects: number;
  maxBytes: number;
  maxObjects: number;
}): QuotaCheckResult {
  const projectedBytes = params.currentBytes + Math.max(0, params.incomingBytes);
  const projectedObjects =
    params.currentObjects + Math.max(0, params.incomingObjects);

  if (projectedBytes > params.maxBytes) {
    return {
      allowed: false,
      reason: "BYTE_QUOTA_REACHED",
      projectedBytes,
      projectedObjects,
    };
  }
  if (projectedObjects > params.maxObjects) {
    return {
      allowed: false,
      reason: "OBJECT_QUOTA_REACHED",
      projectedBytes,
      projectedObjects,
    };
  }
  return {
    allowed: true,
    projectedBytes,
    projectedObjects,
  };
}

export function getMediaS3Config(): MediaS3Config | null {
  const endpoint =
    process.env.MEDIA_S3_ENDPOINT?.trim() ||
    (process.env.R2_ACCOUNT_ID?.trim()
      ? `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`
      : "");
  const bucket =
    process.env.MEDIA_S3_BUCKET?.trim() ||
    process.env.ASSETS_BUCKET_NAME?.trim() ||
    "";
  const accessKeyId =
    process.env.MEDIA_S3_ACCESS_KEY_ID?.trim() ||
    process.env.R2_ACCESS_KEY_ID?.trim() ||
    "";
  const secretAccessKey =
    process.env.MEDIA_S3_SECRET_ACCESS_KEY?.trim() ||
    process.env.R2_SECRET_ACCESS_KEY?.trim() ||
    "";
  const publicUrl = (
    process.env.MEDIA_S3_PUBLIC_URL?.trim() ||
    process.env.ASSETS_BUCKET_URL?.trim() ||
    ""
  ).replace(/\/+$/, "");

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey || !publicUrl) {
    return null;
  }

  const isR2 = endpoint.includes("r2.cloudflarestorage.com");
  const defaultMaxBytes = isR2 ? 9_000_000_000 : 4_500_000_000; // 90% hard cap
  const defaultMaxObjects = isR2 ? 500_000 : 90_000;

  const parsedMaxBytes = Number(process.env.MEDIA_S3_MAX_BYTES);
  const parsedMaxObjects = Number(process.env.MEDIA_S3_MAX_OBJECTS);

  return {
    endpoint: endpoint.replace(/\/+$/, ""),
    region: process.env.MEDIA_S3_REGION?.trim() || "auto",
    bucket,
    accessKeyId,
    secretAccessKey,
    publicUrl,
    maxBytes:
      Number.isFinite(parsedMaxBytes) && parsedMaxBytes > 0
        ? parsedMaxBytes
        : defaultMaxBytes,
    maxObjects:
      Number.isFinite(parsedMaxObjects) && parsedMaxObjects > 0
        ? parsedMaxObjects
        : defaultMaxObjects,
    isR2,
  };
}

function getS3Client(cfg: MediaS3Config): S3Client {
  const cacheKey = `${cfg.endpoint}|${cfg.region}|${cfg.bucket}|${cfg.accessKeyId}`;
  if (cachedS3Client && cachedS3Client.key === cacheKey) {
    return cachedS3Client.client;
  }
  const client = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
  cachedS3Client = { key: cacheKey, client };
  return client;
}

async function getBucketUsage(
  cfg: MediaS3Config,
  client: S3Client,
): Promise<{ totalBytes: number; objectCount: number }> {
  const cacheKey = `${cfg.endpoint}|${cfg.bucket}`;
  const now = Date.now();
  if (
    cachedS3Usage &&
    cachedS3Usage.key === cacheKey &&
    now - cachedS3Usage.fetchedAt < QUOTA_CACHE_TTL_MS
  ) {
    return {
      totalBytes: cachedS3Usage.totalBytes,
      objectCount: cachedS3Usage.objectCount,
    };
  }

  let totalBytes = 0;
  let objectCount = 0;
  let continuationToken: string | undefined;
  const scanStart = Date.now();

  // Paginate until complete or hard cap already reached (stops early on large buckets)
  for (let page = 0; page < 100; page++) {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        ContinuationToken: continuationToken,
        MaxKeys: 1000,
      }),
    );

    const contents = res.Contents ?? [];
    for (const item of contents) {
      totalBytes += Number(item.Size ?? 0);
      objectCount += 1;
    }

    if (totalBytes >= cfg.maxBytes || objectCount >= cfg.maxObjects) {
      break;
    }

    if (
      page >= 2 &&
      Date.now() - scanStart > 3000 &&
      totalBytes < cfg.maxBytes * 0.8 &&
      objectCount < cfg.maxObjects * 0.8
    ) {
      break;
    }

    if (!res.IsTruncated || !res.NextContinuationToken) {
      break;
    }
    continuationToken = res.NextContinuationToken;
  }

  cachedS3Usage = {
    key: cacheKey,
    totalBytes,
    objectCount,
    fetchedAt: now,
  };

  return { totalBytes, objectCount };
}

function recordS3UsageDelta(
  cfg: MediaS3Config,
  addedBytes: number,
  addedObjects: number,
) {
  const cacheKey = `${cfg.endpoint}|${cfg.bucket}`;
  if (cachedS3Usage && cachedS3Usage.key === cacheKey) {
    cachedS3Usage.totalBytes += Math.max(0, addedBytes);
    cachedS3Usage.objectCount += Math.max(0, addedObjects);
  }
}

export interface UploadFilesToS3Options {
  estimatedTotalBytes?: number;
  estimatedTotalObjects?: number;
  skipQuotaCheck?: boolean;
}

export async function uploadFilesToS3(
  files: MediaFileInput[],
  prefix: string,
  optionsOrBytes?: number | UploadFilesToS3Options,
): Promise<{
  mediaBase: string;
  blockedReason?: QuotaCheckResult["reason"];
  errorMessage?: string;
} | null> {
  const cfg = getMediaS3Config();
  if (!cfg || files.length === 0) return null;

  const opts: UploadFilesToS3Options =
    typeof optionsOrBytes === "number"
      ? { estimatedTotalBytes: optionsOrBytes }
      : optionsOrBytes ?? {};

  const client = getS3Client(cfg);
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
  const batchBytes = files.reduce((sum, f) => sum + f.content.length, 0);
  const incomingBytes = Math.max(batchBytes, opts.estimatedTotalBytes ?? 0);
  const incomingObjects = Math.max(files.length, opts.estimatedTotalObjects ?? 0);

  try {
    if (!opts.skipQuotaCheck) {
      const usage = await getBucketUsage(cfg, client);
      const headroom = evaluateS3QuotaHeadroom({
        currentBytes: usage.totalBytes,
        currentObjects: usage.objectCount,
        incomingBytes,
        incomingObjects,
        maxBytes: cfg.maxBytes,
        maxObjects: cfg.maxObjects,
      });

      if (!headroom.allowed) {
        console.warn(
          `[MediaStorage] S3 hard quota guard triggered (${headroom.reason}): ${headroom.projectedBytes}/${cfg.maxBytes} bytes, ${headroom.projectedObjects}/${cfg.maxObjects} objects. Failing over to backup storage.`,
        );
        return { mediaBase: "", blockedReason: headroom.reason };
      }
    }

    for (let i = 0; i < files.length; i += S3_CONCURRENCY) {
      const chunk = files.slice(i, i + S3_CONCURRENCY);
      await Promise.all(
        chunk.map((file) => {
          const safeName = sanitizeMediaFileName(file.name);
          const key = cleanPrefix ? `${cleanPrefix}/${safeName}` : safeName;
          return client.send(
            new PutObjectCommand({
              Bucket: cfg.bucket,
              Key: key,
              Body: file.content,
              ContentType: detectMediaContentType(safeName),
              CacheControl: "public, max-age=31536000, immutable",
            }),
          );
        }),
      );
    }

    recordS3UsageDelta(cfg, batchBytes, files.length);
    return {
      mediaBase: cleanPrefix ? `${cfg.publicUrl}/${cleanPrefix}` : cfg.publicUrl,
    };
  } catch (err) {
    const safeErr = formatSafeStorageError(err);
    console.warn("[MediaStorage] S3 upload failed, triggering failover:", safeErr);
    return { mediaBase: "", errorMessage: safeErr };
  }
}

export async function uploadFilesToGithubMediaWithDiagnostics(
  files: MediaFileInput[],
  prefix: string,
): Promise<{ mediaBase: string | null; errorMessage?: string }> {
  const ghToken = process.env.GITHUB_MEDIA_TOKEN?.trim();
  if (!ghToken) {
    return { mediaBase: null, errorMessage: "GITHUB_MEDIA_TOKEN not configured" };
  }
  if (files.length === 0) return { mediaBase: null };

  const owner = process.env.GITHUB_MEDIA_OWNER?.trim() || "DontAskMeWhy0507";
  const repo = process.env.GITHUB_MEDIA_REPO?.trim() || "quenti-media";
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
  const headers = {
    Authorization: `Bearer ${ghToken}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };

  try {
    // 1. Create Git blobs once in parallel batches of 16
    const blobs: {
      path: string;
      mode: "100644";
      type: "blob";
      sha: string;
    }[] = [];

    for (let i = 0; i < files.length; i += GH_BLOB_CONCURRENCY) {
      const chunk = files.slice(i, i + GH_BLOB_CONCURRENCY);
      const created = await Promise.all(
        chunk.map(async (f) => {
          const safeName = sanitizeMediaFileName(f.name);
          const blobRes = await fetch(
            `https://api.github.com/repos/${owner}/${repo}/git/blobs`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                content: f.content.toString("base64"),
                encoding: "base64",
              }),
              signal: AbortSignal.timeout(20_000),
            },
          );
          if (!blobRes.ok) return null;
          const blobJson = (await blobRes.json()) as { sha?: string };
          return blobJson.sha
            ? {
                path: cleanPrefix ? `${cleanPrefix}/${safeName}` : safeName,
                mode: "100644" as const,
                type: "blob" as const,
                sha: blobJson.sha,
              }
            : null;
        }),
      );
      for (const item of created) {
        if (item) blobs.push(item);
      }
    }

    if (blobs.length === 0) {
      return { mediaBase: null, errorMessage: "GitHub blob creation returned 0 blobs" };
    }

    // 2. Attach blobs onto latest HEAD without force-overwriting concurrent batches
    for (let attempt = 0; attempt < 4; attempt++) {
      const refRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/main`,
        { headers, signal: AbortSignal.timeout(10_000) },
      );
      if (!refRes.ok) throw new Error(`GitHub ref fetch failed (${refRes.status})`);
      const refJson = (await refRes.json()) as { object?: { sha?: string } };
      const parentCommitSha = refJson.object?.sha;
      if (!parentCommitSha) throw new Error("Missing HEAD commit SHA");

      const commitRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/commits/${parentCommitSha}`,
        { headers, signal: AbortSignal.timeout(10_000) },
      );
      if (!commitRes.ok)
        throw new Error(`GitHub commit fetch failed (${commitRes.status})`);
      const commitJson = (await commitRes.json()) as { tree?: { sha?: string } };
      const baseTreeSha = commitJson.tree?.sha;
      if (!baseTreeSha) throw new Error("Missing base tree SHA");

      const newTreeRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/trees`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: blobs,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!newTreeRes.ok)
        throw new Error(`GitHub tree creation failed (${newTreeRes.status})`);
      const newTreeJson = (await newTreeRes.json()) as { sha?: string };
      if (!newTreeJson.sha) throw new Error("Missing new tree SHA");

      const newCommitRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/commits`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            message: `Media upload batch (${blobs.length} files)`,
            tree: newTreeJson.sha,
            parents: [parentCommitSha],
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!newCommitRes.ok)
        throw new Error(`GitHub commit creation failed (${newCommitRes.status})`);
      const newCommitJson = (await newCommitRes.json()) as { sha?: string };
      if (!newCommitJson.sha) throw new Error("Missing new commit SHA");

      const updateRefRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/main`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            sha: newCommitJson.sha,
            force: false,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (updateRefRes.ok) {
        return {
          mediaBase: cleanPrefix
            ? `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/${cleanPrefix}`
            : `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main`,
        };
      }

      if (updateRefRes.status === 409 || updateRefRes.status === 422) {
        continue; // Parallel batch advanced HEAD; retry on new HEAD without re-uploading blobs
      }

      throw new Error(`GitHub ref update failed (${updateRefRes.status})`);
    }

    throw new Error("GitHub ref update conflicted after retries");
  } catch (err) {
    const safeErr = formatSafeStorageError(err);
    console.warn("[MediaStorage] GitHub backup batch upload warning:", safeErr);
    return { mediaBase: null, errorMessage: safeErr };
  }
}

export async function uploadFilesToGithubMedia(
  files: MediaFileInput[],
  prefix: string,
): Promise<string | null> {
  const res = await uploadFilesToGithubMediaWithDiagnostics(files, prefix);
  return res.mediaBase;
}

export interface MediaBatchDiagnostics {
  result: MediaBatchUploadResult | null;
  s3Configured: boolean;
  githubConfigured: boolean;
  s3Error?: string;
  githubError?: string;
}

export async function uploadMediaBatchWithDiagnostics(
  files: MediaFileInput[],
  prefix: string,
  options?: UploadFilesToS3Options,
): Promise<MediaBatchDiagnostics> {
  const s3Configured = Boolean(getMediaS3Config());
  const githubConfigured = Boolean(process.env.GITHUB_MEDIA_TOKEN?.trim());

  if (files.length === 0) {
    return { result: null, s3Configured, githubConfigured };
  }

  let failoverReason: string | undefined;
  let s3Error: string | undefined;

  if (s3Configured) {
    const s3Res = await uploadFilesToS3(files, prefix, options);
    if (s3Res && s3Res.mediaBase && !s3Res.blockedReason) {
      return {
        result: {
          mediaBase: s3Res.mediaBase,
          provider: "s3",
          fallbackUsed: false,
        },
        s3Configured,
        githubConfigured,
      };
    }
    failoverReason = s3Res?.blockedReason ?? "S3_UPLOAD_FAILED";
    s3Error = s3Res?.errorMessage ?? s3Res?.blockedReason;
  }

  const ghRes = await uploadFilesToGithubMediaWithDiagnostics(files, prefix);
  if (ghRes.mediaBase) {
    return {
      result: {
        mediaBase: ghRes.mediaBase,
        provider: "github",
        fallbackUsed: s3Configured,
        reason: failoverReason,
      },
      s3Configured,
      githubConfigured,
      s3Error,
    };
  }

  return {
    result: null,
    s3Configured,
    githubConfigured,
    s3Error,
    githubError: ghRes.errorMessage,
  };
}

export async function uploadMediaBatchWithFailover(
  files: MediaFileInput[],
  prefix: string,
  options?: UploadFilesToS3Options,
): Promise<MediaBatchUploadResult | null> {
  const outcome = await uploadMediaBatchWithDiagnostics(files, prefix, options);
  return outcome.result;
}

export function createMediaWorkerToken(params: {
  prefix: string;
  secret: string;
  ttlSeconds?: number;
}): string {
  const cleanPrefix = params.prefix.replace(/^\/+|\/+$/g, "");
  const ttlSeconds = params.ttlSeconds ?? 900;
  const payload = {
    prefix: cleanPrefix,
    exp: Date.now() + ttlSeconds * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sigB64 = crypto
    .createHmac("sha256", params.secret)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

export type PresignedMediaUploadResult =
  | {
      mode: "worker";
      workerUrl: string;
      token: string;
      mediaBase: string;
      maxBatchFiles: number;
      maxBatchBytes: number;
    }
  | {
      mode: "presigned";
      mediaBase: string;
      uploads: {
        name: string;
        safeName: string;
        url: string;
        contentType: string;
      }[];
    }
  | {
      mode: "batch";
      forceBackup: boolean;
      reason: string;
      errorMessage?: string;
    };

export async function createPresignedMediaUploads(params: {
  filenames: string[];
  prefix: string;
  estimatedTotalBytes?: number;
  estimatedTotalObjects?: number;
  skipQuotaCheck?: boolean;
  expiresInSeconds?: number;
  forcePresigned?: boolean;
  preferWorker?: boolean;
}): Promise<PresignedMediaUploadResult> {
  const cfg = getMediaS3Config();
  if (!cfg) {
    return {
      mode: "batch",
      forceBackup: false,
      reason: "S3_NOT_CONFIGURED",
    };
  }

  const client = getS3Client(cfg);
  const cleanPrefix = params.prefix.replace(/^\/+|\/+$/g, "");

  try {
    if (!params.skipQuotaCheck) {
      const usage = await getBucketUsage(cfg, client);
      const headroom = evaluateS3QuotaHeadroom({
        currentBytes: usage.totalBytes,
        currentObjects: usage.objectCount,
        incomingBytes: params.estimatedTotalBytes ?? 0,
        incomingObjects: Math.max(
          params.filenames.length,
          params.estimatedTotalObjects ?? 0,
        ),
        maxBytes: cfg.maxBytes,
        maxObjects: cfg.maxObjects,
      });

      if (!headroom.allowed) {
        console.warn(
          `[MediaStorage] S3 hard quota guard triggered (${headroom.reason}) during presign: ${headroom.projectedBytes}/${cfg.maxBytes} bytes, ${headroom.projectedObjects}/${cfg.maxObjects} objects.`,
        );
        return {
          mode: "batch",
          forceBackup: true,
          reason: headroom.reason ?? "BYTE_QUOTA_REACHED",
        };
      }
    }

    const workerUrl = process.env.MEDIA_WORKER_URL?.trim().replace(/\/+$/, "");
    const workerSecret = process.env.MEDIA_WORKER_SECRET?.trim();
    const expiresIn = params.expiresInSeconds ?? 900;

    if (
      workerUrl &&
      workerSecret &&
      params.preferWorker === true &&
      !params.forcePresigned
    ) {
      const token = createMediaWorkerToken({
        prefix: cleanPrefix,
        secret: workerSecret,
        ttlSeconds: expiresIn,
      });
      return {
        mode: "worker",
        workerUrl,
        token,
        mediaBase: cleanPrefix ? `${cfg.publicUrl}/${cleanPrefix}` : cfg.publicUrl,
        maxBatchFiles: 40,
        maxBatchBytes: 2_500_000,
      };
    }

    const uploads = await Promise.all(
      params.filenames.map(async (rawName) => {
        const safeName = sanitizeMediaFileName(rawName);
        const key = cleanPrefix ? `${cleanPrefix}/${safeName}` : safeName;
        const contentType = detectMediaContentType(safeName);
        const url = await getSignedUrl(
          client,
          new PutObjectCommand({
            Bucket: cfg.bucket,
            Key: key,
            ContentType: contentType,
          }),
          { expiresIn },
        );
        return {
          name: rawName,
          safeName,
          url,
          contentType,
        };
      }),
    );

    return {
      mode: "presigned",
      mediaBase: cleanPrefix ? `${cfg.publicUrl}/${cleanPrefix}` : cfg.publicUrl,
      uploads,
    };
  } catch (err) {
    const safeErr = formatSafeStorageError(err);
    console.warn("[MediaStorage] S3 presign failed, falling back to batch:", safeErr);
    return {
      mode: "batch",
      forceBackup: false,
      reason: "S3_PRESIGN_FAILED",
      errorMessage: safeErr,
    };
  }
}

export async function uploadSingleMediaWithFailover(
  file: MediaFileInput,
  fullKey: string,
): Promise<SingleMediaUploadResult | null> {
  const normalizedKey = fullKey.replace(/^\/+|\/+$/g, "");
  const lastSlash = normalizedKey.lastIndexOf("/");
  const prefix = lastSlash === -1 ? "" : normalizedKey.slice(0, lastSlash);
  const fileName =
    lastSlash === -1 ? normalizedKey : normalizedKey.slice(lastSlash + 1);

  const cfg = getMediaS3Config();
  let failoverReason: string | undefined;

  if (cfg) {
    const res = await uploadFilesToS3(
      [{ name: fileName, content: file.content }],
      prefix,
    );
    if (res && res.mediaBase && !res.blockedReason) {
      return {
        url: `${cfg.publicUrl}/${normalizedKey.split("/").map(encodeURIComponent).join("/")}`,
        provider: "s3",
        fallbackUsed: false,
      };
    }
    failoverReason = res?.blockedReason ?? "S3_UPLOAD_FAILED";
  }

  const ghToken = process.env.GITHUB_MEDIA_TOKEN?.trim();
  if (ghToken) {
    const owner = process.env.GITHUB_MEDIA_OWNER?.trim() || "DontAskMeWhy0507";
    const repo = process.env.GITHUB_MEDIA_REPO?.trim() || "quenti-media";
    const encodedPath = normalizedKey
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}`;

    try {
      let existingSha: string | undefined;
      const checkRes = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (checkRes.ok) {
        const existingJson = (await checkRes.json()) as { sha?: string };
        existingSha = existingJson.sha;
      }

      const putRes = await fetch(apiUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: `upload media ${fileName}`,
          content: file.content.toString("base64"),
          ...(existingSha ? { sha: existingSha } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      });

      if (putRes.ok) {
        return {
          url: `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/${encodedPath}`,
          provider: "github",
          fallbackUsed: Boolean(cfg),
          reason: failoverReason,
        };
      }
    } catch (err) {
      console.warn("[MediaStorage] GitHub single upload warning:", err);
    }
  }

  return null;
}

export const TEMP_COLLECTION_KEY_PATTERN =
  /^anki\/tmp\/[a-zA-Z0-9_-]{1,40}\/collection\.zip$/;

export type PresignedCollectionUploadResult =
  | {
      mode: "presigned";
      uploadUrl: string;
      objectKey: string;
    }
  | {
      mode: "inline";
      reason: string;
    };

export async function createPresignedCollectionUpload(
  importId: string,
  expiresInSeconds = 900,
): Promise<PresignedCollectionUploadResult> {
  const cfg = getMediaS3Config();
  if (!cfg) {
    return { mode: "inline", reason: "S3_NOT_CONFIGURED" };
  }

  const safeImportId =
    importId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const objectKey = `anki/tmp/${safeImportId}/collection.zip`;
  const client = getS3Client(cfg);

  try {
    const uploadUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: objectKey,
        ContentType: "application/zip",
      }),
      { expiresIn: expiresInSeconds },
    );
    return {
      mode: "presigned",
      uploadUrl,
      objectKey,
    };
  } catch (err) {
    const safeErr = formatSafeStorageError(err);
    console.warn("[MediaStorage] Presign collection failed:", safeErr);
    return { mode: "inline", reason: "S3_PRESIGN_FAILED" };
  }
}

export async function downloadAndDeleteTempCollection(
  objectKey: string,
): Promise<Buffer> {
  if (!TEMP_COLLECTION_KEY_PATTERN.test(objectKey)) {
    throw new Error("Invalid temporary collection key.");
  }
  const cfg = getMediaS3Config();
  if (!cfg) {
    throw new Error("Object storage is not configured for collection download.");
  }

  const client = getS3Client(cfg);
  try {
    const res = await client.send(
      new GetObjectCommand({
        Bucket: cfg.bucket,
        Key: objectKey,
      }),
    );
    if (!res.Body) {
      throw new Error("Temporary collection object was empty.");
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  } finally {
    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: cfg.bucket,
          Key: objectKey,
        }),
      );
    } catch (cleanupErr) {
      console.warn(
        "[MediaStorage] Failed to delete temporary collection object:",
        formatSafeStorageError(cleanupErr),
      );
    }
  }
}

export const SPEED_TEST_PREFIX_PATTERN =
  /^anki\/imports\/speedtest_[a-zA-Z0-9_-]{1,30}$/;

export async function deleteTempSpeedTestPrefix(
  prefix: string,
): Promise<{ deletedCount: number }> {
  if (!SPEED_TEST_PREFIX_PATTERN.test(prefix)) {
    throw new Error("Invalid speed-test prefix.");
  }
  const cfg = getMediaS3Config();
  if (!cfg) {
    return { deletedCount: 0 };
  }

  const client = getS3Client(cfg);
  let deletedCount = 0;
  let continuationToken: string | undefined;

  do {
    const listRes = await client.send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: `${prefix}/`,
        ContinuationToken: continuationToken,
        MaxKeys: 1000,
      }),
    );

    const keys = (listRes.Contents ?? [])
      .map((item) => item.Key)
      .filter((key): key is string => Boolean(key));

    if (keys.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: cfg.bucket,
          Delete: {
            Objects: keys.map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      deletedCount += keys.length;
    }

    continuationToken = listRes.IsTruncated
      ? listRes.NextContinuationToken
      : undefined;
  } while (continuationToken);

  return { deletedCount };
}

export const PACK_IMPORT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;
const ANKI_IMPORT_ID_URL_PATTERN =
  /\/(?:m|pack-media|anki\/imports)\/([a-zA-Z0-9_-]{1,40})(?:\/|["'\s<>?]|$)/g;
const PACK_MANIFEST_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHED_MANIFESTS = 25;

const packManifestCache = new Map<
  string,
  { manifest: PackIndexManifest; fetchedAt: number }
>();

export function extractAnkiImportIdsFromTexts(
  texts: Array<string | null | undefined>,
): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    ANKI_IMPORT_ID_URL_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ANKI_IMPORT_ID_URL_PATTERN.exec(text)) !== null) {
      const id = match[1];
      if (id && PACK_IMPORT_ID_PATTERN.test(id)) {
        found.add(id);
      }
    }
  }
  return Array.from(found);
}

export async function deleteAnkiImportPrefix(
  importId: string,
): Promise<{ deletedCount: number; deletedBytes: number }> {
  if (!PACK_IMPORT_ID_PATTERN.test(importId)) {
    throw new Error("Invalid Anki import ID.");
  }
  const cfg = getMediaS3Config();
  if (!cfg) {
    return { deletedCount: 0, deletedBytes: 0 };
  }

  packManifestCache.delete(`${cfg.bucket}|${importId}`);
  const client = getS3Client(cfg);
  const prefix = `anki/imports/${importId}/`;
  let deletedCount = 0;
  let deletedBytes = 0;
  let continuationToken: string | undefined;

  do {
    const listRes = await client.send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
        MaxKeys: 1000,
      }),
    );

    const items = (listRes.Contents ?? []).filter(
      (item): item is { Key: string; Size?: number } => Boolean(item.Key),
    );

    if (items.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: cfg.bucket,
          Delete: {
            Objects: items.map((item) => ({ Key: item.Key })),
            Quiet: true,
          },
        }),
      );
      deletedCount += items.length;
      for (const item of items) {
        deletedBytes += Number(item.Size ?? 0);
      }
    }

    continuationToken = listRes.IsTruncated
      ? listRes.NextContinuationToken
      : undefined;
  } while (continuationToken);

  const cacheKey = `${cfg.endpoint}|${cfg.bucket}`;
  if (cachedS3Usage && cachedS3Usage.key === cacheKey && deletedCount > 0) {
    cachedS3Usage.totalBytes = Math.max(0, cachedS3Usage.totalBytes - deletedBytes);
    cachedS3Usage.objectCount = Math.max(0, cachedS3Usage.objectCount - deletedCount);
  }

  return { deletedCount, deletedBytes };
}

export type PresignedPackUploadPlanResult =
  | {
      mode: "pack";
      importId: string;
      mediaBase: string;
      indexUploadUrl: string;
      packUploadUrls: string[];
    }
  | {
      mode: "legacy";
      forceBackup?: boolean;
      reason: string;
    };

export async function createPresignedPackUploadPlan(params: {
  importId: string;
  estimatedTotalBytes?: number;
  packCount?: number;
  expiresInSeconds?: number;
}): Promise<PresignedPackUploadPlanResult> {
  const cfg = getMediaS3Config();
  if (!cfg) {
    return { mode: "legacy", reason: "S3_NOT_CONFIGURED" };
  }

  const safeId =
    params.importId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) ||
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  if (!PACK_IMPORT_ID_PATTERN.test(safeId)) {
    return { mode: "legacy", reason: "INVALID_IMPORT_ID" };
  }

  const safePackCount = Math.min(
    MAX_PACK_COUNT,
    Math.max(1, Math.round(params.packCount ?? MAX_PACK_COUNT)),
  );
  const client = getS3Client(cfg);

  try {
    const usage = await getBucketUsage(cfg, client);
    const headroom = evaluateS3QuotaHeadroom({
      currentBytes: usage.totalBytes,
      currentObjects: usage.objectCount,
      incomingBytes: params.estimatedTotalBytes ?? 0,
      incomingObjects: safePackCount + 1,
      maxBytes: cfg.maxBytes,
      maxObjects: cfg.maxObjects,
    });

    if (!headroom.allowed) {
      return {
        mode: "legacy",
        forceBackup: true,
        reason: headroom.reason ?? "BYTE_QUOTA_REACHED",
      };
    }

    const expiresIn = params.expiresInSeconds ?? 1800;
    const baseKey = `anki/imports/${safeId}`;

    const [indexUploadUrl, packUploadUrls] = await Promise.all([
      getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: `${baseKey}/index.json`,
          ContentType: "application/json",
        }),
        { expiresIn },
      ),
      Promise.all(
        Array.from({ length: safePackCount }, (_, idx) =>
          getSignedUrl(
            client,
            new PutObjectCommand({
              Bucket: cfg.bucket,
              Key: `${baseKey}/pack_${idx}.bin`,
              ContentType: "application/octet-stream",
            }),
            { expiresIn },
          ),
        ),
      ),
    ]);

    const workerUrl = process.env.MEDIA_WORKER_URL?.trim().replace(/\/+$/, "");
    const mediaBase = workerUrl
      ? `${workerUrl}/m/${safeId}`
      : `/api/anki/pack-media/${safeId}`;

    return {
      mode: "pack",
      importId: safeId,
      mediaBase,
      indexUploadUrl,
      packUploadUrls,
    };
  } catch (err) {
    console.warn(
      "[MediaStorage] Presign pack upload plan failed:",
      formatSafeStorageError(err),
    );
    return { mode: "legacy", reason: "S3_PRESIGN_FAILED" };
  }
}

export type PackMediaSliceResult =
  | {
      kind: "ok";
      bytes: Buffer;
      contentType: string;
      isPartial: boolean;
      start: number;
      end: number;
      totalLength: number;
    }
  | {
      kind: "range_not_satisfiable";
      totalLength: number;
    }
  | {
      kind: "not_found";
    };

async function loadPackManifestFromS3(
  cfg: MediaS3Config,
  client: S3Client,
  importId: string,
): Promise<PackIndexManifest | null> {
  const cacheKey = `${cfg.bucket}|${importId}`;
  const now = Date.now();
  const cached = packManifestCache.get(cacheKey);
  if (cached && now - cached.fetchedAt < PACK_MANIFEST_CACHE_TTL_MS) {
    return cached.manifest;
  }

  try {
    const res = await client.send(
      new GetObjectCommand({
        Bucket: cfg.bucket,
        Key: `anki/imports/${importId}/index.json`,
      }),
    );
    if (!res.Body) return null;
    const rawText = await res.Body.transformToString("utf-8");
    const parsed = JSON.parse(rawText) as PackIndexManifest;
    if (!parsed || parsed.v !== 1 || !parsed.f) return null;

    if (packManifestCache.size >= MAX_CACHED_MANIFESTS) {
      const oldestKey = packManifestCache.keys().next().value;
      if (oldestKey) packManifestCache.delete(oldestKey);
    }
    packManifestCache.set(cacheKey, { manifest: parsed, fetchedAt: now });
    return parsed;
  } catch {
    // Do not cache missing manifests so active background syncs become readable as soon as index.json lands
    return null;
  }
}

export async function readPackMediaSliceFromS3(params: {
  importId: string;
  filename: string;
  rangeHeader?: string | null;
  headOnly?: boolean;
}): Promise<PackMediaSliceResult> {
  if (!PACK_IMPORT_ID_PATTERN.test(params.importId)) {
    return { kind: "not_found" };
  }
  const cfg = getMediaS3Config();
  if (!cfg) {
    return { kind: "not_found" };
  }

  const client = getS3Client(cfg);
  const manifest = await loadPackManifestFromS3(cfg, client, params.importId);
  if (!manifest) {
    return { kind: "not_found" };
  }

  const entry = resolvePackEntry(manifest, params.filename);
  if (!entry) {
    return { kind: "not_found" };
  }

  const [packIdx, fileOffset, fileLen] = entry;
  const safeName = sanitizeMediaFileName(params.filename);
  const contentType = detectMediaContentType(safeName);

  const range = parseHttpByteRange(params.rangeHeader, fileLen);
  if (range === "invalid") {
    return { kind: "range_not_satisfiable", totalLength: fileLen };
  }

  if (params.headOnly || fileLen === 0) {
    return {
      kind: "ok",
      bytes: Buffer.alloc(0),
      contentType,
      isPartial: range.isPartial,
      start: range.start,
      end: range.end,
      totalLength: fileLen,
    };
  }

  try {
    const sliceRes = await client.send(
      new GetObjectCommand({
        Bucket: cfg.bucket,
        Key: `anki/imports/${params.importId}/pack_${packIdx}.bin`,
        Range: `bytes=${fileOffset + range.start}-${fileOffset + range.end}`,
      }),
    );
    if (!sliceRes.Body) {
      return { kind: "not_found" };
    }
    const bytes = Buffer.from(await sliceRes.Body.transformToByteArray());
    return {
      kind: "ok",
      bytes,
      contentType,
      isPartial: range.isPartial,
      start: range.start,
      end: range.end,
      totalLength: fileLen,
    };
  } catch {
    return { kind: "not_found" };
  }
}
