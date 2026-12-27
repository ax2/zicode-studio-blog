import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";
import { messageForError } from "./messages";

function previewUrl(value: unknown): string {
  if (typeof value !== "string" || !/^http:\/\/127\.0\.0\.1:\d+\/$/u.test(value)) {
    throw new Error("blog_site_preview_unavailable");
  }
  return value;
}

type PreviewProps = {
  site: string;
  buildId: string | null;
  invoke: Invoke;
  publishing?: boolean;
};

export function BlogSitePreview(props: PreviewProps) {
  const identity = JSON.stringify([props.site, props.buildId, !!props.publishing]);
  return <PreviewSession key={identity} {...props} />;
}

function PreviewSession({ site, buildId, invoke, publishing = false }: PreviewProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const session = useRef<{ release?: () => void } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (url && publishing) dialog.current?.showModal();
  }, [url, publishing]);

  const release = useCallback(() => {
    const current = session.current;
    session.current = null;
    current?.release?.();
  }, []);
  useEffect(() => release, [release]);

  const close = () => {
    dialog.current?.close();
    setUrl(null);
    release();
  };

  const open = async () => {
    if (session.current) return;
    const request: { release?: () => void } = {};
    session.current = request;
    setError("");
    setPending(true);
    try {
      const next = previewUrl(await invoke<unknown>({ action: "openBlogSitePreview", site, buildId: buildId ?? undefined }));
      // Always return the session to the host that created it, even if the
      // editor has already moved to another site or build while awaiting it.
      request.release = () => {
        void invoke({ action: "closeBlogSitePreview", text: next, ...(publishing && { site }) }).catch(() => {});
      };
      if (session.current !== request) {
        request.release();
        return;
      }
      setUrl(next);
    } catch (cause) {
      if (session.current !== request) return;
      session.current = null;
      setError(messageForError(cause));
    }
    setPending(false);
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
