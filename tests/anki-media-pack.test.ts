import fs from "fs";
import path from "path";
import {
  createMediaPackBuilder,
  parseHttpByteRange,
  resolvePackEntry,
  sanitizePackFilename,
} from "../packages/lib/src/anki/media-pack";
import { getAnkiFallbackMediaUrl } from "../packages/lib/src/anki/media-fallback";

function loadWorkerHandler() {
  const src = fs.readFileSync(
    path.resolve(__dirname, "../workers/r2-uploader/index.js"),
    "utf8",
  );
  const body = src.replace("export default {", "return {");
  return new Function(body)() as {
    fetch: (request: Request, env: unknown, ctx?: unknown) => Promise<Response>;
  };
}

describe("Anki Media Pack Archive & Range Serving", () => {
  test("createMediaPackBuilder packs files into bounded packs with exact byte offsets", () => {
    const builder = createMediaPackBuilder(300 * 1024, 32);
    const f1 = new Uint8Array(200 * 1024).fill(1);
    const f2 = new Uint8Array(150 * 1024).fill(2); // triggers flush of pack 0
    const f3 = new Uint8Array(50 * 1024).fill(3);

    const flushed1 = builder.add("audio/01_word.mp3", f1);
    expect(flushed1).toHaveLength(0);

    const flushed2 = builder.add("images/02_pic.jpg", f2);
    expect(flushed2).toHaveLength(1);
    expect(flushed2[0]!.packIdx).toBe(0);
    expect(flushed2[0]!.bytes.byteLength).toBe(200 * 1024);

    const flushed3 = builder.add("03_tiny.mp3", f3);
    expect(flushed3).toHaveLength(0);

    const done = builder.finish();
    expect(done.totalPacks).toBe(2);
    expect(done.totalFiles).toBe(3);
    expect(done.lastPack?.packIdx).toBe(1);
    expect(done.lastPack?.bytes.byteLength).toBe(200 * 1024);

    expect(resolvePackEntry(done.manifest, "01_word.mp3")).toEqual([
      0,
      0,
      200 * 1024,
    ]);
    expect(resolvePackEntry(done.manifest, "02_pic.jpg")).toEqual([
      1,
      0,
      150 * 1024,
    ]);
    expect(resolvePackEntry(done.manifest, "03_tiny.mp3")).toEqual([
      1,
      150 * 1024,
      50 * 1024,
    ]);
    expect(resolvePackEntry(done.manifest, "03%5Ftiny.mp3")).toEqual([
      1,
      150 * 1024,
      50 * 1024,
    ]);
  });

  test("sanitizePackFilename strips traversal and illegal chars", () => {
    expect(sanitizePackFilename("../../dir/hello<1>.mp3")).toBe("hello_1_.mp3");
  });

  test("parseHttpByteRange handles full, prefix, suffix, and invalid ranges", () => {
    expect(parseHttpByteRange(undefined, 1000)).toEqual({
      start: 0,
      end: 999,
      isPartial: false,
    });
    expect(parseHttpByteRange("bytes=0-499", 1000)).toEqual({
      start: 0,
      end: 499,
      isPartial: true,
    });
    expect(parseHttpByteRange("bytes=500-", 1000)).toEqual({
      start: 500,
      end: 999,
      isPartial: true,
    });
    expect(parseHttpByteRange("bytes=-200", 1000)).toEqual({
      start: 800,
      end: 999,
      isPartial: true,
    });
    expect(parseHttpByteRange("bytes=1200-1300", 1000)).toBe("invalid");
    expect(parseHttpByteRange("bytes=bad", 1000)).toBe("invalid");
  });

  test("getAnkiFallbackMediaUrl routes Worker pack URLs to Next.js S3 range reader", () => {
    expect(
      getAnkiFallbackMediaUrl(
        "https://pno-r2-uploader.tuantrung0705-23d.workers.dev/m/abc123/word%201.mp3",
      ),
    ).toBe("/api/anki/pack-media/abc123/word%201.mp3");
  });

  test("Cloudflare Worker serves /m/<importId>/<file> with Range 206, HEAD 200, and no-store 404", async () => {
    const worker = loadWorkerHandler();

    const pack0 = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const manifest = {
      v: 1,
      f: {
        "word 1.mp3": [0, 2, 5], // bytes [30, 40, 50, 60, 70]
      },
    };
    const stored = new Map<string, Uint8Array>([
      ["anki/imports/pk1/pack_0.bin", pack0],
      [
        "anki/imports/pk1/index.json",
        new TextEncoder().encode(JSON.stringify(manifest)),
      ],
    ]);

    const mockEnv = {
      UPLOAD_SECRET: "secret",
      BUCKET: {
        head: async (key: string) => {
          const data = stored.get(key);
          return data ? { size: data.byteLength } : null;
        },
        get: async (
          key: string,
          opts?: { range?: { offset: number; length: number } },
        ) => {
          const data = stored.get(key);
          if (!data) return null;
          const sliced = opts?.range
            ? data.subarray(
                opts.range.offset,
                opts.range.offset + opts.range.length,
              )
            : data;
          return {
            size: sliced.byteLength,
            body: sliced,
            json: async () => JSON.parse(new TextDecoder().decode(sliced)),
          };
        },
        put: async () => {},
      },
    };

    // Full GET
    const fullRes = await worker.fetch(
      new Request("https://worker.example.dev/m/pk1/word%201.mp3"),
      mockEnv,
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(fullRes.headers.get("Accept-Ranges")).toBe("bytes");
    expect(fullRes.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(Array.from(new Uint8Array(await fullRes.arrayBuffer()))).toEqual([
      30, 40, 50, 60, 70,
    ]);

    // Partial Range GET (bytes=1-3 -> [40, 50, 60])
    const rangeRes = await worker.fetch(
      new Request("https://worker.example.dev/m/pk1/word%201.mp3", {
        headers: { Range: "bytes=1-3" },
      }),
      mockEnv,
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe("bytes 1-3/5");
    expect(Array.from(new Uint8Array(await rangeRes.arrayBuffer()))).toEqual([
      40, 50, 60,
    ]);

    // HEAD
    const headRes = await worker.fetch(
      new Request("https://worker.example.dev/m/pk1/word%201.mp3", {
        method: "HEAD",
      }),
      mockEnv,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Content-Length")).toBe("5");

    // Missing file -> 404 with Cache-Control: no-store
    const notFoundRes = await worker.fetch(
      new Request("https://worker.example.dev/m/pk1/missing.mp3"),
      mockEnv,
    );
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get("Cache-Control")).toBe("no-store");
  });
});
