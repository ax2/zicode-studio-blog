import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { builds } from "./builds.mjs";
import { delivery } from "./delivery.mjs";
import { bytes, digest, directory, fail, jsonFile, safeName, writeJson } from "./files.mjs";
import { serveSite } from "./http.mjs";
import { importImage } from "./media.mjs";
import { publications } from "./publications.mjs";
import { seedSite, starterSites } from "./sites.mjs";
import { githubGit, initializeGit, localGit } from "./sync.mjs";
import { fileWorker } from "./worker.mjs";

function siteName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > 50 || /[\p{Cc}\p{Cf}]/u.test(name)) fail("blog_site_name");
  return name.trim();
}

async function makeSite(home, options) {
  const { framework } = options;
  if (!["astro", "hugo"].includes(framework)) fail("blog_invalid_site");
  const name = siteName(options.name);
  const id = "site-" + randomUUID();
  // Only the registry exposes sites. Do not rename a live Git working tree on Windows.
  const staging = join(home, id);
  const dir = join(staging, "source");
  mkdirSync(staging);
  try {
    seedSite(directory(dir), { ...options, name });
    await initializeGit(dir, join(staging, "replica"));
    return { id, name, framework };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

async function openSite(home, info, sitePort, engines) {
  const { id, name, linked, github } = info;
  const direct = info.framework === "astro" && !!engines.directAstro;
  const tool = direct ? engines.directAstro : engines[info.framework];
  if (!/^(site-[0-9a-f-]{36}|linked-[0-9a-f]{32})$/.test(id)) fail("blog_invalid_site");
  const data = directory(join(home, id));
  const dir = linked || join(data, "source");
  if (!lstatSync(dir).isDirectory()) fail("blog_invalid_site");
  if ((tool || github) && process.platform !== "win32") fail("blog_build_engine_unverified");
  const worker = fileWorker(dir, tool, directory(join(data, "scratch")), github, direct);
  const site = { id, name, data, dir, sitePort, replica: join(data, "replica"), worker, tool, direct };
  const sessions = new Map();
  try {
    const listing = await worker.call({ action: "list" });
    if (info.framework !== listing.framework) fail("blog_site_changed");
    site.framework = listing.framework;
    site.collection = listing.collection;
    site.git = !linked ? localGit(site) : github ? githubGit(site) : null;
    site.builds = builds(site);
    site.publications = publications(site);
    site.delivery = await delivery(site);
  } catch (error) {
    await worker.close();
    throw error;
  }

  const { git, builds: builder, publications: exports, delivery: server, framework, collection } = site;
  const engine = framework === "astro" ? "Astro" : "Hugo";

  async function list() {
    const next = await worker.call({ action: "list" });
    if (next.framework !== framework || next.collection !== collection) fail("blog_site_changed");
    const state = git ? await git.describe(collection) : {};
    return { ...next, ...state, root: id, name, folder: dir, localPublishing: true, standalone: true,
      nativeBuilder: !!tool, directAstro: direct, imageImport: true };
  }
  async function closePreview(url) {
    const session = sessions.get(url);
    sessions.delete(url);
    await session?.close();
  }
  async function command(message) {
    const { action, confirmationId, buildId, publicationId } = message;
    if (message.site !== id || (message.collection && message.collection !== collection)) fail("blog_site_changed");
    switch (action) {
      case "list": case "choose": return list();
      case "read": case "save": case "imageUsage":
        return worker.call({ ...message, collection });
      case "importImage": {
        const current = await worker.call({ action: "list", collection });
        if (current.framework !== framework || current.collection !== collection) fail("blog_site_changed");
        return importImage(dir, framework, message.text);
      }
      case "prepare" + engine + "Build": return builder.prepare(message);
      case "start" + engine + "Build":
        if (direct && message.confirmDirect !== true) fail("blog_build_review_changed");
        return builder.start(confirmationId);
      case "cancel" + engine + "Build": return builder.stop(confirmationId);
      case "discard" + engine + "Build": return builder.discard(confirmationId);
      case framework + "BuildStatus": return builder.state();
      case "openBlogSitePreview": {
        const snapshot = await builder.snapshot(buildId, true);
        if (sessions.size >= 6) await closePreview(sessions.keys().next().value);
        const session = await serveSite(() => snapshot);
        sessions.set(session.url, session);
        return session.url;
      }
      case "closeBlogSitePreview": await closePreview(message.text); return true;
      case "listLocalPublications": return exports.history();
      case "prepareLocalPublish": return exports.prepare({ buildId });
      case "prepareHistoricalPublish": return exports.prepare({ publicationId });
      case "confirmLocalPublish": return exports.confirm(confirmationId);
      case "cancelLocalPublish": return exports.cancel(confirmationId);
      case "reviewLocalPublication": return exports.compare(publicationId);
      case "locateLocalPublication": return exports.compare(publicationId, true);
      case "liveStatus": return server.status();
      case "preparePull": return server.prepare(message);
      case "confirmPull": return server.confirm(confirmationId);
      case "cancelPull": return server.cancel(confirmationId);
      case "verifyLive": return server.verify();
    }
    if (!git) fail("blog_git_unavailable");
    switch (action) {
      case "preview": {
        const { items, ...review } = await git.review(collection, message.paths);
        return review;
      }
      case "push": await git.sync(collection, message); return list();
      case "pull": case "scheduledPull": await git.pull(); return list();
      case "checkRemote": return git.check();
      case "scheduledCheck": {
        const checked = await git.check();
        return { ...await list(), direction: checked.state === "current" ? "same" : checked.state };
      }
      case "releaseReview": return git.receipt();
      case "listSchedules": return [jsonFile(data, "schedule.json", { root: id, mode: "off", minutes: 30 })];
      case "configureSchedule": {
        const { mode, minutes } = JSON.parse(message.text);
        if (!["off", "check", "pull", "both"].includes(mode) || ![5, 15, 30, 60, 240].includes(minutes))
          fail("blog_invalid_request");
        writeJson(data, "schedule.json", { root: id, mode, minutes });
        return true;
      }
      default: fail("blog_invalid_request");
    }
  }

  async function close() {
    await Promise.all([...sessions.values()].map(session => session.close()));
    await builder.close();
    await Promise.all([worker.close(), server.close()]);
  }
  function image(name) {
    if (!/^\/(?:images|heroes|blog|uploads)\/.+\.(?:png|jpg|jpeg|webp|gif|svg|avif)$/i.test(name))
      fail("blog_invalid_path");
    return bytes(dir, (framework === "hugo" ? "static/" : "public/") + safeName(name.slice(1)));
  }
  return { command, close, image };
}

export async function workspace({ home, sites = [], githubSites = [], sitePort = 0, engines = {} }) {
  if (engines.astro && engines.directAstro) fail("blog_build_engine_unverified");
  directory(home);
  const registry = jsonFile(home, "workspace.json", { sites: [] });
  const save = () => writeJson(home, "workspace.json", registry);
  const linked = new Map();
  for (const [path, github] of [...sites.map(path => [path, false]), ...githubSites.map(path => [path, true])]) {
    let dir = realpathSync(path);
    if (!lstatSync(dir).isDirectory()) fail("blog_invalid_site");
    if (!existsSync(join(dir, "src/content/blog")) && existsSync(join(dir, "astro-site/src/content/blog")))
      dir = realpathSync(join(dir, "astro-site"));
    const worker = fileWorker(dir);
    try {
      const { framework } = await worker.call({ action: "list" });
      if ([...linked.values()].some(item => item.linked === dir)) fail("blog_invalid_site");
      if (github && (!existsSync(join(dir, ".git")) || !lstatSync(join(dir, ".git")).isDirectory()))
        fail("blog_git_unavailable");
      const id = "linked-" + digest((github ? "github:" : "") + dir).slice(0, 32);
      linked.set(id, { id, name: basename(dir), framework, linked: dir, github });
    } finally { await worker.close(); }
  }
  if (!registry.sites.length && !linked.size) {
    for (const options of starterSites) registry.sites.push(await makeSite(home, options));
    registry.selected = registry.sites[0].id;
    save();
  }

  const available = () => [...registry.sites.map(({ id, name, framework }) => ({ id, name, framework })), ...linked.values()];
  let selected = linked.keys().next().value || registry.selected || registry.sites[0].id;
  const primary = selected;
  const opened = new Map();
  async function open(id) {
    const info = available().find(item => item.id === id);
    if (!info) fail("blog_site_changed");
    if (!opened.has(id)) opened.set(id, await openSite(home, info, id === primary ? sitePort : 0, engines));
    return opened.get(id);
  }
  await open(selected);

  async function dispatch(request) {
    if (request.action === "sites") return {
      selected, sites: available().map(({ id, name, framework, linked }) => ({ id, name, framework, linked: !!linked })),
    };
    if (request.action === "createSite") {
      if (registry.sites.length >= 50) fail("blog_site_limit");
      const created = await makeSite(home, {
        name: request.name, framework: request.framework, starter: request.starter === true,
      });
      registry.sites.push(created);
      save();
      return created;
    }
    if (!request.site && request.action !== "list") fail("blog_site_changed");
    const id = request.site ?? selected;
    const site = await open(id);
    const result = await site.command({ ...request, site: id });
    if (request.action === "choose") {
      selected = id;
      if (!linked.has(id)) { registry.selected = id; save(); }
    }
    return result;
  }

  // Serialise writes, confirmations and pointer changes. Build workers still support polling and cancellation.
  let tail = Promise.resolve();
  return {
    invoke(request) {
      const result = tail.then(() => dispatch(request));
      tail = result.catch(() => {});
      return result;
    },
    ids: () => available().map(site => site.id),
    image: (id, name) => opened.get(id)?.image(name),
    async close() {
      await tail;
      await Promise.all([...opened.values()].map(site => site.close()));
    },
  };
}
