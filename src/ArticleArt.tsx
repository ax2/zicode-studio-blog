import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import { articleSnapshot, editor, type BlogEdit } from "./articleEdit";
import { automatic, illustrationAnchor, artModel, prepareCover, illustrate, outgoing, placements, suggest, type ArtModel, type Target } from "./article-art";
import { readBlogDraft } from "./blogDraftRecovery";
import { currentSite } from "./siteIdentity";
import { localImagePath } from "./BlogImages";
import { rulesFor } from "./AuthoringSettings";
import { Icon } from "./BlogIcon";
import type { BlogWorkspace } from "./index";

function generationError(code: string) {
  // The loopback host only transports blog-prefixed errors.
  switch (code.replace(/^blog_(?=module_model_|studio_models_)/, "")) {
    case "module_model_output_truncated": return t("The drawing was cut off. Try a simpler composition.");
    case "module_model_request_timeout": return t("The model timed out. Check the connection before retrying.");
    case "module_model_access_denied": return t("The API key cannot access this model. Check the model ID and key permissions in Tencent Cloud (403002).");
    case "module_model_provider_rejected": return t("The provider rejected the request. Check model access and quota in Studio.");
    case "module_model_proxy_unreachable": return t("The Studio model proxy is unreachable.");
    case "module_model_request_failed": return t("The model request failed. Check the channel in Studio.");
    case "studio_models_vault_unavailable": return t("Studio could not access the credential store.");
    case "module_model_response_invalid":
    case "blog_image_invalid_drawing": return t("The model returned invalid drawing data. Try a simpler prompt.");
    case "blog_image_denied": return t("Desktop approval declined. Queue stopped.");
    case "module_model_config_changed":
    case "module_model_selection_unavailable":
    case "blog_image_changed":
    case "blog_image_unavailable": return t("Model unavailable or changed. Refresh before retrying.");
  }
}

type Job = {
  edit: BlogEdit; target: Target; prompt: string; alt: string; position: number;
  data?: string; original?: string; cropped?: string; error?: string; applied?: boolean; selected: boolean;
};

export type ArtSelection = { target?: Target; position?: number };

