import { lstatSync, readFileSync } from "node:fs";
import { join, parse, resolve } from "node:path";

// Both the SDK snapshot and the illustration pipe use this process-local root.
// An explicit override (including an isolated test profile) always wins.
export function useDesktopProfile(env = process.env) {
  if (process.platform !== "win32" || env.ZICODE_STUDIO_SETTINGS_ROOT || !env.LOCALAPPDATA) return;
  const file = join(env.LOCALAPPDATA, "zicode", "desktop-profile.json");
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.size > 4096 || stat.nlink !== 1) throw Error();
    const { schemaVersion, profileRoot } = JSON.parse(readFileSync(file, "utf8"));
    if (schemaVersion !== 1 || typeof profileRoot !== "string" || !/^[a-z]:[\\/]/i.test(profileRoot))
      throw Error();
    const root = resolve(profileRoot);
    if (root === parse(root).root || !lstatSync(root).isDirectory() ||
        !lstatSync(join(root, "profile.json")).isFile() || !lstatSync(join(root, "system")).isDirectory())
      throw Error();
    env.ZICODE_STUDIO_SETTINGS_ROOT = join(root, "system");
  } catch {
    // Don't silently send prompts to a different profile. The SDK rejects an empty scene.
    env.ZICODE_STUDIO_SCENE = "";
    console.warn("无法确认 Studio 资料目录，本次已停用共享设置。请检查桌面资料或指定 ZICODE_STUDIO_SETTINGS_ROOT。");
  }
}
