import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";

type Report = { unused: string[]; used: Record<string, string[]>; review: string[] };

function Entries({
  title,
  paths,
  sources,
}: {
  title: string;
  paths: string[];
  sources?: Report["used"];
}) {
  const [limit, setLimit] = useState(30);
  return (
    <details open={!sources && paths.length > 0}>
      <summary>
        {title} · {paths.length}
      </summary>
      <ul>
        {paths.slice(0, limit).map((path) => (
          <li key={path}>
            <code translate="no">{path}</code>
            {sources && <small translate="no">{sources[path].join(" · ")}</small>}
          </li>
        ))}
      </ul>
      {paths.length > limit && (
        <button type="button" className="ui-button" onClick={() => setLimit(limit + 30)}>
          {t("Show more")}
        </button>
      )}
    </details>
  );
}

export function ImageUsage({
  site,
  invoke,
  disabled,
}: {
  site: string;
  invoke: Invoke;
  disabled: boolean;
}) {
  const [report, setReport] = useState<Report>();
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  async function scan() {
    setReport(undefined);
    setRunning(true);
    setFailed(false);
    try {
      setReport(await invoke<Report>({ action: "imageUsage", site }));
    } catch {
      setFailed(true);
    } finally {
      setRunning(false);
    }
  }
  return (
    <section className="blog-image-usage" aria-label={t("Local image references")}>
      <button type="button" className="ui-button" disabled={disabled || running} onClick={scan}>
        {running ? t("Checking images…") : t("Check image references")}
      </button>
      {failed && (
        <p role="alert">{t("Could not scan images. Check the site folder and scan limits.")}</p>
      )}
      {report && (
        <>
          <button type="button" className="ui-button" onClick={() => setReport(undefined)}>
            {t("Close")}
          </button>
          <p>
            {t(
              "Saved sources only. Dynamic paths and custom folders may hide references. Check before removing images.",
            )}
          </p>
          <Entries title={t("No static reference found")} paths={report.unused} />
          <Entries title={t("Dynamic or skipped sources")} paths={report.review} />
          <Entries
            title={t("Referenced images")}
            paths={Object.keys(report.used)}
            sources={report.used}
          />
        </>
      )}
    </section>
  );
}
