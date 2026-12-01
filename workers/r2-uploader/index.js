const ALLOWED_ORIGINS = new Set([
  "https://pno-app.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

const MAGIC = [0x50, 0x4e, 0x4f, 0x42]; // "PNOB"
const VERSION = 1;
const MAX_FILES_PER_BATCH = 45;
const PREFIX_PATTERN = /^anki\/imports\/[a-zA-Z0-9_-]{1,40}$/;
const PACK_MEDIA_PATH_PATTERN = /^\/m\/([a-zA-Z0-9_-]{1,40})\/(.+)$/;
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const PUT_CONCURRENCY = 10;
const MANIFEST_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_MANIFESTS = 25;

const manifestCache = new Map();

const textDecoder = new TextDecoder("utf-8", { fatal: false });
const textEncoder = new TextEncoder();

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = new Headers();
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  } else {
    headers.set("Access-Control-Allow-Origin", "https://pno-app.vercel.app");
  }
  headers.set("Vary", "Origin");
  headers.set("Access-Control-Allow-Methods", "POST, GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Range");
  headers.set("Access-Control-Max-Age", "86400");
  return headers;
}

function detectContentType(filename) {
  const ext = String(filename || "").toLowerCase().split(".").pop() || "";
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

function parseByteRange(rangeHeader, totalLength) {
  if (!rangeHeader || totalLength <= 0) {
    return {
      start: 0,
      end: Math.max(0, totalLength - 1),
      isPartial: false,
    };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match) return "invalid";
  const rawStart = match[1];
  const rawEnd = match[2];
  if (!rawStart && !rawEnd) return "invalid";

  let start = 0;
  let end = totalLength - 1;
  if (!rawStart && rawEnd) {
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return "invalid";
    start = Math.max(0, totalLength - suffixLen);
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalLength - 1, Number(rawEnd)) : totalLength - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start > end ||
    start >= totalLength
  ) {
    return "invalid";
  }
  return { start, end, isPartial: true };
}

async function getCachedManifest(bucket, importId) {
  const now = Date.now();
  const cached = manifestCache.get(importId);
  if (cached && now - cached.fetchedAt < MANIFEST_CACHE_TTL_MS) {
    return cached.manifest;
  }

  const obj = await bucket.get(`anki/imports/${importId}/index.json`);
  if (!obj) return null;
  let parsed;
  try {
    parsed = await obj.json();
  } catch {
    return null;
  }
  if (!parsed || parsed.v !== 1 || !parsed.f) return null;

  if (manifestCache.size >= MAX_CACHED_MANIFESTS) {
    const oldest = manifestCache.keys().next().value;
    if (oldest) manifestCache.delete(oldest);
  }
  manifestCache.set(importId, { manifest: parsed, fetchedAt: now });
  return parsed;
}

