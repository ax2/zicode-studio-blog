import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import { reviewImages, type ImageFinding } from "./image-alt-review";

export type LocateImage = (start: number, end: number) => void;

export function ImageAltReview({ body, onLocate }: { body: string; onLocate: LocateImage }) {
  const [result, setResult] = useState<{ body: string; rows: ImageFinding[] }>();
  const rows = result?.body === body ? result.rows : undefined;
  const empty = rows?.filter(row => row.empty).length ?? 0;
  return <section className="blog-image-review" aria-label={t("Image descriptions")}>
    <div className="ui-toolbar">
      <button className="ui-button ui-button--secondary" type="button"
        onClick={() => setResult({ body, rows: reviewImages(body) })}>
        {t(rows ? "Recheck image descriptions" : "Check image descriptions")}
      </button>
      {rows && <span role="status">{rows.length
        ? t("{missing} missing · {empty} empty").replace("{missing}", String(rows.length - empty)).replace("{empty}", String(empty))
        : t("No missing or empty image descriptions found.")}</span>}
    </div>
    {rows && rows.length > 0 && <>
      <p>{t("Choose an image to edit its source. Leave the description empty only for decorative images.")}</p>
      <ol>
        {rows.map(({ start, end, line, kind, empty }, index) => <li key={start}>
          <button type="button" className="ui-button ui-button--ghost" onClick={() => onLocate(start, end)}>
            <span>{index + 1} · {t("Source line {line}").replace("{line}", String(line))} · {kind}</span>
            <strong>{t(empty ? "Empty description" : "Missing description")}</strong>
          </button>
        </li>)}
      </ol>
    </>}
  </section>;
}
