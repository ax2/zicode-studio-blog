import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";
import { messageForError } from "./messages";

function previewUrl(value: unknown): string {
  if (typeof value !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/$/u.test(value)) {
    throw new Error("blog_site_preview_unavailable");
  }
  return value;
}

export function BlogSitePreview({ site, buildId, invoke, publishing = false }: {
  site: string;
  buildId: string | null;
  invoke: Invoke;
  publishing?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  const session = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (url && publishing) dialog.current?.showModal();
  }, [url, publishing]);

  function end(text: string) {
    void invoke({ action: "closeBlogSitePreview", text, ...(publishing && { site }) }).catch(() => {});
  }
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (session.current) end(session.current);
    };
  }, [invoke, publishing, site]);

  const close = () => {
    dialog.current?.close();
    setUrl(null);
    if (session.current) end(session.current);
    session.current = null;
  };

  const open = async () => {
    if (pending) return;
    setError("");
    setPending(true);
    try {
      const next = previewUrl(await invoke<unknown>({ action: "openBlogSitePreview", site, buildId: buildId ?? undefined }));
      if (active.current) {
        session.current = next;
        setUrl(next);
      } else {
        end(next);
      }
    } catch (cause) {
      if (active.current) setError(messageForError(cause));
    } finally {
      if (active.current) setPending(false);
    }
  };

  return (
    <div className="blog-site-preview">
      <button
        className="ui-button"
        type="button"
        disabled={pending}
        aria-expanded={url !== null}
        onClick={url ? close : open}
      >
        {t(url ? "Close site preview" : "Site preview")}
      </button>
      {error && <p role="alert">{t(error)}</p>}
      {url && publishing && (
        <dialog ref={dialog} className="live-page" aria-label={t("Site preview")} onCancel={close}>
          <header>
            <strong>{t("Site preview")}</strong>
            <code>{url}</code>
            <button type="button" className="ui-button" onClick={close}>{t("Close site preview")}</button>
          </header>
          <iframe title={t("Site preview")} src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer" />
        </dialog>
      )}
      {url && !publishing && (
        <section className="blog-site-preview-page" aria-label={t("Site preview")}>
          <div>
            <button type="button" className="ui-button" onClick={close}>
              {t("Return to article editor")}
            </button>
          </div>
          <iframe title={t("Site preview")} src={url} sandbox="allow-same-origin" referrerPolicy="no-referrer" />
        </section>
      )}
    </div>
  );
}
