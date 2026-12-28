// Also usable as a self-contained WebView probe in an isolated desktop profile.
// Only the dedicated acceptance fixture can receive confirmed edits.
export async function testBlog(phase, root, checkWrites = () => {}) {
  const results = { phase };
  let stage = "open";
  const assert = (condition, message) => {
    if (!condition) throw Error(`${stage}: ${message}`);
  };
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const wait = async (read, label) => {
    const deadline = Date.now() + 6500;
    do {
      const result = read();
      if (result) return result;
      await pause(35);
    } while (Date.now() < deadline);
    throw Error(`${stage}: missing ${label}`);
  };
  const blog = await wait(() => document.querySelector(".blog-workspace"), "blog");
  const one = (selector, area = blog) => area.querySelector(selector);
  const all = (selector, area = blog) => [...area.querySelectorAll(selector)];
  const norm = (s) =>
    s
      .replace(/^\\\\\?\\/, "")
      .replaceAll("\\", "/")
      .replace(/\/$/, "")
      .toLowerCase();
  const exact = (selector, area) => wait(() => one(selector, area), selector);
  const press = async (selector, area = blog) => {
    const el = await wait(() => {
      const e = one(selector, area);
      return e && !e.matches(":disabled") && e;
    }, selector);
    el.scrollIntoView?.({ block: "nearest" });
    el.click();
    await pause(0);
  };
  const change = async (el, next) => {
    assert(el && !el.matches(":disabled"), "control disabled");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, next);
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    await pause(0);
    assert(el.value === next, "value did not update");
  };
  const idle = () => wait(() => one(".navigation .create:not(:disabled)"), "idle");
  const open = async (path) => {
    const button = `.blog-files button[title="${path}"]`;
    await press(button);
    await exact(`${button}[aria-current=page]`);
    await idle();
    return exact(".blog-editor textarea");
  };
  const input = () => one(".blog-filter input");
  const search = async () => {
    await change(input(), "CanonicalXYZ");
    await wait(
      () => all(".blog-files button").length === 1 && one(".blog-files button").title === "guide/ref.md",
      "selected tag",
    );
    await change(input(), "LegacyABC");
    await wait(
      () => all(".blog-files button").length === 1 && one(".blog-files button").title === "unselected.md",
      "untouched tag",
    );
    await change(input(), "");
    await wait(() => all(".blog-files button").length === 11, "restored list");
  };
  const preview = () => press(".editor-bar .preview-toggle");
  const selected = (editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd);
  const checkSelection = async (editor, text) => {
    await wait(
      () => one(".blog-editor fieldset:not([hidden])") && selected(editor) === text,
      "correct selection",
    );
  };
  assert(["first", "restart"].includes(phase), "invalid phase");
  await exact('.blog-files button[title="guide/post.md"]');
  assert(norm(one(".blog-site").title) === norm(root), "wrong site");
  assert(
    all(".blog-files button").length === 11 &&
      one('.blog-files button[title="guide/post.md"] strong').textContent === "StudioFixtureTarget",
    "wrong fixture",
  );
  results.framework = one(".blog-framework").textContent;
  const restart = phase === "restart";
  await idle();

  const page = async (key) => {
    await press(key === "editor" ? ".tool-page .editor-bar button" : `.navigation [data-tool="${key}"]`);
    await exact(`.studio[data-panel="${key}"]`);
  };
  stage = "asset usage";
  await page("images");
  await press(".blog-image-usage > button");
  await wait(() => all(".blog-image-usage details").length === 3, "image scan");
  const [unused, dynamic, used] = all(".blog-image-usage details");
  const names = (area) =>
    all("li code", area)
      .map((e) => e.textContent.split("/").pop())
      .sort();
  assert(names(unused).join() === "orphan.png", "orphan");
  assert(names(used).join() === "layout.png,shared.png", "used");
  assert(
    used.textContent.includes("links.md:") &&
      used.textContent.includes("draft.md:") &&
      used.textContent.includes("base."),
    "attribution",
  );
  assert(/base\.(astro|html):2/.test(dynamic.textContent), "dynamic image");
  results.assets = { unused: names(unused), used: names(used), dynamic: all("li", dynamic).length };

  stage = "permalink";
  await page("tags");
  await press(".blog-permalinks > button");
  await exact(".blog-permalinks > small");
  const conflictFiles = all(".blog-permalinks code")
    .map((e) => e.textContent)
    .sort();
  assert(
    !one(".blog-permalinks details") && conflictFiles.join() === (restart ? "" : "archive.md,release.md"),
    "conflict set",
  );
  if (!restart) assert(one(".blog-permalinks strong").textContent.includes("/guide/start"), "conflict route");
  results.conflicts = conflictFiles;
  await page("editor");

  if (restart) {
    stage = "reload";
    await search();
    const ref = await open("guide/ref.md");
    assert(
      ref.value.includes("/news/moved?q=2#标题") &&
        ref.value.includes("./post.md#二") &&
        ref.value.includes("../other/post.md#标题"),
      "selective edits",
    );
    const pictures = await open("pictures.md");
    assert(pictures.value.includes('alt="checked"') && pictures.value.includes("![caption]"), "image edits");
    results.persisted = true;
    return results;
  }

  stage = "link check";
  const links = await open("links.md");
  const original = links.value;
  await preview();
  await press(".blog-link-check > button");
  await exact(".blog-link-check > small");
  const broken = all(".blog-link-check code").map((e) => e.textContent);
  assert(
    broken.join() === "./void.md,./draft.md,./anchor.md#错误,/other/post.md,/guide%2Fpost.md",
    `wrong links: ${broken.join()}`,
  );
  assert(/offline article|已下线文章/.test(one(".blog-link-check li:nth-child(4)").textContent), "offline link");
  await press(".blog-link-check li:nth-child(3) button");
  await checkSelection(links, "[Bad](./anchor.md#错误)");
  assert(links.value === original, "changed article");
  results.broken = broken;
  checkWrites(0);
  stage = "alt text";
  const pictures = await open("pictures.md");
  const checkImages = async () => {
    await preview();
    await press(".blog-image-review button");
    await exact(".blog-image-review [role=status]");
    return all(".blog-image-review li").length;
  };
  assert((await checkImages()) === 3, "original count");
  await press(".blog-image-review li:nth-child(2) button");
  await checkSelection(pictures, '<img src="/shared.png">');
  await change(
    pictures,
    pictures.value
      .replace('<img src="/shared.png">', '<img alt="checked" src="/shared.png">')
      .replace("![](/shared.png)", "![caption](/shared.png)"),
  );
  assert((await checkImages()) === 1, "corrected count");
  await press(".blog-image-review li button");
  await checkSelection(pictures, '<img alt="" src="/shared.png">');
  await press(".blog-editor .save-btn");
  await idle();
  await exact(".blog-editor .save-btn:disabled");
  results.alt = [3, 1];

  stage = "review tags and links";
  await open("guide/post.md");
  await press(".blog-editor .properties-btn");
  assert(one(".properties-btn").getAttribute("aria-expanded") === "true", "article properties are still closed");
  assert(one(".save-btn").disabled, "article unexpectedly changed");
  const incoming = await exact(".blog-editor .blog-incoming");
  await press("summary", incoming);
  await change(one("label > input", incoming), "/guide/reference.html");
  await press(".blog-incoming-actions button", incoming);
  await idle();
  await exact("[role=alert]", incoming);
  assert(all("li input:disabled", incoming).length === 3, "occupied custom URL");
  checkWrites(1);
  await page("tags");
  const tags = await exact(".tool-page .blog-tag-alias");
  await press("summary", tags);
  const previewTags = async () => {
    await change(await exact("select", tags), "LegacyABC");
    await change(one("label > input", tags), "CanonicalXYZ");
    await press(".blog-incoming-actions button", tags);
    await idle();
    await wait(() => all("li", tags).length === 2, "two aliases");
    assert(!one("input:checked", tags), "tag preselected");
    const row = all("li", tags).find((li) => one("strong", li).textContent === "guide/ref.md");
    assert(
      row &&
        one("del", row).textContent.includes("LegacyABC") &&
        one("ins", row).textContent.includes("CanonicalXYZ"),
      "tag diff",
    );
    await press("input", row);
    const review = "ul + .blog-incoming-actions button";
    await press(review, tags);
    await exact("button.ui-button--primary", tags);
    await press(review, tags);
    await wait(() => !one("button.ui-button--primary", tags), "cancel tag confirmation");
    await press(review, tags);
    await exact("button.ui-button--primary", tags);
  };
  const previewLinks = async (stale) => {
    await page("editor");
    await change(one("label > input", incoming), "/news/moved");
    await press(".blog-incoming-actions button", incoming);
    await idle();
    await wait(() => all("li", incoming).length === (stale ? 2 : 3), "only matching incoming links");
    assert(!one("input:checked", incoming), "link preselected");
    const dest = stale ? "#二" : "?q=2#标题";
    const row = all("li", incoming).find((li) => one("ins", li)?.textContent === `/news/moved${dest}`);
    assert(
      row &&
        one("strong", row).textContent === "guide/ref.md" &&
        one("del", row).textContent === `./post.md${dest}`,
      "link diff",
    );
    await press("input", row);
    await press("ul + button", incoming);
    await exact("button.ui-button--primary", incoming);
    await press("ul + .blog-incoming-actions button", incoming);
    await press("ul + button", incoming);
    await exact("button.ui-button--primary", incoming);
  };
  await previewTags();
  await previewLinks(false);
  // Each operation invalidates another reviewed copy of the same article.
  checkWrites(1);
  stage = "apply selected link";
  await press("button.ui-button--primary", incoming);
  await idle();
  await wait(() => one("[role=status]", incoming)?.textContent.includes("guide/ref.md"), "link saved");
  stage = "stale tags";
  await page("tags");
  await press("button.ui-button--primary", tags);
  await idle();
  await exact("[role=alert]", tags);
  assert(!one("[role=status]", tags), "stale tag write");
  stage = "review updated tags";
  await previewTags();
  await previewLinks(true);
  checkWrites(2);
  stage = "apply selected tag";
  await page("tags");
  await press("button.ui-button--primary", tags);
  await idle();
  await wait(() => one("[role=status]", tags)?.textContent.includes("guide/ref.md"), "tag saved");
  stage = "stale links";
  await page("editor");
  await press("button.ui-button--primary", incoming);
  await idle();
  await exact("[role=alert]", incoming);
  assert(!one("[role=status]", incoming), "stale link write");
  checkWrites(3);
  stage = "search";
  await search();
  results.incoming = { selected: 1, staleRejected: true };
  results.tags = { selected: 1, staleRejected: true, search: true };
  return results;
}
