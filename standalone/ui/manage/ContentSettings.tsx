import { ContentMenu } from "./ContentMenu";
import { ContentPages } from "./ContentPages";
import { ContentSeo } from "./ContentSeo";
import type { PanelProps } from "./types";
import "./content-settings.css";

export function ContentSettings(props: PanelProps) {
  const Panel = props.section === "pages" ? ContentPages
    : props.section === "menu" ? ContentMenu : props.section === "seo" ? ContentSeo : null;
  if (!Panel) return null;
  return <fieldset className="content-settings" disabled={props.disabled}>
    <Panel {...props} />
  </fieldset>;
}
