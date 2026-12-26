import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "../../src";
import { LocalSiteBuild } from "../../src/LocalSiteBuild";
import { LocalSitePublish } from "../../src/LocalSitePublish";
import { BlogSitePreview } from "../../src/BlogSitePreview";
import { explain, invoke, l, readableTime } from "./api";
import { Icon } from "./Icon";
import { Deployment, type Channel } from "./Deployment";

type Record = { id: string; at: string; operation: "pull" | "rollback"; revision: string; files: number };
type Live = { url: string; current: string | null; history: Record[]; deployment?: Channel };
type Receipt = { id: string; checkedAt: string; files: number; unchanged?: boolean };
type Review = {
  confirmationId: string; current: string | null; target: string; url: string; rollback: boolean;
  files: { path: string; sha256: string; bytes: number }[]; posts: { title: string; url: string }[]; totalBytes: number;
  revision: string;
};
const short = (id?: string | null) => id?.slice(0, 12) || "—";

function ReviewDialog({ value, busy, confirm, cancel }: {
  value: Review; busy: boolean; confirm(): void; cancel(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [approved, setApproved] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className="review-dialog" ref={ref} aria-labelledby="review-title" onCancel={e => { e.preventDefault(); if (!busy) cancel(); }}>
    <header><h2 id="review-title">{value.rollback ? l("确认回退版本", "Confirm rollback") : l("核对本地发布", "Review local release")}</h2>
      <button className="icon-btn" disabled={busy} onClick={cancel} aria-label={t("Close")}><Icon name="close" /></button>
    </header>
    <div className="notice"><Icon name="globe" />{l("仅更新本机模拟站点", "Only the local site will change")} · {value.url}</div>
    <dl><dt>{l("当前版本", "Current version")}</dt><dd><code>{short(value.current)}</code></dd>
      <dt>{l("目标版本", "Target version")}</dt><dd><code title={value.target}>{short(value.target)}</code></dd>
      <dt>{l("来源", "Source")}</dt><dd>{value.revision === "external" ? l("外部已构建目录", "Prebuilt output") : <code>{short(value.revision)}</code>}</dd>
    </dl>
    {value.revision === "external" && <p role="alert">{l("已有产物可能早于文章修改，请核实产物中没有私密文件和草稿。", "Prebuilt output may be stale. Check for drafts and private files.")}</p>}
    {value.posts.length > 0 && <details open><summary>{l("公开文章", "Public articles")} · {value.posts.length}</summary>
      <ul>{value.posts.map(post => <li key={post.url}>{post.title} <code>{post.url}</code></li>)}</ul></details>}
    {value.files.length > 0 && <details><summary>{l("文件清单", "Manifest")} · {value.files.length} · {Math.ceil(value.totalBytes / 1024)} KiB</summary>
      <ul>{value.files.map(file => <li key={file.path}><code>{file.path}</code> <small title={file.sha256}>SHA-256 {short(file.sha256)}</small></li>)}</ul></details>}
    <label className="inline approve"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />
      {l("已核对目标版本，确认切换本机站点", "I reviewed this version and approve the local switch")}</label>
    <div className="actions end">
      <button className="btn" onClick={cancel} disabled={busy}>{t("Cancel")}</button>
      <button className="btn primary" disabled={!approved || busy} onClick={confirm}>
        {busy ? l("正在核验…", "Verifying…") : value.rollback ? l("回退并核验", "Roll back and verify") : l("通过 HTTPS 拉取并切换", "Pull over HTTPS and activate")}
      </button>
    </div>
  </dialog>;
}

function LivePage({ url, close }: { url: string; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onCancel={close} className="live-page" aria-label={l("本机模拟站点", "Local live site")}>
    <header><b>{l("本机模拟站点", "Local live site")}</b><code>{url}</code>
      <button className="icon-btn" onClick={close} aria-label={t("Close")}><Icon name="close" /></button>
    </header>
    <iframe title={l("本机模拟站点", "Local live site")} src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer" />
  </dialog>;
}

export function Publishing({ model, openArticle }: { model: BlogWorkspace; openArticle?: (path: string) => void }) {
  const { root, site, busy, dirty, run, revision, currentBuild: build, edit, previewBuildId, framework } = model;
  const [live, setLive] = useState<Live>();
  const [local, setLocal] = useState(false);
  const simulation = local || !live?.deployment;
  const [review, setReview] = useState<Review>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const current = live?.history[0];
  const blocked = dirty || busy || build?.active;
  const output = site?.defaultHomepage?.status === "found";
  async function refresh() {
    const next = await invoke<Live>({ action: "liveStatus", site: root });
    setLive(next);
  }
  useEffect(() => { void refresh().catch(error => setError(explain(error))); }, [root]);
  function action(work: () => Promise<void>) {
    void run(async () => {
      setError("");
      try { await work(); }
      catch (error) { setError(explain(error)); }
    });
  }
  function prepare(options: { buildId?: string; rollbackId?: string; external?: boolean }) {
    action(async () => setReview(await invoke<Review>({ action: "preparePull", site: root, ...options })));
  }
  function finish(confirm: boolean) {
    if (!review) return;
    const { confirmationId } = review;
    action(async () => {
      try {
        if (confirm) {
          setReceipt(undefined);
          setReceipt(await invoke<Receipt>({ action: "confirmPull", site: root, confirmationId }));
        } else await invoke({ action: "cancelPull", site: root, confirmationId });
      } finally {
        setReview(undefined);
        await refresh();
      }
    });
  }
  function verify() {
    action(async () => {
      setReceipt(undefined);
      await refresh();
      setReceipt(await invoke<Receipt>({ action: "verifyLive", site: root }));
    });
  }
  return <div className="publishing">
    {live?.deployment && <div className="release-mode" role="group" aria-label={l("发布方式", "Delivery mode")}>
      <button aria-pressed={!local} onClick={() => setLocal(false)}>{l("服务器拉取", "Server pull")}</button>
      <button aria-pressed={local} onClick={() => setLocal(true)}>{l("本机模拟", "Local simulation")}</button>
    </div>}
    {!simulation && live?.deployment && <Deployment site={root} channel={live.deployment} blocked={!!blocked} openArticle={openArticle}
      buildId={build?.previewId ? undefined : build?.id ?? undefined} output={output} />}
    {simulation && <section className="live-card">
      <div className="live-heading"><Icon name="globe" size={22} /><h2>{l("本机模拟站点", "Local live site")}</h2>
        <span className={"live-badge" + (current ? " active" : "")}>{!live ? l("读取中", "Loading") : current ? l("已启用", "Live") : l("尚未发布", "Not published")}</span>
      </div>
      <div className="server-url"><code>{live?.url}</code>{live && <button className="icon-btn" title={l("复制站点地址", "Copy site URL")}
        aria-label={l("复制站点地址", "Copy site URL")} onClick={() => {
          void navigator.clipboard.writeText(live.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); },
            () => setError(l("请选中并复制上方地址。", "Select the URL to copy it.")));
        }}><Icon name={copied ? "check" : "copy"} size={15} /></button>}</div>
      {current ? <p>{readableTime(current.at)} · <code>{short(current.id)}</code> · {current.files} {l("个文件", "files")}</p> :
        <p>{l("服务器仅在本机运行。它会通过 HTTPS 拉取已确认的文件，不会连接生产环境。", "The server runs locally and pulls approved files over HTTPS. It never contacts production.")}</p>}
      <div className="actions">
        {current && <><button className="btn primary" onClick={() => setShow(true)}><Icon name="preview" />{l("查看模拟站点", "View local site")}</button>
          <button className="btn" disabled={busy} onClick={verify}>{l("回读核验", "Verify live files")}</button></>}
        <button className="text-btn" disabled={busy} onClick={() => action(refresh)}><Icon name="sync" size={15} />{l("刷新状态", "Refresh")}</button>
      </div>
      {receipt && receipt.id === live?.current && <p role="status" className="verified"><Icon name="check" />
        {receipt.unchanged && l("版本相同，未重复发布。", "Already active. ")}{l("回读通过", "Verified")} · {receipt.files} / {receipt.files} · {readableTime(receipt.checkedAt)}</p>}
    </section>}
    {error && <p role="alert">{error}</p>}
    {dirty && <p className="notice">{l("当前文章尚未保存。可以预览草稿，保存后再构建发布版本。", "Preview this draft now. Save the article before building a release.")}</p>}
    <section className="phase">
      <h2>{simulation && <span>1</span>}{l("构建与预览", "Build and preview")}</h2>
      <p className="hint">{site?.directAstro ?
        l("Astro 直接构建已启用。模板将以当前 Windows 用户权限运行，仅用于信任的站点。", "Direct Astro builds are enabled. Only build a trusted site with your Windows permissions.") : site?.nativeBuilder ?
        l("使用启动时指定的官方工具和站点模板。请核对产物是否排除了草稿及私密附件。", "Building with your selected tool and site templates. Check that drafts and private files are excluded.") :
        l("使用内置主题生成静态页面，跳过草稿和已下线文章。草稿预览与发布文件分开保存。", "The built-in theme excludes draft and offline articles. Draft previews stay separate.")}</p>
      <LocalSiteBuild site={root} framework={framework} run={run} dirty={dirty} disabled={busy} invoke={model.invoke}
        revision={revision} onBuild={model.registerBuild} previewDraft={edit && !edit.path.endsWith(".mdx") ? edit : undefined}
        missingImagesHint={l("以下图片缺失，本次仅可预览。补齐图片或更正引用后请重新构建。", "Preview only. Restore these missing images or correct their paths, then rebuild.")}
        fixedTool={site?.nativeBuilder} localTheme={!site?.nativeBuilder} />
      {(previewBuildId || output) && <BlogSitePreview publishing key={previewBuildId} site={root} buildId={previewBuildId} invoke={model.invoke} />}
    </section>
    {simulation && <><section className="phase">
      <h2><span>2</span>{l("核对文件并发布", "Review and publish")}</h2>
      <p className="hint">{build?.previewId ? l("当前版本仅供预览。请重新构建完整版本后再发布。", "Preview only. Build a complete release first.") :
        l("核对后由模拟服务器主动下载。文件不匹配时保留当前版本。", "The local server downloads the approved files. Mismatches leave the current version in place.")}</p>
      <div className="actions"><button className="btn primary" disabled={blocked || !build?.id || !!build?.previewId || !live}
        onClick={() => prepare({ buildId: build?.id ?? undefined })}><Icon name="send" size={16} />{l("核对本次构建", "Review this build")}</button>
        {output && <button className="btn" disabled={blocked} onClick={() => prepare({ external: true })}>{l("核对外部构建目录", "Review prebuilt output")}</button>}
      </div>
    </section>
    <section className="phase">
      <h2><Icon name="history" />{l("切换记录", "Release history")}</h2>
      {!current && <p className="hint">{l("首次发布后可在此回退。", "Rollback becomes available after publishing.")}</p>}
      {live?.history.map((entry, index) => <div className="history-entry" key={entry.id + entry.at}>
        <time>{readableTime(entry.at)}</time><span>{entry.operation === "pull" ? l("拉取", "Pull") : l("回退", "Rollback")}</span>
        <code title={entry.id}>{short(entry.id)}</code>
        {entry.id === live.current ? <small>{index === 0 ? l("当前版本", "Current") : ""}</small> :
          <button className="text-btn" disabled={blocked} onClick={() => prepare({ rollbackId: entry.id })}>{l("回退至此", "Rollback")}</button>}
      </div>)}
    </section></>}
    <details className="export-area">
      <summary>{l("导出到本地目录与历史复查", "Export to a folder and recheck past exports")}</summary>
      <LocalSitePublish site={root} buildId={build?.previewId ? null : build?.id ?? null} revision={revision}
        disabled={busy || !!build?.active} dirty={dirty} invoke={model.invoke} run={run} />
    </details>
    {review && <ReviewDialog value={review} busy={busy} confirm={() => finish(true)} cancel={() => finish(false)} />}
    {show && live && <LivePage url={live.url} close={() => setShow(false)} />}
  </div>;
}
