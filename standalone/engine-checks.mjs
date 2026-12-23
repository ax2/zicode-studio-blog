import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { project } from "./worker.mjs";
import { workspace } from "./workspace.mjs";

// Explicit opt-in. These tools are checked against the desktop pins by the native worker.
for (const mode of ["hugo", "directAstro", "astro"]) {
  const direct = mode === "directAstro";
  const framework = direct ? "astro" : mode;
  const engine = framework === "astro" ? "Astro" : "Hugo";
  const route = framework === "astro" ? "blog/winter-ferry/" : "posts/coast/";
  const title = framework === "astro" ? "冬日渡口" : "沿着海岸线";
  const tool = join(project, ".cache/standalone-engines", framework === "astro" ? "astro-fixed" : "hugo.exe");
  const label = framework === "hugo" ? engine : engine + (direct ? " direct" : " isolated");
  test(label + " builds its templates, previews, exports and delivers over HTTPS", { timeout: 1200000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), "blog-" + framework + "-"));
    let app;
    t.after(async () => {
      await app?.close();
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    });
    app = await workspace({ home, engines: { [mode]: tool } });
    const { sites } = await app.invoke({ action: "sites" });
    const site = sites.find(item => item.framework === framework).id;
    const call = (action, data) => app.invoke({ action, site, ...data });
    const list = await call("choose");
    assert.ok(list.nativeBuilder);
    assert.equal(list.directAstro, direct);
    const build = async input => {
      const review = await call("prepare" + engine + "Build", input);
      t.diagnostic(engine + " reviewed " + review.files.length + " site files");
      const confirmationId = review.id;
      assert.ok(review.files.length > 0);
      if (framework === "astro") assert.equal(review.dependencies.direct, direct);
      if (direct) await assert.rejects(call("startAstroBuild", { confirmationId }), /blog_build_review_changed/);
      let state = await call("start" + engine + "Build", { confirmationId, confirmDirect: direct });
      while (state.state === "running") {
        await delay(250);
        state = await call(framework + "BuildStatus");
      }
      assert.equal(state.state, "completed", JSON.stringify(state).slice(-2500));
      return state;
    };
    if (framework === "hugo") {
      const discard = await call("prepare" + engine + "Build");
      await call("discard" + engine + "Build", { confirmationId: discard.id });
      await assert.rejects(call("start" + engine + "Build", { confirmationId: discard.id }), /blog_build_review_changed/);
    }
    const { buildId } = await build();
    const preview = await call("openBlogSitePreview", { buildId });
    const html = await (await fetch(preview)).text();
    assert.ok(html.includes("<small>" + engine + "</small>"), html.slice(0, 600));
    assert.ok(html.includes(title), html.slice(0, 600));
    assert.match(html, /class="lead"/);
    assert.ok(!html.includes("轻装出行清单"));
    assert.ok((await (await fetch(preview + route)).text()).includes(title));
    await call("closeBlogSitePreview", { text: preview });
    const exported = await call("confirmLocalPublish", await call("prepareLocalPublish", { buildId }));
    assert.ok(exported.verified);
    const review = await call("preparePull", { buildId });
    assert.equal(review.posts.length, framework === "astro" ? 5 : 3);
    if (framework === "astro") assert.ok(!review.files.some(file => file.path.includes("coast")));
    assert.ok(!review.files.some(file => file.path.includes("field-kit")));
    await call("confirmPull", review);
    assert.equal((await call("verifyLive")).id, review.target);
    assert.equal(await (await fetch(review.url)).text(), html);
    const path = "field-kit.md";
    const expected = await call("read", { path });
    const text = expected.replace("draft: true", "draft: false") + "\n\nOnly in preview\n";
    const { previewBuildId } = await build({ previewDraft: true, path, text, expected });
    const url = await call("openBlogSitePreview", { buildId: previewBuildId });
    assert.match(await (await fetch(url + route.split("/")[0] + "/field-kit/")).text(), /Only in preview/);
    assert.equal(await call("read", { path }), expected);
    await assert.rejects(call("preparePull", { buildId: previewBuildId }), /blog_build_review_changed/);
    assert.equal(await (await fetch(review.url)).text(), html);
  });
}
