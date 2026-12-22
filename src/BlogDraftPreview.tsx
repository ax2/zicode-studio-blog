import { ImageAltReview, type LocateImage } from "./ImageAltReview";
import { ReadOnlyMarkdown } from "@zicode/studio-sdk";
import { t } from "@zicode/studio-sdk";

export function BlogDraftPreview({ title, body, onLocate }: { title: string; body: string; onLocate: LocateImage }) {
  return (
    <>
      <ImageAltReview body={body} onLocate={onLocate} />
      <article aria-label={t("Markdown preview")} className="blog-draft-preview">
        {title && <h1 translate="no">{title}</h1>}
        <ReadOnlyMarkdown body={body} />
      </article>
    </>
  );
}