export function ArticleArt({ model, close, selection, batch = false }: {
  model: BlogWorkspace; close(): void; selection?: ArtSelection; batch?: boolean;
}) {
  const { edit, site, root, invoke, framework, models } = model;
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [service, setService] = useState<ArtModel>();
  const [paths, setPaths] = useState([edit!.path]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Target | "both">("cover");
  const [manual, setManual] = useState(false);
  const [rules] = useState(() => rulesFor(model.siteKey));
  function jobFor(source: BlogEdit, target: Target, position = automatic): Job {
    const image = position < 0 ? undefined : placements(source.article.body)[position];
    const alt = image?.alt || source.article.title;
    const subject = image ? [alt, ...source.article.body.split(/\r?\n/).slice(Math.max(0, image.line - 4), image.line + 2)].join("\n") : source.article.body;
    return { edit: source, target, selected: true, position, alt,
      prompt: manual ? "" : suggest({ ...source.article, body: subject }, target) };
  }
  function subjectFor(job: Job) {
    // Generated prompts repeat the introduction. Match the author's own
    // description or prompt instead of treating that excerpt as a preference.
    const { article } = job.edit;
    if (job.alt.trim() && job.alt !== article.title) return job.alt;
    return job.prompt && job.prompt !== suggest(article, "body") ? job.prompt : "";
  }
  function autoLabel(job: Job) {
    const anchor = illustrationAnchor(job.edit.article.body, subjectFor(job));
    return anchor ? t("Auto · after line {line}").replace("{line}", String(anchor.line)) + " · " + anchor.excerpt
      : t("Auto · append to article");
  }
  const [jobs, setJobs] = useState<Job[]>(() => selection?.target ? [jobFor(edit!, selection.target, selection.position)] : []);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const working = !!progress || model.busy;
  const title = (path: string) => (path === edit?.path ? edit.article.title : site?.catalog?.[path]?.title) || path || t("New draft");
  const available = !batch ? [] : [edit!.path, ...site!.paths.filter(path => path !== edit!.path)]
    .filter(path => (title(path) + " " + path).toLowerCase().includes(query.trim().toLowerCase()));
  const count = paths.length * (kind === "both" ? 2 : 1);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { controller.current?.abort(); el.close(); };
  }, []);
  useEffect(() => {
    let alive = true;
    if (refresh > 0) setError("");
    setService(undefined);
    void artModel({site,root,invoke}, models).then(result => { if (alive) setService(result); },
      () => { if (alive) setService({ label: "" }); });
    return () => { alive = false; };
  }, [models, root, site, invoke, refresh]);

  function work(task: (signal: AbortSignal) => Promise<void>) {
    void model.run(async () => {
      const control = new AbortController();
      controller.current = control;
      setError("");
      try { await task(control.signal); }
      catch { if (!control.signal.aborted) setError(t("Unable to read the selected articles. Check the files and try again.")); }
      finally { setProgress(""); controller.current = null; }
    });
  }
  function prepare() {
    work(async signal => {
      setProgress(t("Reading articles…"));
      const next: Job[] = [];
      for (const path of paths) {
        const source = path === edit!.path ? edit! : editor(path, await invoke<string>({ action: "read", site: root, path }), framework);
        signal.throwIfAborted();
        for (const target of ["cover", "body"] as const) {
          if (kind === "both" || kind === target) next.push(jobFor(source, target));
        }
      }
      setJobs(next);
    });
  }
  function update(index: number, change: Partial<Job>) {
    setJobs(list => list.map((job, i) => i === index ? { ...job, ...change } : job));
  }
  function generate(list: Job[]) {
    work(async signal => {
      for (const [i, job] of list.entries()) {
        signal.throwIfAborted();
        setProgress(t("Generating images") + " " + (i + 1) + " / " + list.length);
        const index = jobs.indexOf(job);
        update(index, { error: undefined });
        try {
          const data = await service!.generate!(outgoing(service?.vector, [rules[job.target], job.prompt].filter(Boolean).join("\n\n")), signal);
          signal.throwIfAborted();
          if (job.target === "cover" && (rules.crop || (rules.title && job.edit.article.title)) && typeof Image.prototype.decode === "function") {
            try {
              const cropped = await prepareCover(data, rules.crop, rules.title ? job.edit.article.title : "");
              if (!signal.aborted) update(index, { data: cropped, original: data, cropped, selected: true });
            } catch {
              if (!signal.aborted) update(index, { data, original: undefined, cropped: undefined, selected: false,
                error: t("Cover processing failed. Use the original or change the cover settings.") });
            }
          } else update(index, { data, selected: true, original: undefined, cropped: undefined });
        } catch (reason) {
          if (signal.aborted) return;
          const code = reason instanceof Error ? reason.message : String(reason);
          const message = generationError(code);
          if (message) {
            update(index, { error: message });
            return;
          }
          update(index, { error: t("Generation failed. Check the model and retry.") });
        }
      }
    });
  }
  const ready = jobs.filter(j => j.data && !j.applied && j.selected);
  const pending = jobs.filter(j => !j.data && !j.applied);
  const writing = progress === t("Applying images…");
  function apply() {
    work(async signal => {
      setProgress(t("Applying images…"));
      let saved = false;
      for (const source of new Set(ready.map(job => job.edit))) {
        signal.throwIfAborted();
        const group = ready.filter(job => job.edit === source);
        const current = source.path === edit!.path;
        try {
          if (current && source !== edit) throw Error("blog_file_changed");
          if (!site!.collectionGuard) await currentSite(site!, invoke);
          if (!current && (readBlogDraft(root, framework, source.path, localStorage, site!.collection) ||
              await invoke<string>({ action: "read", site: root, path: source.path }) !== source.original))
            throw Error("blog_file_changed");
          const article = { ...source.article };
          for (const job of group) {
            signal.throwIfAborted();
            const name = await invoke<string>({ action: "importImage", site: root, collection: site!.collection, text: job.data });
            if (!localImagePath(name) || !/^\/uploads\/[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(name)) throw Error("blog_image_invalid");
            if (job.target === "cover") article.heroImage = name;
            else article.body = illustrate(article.body, name, job.alt, job.position, subjectFor(job));
          }
          signal.throwIfAborted();
          const next = { ...source, article };
          let updated = next;
          if (current) {
            model.setEdit(next);
            model.setDirty(true);
          } else {
            const snapshot = articleSnapshot(next, framework, "save");
            await invoke({ action: "save", site: root, ...snapshot });
            saved = true;
            updated = editor(source.path, snapshot.text, framework);
          }
          setJobs(list => list.map(job => job.edit !== source ? job : { ...job,
            edit: updated,
            ...(group.includes(job) && { applied: true, error: undefined }) }));
        } catch {
          if (!signal.aborted) for (const job of group) update(jobs.indexOf(job), {
            error: t("Not applied. Check for edits, recovery drafts or file errors.") });
        }
      }
      if (saved) {
        try { await model.refreshAfterWrite(); }
        catch { setError(t("Saved locally. Refresh the article list.")); }
      }
    });
  }
  function dismiss() {
    if (working) return;
    // Leave the modal top layer before the editor restores the launch button's focus.
    dialog.current?.close();
    close();
  }

  return <dialog ref={dialog} className="art-sheet" aria-label={t("AI images")} onCancel={event => {
    event.preventDefault();
    dismiss();
  }}>
    <header><h2>{t("AI images")}</h2>
      <button type="button" className="icon-btn" disabled={working} onClick={dismiss} aria-label={t("Close")}><Icon name="close" /></button>
    </header>
    <div className="art-model">
      <span>{service?.label || t("Studio model")} {service?.vector && " · " + t("Vector illustration")}</span>
      {models && <button className="text-btn" disabled={working} onClick={() => models.openSettings()}>{t("Model settings")}</button>}
      <button className="text-btn" disabled={working} onClick={() => {
        setJobs(list => list.map(job => job.data ? job : { ...job, error: undefined }));
        setRefresh(v => v + 1);
      }}>{t("Refresh")}</button>
    </div>
    {service && !service.generate && <p className="notice">{site?.standalone ?
      t("Choose a Studio alias or an independent service in Blog model settings, then refresh.") :
      t("This host has not connected a Studio model. You can still prepare prompts.")}</p>}
    {service?.desktop && <p>{t("Confirm each image in the Studio desktop window.")}</p>}
    {!jobs.length ? <>
      <div className="art-choices">{(["cover", "body", "both"] as const).map(value =>
        <button className="btn" key={value} aria-pressed={kind === value} disabled={working} onClick={() => setKind(value)}>
          {value === "cover" ? t("Cover") : value === "body" ? t("Body illustration") : t("Cover and illustration")}</button>)}</div>
      <label><input type="checkbox" checked={manual} disabled={working} onChange={e => setManual(e.target.checked)} />
        {t("Write my own prompts without article excerpts")}</label>
      {batch && <><input type="search" aria-label={t("Find articles")} placeholder={t("Find articles")} value={query} onChange={e => setQuery(e.target.value)} />
      <div className="art-articles">{available.map(path =>
        <label key={path}><input type="checkbox" checked={paths.includes(path)} disabled={working || (!paths.includes(path) && count >= 8)}
          onChange={e => setPaths(e.target.checked ? [...paths, path] : paths.filter(p => p !== path))} />
          {title(path)} <small>{path === edit!.path ? t("Current article") : path}</small></label>)}</div></>}
      <footer>{batch && <span>{t("Images")} · {count} / 8</span>}
        <button className="btn primary" disabled={!count || count > 8 || working} onClick={prepare}>{t("Review prompts")}</button></footer>
    </> : <>
      <p>{t("Only the prompts below go to the model. Review private content and possible charges before sending.")}</p>
      {service?.vector && <details><summary>{t("Shared drawing instructions")}</summary><p>{outgoing(true, "")}</p></details>}
      {!site?.imageImport && <p className="notice">{t("This host cannot import images. Download the results instead.")}</p>}
      {jobs.map((job, i) => <section className="art-job" key={JSON.stringify([job.edit.path,job.target,job.position])}>
        <strong>{job.target === "cover" ? t("Cover") : t("Body illustration")} · {title(job.edit.path)}</strong>
        {rules[job.target] && <details><summary>{t("Image instructions sent with the prompt")}</summary><p className="rule-text">{rules[job.target]}</p></details>}
        <textarea aria-label={t("Prompt") + " " + (i + 1)} maxLength={2000} rows={3} value={job.prompt} disabled={working || job.applied}
          onChange={e => update(i, { prompt: e.target.value, data: undefined, original: undefined, cropped: undefined, error: undefined })} />
        {job.target === "body" && <>
          <input aria-label={t("Image description")} placeholder={t("Image description")} value={job.alt} maxLength={180} disabled={working || job.applied}
            onChange={e => update(i, { alt: e.target.value })} />
          {selection?.position !== undefined ? <span>{t("Replace Markdown image at line")} {placements(job.edit.article.body)[job.position]?.line}</span> :
          <select aria-label={t("Illustration position")} value={job.position} disabled={working || job.applied}
            onChange={e => update(i, { position: Number(e.target.value) })}>
            <option value={automatic}>{job.applied ? t("Auto") : autoLabel(job)}</option>
            <option value={-1}>{t("Append to article")}</option>
            {placements(job.edit.article.body).map((item, n) =>
              <option key={item.start} value={n}>{t("Replace Markdown image at line")} {item.line}</option>)}
          </select>}
        </>}
        {job.cropped && !job.applied && <label><input type="checkbox" checked={job.data === job.cropped} disabled={working}
          onChange={event => update(i, { data: event.target.checked ? job.cropped : job.original })} />{[rules.crop && t("Crop cover to 21:9"), rules.title && job.edit.article.title && t("Overlay the exact article title locally")].filter(Boolean).join(" · ")}</label>}
        {job.data && <img src={job.data} alt={job.alt} onLoad={event => {
          if (jobs.length === 1) event.currentTarget.scrollIntoView?.({ block: "center" });
        }} />}
        {job.error && <p role="alert">{job.error}</p>}
        <div className="art-choices">
          {job.applied ? <strong>{t("Applied")}</strong> : <>
            {job.data && site?.imageImport && <label><input type="checkbox" checked={job.selected} disabled={working}
              onChange={e => update(i, { selected: e.target.checked })} />{t("Use this image")}</label>}
            <button className="text-btn" disabled={working || !service?.generate || !job.prompt.trim()} onClick={() => generate([job])}>
              {job.data ? t("Regenerate") : t("Generate this image")}</button>
          </>}
          {job.data && <a download={job.target + "-" + (i + 1) + "." + job.data.split(";")[0].slice(11)} href={job.data}>{t("Download")}</a>}
        </div>
      </section>)}
      {site?.imageImport && <p>{!batch ? t("Applying imports files locally and updates only this draft. Nothing is published.") : t("Applying imports files locally. The current article stays unsaved. Other selected articles are saved locally. Nothing is published.")}</p>}
      <footer>
        {!selection?.target && <button className="text-btn" disabled={working} onClick={() => setJobs([])}>{batch ? t("Choose articles") : t("Back")}</button>}
        {jobs.length > 1 && !!pending.length && <button className="btn" disabled={!service?.generate || working || pending.some(j => !j.prompt.trim())}
          onClick={() => generate(pending)}>{t("Generate remaining")} · {pending.length}</button>}
        {site?.imageImport && <button className="btn primary" disabled={!ready.length || working ||
          ready.some(j => j.target === "body" && !j.alt.trim())} onClick={apply}>{t("Apply selected")} · {ready.length}</button>}
      </footer>
    </>}
    {!!error && <p role="alert">{error}</p>}
    {!!progress && <div className="art-model" role="status">{progress}
      {!writing && <button className="text-btn" onClick={() => controller.current?.abort()}>{t("Stop queue")}</button>}</div>}
  </dialog>;
}