async function handlePackMediaRequest(request, env, ctx, url) {
  const match = PACK_MEDIA_PATH_PATTERN.exec(url.pathname);
  if (!match) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
    });
  }
  if (!env?.BUCKET) {
    return new Response("Bucket not configured", { status: 500 });
  }

  const importId = match[1];
  const rawSegment = match[2];
  let decodedName = rawSegment;
  try {
    decodedName = decodeURIComponent(rawSegment);
  } catch {
    decodedName = rawSegment;
  }
  const safeName = sanitizeFilename(decodedName);
  const rawSafeName = sanitizeFilename(rawSegment);
  const contentType = detectContentType(safeName);

  const baseHeaders = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  if (contentType === "image/svg+xml") {
    baseHeaders.set(
      "Content-Security-Policy",
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
  }

  const manifest = await getCachedManifest(env.BUCKET, importId);
  if (!manifest) {
    // Fallback to legacy individual object if manifest isn't present
    const legacyKey = `anki/imports/${importId}/${safeName}`;
    const legacyObj =
      request.method === "HEAD"
        ? await env.BUCKET.head(legacyKey)
        : await env.BUCKET.get(legacyKey);
    if (!legacyObj) {
      return new Response("Not Found", {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }
    baseHeaders.set("Cache-Control", "public, max-age=31536000, immutable");
    baseHeaders.set("Content-Length", String(legacyObj.size ?? 0));
    return new Response(
      request.method === "HEAD" ? null : legacyObj.body,
      { status: 200, headers: baseHeaders },
    );
  }

  const entry = manifest.f[safeName] || manifest.f[rawSafeName];
  if (!entry || entry.length < 3) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  const packIdx = entry[0];
  const fileOffset = entry[1];
  const fileLen = entry[2];

  const rangeHeader = request.headers.get("Range");
  const range = parseByteRange(rangeHeader, fileLen);
  if (range === "invalid") {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${fileLen}`,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  baseHeaders.set("Cache-Control", "public, max-age=31536000, immutable");

  if (request.method === "HEAD") {
    baseHeaders.set("Content-Length", String(fileLen));
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  if (fileLen === 0) {
    baseHeaders.set("Content-Length", "0");
    return new Response(new Uint8Array(0), { status: 200, headers: baseHeaders });
  }

  const sliceLen = range.end - range.start + 1;
  const edgeCache =
    !range.isPartial &&
    fileLen <= 5 * 1024 * 1024 &&
    typeof caches !== "undefined" &&
    caches?.default
      ? caches.default
      : null;

  const cacheKey = edgeCache ? new Request(url.toString(), { method: "GET" }) : null;
  if (edgeCache && cacheKey) {
    const hit = await edgeCache.match(cacheKey);
    if (hit) return hit;
  }

  const packKey = `anki/imports/${importId}/pack_${packIdx}.bin`;
  const sliceObj = await env.BUCKET.get(packKey, {
    range: { offset: fileOffset + range.start, length: sliceLen },
  });
  if (!sliceObj || !sliceObj.body) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  baseHeaders.set("Content-Length", String(sliceLen));
  if (range.isPartial) {
    baseHeaders.set(
      "Content-Range",
      `bytes ${range.start}-${range.end}/${fileLen}`,
    );
  }

  const response = new Response(sliceObj.body, {
    status: range.isPartial ? 206 : 200,
    headers: baseHeaders,
  });

  if (edgeCache && cacheKey && ctx?.waitUntil) {
    ctx.waitUntil(edgeCache.put(cacheKey, response.clone()));
  }

  return response;
}

function jsonResponse(request, status, body) {
  const headers = corsHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

function base64UrlToUint8Array(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  const bin = atob(padded + "=".repeat(padLen));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function base64UrlToString(str) {
  return textDecoder.decode(base64UrlToUint8Array(str));
}

async function verifyToken(token, secret) {
  if (!secret || typeof token !== "string") {
    return null;
  }
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);

  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );

  let sigBytes;
  try {
    sigBytes = base64UrlToUint8Array(sigB64);
  } catch {
    return null;
  }

  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    textEncoder.encode(payloadB64),
  );
  if (!valid) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlToString(payloadB64));
  } catch {
    return null;
  }

  if (
    !payload ||
    typeof payload.exp !== "number" ||
    payload.exp <= Date.now() ||
    typeof payload.prefix !== "string" ||
    !PREFIX_PATTERN.test(payload.prefix)
  ) {
    return null;
  }

  return payload;
}

function sanitizeFilename(raw) {
  const base = String(raw || "").replace(/\\/g, "/").split("/").pop() || "media";
  return base.replace(INVALID_FILENAME_CHARS, "_").slice(0, 180) || "media";
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      url.pathname.startsWith("/m/")
    ) {
      return handlePackMediaRequest(request, env, ctx, url);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return jsonResponse(request, 200, { ok: true, service: "pno-r2-uploader" });
    }

    if (request.method !== "POST") {
      return jsonResponse(request, 405, { error: "Method Not Allowed" });
    }

    if (!env?.BUCKET || !env?.UPLOAD_SECRET) {
      return jsonResponse(request, 500, { error: "Worker bindings not configured" });
    }

    let buf;
    try {
      buf = await request.arrayBuffer();
    } catch {
      return jsonResponse(request, 400, { error: "Failed to read request body" });
    }

    if (buf.byteLength < 9) {
      return jsonResponse(request, 400, { error: "Truncated batch payload" });
    }

    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);

    if (
      bytes[0] !== MAGIC[0] ||
      bytes[1] !== MAGIC[1] ||
      bytes[2] !== MAGIC[2] ||
      bytes[3] !== MAGIC[3] ||
      bytes[4] !== VERSION
    ) {
      return jsonResponse(request, 400, { error: "Invalid PNOB batch header" });
    }

    let offset = 5;
    if (offset + 2 > bytes.length) {
      return jsonResponse(request, 400, { error: "Truncated token length" });
    }
    const tokenLen = view.getUint16(offset, false);
    offset += 2;
    if (tokenLen === 0 || offset + tokenLen + 2 > bytes.length) {
      return jsonResponse(request, 400, { error: "Invalid token bounds" });
    }
    const token = textDecoder.decode(bytes.subarray(offset, offset + tokenLen));
    offset += tokenLen;

    const claims = await verifyToken(token, env.UPLOAD_SECRET);
    if (!claims) {
      return jsonResponse(request, 401, { error: "Invalid or expired upload token" });
    }

    const fileCount = view.getUint16(offset, false);
    offset += 2;
    if (fileCount < 1 || fileCount > MAX_FILES_PER_BATCH) {
      return jsonResponse(request, 400, {
        error: `fileCount must be between 1 and ${MAX_FILES_PER_BATCH}`,
      });
    }

    const entries = [];
    let totalBytes = 0;

    for (let i = 0; i < fileCount; i++) {
      if (offset + 2 > bytes.length) {
        return jsonResponse(request, 400, { error: "Truncated filename length" });
      }
      const nameLen = view.getUint16(offset, false);
      offset += 2;
      if (nameLen === 0 || offset + nameLen + 2 > bytes.length) {
        return jsonResponse(request, 400, { error: "Invalid filename bounds" });
      }
      const rawName = textDecoder.decode(bytes.subarray(offset, offset + nameLen));
      offset += nameLen;

      const ctLen = view.getUint16(offset, false);
      offset += 2;
      if (offset + ctLen + 4 > bytes.length) {
        return jsonResponse(request, 400, { error: "Invalid content-type bounds" });
      }
      const contentType =
        ctLen > 0
          ? textDecoder.decode(bytes.subarray(offset, offset + ctLen))
          : "application/octet-stream";
      offset += ctLen;

      const dataLen = view.getUint32(offset, false);
      offset += 4;
      if (offset + dataLen > bytes.length) {
        return jsonResponse(request, 400, { error: "Truncated file data" });
      }
      const dataSlice = bytes.subarray(offset, offset + dataLen);
      offset += dataLen;

      const safeName = sanitizeFilename(rawName);
      entries.push({
        key: `${claims.prefix}/${safeName}`,
        contentType,
        dataSlice,
      });
      totalBytes += dataLen;
    }

    for (let i = 0; i < entries.length; i += PUT_CONCURRENCY) {
      const chunk = entries.slice(i, i + PUT_CONCURRENCY);
      await Promise.all(
        chunk.map((item) =>
          env.BUCKET.put(item.key, item.dataSlice, {
            httpMetadata: {
              contentType: item.contentType,
              cacheControl: "public, max-age=31536000, immutable",
            },
          }),
        ),
      );
    }

    return jsonResponse(request, 200, {
      ok: true,
      uploaded: entries.length,
      bytes: totalBytes,
    });
  },
};
