import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { fail } from "../files.mjs";

// Moderate quality keeps CPU time small on the build and signing runners.
export function compress(bytes) {
  return brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
}

export function decompress(bytes, limit, error) {
  try {
    const { buffer, engine } = brotliDecompressSync(bytes, { info: true, maxOutputLength: limit });
    if (engine.bytesWritten === bytes.length) return buffer;
  } catch { /* Truncated, invalid or over budget. */ }
  fail(error);
}
