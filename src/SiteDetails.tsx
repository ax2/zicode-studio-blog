import type { ReactNode } from "react";
import { t } from "@zicode/studio-sdk";

export type DefaultHomepage = {
  path: string;
  status: "found" | "missing" | "unavailable";
};

export function SiteDetails({
  homepage,
  recommendations,
  gitAvailable,
  children,
}: {
  homepage?: DefaultHomepage;
  recommendations: boolean;
  gitAvailable?: boolean;
  children?: ReactNode;
}) {
  return (
    <details className="blog-site-details">
      <summary>{t("Site details")}</summary>
      <dl>
        {homepage && (
          <>
            <dt>{t("Default static homepage")}</dt>
            <dd>
              <code translate="no">{homepage.path}</code>
              <span>
                {homepage.status === "found"
                  ? t("Output found. It may come from an earlier build.")
                  : homepage.status === "missing"
                    ? t("Default output missing. Custom builds may use another directory.")
                    : t("Could not verify the default output.")}
              </span>
            </dd>
          </>
        )}
        <dt>{t("Homepage recommendations")}</dt>
        <dd>{recommendations ? t("Available") : t("Unavailable")}</dd>
        {gitAvailable === false && (
          <>
            <dt>{t("Git sync")}</dt>
            <dd>{t("Git sync is unavailable. Check Git and the repository, then reopen this folder. You can still edit articles locally.")}</dd>
          </>
        )}
        <dt>{t("Site preview and publishing")}</dt>
        <dd>{children ?? t("Use your site's build and publishing tools.")}</dd>
      </dl>
    </details>
  );
}
