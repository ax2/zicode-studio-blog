import { useEffect, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Article } from "./article";
import { checkArticleLinks, type Finding } from "./articleLinks";
import type { Invoke, Site } from "./index";

type Props = {
  site: Site;
  source: string;
  sourceSlug: string;
  customUrl?: string | null;
  article: Article;
  invoke: Invoke;
  onLocate(start: number, end: number): void;
};

function reason(problem: Finding["problem"]) {
  switch (problem) {
    case "missing": return t("Page not found in collection");
    case "anchor": return t("Heading not found");
    case "draft": return t("Link points to a draft");
    case "offline": return t("Link points to an offline article");
    case "unreadable": return t("Cannot check target article");
    case "ambiguous": return t("Multiple matching articles");
  }
}

export function BlogLinkCheck({ site, source, sourceSlug, customUrl, article, invoke, onLocate }: Props) {
  const [run, setRun] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof checkArticleLinks>>>();
  useEffect(() => {
    setResult(undefined);
    setFailed(false);
    if (!run) return;
    const controller = new AbortController();
    void checkArticleLinks(site, source, article, invoke, controller.signal, sourceSlug, customUrl).then(value => {
      if (!controller.signal.aborted) setResult(value);
    }, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [site, source, sourceSlug, customUrl, article, invoke, run]);
  const running = run && !result && !failed;
  return (
    <section className="blog-link-check" aria-label={t("Article links")}>
      <button type="button" className="ui-button" onClick={() => setRun(!run)}>
        {running ? t("Cancel") : run ? t("Close link report") : t("Check article links")}
      </button>
      <span role="status">
        {running && t("Checking local articles…")}
        {failed && t("Could not check article links.")}
        {result && <>{t("Links checked")} {result.checked} · {t("Needs review")} {result.findings.length}</>}
      </span>
      {result && <small>{source} · {t("Current Markdown body and local collection only. Custom routes may differ.")}</small>}
      {result && result.findings.length > 0 && (
        <ul>
          {result.findings.map(item => (
            <li key={item.start}>
              <button type="button" className="ui-button ui-button--ghost" onClick={() => onLocate(item.start, item.end)}>
                <span>{t("Body line")} {item.line} · {reason(item.problem)}</span>
                <code translate="no">{item.href}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
