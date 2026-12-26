import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { liveChecks, liveStats, liveWeekly } from "../manage/live-checks.mjs";

const origin = "https://journal.example";
const posts = [{ slug: "first" }, { slug: "new" }];
const one = origin + "/blog/first/";
const two = origin + "/blog/second/";
const docs = {
  "search-index.json": '[{"slug":"first"},{"slug":"second"}]',
  "sitemap-index.xml": "<sitemapindex><sitemap><loc>" + origin + "/sitemap-0.xml</loc></sitemap></sitemapindex>",
  "sitemap-0.xml": "<urlset>" + [origin + "/", one, two].map(x => "<url><loc>" + x + "</loc></url>").join("") + "</urlset>",
  "rss.xml": "<rss><channel><item><link>" + one + "</link></item><item><link>" + two + "</link></item></channel></rss>",
  "llms.txt": "# Title\n\n- [First](" + one + ")\n- [Second](" + two + ")",
  "robots.txt": "User-agent: *\nAllow: /\nSitemap: " + origin + "/sitemap-index.xml",
  "view-counts.json": '{"posts":{"first":0,"second":9}}',
};

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blog-check-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  writeFileSync(join(dir, "astro.config.mjs"), "site: '" + origin + "',");
  return { dir, liveOrigin: origin };
}

function reader(changes = {}, log = []) {
  return async (url, options) => {
    log.push({ url, options });
    const name = new URL(url).pathname.slice(1);
    const type = name.endsWith(".json") ? "application/json" : name.endsWith(".txt") ? "text/plain" : "application/xml";
    const input = changes[name] ?? docs[name];
    if (typeof input === "function") return input();
    return new Response(input, { headers: { "content-type": type, "x-blog-version": "a".repeat(64) } });
  };
}

