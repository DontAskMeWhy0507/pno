export const PACK_TARGET_BYTES = 24 * 1024 * 1024; // 24 MB per pack blob
export const MAX_PACK_COUNT = 32;

export interface PackIndexManifest {
  v: 1;
  /** sanitizedFilename -> [packIdx, byteOffset, byteLength] */
  f: Record<string, [number, number, number]>;
}

export interface FlushedMediaPack {
  packIdx: number;
  bytes: Uint8Array;
  fileCount: number;
}

export interface ParsedByteRange {
  start: number;
  end: number;
  isPartial: boolean;
}

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;

export function sanitizePackFilename(raw: string): string {
  const base = String(raw || "").replace(/\\/g, "/").split("/").pop() ?? "media";
  return base.replace(INVALID_FILENAME_CHARS, "_").slice(0, 180) || "media";
}

/**
 * Looks up `[packIdx, byteOffset, byteLength]` in a pack manifest,
 * trying raw sanitized name first and then URI-decoded sanitized name.
 */
export function resolvePackEntry(
  manifest: PackIndexManifest,
  rawName: string,
): [number, number, number] | null {
  if (!manifest || manifest.v !== 1 || !manifest.f) return null;
  const direct = manifest.f[sanitizePackFilename(rawName)];
  if (direct) return direct;

  try {
    const decoded = decodeURIComponent(rawName);
    if (decoded !== rawName) {
      return manifest.f[sanitizePackFilename(decoded)] ?? null;
    }
  } catch {
    // Ignore malformed percent-encoding
  }
  return null;
}

/**
 * Parses an HTTP `Range: bytes=...` header against a known `totalLength`.
 * Supports `bytes=start-end`, `bytes=start-`, and suffix `bytes=-suffix`.
 */
export function parseHttpByteRange(
  rangeHeader: string | null | undefined,
  totalLength: number,
): ParsedByteRange | "invalid" {
  if (!rangeHeader || totalLength <= 0) {
    return {
      start: 0,
      end: Math.max(0, totalLength - 1),
      isPartial: false,
    };
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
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

/**
 * Streaming pack accumulator: packs media files sequentially into ~targetBytes
 * binary blobs (`pack_0.bin`, `pack_1.bin`, ...) and records exact offsets in `index.json`.
 */
export function createMediaPackBuilder(
  targetBytes: number = PACK_TARGET_BYTES,
  maxPacks: number = MAX_PACK_COUNT,
) {
  const safeTarget = Math.max(256 * 1024, targetBytes);
  const manifest: PackIndexManifest = { v: 1, f: {} };

  let packIdx = 0;
  let currentChunks: Uint8Array[] = [];
  let currentBytes = 0;
  let currentFileCount = 0;
  let totalFiles = 0;
  let totalBytes = 0;
  let totalPacks = 0;

  const flushCurrent = (): FlushedMediaPack | null => {
    if (currentFileCount === 0) return null;
    const out = new Uint8Array(currentBytes);
    let cursor = 0;
    for (const chunk of currentChunks) {
      out.set(chunk, cursor);
      cursor += chunk.byteLength;
    }
    const flushed: FlushedMediaPack = {
      packIdx,
      bytes: out,
      fileCount: currentFileCount,
    };
    packIdx += 1;
    totalPacks += 1;
    currentChunks = [];
    currentBytes = 0;
    currentFileCount = 0;
    return flushed;
  };

  return {
    add(rawName: string, data: Uint8Array): FlushedMediaPack[] {
      const cleanName = sanitizePackFilename(rawName);
      if (manifest.f[cleanName]) {
        return [];
      }

      const flushed: FlushedMediaPack[] = [];
      // Only start a new pack if we haven't hit maxPacks - 1; otherwise append into the final pack
      if (
        currentFileCount > 0 &&
        currentBytes + data.byteLength > safeTarget &&
        packIdx < maxPacks - 1
      ) {
        const done = flushCurrent();
        if (done) flushed.push(done);
      }

      manifest.f[cleanName] = [packIdx, currentBytes, data.byteLength];
      currentChunks.push(data);
      currentBytes += data.byteLength;
      currentFileCount += 1;
      totalFiles += 1;
      totalBytes += data.byteLength;
      return flushed;
    },

    finish(): {
      lastPack: FlushedMediaPack | null;
      manifest: PackIndexManifest;
      totalPacks: number;
      totalFiles: number;
      totalBytes: number;
    } {
      const lastPack = flushCurrent();
      return {
        lastPack,
        manifest,
        totalPacks,
        totalFiles,
        totalBytes,
      };
    },
  };
}
