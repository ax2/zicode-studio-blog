import { useEffect, useRef, useState } from "react";
import { explain, invoke, l, readableTime, type Action } from "./api";
import { Icon } from "./Icon";
import { ArticleChecklist, SourceSummary, type ArticleAudit, type SourceCheck } from "./ArticleChecklist";

export type Channel = { channel: string; online: boolean; host?: string };
type Status = {
  state: "empty" | "pending" | "rejected" | "verified";
  id?: string; current?: string; previous?: string; version?: string;
  at?: number; expires?: number; error?: string; probe?: "loopback" | "https"; sequence?: number;
  checks?: number; failedCheck?: number;
};
type Review = {
  phase: "review"; confirmationId: string; expires: number; current?: string;
  target: string; source: string; sourcePath?: string; rollback: boolean; totalBytes: number; uploadBytes: number;
  skipped?: { protected: number; hidden: number; unsupported: number };
  flagged?: string[];
  articles?: ArticleAudit; sourceCheck?: SourceCheck; blocked?: boolean; coverageBlocked?: boolean;
  protectedPages?: string[]; candidate?: string; unpublish?: string;
  files: { path: string; change: "added" | "changed" | "same"; bytes: number; sha256: string }[];
  removed: string[];
};
type Job = Review | {
  phase: "idle" | "scanning" | "uploading" | "submitting" | "submitted" | "error";
  completed?: number; total?: number; error?: string; id?: string;
};
type Props = { site: string; channel: Channel; blocked: boolean; buildId?: string; output: boolean;
  openArticle?: (path: string) => void };
const short = (id?: string) => id?.slice(0, 12) || "—";
const size = (bytes: number) => bytes < 1024 ? bytes + " B" :
  bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
const time = (timestamp: number) => readableTime(new Date(timestamp).toISOString());

function FileList({ files, removed }: { files?: Review["files"]; removed?: string[] }) {
  const [filter, setFilter] = useState("");
  const [changesOnly, setChangesOnly] = useState(false);
  const [page, setPage] = useState(0);
  const pageSize = 50;
  const query = filter.trim().toLowerCase();
  const matches = (path: string) => path.toLowerCase().includes(query);
  const visible = files?.filter(file => (!changesOnly || file.change !== "same") && matches(file.path));
  const deletions = removed?.filter(matches);
  const count = visible?.length ?? deletions?.length ?? 0;
  const start = page * pageSize;
  const end = Math.min(count, start + pageSize);
  const search = removed ? l("筛选移除项", "Filter removals") : l("按路径筛选", "Filter by path");
  return <>
    <div className="release-filter">
      <input type="search" value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }}
        placeholder={search} aria-label={search} />
      {files?.some(file => file.change === "same") && <label className="inline">
        <input type="checkbox" checked={changesOnly} onChange={event => { setChangesOnly(event.target.checked); setPage(0); }} />
        {l("只看变更", "Changes only")}</label>}
    </div>
    {count > 0 ? <ul key={JSON.stringify([filter, changesOnly, page])}>
      {visible?.slice(start, end).map(file => <li key={file.path}>
        <code>{file.path}</code><small title={file.sha256}>{file.change === "same" ? "" : file.change === "added" ? "+ " : "∆ "}
          {size(file.bytes)} · {short(file.sha256)}</small></li>)}
      {deletions?.slice(start, end).map(path => <li key={path}><code>{path}</code></li>)}
    </ul> : <p className="hint" role="status">{l("没有匹配的文件", "No matching files")}</p>}
    {count > pageSize && <div className="release-pages">
      <button className="text-btn" disabled={!page} onClick={() => setPage(page - 1)}>{l("上一页", "Previous")}</button>
      <small role="status">{start + 1}–{end} / {count}</small>
      <button className="text-btn" disabled={end === count} onClick={() => setPage(page + 1)}>{l("下一页", "Next")}</button>
    </div>}
  </>;
}