test("live scope compares by public URL, counts real zero and sends only fixed GETs", async t => {
  const site = fixture(t);
  const log = [];
  const result = await liveChecks(site, posts, reader({}, log));
  assert.equal(result.articles, 2);
  assert.equal(result.sitemap, 3);
  assert.deepEqual(result.routes, ["/", "/blog/first/", "/blog/second/"]);
  assert.equal(result.stats.views.first, 0);
  assert.equal(result.stats.extra, 1);
  assert.deepEqual(result.localOnly, { count: 1, slugs: ["new"] });
  assert.deepEqual(result.onlineOnly, { count: 1, slugs: ["second"] });
  assert.ok(Object.values(result.states).every(s => s === "ok"));
  assert.equal(Object.keys(result.coverage).length, 4);
  for (const source of Object.values(result.coverage)) assert.deepEqual(source, { measured: 2, missing: [] });
  assert.equal(result.mixed, false);
  assert.deepEqual(log.map(c => c.url).sort(), Object.keys(docs).map(name => origin + "/" + name).sort());
  for (const { options } of log) {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test("online checks require the launcher binding and ignore URLs from content and XML", async t => {
  const site = fixture(t);
  const log = [];
  const request = reader({
    "sitemap-index.xml": docs["sitemap-index.xml"].replace(origin, "https://unexpected.example"),
    "sitemap-0.xml": '<!DOCTYPE urlset [<!ENTITY foo SYSTEM "https://unexpected.example/">]><urlset><url><loc>&foo;</loc></url></urlset>',
    "rss.xml": docs["rss.xml"].replace(two, one),
    "robots.txt": docs["robots.txt"].replace("Allow: /", "Disallow: /"),
    "llms.txt": () => new Response("", { status: 404 }),
  }, log);
  for (const liveOrigin of [null, "https://different.example", origin + "/blog/"]) {
    await assert.rejects(liveChecks({ ...site, liveOrigin }, posts, request), /settings_stats/);
    await assert.rejects(liveStats({ ...site, liveOrigin }, posts, request), /settings_stats/);
  }
  assert.equal(log.length, 0);
  const result = await liveChecks(site, posts, request);
  for (const id of ["index", "sitemap", "rss", "robots"]) assert.equal(result.states[id], "invalid");
  assert.equal(result.states.guide, "absent");
  assert.equal(result.coverage.views.measured, 2);
  assert.equal(log.length, 7);
  assert.ok(log.every(({ url }) => new URL(url).origin === origin));
});

test("bad responses do not collapse into zeroes or hide working endpoints", async t => {
  const site = fixture(t);
  const request = reader({
    "search-index.json": '[{"slug":"first"},{"slug":"first"}]',
    "rss.xml": () => { throw Error("unavailable"); },
    "llms.txt": () => new Response("# Title", { headers: { "content-type": "text/html" } }),
    "robots.txt": "x".repeat(128 * 1024 + 1),
    "view-counts.json": '{"posts":{"first":-1}}',
  });
  const result = await liveChecks(site, posts, request);
  assert.equal(result.articles, undefined);
  assert.equal(result.stats, undefined);
  assert.equal(result.sitemap, 3);
  assert.deepEqual(result.coverage, {});
  assert.equal(result.states.rss, "unavailable");
  for (const id of ["search", "guide", "robots", "views"]) assert.equal(result.states[id], "invalid");
  await assert.rejects(liveStats(site, posts, request), /settings_stats/);
  const ok = await liveStats(site, posts, reader());
  assert.equal(ok.views.first, 0);
});

test("a mixed rollout shows incomplete coverage separately from local catalog drift", async t => {
  const result = await liveChecks(fixture(t), posts, reader({
    "llms.txt": () => new Response("# Title\n- [Second](" + two + ")", {
      headers: { "content-type": "text/plain", "x-blog-version": "b".repeat(64) },
    }),
    "view-counts.json": '{"second":0}',
    "sitemap-0.xml": docs["sitemap-0.xml"].replace(two, origin + "/topics/"),
  }));
  assert.equal(result.mixed, true);
  assert.equal(result.routes, undefined);
  assert.deepEqual(result.coverage.guide, { measured: 1, missing: ["first"] });
  assert.deepEqual(result.coverage.views, { measured: 1, missing: ["first"] });
  assert.deepEqual(result.coverage.sitemap, { measured: 1, missing: ["second"] });
  assert.equal(result.coverage.rss.measured, 2);
});

test("sitemap choices are bounded, preserve encoded paths and require a verified index", async t => {
  const site = fixture(t);
  const records = ["/blog/tag/Case/", "/blog/category/%E4%B9%A6/", ...Array.from({ length: 5000 }, (_, i) => "/article-" + i + "/")];
  const xml = paths => "<urlset>" + paths.map(path => "<url><loc>" + origin + path + "</loc></url>").join("") + "</urlset>";
  const log = [];
  const result = await liveChecks(site, posts, reader({ "sitemap-0.xml": xml(records) }, log));
  assert.equal(log.length, 7);
  assert.equal(result.sitemap, 5002);
  assert.equal(result.routes.length, 5000);
  assert.deepEqual(result.routes.slice(0, 2), records.slice(0, 2));
  for (const changes of [{ "sitemap-index.xml": "<broken>" }, { "sitemap-0.xml": xml(["/private/"]) },
    { "sitemap-0.xml": xml(["/blog/tag/foo%2fbar/"]) }]) {
    assert.equal((await liveChecks(site, posts, reader(changes))).routes, undefined);
  }
});

const week = (changes = {}) => JSON.stringify({
  version: 1, window_days: 7, actual_window_hours: 168, ready: true,
  generated_at: "2024-05-08T02:03:00Z", baseline_at: "2024-05-01T02:03:00Z",
  locales: { zh: [
    { title: "Ignore this", slug: "other", views: 42, href: "https://another.invalid/" },
    { title: "Ignore this too", slug: "new", views: -1 },
    { title: "Valid", slug: "first", views: 0 },
    { title: "Duplicate", slug: "first", views: 88 },
  ] }, ...changes,
});

test("weekly preview fetches only the two fixed public files and trusts local article identities", async t => {
  const site = fixture(t), log = [];
  const request = reader({ "popular-posts.json": week() }, log);
  await assert.rejects(liveWeekly({ ...site, liveOrigin: "https://other.example" }, posts, request), /settings_stats/);
  assert.equal(log.length, 0);
  const result = await liveWeekly(site, posts, request);
  assert.equal(result.state, "ready");
  assert.equal(result.hours, 168);
  assert.equal(result.skipped, 3);
  assert.equal(result.stale, true);
  assert.equal(result.totals.views.first, 0);
  assert.deepEqual(result.items, [{ slug: "first", views: 0 }]);
  assert.deepEqual(log.map(it => it.url).sort(), [origin + "/popular-posts.json", origin + "/view-counts.json"]);
  for (const { options } of log) {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.body, undefined);
  }
});

test("weekly data and lifetime totals remain independently available", async t => {
  const site = fixture(t);
  const get = (raw, counts) => liveWeekly(site, posts,
    reader({ "popular-posts.json": raw, "view-counts.json": counts }));
  for (const raw of [week({ actual_window_hours: 192 }), week({ actual_window_hours: 160 }), week({ window_days: 10 }),
    week({ generated_at: "2024-05-08T02:03:00", baseline_at: "2024-05-01T02:03:00" }),
    week({ generated_at: "2024-05-08", baseline_at: "2024-05-01" }),
    week({ locales: { zh: Array(21).fill({}) } }), week({ locales: { zh: [null] } }), "bad json",
    () => new Response("{}", { status: 302 }), () => new Response(week(), { headers: { "content-type": "text/plain" } }),
    () => new Response(" ".repeat(262145), { headers: { "content-type": "application/json" } })]) {
    const result = await get(raw);
    assert.equal(result.state, "unavailable");
    assert.equal(result.totals.views.first, 0);
  }
  const waiting = await get(week({ ready: false }));
  assert.equal(waiting.state, "waiting");
  const offset = await get(week({ generated_at: "2024-05-08T10:03:00.123456+08:00" }));
  assert.equal(offset.generated, "2024-05-08T02:03:00.123Z");
  assert.deepEqual(waiting.items, []);
  const empty = await get(week({ locales: { zh: [] } }), "bad json");
  assert.equal(empty.state, "ready");
  assert.equal(empty.totals, undefined);
  assert.deepEqual(empty.items, []);
});
