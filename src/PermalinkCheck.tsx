import { useEffect, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Framework } from "./article";
import type { Invoke } from "./index";
import { checkPermalinks } from "./permalinks";

type Props = { site: string; framework: Framework; invoke: Invoke; disabled: boolean };
type Result = Awaited<ReturnType<typeof checkPermalinks>>;

export function PermalinkCheck({ site, framework, invoke, disabled }: Props) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!running) return;
    const controller = new AbortController();
    void checkPermalinks(site, framework, invoke, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setResult(value);
      setRunning(false);
    }, () => {
      if (controller.signal.aborted) return;
      setFailed(true);
      setRunning(false);
    });
    return () => controller.abort();
  }, [running, site, framework, invoke]);

  return (
    <section className="blog-permalinks" aria-label={t("Permalink review")}>
      <button type="button" className="ui-button" disabled={!running && disabled} onClick={() => {
        setResult(undefined);
        setFailed(false);
        setRunning(!running);
      }}>
        {running ? t("Cancel permalink check") : t("Check duplicate permalinks")}
      </button>
      <div role="status">
        {running && t("Checking saved article paths…")}
        {failed && t("Cannot check paths. Reopen the site and try again.")}
        {result && <>{t("Articles checked")} {result.checked} · {t("Conflicting paths")} {result.conflicts.length}</>}
      </div>
      {result && (
        <>
          {result.conflicts.length > 0 && (
            <ul>
              {result.conflicts.map(({ url, language, paths }) => (
                <li key={JSON.stringify([language, url])}>
                  <strong translate="no">{url}{language && ` · ${language}`}</strong>
                  {paths.map(path => <code key={path} translate="no">{path}</code>)}
                </li>
              ))}
            </ul>
          )}
          {result.unreadable.length > 0 && (
            <details>
              <summary>{t("Could not check")} {result.unreadable.length}</summary>
              <ul>{result.unreadable.map(path => <li key={path} translate="no">{path}</li>)}</ul>
            </details>
          )}
          <small>{t("Estimated from saved articles by language, excluding drafts and offline posts. Custom routes may differ.")}</small>
        </>
      )}
    </section>
  );
}
