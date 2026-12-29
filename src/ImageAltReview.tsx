import { useMemo } from "react";
import { t } from "@zicode/studio-sdk";
import { reviewImages } from "./image-alt-review";

export type LocateImage = (start: number, end: number) => void;

export function ImageAltReview({ body, onLocate }: { body: string; onLocate: LocateImage }) {
  const rows = useMemo(() => reviewImages(body), [body]);
  if (!rows.length) return null;
  const empty = rows.filter(row => row.empty).length;
  return <details className="blog-image-review" aria-label={t("Image descriptions")}>
    <summary>{t("Image descriptions")} · <span>{t("{missing} missing · {empty} empty")
      .replace("{missing}", String(rows.length - empty)).replace("{empty}", String(empty))}</span></summary>
      <p>{t("Choose an image to edit its source. Leave the description empty only for decorative images.")}</p>
      <ol>
        {rows.map(({ start, end, line, kind, empty }, index) => <li key={start}>
          <button type="button" className="ui-button ui-button--ghost" onClick={() => onLocate(start, end)}>
            <span>{index + 1} · {t("Source line {line}").replace("{line}", String(line))} · {kind}</span>
            <strong>{t(empty ? "Empty description" : "Missing description")}</strong>
          </button>
        </li>)}
      </ol>
  </details>;
}
