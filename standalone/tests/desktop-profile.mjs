import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { useDesktopProfile } from "../desktop-profile.mjs";

test("Windows launcher respects explicit isolation and never falls back from a broken selection",
  { skip: process.platform !== "win32" }, t => {
    const local = mkdtempSync(join(tmpdir(), "blog-profile-"));
    t.after(() => rmSync(local, { recursive: true, force: true }));
    const env = { LOCALAPPDATA: local };
    useDesktopProfile(env);
    assert.deepEqual(env, { LOCALAPPDATA: local });
    mkdirSync(join(local, "zicode"));
    const file = join(local, "zicode", "desktop-profile.json");
    const choose = profileRoot => writeFileSync(file, JSON.stringify({ schemaVersion: 1, profileRoot }));
    for (const invalid of ["relative", "\\\\server\\share", join(local, "missing")]) {
      choose(invalid);
      const broken = { ...env };
      useDesktopProfile(broken);
      assert.equal(broken.ZICODE_STUDIO_SCENE, "");
    }
    const isolated = { ...env, ZICODE_STUDIO_SETTINGS_ROOT: local };
    useDesktopProfile(isolated);
    assert.deepEqual(isolated, { ...env, ZICODE_STUDIO_SETTINGS_ROOT: local });
    const profile = join(local, "资料 1");
    mkdirSync(join(profile, "system"), { recursive: true });
    writeFileSync(join(profile, "profile.json"), "{}");
    choose(profile);
    useDesktopProfile(env);
    assert.equal(env.ZICODE_STUDIO_SETTINGS_ROOT, join(profile, "system"));
  });
