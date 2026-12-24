import { existsSync } from "node:fs";
import { join } from "node:path";
import { bytes, digest, directory, fail, MiB, writeNew } from "./files.mjs";
import { checkImage } from "./worker.mjs";

// A browser provides image bytes, never a storage path. Decode them with bounded
// memory in a short-lived worker, then use a stable name to make retries idempotent.
export async function importImage(dir, framework, value) {
  if (typeof value !== "string" || value.length > 12 * MiB) fail("blog_image_invalid");
  const comma = value.indexOf(",");
  const mime = value.slice(0, comma);
  const expected = new Map([
    ["data:image/png;base64", "png"], ["data:image/jpeg;base64", "jpg"], ["data:image/webp;base64", "webp"],
  ]).get(mime);
  if (!expected) fail("blog_image_invalid");
  const body = value.slice(comma + 1);
  const data = Buffer.from(body, "base64");
  if (!data.length || data.length > 8 * MiB || data.toString("base64") !== body) fail("blog_image_invalid");
  const extension = await checkImage(data);
  if (extension !== expected) fail("blog_image_invalid");
  const base = framework === "astro" ? "public" : "static";
  const parent = directory(join(dir, base));
  const dest = directory(join(parent, "uploads"));
  const hash = digest(data);
  const name = hash + "." + extension;
  if (existsSync(join(dest, name))) {
    if (digest(bytes(dest, name)) !== hash) fail("blog_file_changed");
  } else writeNew(dest, name, data);
  return "/uploads/" + name;
}