function ReviewSheet({ channel, review, disabled, dismiss, submit, edit, withdraw }: {
  channel: Channel; review: Review; disabled: boolean; dismiss(): void; submit(): void; withdraw(path: string): void; edit?: (path: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [approved, approve] = useState(false);
  const [expired, setExpired] = useState(Date.now() >= review.expires);
  useEffect(() => {
    ref.current?.showModal();
    const timer = setTimeout(() => setExpired(true), Math.max(0, review.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [review.expires]);
  const { files, removed, source, skipped, current, target, rollback } = review;
  const changes = files.filter(file => file.change !== "same").length;
  const canSend = channel.online && current !== target && !review.flagged?.length && !review.blocked;
  return <dialog className="review-dialog release-sheet" ref={ref} aria-labelledby="release-title"
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header><h2 id="release-title">{rollback ? l("核对回退版本", "Review rollback") : l("核对交付清单", "Review delivery")}</h2>
      <button className="icon-btn" onClick={dismiss} aria-label={l("关闭", "Close")}><Icon name="close" /></button></header>
    <div className="release-totals">
      <div><b>{files.length.toLocaleString()}</b><small>{l("静态文件", "Files")}</small></div>
      <div><b>{size(review.totalBytes)}</b><small>{l("完整版本", "Release size")}</small></div>
      {channel.online && <div><b>{size(review.uploadBytes)}</b><small>{l("预计上传", "New data")}</small></div>}
    </div>
    {!!review.articles?.rows.length && <ArticleChecklist audit={review.articles} disabled={disabled} edit={edit} />}
    {review.coverageBlocked && <p className="notice" role="alert">
      {l("请先核对缺失或待复查的文章，重新构建后再交付。", "Resolve missing or uncertain articles and rebuild before delivery.")}
    </p>}
    {review.sourceCheck && <SourceSummary source={review.sourceCheck} />}
    {channel.online && review.sourceCheck?.blocked && <p className="notice" role="alert">
      {l("请在源码仓库核对分支、提交和上游版本后重新检查。", "Check the source branch, commits and upstream revision, then review again.")}
    </p>}
    {!!review.protectedPages?.length && <div role="alert">
      {l("已阻止移除受保护的页面", "Protected page removal blocked")} · {review.protectedPages.length}
      <FileList removed={review.protectedPages} />
      {review.candidate && !review.coverageBlocked && !review.flagged?.length && !review.sourceCheck?.blocked &&
        <button type="button" className="btn" disabled={disabled} onClick={() => withdraw(review.candidate!)}>
          {l("单独核对下线本篇", "Review unpublishing this article")}
        </button>}
    </div>}
    {review.unpublish && <p className="notice" role="alert">
      {l("仅下线此草稿对应的公开页面，保留其他文章。请核对下方的图片和索引变更。", "Remove only this draft’s public page. Check image and index changes below.")}
      <br /><code>{review.unpublish}</code>
    </p>}
    <dl>
      <dt>{l("交付目标", "Destination")}</dt><dd>{channel.online ? channel.host + " / " + channel.channel : l("仅在本机预检", "Local check only")}</dd>
      <dt>{l("来源", "Source")}</dt><dd>{rollback ? l("上一份已核验版本", "Previous verified release") :
        source === "external" ? l("外部构建目录", "Prebuilt output") : l("工作台构建", "Workspace build") + " · " + short(source)}</dd>
      {review.sourcePath && <><dt>{l("本机目录", "Local path")}</dt><dd><code>{review.sourcePath}</code></dd></>}
      {channel.online && <><dt>{l("当前版本", "Current")}</dt><dd><code>{short(current)}</code></dd></>}
      <dt>{l("目标摘要", "SHA-256")}</dt><dd><code>{target}</code></dd>
    </dl>
    {skipped && <p className="hint">{l("已跳过", "Excluded")} · {skipped.protected} {l("项保留路径", "reserved paths")} · {skipped.hidden} {l("项非公开内容", "non-public entries")} · {skipped.unsupported} {l("个其他文件", "unsupported files")}</p>}
    {source === "external" && !rollback && <p className="notice">{l("已有输出可能早于文章修改。请核对搜索索引、订阅源和附件中没有草稿或私密内容。", "Prebuilt files can be stale. Check the search index, feeds and assets for drafts and private content.")}</p>}
    {!!review.flagged?.length && <div role="alert">
      {l("以下文件仍引用非公开页面，已阻止交付。请检查并重新构建。", "Delivery blocked. Check these references to non-public pages and rebuild.")}
      <ul>{review.flagged.slice(0, 20).map(name => <li key={name}><code>{name}</code></li>)}</ul>
      {review.flagged.length > 20 && <small>{l("已列出前 20 项，共", "Showing 20 of")} {review.flagged.length}</small>}
    </div>}
    <details>
      <summary>{l("查看文件", "Inspect files")} · {changes} {l("项新增或更新", "new or changed")}</summary>
      <FileList files={files} />
    </details>
    {removed.length > 0 && <details open={!review.protectedPages?.length}><summary>{l("切换后将移除", "Removed after activation")} · {removed.length}</summary>
      <FileList removed={removed} /></details>}
    {!channel.online && <p className="hint">{l("本次没有连接中转服务，没有上传文件。", "Local check only. Nothing was uploaded.")}</p>}
    {current === target && <p className="verified">{l("与当前版本相同，无需交付。", "Already active. No delivery needed.")}</p>}
    {canSend && (expired ? <p role="alert">{l("确认已过期，请重新核对。", "Review expired. Please start again.")}</p> :
      <label className="inline approve"><input type="checkbox" checked={approved} onChange={event => approve(event.target.checked)} />
        {l("我已核对目标和变更，允许服务器拉取并切换站点", "I approve this change and the server switch")}</label>)}
    <div className="actions end"><button className="btn" onClick={dismiss}>{canSend ? l("取消", "Cancel") : l("完成", "Done")}</button>
      {canSend && <button className="btn primary" disabled={!approved || disabled || expired} onClick={submit}>
        {review.unpublish ? l("确认下线本篇", "Confirm unpublishing") : rollback ? l("提交回退指令", "Request rollback") : l("确认交付", "Submit release")}</button>}
    </div>
  </dialog>;
}

export function Deployment({ site, channel, blocked, buildId, output, openArticle }: Props) {
  const [status, setStatus] = useState<Status>();
  const [job, setJob] = useState<Job>({ phase: "idle" });
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const online = channel.online;
  const pending = status?.state === "pending";
  const active = ["scanning", "uploading", "submitting"].includes(job.phase);
  const uncertain = job.phase === "error" && job.error === "blog_deploy_uncertain";
  const localId = job.phase === "error" || job.phase === "submitted" ? job.id : undefined;
  const different = !!(localId && status?.id && localId !== status.id);
  const showReceipt = !active && !uncertain && !different;
  const disabled = blocked || active || requesting || pending || (online && !status);
  const review = job.phase === "review" ? job : null;
  async function request(action: string, fields: Partial<Action> = {}) {
    const id = ++generation.current;
    let submission: Exclude<Job, Review> | undefined;
    setRequesting(true);
    setError("");
    try {
      const answer = await invoke<Job | boolean>({ ...fields, action, site });
      if (generation.current !== id) return;
      setJob(typeof answer === "boolean" ? { phase: "idle" } : answer);
      if (online && typeof answer !== "boolean" &&
          !["scanning", "uploading", "submitting"].includes(answer.phase)) {
        if (answer.phase === "submitted" || answer.phase === "error") {
          submission = answer;
          setStatus(undefined);
        }
        const value = await invoke<Status>({ action: "deploymentStatus", site });
        if (generation.current !== id) return;
        setStatus(value);
        if (submission?.error === "blog_deploy_uncertain" && submission.id && value.id === submission.id)
          setJob({ phase: "submitted", id: value.id });
      }
      return generation.current === id;
    } catch (reason) {
      if (id === generation.current) {
        setError(reason instanceof Error ? reason.message : l("读取失败", "Read failed"));
        setJob(submission ?? { phase: "idle" });
        setStatus(undefined);
      }
    } finally {
      if (id === generation.current) setRequesting(false);
    }
  }
  const refresh = () => void request("deploymentProgress");
  useEffect(() => {
    refresh();
    return () => { generation.current++; };
  }, [site]);
  useEffect(() => {
    if (requesting || (!active && !pending)) return;
    const timer = setTimeout(refresh, active ? 650 : 15000);
    return () => clearTimeout(timer);
  }, [active, pending, requesting, job]);

  const headline = !online ? l("本机预检", "Local preflight") : active ? l("处理中", "In progress") :
    uncertain ? l("本次提交待核对", "Submission unconfirmed") : different ? l("通道已更新", "Channel changed") :
    !status ? l("待核对", "Checking") : pending ? l("等待服务器回执", "Awaiting receipt") :
      status.state === "empty" ? l("尚未交付", "No release yet") :
      status.state === "verified" ? l("服务器已核验", "Server verified") : l("未切换", "Not activated");
  return <section className="live-card deployment">
    <div className="live-heading"><Icon name="publish" size={20} /><h2>{l("服务器拉取", "Server pull")}</h2>
      <span className={"live-badge" + (showReceipt && status?.state === "verified" ? " active" : "")}>{headline}</span></div>
    {online ? <>
      <p className="relay-target"><code>{channel.host} / {channel.channel}</code></p>
      {status?.current && <p>{l("当前版本", "Current")} <code title={status.current}>{short(status.current)}</code>
        {status.at && <> · {time(status.at)}</>}</p>}
      {localId && (uncertain || different) && <p>{l("本次指令", "Your command")} <code title={localId}>{short(localId)}</code>
        {different && <> · {l("通道指令", "Channel command")} <code title={status?.id}>{short(status?.id)}</code></>}</p>}
      {different && job.phase === "submitted" && <p role="status">{l("当前通道显示的是另一条指令。", "The channel shows a different command.")}</p>}
      {showReceipt && status?.state === "verified" && <p role="status">{(status.checks ?? 1) > 1
        ? status.probe === "https"
          ? l(`文件校验通过，已从站点 HTTPS 地址回读首页等 ${status.checks} 项。`,
            `Files verified. Checked ${status.checks} paths over HTTPS, including the homepage.`)
          : l(`服务器本机已回读 ${status.checks} 项，公网访问尚未确认。`,
            `Verified ${status.checks} server-local paths. Public access is unconfirmed.`)
        : status.probe === "https" ?
        l("文件校验和站点 HTTPS 首页回读通过。", "Files and public HTTPS homepage verified.") :
        l("文件和服务器本机首页核验通过，公网访问尚未确认。", "Files and server-local homepage verified. Public access is unconfirmed.")}</p>}
      {pending && !showReceipt && <p role="status">{l("通道内的指令仍在等待服务器回执。", "The channel command is awaiting a receipt.")}</p>}
      {pending && showReceipt && <p role="status">{l("目标", "Target")} <code>{short(status.version)}</code> ·
        {status.expires && status.expires < Date.now() ? l(" 指令已过期，等待服务器返回处理结果。", " Expired. Waiting for the receiver to acknowledge.") :
          l(" 已交付，可关闭编辑器。服务器核验后会返回结果。", " Delivered. You can close the editor while the server verifies.")}</p>}
      {status?.error && <p role="alert">{!showReceipt && l("通道指令未通过核验。", "The channel command was rejected. ")}{status.failedCheck
        ? l(`第 ${status.failedCheck} 项回读失败（首页为第 1 项）。`, `Check ${status.failedCheck} failed (homepage first). `) : ""}
        {explain(status.error)}</p>}
    </> : <p>{l("先检查静态文件和排除项。未配置 HTTPS 中转，本机不会上传文件。", "Review static files and exclusions. No HTTPS relay configured. No uploads.")}</p>}
    <div className="actions">
      {output && <button className="btn primary" disabled={disabled} onClick={() => void request("prepareDeployment", { external: true })}>
        <Icon name="folder" size={16} />{l("核对外部产物", "Review prebuilt files")}</button>}
      <button className={"btn" + (output ? "" : " primary")} disabled={disabled || !buildId}
        onClick={() => void request("prepareDeployment", { buildId })}>{l("核对本次构建", "Review workspace build")}</button>
      {status?.previous && <button className="btn" disabled={disabled} onClick={() =>
        void request("prepareDeployment", { rollbackId: status.previous })}>{l("回退到上一版", "Roll back")}</button>}
      {online && <button className="text-btn" disabled={requesting || active} onClick={refresh}>
        <Icon name="sync" size={15} />{l("刷新回执", "Refresh receipt")}</button>}
    </div>
    {active && job.phase !== "review" && <div className="delivery-progress" role="status">
      <span>{job.phase === "scanning" ? l("正在检查文件与发布范围…", "Checking files…") : job.phase === "submitting" ?
        l("正在提交指令…", "Submitting release…") : l("正在复核并传输…", "Checking and transferring…")}
        {!!job.total && " " + job.completed + " / " + job.total}</span>
      {job.phase !== "submitting" && <button className="text-btn" onClick={() => void request("cancelDeployment")}>{l("取消", "Cancel")}</button>}
    </div>}
    {job.phase === "error" && job.error && <p role="alert">
      {different &&
        l("当前通道显示的是另一条指令。", "The channel shows a different command. ")}
      {explain(job.error)}
    </p>}
    {error && <p role="alert">{error}</p>}
    {!online && <details><summary>{l("如何连接中转存储", "Connect a relay")}</summary>
      <p>{l("建议使用独立的私有 GitHub 仓库。通过 --delivery 为本站加载配置，服务器会主动拉取，无需从本机登录。配置步骤见 docs/https-delivery.md。", "Use a private GitHub repository and load the site profile with --delivery. The server pulls independently. See docs/https-delivery.md.")}</p></details>}
    {review && <ReviewSheet key={review.confirmationId} review={review} channel={channel} disabled={disabled}
      edit={openArticle && (async path => {
        if (await request("cancelDeployment")) openArticle(path);
      })}
      withdraw={unpublish => void request("prepareDeployment",
        review.source === "external" ? { external: true, unpublish } : { buildId, unpublish })}
      dismiss={() => void request("cancelDeployment")} submit={() => void request("confirmDeployment",
        { confirmationId: review.confirmationId, approved: true })} />}
  </section>;
}
