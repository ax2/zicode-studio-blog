import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { builds } from "./builds.mjs";
import { delivery } from "./delivery.mjs";
import { publisher } from "./deploy/publisher.mjs";
import { bytes, directory, fail, jsonFile, safeName, writeJson } from "./files.mjs";
import { folderId, folderIdentity, folderReviews, inspectSite, savedFolderId, windowsFolder } from "./folders.mjs";
import { serveSite } from "./http.mjs";
import { imageModel } from "./image-model.mjs";
import { importImage } from "./media.mjs";
import { siteManager } from "./manage/settings.mjs";
import { settingsBinding } from "./manage/settings-sync.mjs";
import { limited, siteOrigin } from "./manage/catalog.mjs";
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

async function openSite(home, info, sitePort, engines, deploy) {
  const { id, name, linked, github } = info;
  const direct = info.framework === "astro" && !!engines.directAstro;
  const tool = direct ? engines.directAstro : engines[info.framework];
  if (!/^(site-[0-9a-f-]{36}|linked-[0-9a-f]{32})$/.test(id)) fail("blog_invalid_site");
  const data = directory(join(home, id));
  const dir = linked || join(data, "source");
  if (!lstatSync(dir).isDirectory()) fail("blog_invalid_site");
  if ((tool || github) && process.platform !== "win32") fail("blog_build_engine_unverified");
  const worker = fileWorker(info.checkout ?? dir, tool, directory(join(data, "scratch")), github, direct);
  const site = { id, name, data, dir, sitePort, replica: join(data, "replica"), worker, tool, direct };
  const sessions = new Map();
  try {
    const listing = await worker.call({ action: "list" });
    if (info.framework !== listing.framework || (info.collection && info.collection !== listing.collection)) fail("blog_site_changed");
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
  const relay = publisher(site, deploy ?? { channel: "offline" });
  site.liveOrigin = info.liveOrigin;
  site.settingsRemote = info.settingsRemote;
  const manager = siteManager(site);
  const engine = framework === "astro" ? "Astro" : "Hugo";

  async function list() {
    const next = await worker.call({ action: "list" });
    if (next.framework !== framework || next.collection !== collection) fail("blog_site_changed");
    const state = git ? await git.describe(collection) : {};
    return { ...next, ...state, ...manager.summary(), root: id, name, folder: dir, localPublishing: true, standalone: true,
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
      case "siteSettings": return manager.describe();
      case "siteStatistics": return manager.stats();
      case "siteWeekly": return manager.weekly();
      case "siteLiveChecks": return manager.liveChecks();
      case "siteRevision": return manager.revision(message);
      case "reviewSiteSettings": return manager.review(message);
      case "saveSiteSettings": return manager.save(message);
      case "reviewSettingsSync": return manager.remoteReview(message);
      case "confirmSettingsSync": return manager.remoteSend(message);
      case "read": case "save": case "imageUsage":
        if (message.path === "@homepagePicks" && manager.summary().siteSettings) fail("blog_settings_managed");
        return worker.call({ ...message, collection });
      case "articleModel": case "generateArticle":
      case "imageModel": case "generateImage": return imageModel(message);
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
      case "liveStatus": return { ...await server.status(), deployment: relay.info };
      case "deploymentStatus": return relay.status();
      case "deploymentProgress": return relay.progress();
      case "prepareDeployment": return relay.prepare(message);
      case "confirmDeployment": return relay.confirm(message);
      case "cancelDeployment": return relay.cancel();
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
      case "push": {
        await git.sync(collection, message);
        return list().catch(() => fail("blog_git_pushed_refresh"));
      }
      case "pull": case "scheduledPull": {
        await git.pull();
        return list().catch(() => fail("blog_git_pulled_refresh"));
      }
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
    await relay.close();
    await Promise.all([...sessions.values()].map(session => session.close()));
    await builder.close();
    await Promise.all([worker.close(), server.close()]);
  }
  function image(name) {
    if (info.removable && folderIdentity(dir) !== info.identity) fail("blog_folder_changed");
    if (!/^\/(?:images|heroes|blog|uploads)\/.+\.(?:png|jpg|jpeg|webp|gif|svg|avif)$/i.test(name))
      fail("blog_invalid_path");
    const file = safeName(name.slice(1));
    return framework === "hugo" ? bytes(dir, "static/" + file) :
      limited(join(dir, "public"), file, 32 * 1024 * 1024, join(dir, "dist"));
  }
  return { command, close, image, leave() { manager.invalidate(); return relay.leave(); } };
}

export async function workspace({ home, sites = [], githubSites = [], sitePort = 0, engines = {}, deploy, liveOrigin, settingsGithub,
  pickFolder = process.platform === "win32" ? windowsFolder : null }) {
  if (engines.astro && engines.directAstro) fail("blog_build_engine_unverified");
  directory(home);
  const registry = jsonFile(home, "workspace.json", { sites: [] });
  registry.folders ??= [];
  const save = () => writeJson(home, "workspace.json", registry);
  const linked = new Map();
  const fromLaunch = dir => [...linked.values()].some(item => item.linked === dir);
  for (const [path, github] of [...sites.map(path => [path, false]), ...githubSites.map(path => [path, true])]) {
    const checkout = realpathSync(path);
    const { dir, framework } = await inspectSite(checkout);
    if (fromLaunch(dir)) fail("blog_invalid_site");
    if (github) {
      // Only the checkout explicitly selected at startup grants Git access.
      if (!existsSync(join(checkout, ".git")) || !lstatSync(join(checkout, ".git")).isDirectory() ||
          (dir !== checkout && (dir !== join(checkout, "astro-site") || existsSync(join(dir, ".git")))))
        fail("blog_git_unavailable");
    }
    const id = folderId(dir, github);
    linked.set(id, { id, name: basename(dir), framework, linked: dir, github, checkout: github ? checkout : undefined, identity: folderIdentity(dir) });
  }
  if (settingsGithub !== undefined) {
    const first = linked.values().next().value;
    if (linked.size !== 1 || first.github || first.framework !== "astro") fail("blog_settings_remote");
    first.settingsRemote = settingsBinding(first.linked, settingsGithub);
  }
  if (liveOrigin) {
    const first = linked.values().next().value;
    if (linked.size !== 1 || siteOrigin(first.linked) !== liveOrigin || liveOrigin === "https://preview.invalid")
      fail("blog_settings_stats");
    first.liveOrigin = liveOrigin;
  }
  if (deploy && !fromLaunch(deploy.sourceDir)) fail("blog_deploy_config");
  if (!registry.sites.length && !linked.size) {
    for (const options of starterSites) registry.sites.push(await makeSite(home, options));
    registry.selected = registry.sites[0].id;
    save();
  }

  // Only command-line sites may enable GitHub. Never restore this capability from disk.
  const saved = () => registry.folders.filter(item => !fromLaunch(item.folder))
    .map(({ id, name, framework, folder, identity, collection }) => ({
      id, name, framework, linked: folder, identity, collection, removable: true,
    }));
  const available = () => [
    ...registry.sites.map(({ id, name, framework }) => ({ id, name, framework })),
    ...linked.values(), ...saved(),
  ];
  const valid = info => !info.removable || (info.identity && info.id === savedFolderId(info.linked, info.identity) &&
    info.identity === folderIdentity(info.linked));
  const reviews = folderReviews(home, dir => fromLaunch(dir) || registry.folders.some(item => item.folder === dir));
  const stored = available().find(item => item.id === registry.selected);
  let selected = linked.keys().next().value || stored?.id || registry.sites[0].id;
  const opened = new Map();
  let primary = selected;
  async function open(id) {
    const info = available().find(item => item.id === id);
    if (!info) fail("blog_site_changed");
    if (!valid(info)) fail("blog_folder_changed");
    const profile = deploy && linked.has(id) && deploy.sourceDir === info.linked ? deploy : null;
    if (profile && (!info.identity || folderIdentity(info.linked) !== info.identity)) fail("blog_folder_changed");
    if (!opened.has(id)) opened.set(id, await openSite(home, info, id === primary ? sitePort : 0, engines, profile));
    return opened.get(id);
  }
  try { await open(selected); }
  catch (error) {
    if (!saved().some(item => item.id === selected) || !registry.sites.length) throw error;
    // A disconnected or moved site must not make the whole editor unbootable.
    selected = primary = registry.sites[0].id;
    await open(selected);
  }

  function directoryInfo() {
    return {
      selected, canPickFolder: !!pickFolder,
      sites: available().map(item => ({
        id: item.id, name: item.name, framework: item.framework, linked: !!item.linked,
        ...(item.removable && { removable: true, folder: item.linked, unavailable: !valid(item) }),
      })),
    };
  }

  async function dispatch(request) {
    if (request.action === "sites") return directoryInfo();
    if (request.action === "cancelFolder") return reviews.cancel(request.confirmationId);
    if (request.action === "confirmFolder") {
      const review = await reviews.take(request.confirmationId);
      if (registry.folders.length >= 50) fail("blog_site_limit");
      const { dir, identity } = review;
      const name = siteName(request.name);
      let { framework, collection } = review;
      if (!framework) {
        framework = request.framework;
        if (!["astro", "hugo"].includes(framework)) fail("blog_invalid_site");
        // Empty folders only. The template writer creates files exclusively and never initializes Git.
        seedSite(dir, { name, framework, starter: request.starter === true });
        collection = (await inspectSite(dir)).collection;
      }
      const id = savedFolderId(dir, identity);
      const item = { id, name, framework, folder: dir, identity, collection };
      registry.folders.push(item);
      try { save(); } catch (error) { registry.folders.pop(); throw error; }
      return { id, name, framework, linked: true };
    }
    if (request.action === "forgetFolder") {
      const id = request.site;
      if (id === selected || !saved().some(item => item.id === id)) fail("blog_folder_active");
      const before = registry.folders;
      const last = registry.selected;
      if (last === id) registry.selected = registry.sites[0]?.id;
      registry.folders = before.filter(item => item.id !== id);
      try { save(); } catch (error) {
        registry.folders = before;
        registry.selected = last;
        throw error;
      }
      const target = opened.get(id);
      opened.delete(id);
      await target?.close();
      return directoryInfo();
    }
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
    if (id !== selected && ["generateImage", "imageModel", "generateArticle", "articleModel", "prepareDeployment", "confirmDeployment", "siteStatistics", "siteWeekly", "siteLiveChecks", "reviewSiteSettings", "saveSiteSettings",
      "siteRevision", "reviewSettingsSync", "confirmSettingsSync"].includes(request.action))
      fail("blog_site_changed");
    const site = await open(id);
    const result = await site.command({ ...request, site: id });
    if (request.action === "choose") {
      if (id !== selected) opened.get(selected)?.leave();
      selected = id;
      if (!linked.has(id)) { registry.selected = id; save(); }
    }
    return result;
  }

  // Serialise writes, confirmations and pointer changes. Build workers still support polling and cancellation.
  let tail = Promise.resolve();
  let picking = false;
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  return {
    async invoke(request) {
      // The status request is read-only and can take seconds on a slow relay.
      // Keep the editor's save queue independent of remote availability.
      if (request.action === "deploymentStatus" && opened.has(request.site))
        return opened.get(request.site).command(request);
      // Model confirmation and generation must not block other tabs' saves.
      if (["siteStatistics", "siteWeekly", "siteLiveChecks", "generateImage", "imageModel", "generateArticle", "articleModel"].includes(request.action) && request.site === selected && opened.has(selected))
        return opened.get(selected).command(request);
      // Do not block saves from another tab while the native picker is open.
      if (request.action !== "pickFolder") return enqueue(() => dispatch(request));
      if (!pickFolder || picking) fail("blog_folder_picker");
      picking = true;
      try {
        const path = await pickFolder();
        return await enqueue(() => reviews.prepare(path));
      } finally { picking = false; }
    },
    ids: () => available().map(site => site.id),
    image: (id, name) => opened.get(id)?.image(name),
    async close() {
      await tail;
      await Promise.all([...opened.values()].map(site => site.close()));
    },
  };
}
