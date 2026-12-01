/**
 * Node.js 26 removed `buffer.SlowBuffer`, which breaks legacy packages such as
 * `buffer-equal-constant-time@1.0.1` (pulled in by `jsonwebtoken`).
 * Alias `SlowBuffer` to `Buffer` before `jsonwebtoken` initializes.
 */
if (typeof process !== "undefined" && process.versions?.node) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodeBuffer = require("buffer") as {
      Buffer: typeof Buffer;
      SlowBuffer?: typeof Buffer;
    };
    if (nodeBuffer && !nodeBuffer.SlowBuffer) {
      nodeBuffer.SlowBuffer = nodeBuffer.Buffer;
    }
  } catch {
    // Ignore in non-Node runtimes
  }
}

export {};
