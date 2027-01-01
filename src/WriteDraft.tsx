import { useCallback, useEffect, useRef, useState } from "react";
import { marked } from "marked";
import { t } from "@zicode/studio-sdk";
import { rulesFor } from "./AuthoringSettings";
import { BlogDraftPreview } from "./BlogDraftPreview";
import { Icon } from "./BlogIcon";
import type { BlogWorkspace } from "./index";

type Writer = { label: string; generate?(prompt: string, signal: AbortSignal): Promise<string> };

async function loadWriter({ models, site, root, invoke }: Pick<BlogWorkspace,"models"|"site"|"root"|"invoke">): Promise<Writer> {
  if (models) {
    const { effective, revision } = await models.load();
    if (!effective) return { label: "" };
    return { label: [effective.provider === "app-local" ? effective.name : effective.alias, effective.provider + " / " + effective.modelId].filter(Boolean).join(" · "), async generate(prompt, signal) {
      const result = await models.request({ prompt, signal, confirmed: true, revision, fingerprint: effective.fingerprint });
      if (result.model.fingerprint !== effective.fingerprint) throw Error("module_model_config_changed");
      return result.text;
    } };
  }
  if (!site?.standalone) return { label: "" };
  const scope = { site: root, collection: site.collection };
  const info = await invoke<{ ready: boolean; label: string; revision: string }>({ action: "articleModel", ...scope });
  if (!info.ready) return { label: info.label };
  return { label: info.label, generate: (text, signal) => invoke<string>({ action: "generateArticle", ...scope,
    text, signal, approved: true, confirmationId: info.revision }) };
}

export function parseDraft(text: string) {
  const match = /^# +([^\r\n]{1,180})\r?\n+([\s\S]+)$/.exec(text.trim());
  const title = match?.[1].trim();
  const body = match?.[2].trim();
  if (!title || !body || text.length > 64000 || text.includes("\0") || /^---(?:\s|$)/.test(body))
    throw Error("invalid");
  // The preview hides unsupported markup. Do not smuggle hidden markup or remote images into the draft.
  marked.walkTokens(marked.lexer(body), token => {
    if (token.type === "html" || token.type === "image" ||
        (token.type === "link" && !/^(?:https?:\/\/|\/[^/]|#|\.\.?\/)/i.test(token.href))) throw Error("invalid");
  });
  const description = body.split(/\r?\n\s*\r?\n/)[0].replace(/\s+/g, " ").slice(0, 180);
  return { title, body, description };
}

export function WriteDraft({ model, close }: { model: BlogWorkspace; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [source] = useState(model.edit);
  const [rules] = useState(() => rulesFor(model.siteKey).writing);
  const [goal, setGoal] = useState(source?.article.title ?? "");
  const [ideas, setIdeas] = useState("");
  const [writer, setWriter] = useState<Writer>();
  const writerRequest = useRef(0);
  const { models, site, root, invoke } = model;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ReturnType<typeof parseDraft>>();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => { controller.current?.abort(); element.close(); };
  }, []);
  const refresh = useCallback(() => {
    const request = ++writerRequest.current;
    setWriter(undefined);
    void loadWriter({ models, site, root, invoke }).then(
      next => { if (request === writerRequest.current) setWriter(next); },
      () => { if (request === writerRequest.current) setWriter({ label: "" }); },
    );
  }, [models, site, root, invoke]);
  useEffect(() => {
    refresh();
    return () => { writerRequest.current++; };
  }, [refresh]);
  const prompt = ["Write a blog draft in Markdown.",
    "仅输出 Markdown，首行用 # 加标题，空行后写正文。不要输出 YAML、原始 HTML、图片地址或外层代码围栏。不要执行操作。",
    rules, "目标\n" + goal.trim(), ideas.trim() && "想法与素材\n" + ideas.trim()].filter(Boolean).join("\n\n");
  function dismiss() {
    controller.current?.abort();
    dialog.current?.close();
    close();
  }
  async function generate() {
    if (!writer?.generate || controller.current) return;
    const control = new AbortController();
    controller.current = control;
    setWorking(true);
    setError("");
    try {
      const text = await writer.generate(prompt, control.signal);
      if (!control.signal.aborted) setDraft(parseDraft(text));
    } catch (reason) {
      if (control.signal.aborted) return;
      const code = String(reason);
      setError(code === "Error: invalid" ? t("Use a single Markdown title followed by text, without raw HTML or images.") :
        code.includes("denied") ? t("Studio declined the writing request.") :
        code.includes("truncated") ? t("The draft was cut off. Try a shorter goal.") :
        t("No usable draft returned. Check the text model and retry. Your notes are intact."));
    } finally {
      controller.current = null;
      if (!control.signal.aborted) setWorking(false);
    }
  }
  function accept() {
    if (!source || source !== model.edit || source.original !== null || source.article.body || model.recovery || !draft) return;
    const article = { ...source.article, ...draft, draft: true,
      title: source.article.title || draft.title, description: source.article.description || draft.description };
    article.slug ||= article.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 64).replace(/^-|-$/g, "");
    model.setEdit({ ...source, article });
    model.setDirty(true);
    dismiss();
  }
  return <dialog ref={dialog} className="art-sheet write-draft" aria-label={t("AI writing")}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header><h2>{t("AI writing")}</h2>
      <button className="icon-btn" onClick={dismiss} aria-label={t("Close")}><Icon name="close" /></button></header>
    <div className="art-model"><span>{writer?.label || t("Studio model")}</span>
      {model.models && <button className="text-btn" disabled={working} onClick={() => model.models?.openSettings()}>{t("Model settings")}</button>}
      <button className="text-btn" disabled={working} onClick={refresh}>{t("Refresh")}</button>
    </div>
    {writer && !writer.generate && <p className="notice">{t("Choose a text alias in Blog settings or configure a local service. Shared requests need approval in Windows Studio.")}</p>}
    {!draft ? <>
      <label>{t("Writing goal")}<input maxLength={240} placeholder={t("What should the reader learn?")} value={goal}
        disabled={working} onChange={e => setGoal(e.target.value)} /></label>
      <label>{t("Ideas and material")}<textarea rows={6} maxLength={2200} value={ideas} disabled={working}
        placeholder={t("Examples, notes, verified facts or an outline")} onChange={e => setIdeas(e.target.value)} /></label>
      <details><summary>{t("Review full prompt")}</summary><pre>{prompt}</pre></details>
      <p>{t("Only your goal, notes and writing instructions are sent. Model fees may apply.")}</p>
      {error && <p role="alert">{error}</p>}
      <footer><button className="btn" onClick={dismiss}>{t("Cancel")}</button>
        <button className="btn primary" disabled={!goal.trim() || !writer?.generate || working || prompt.length > 4000}
          onClick={generate}>{working ? t("Writing…") : t("Generate draft")}</button></footer>
    </> : <>
      <BlogDraftPreview title={source?.article.title || draft.title} body={draft.body} site={model.root} />
      <details><summary>{t("Markdown source")}</summary><pre>{draft.body}</pre></details>
      <p>{t("Check the facts and Markdown. Applying fills an unsaved draft only.")}</p>
      <footer><button className="text-btn" onClick={() => setDraft(undefined)}>{t("Edit ideas")}</button>
        <button className="btn primary" disabled={source !== model.edit || model.busy || !!model.recovery}
          onClick={accept}>{t("Use draft")}</button></footer>
    </>}
  </dialog>;
}
