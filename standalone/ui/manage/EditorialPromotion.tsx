import { Icon } from "../Icon";
import { l } from "../api";
import { Confirm } from "./EditorialControls";
import { safeEditorialHref } from "./EditorialTopics";
import type { PanelProps, Placement } from "./types";

type Promotion = NonNullable<Placement["promotion"]>;
const blank: Promotion = { name: "", label: "", title: "", description: "", href: "", hidden: false };

export function EditorialPromotion({ placement, update }: { placement: Placement; update: PanelProps["update"] }) {
  const { promotion, ...defaults } = placement;
  function change(patch: Partial<Promotion>) {
    update({ placements: { ...placement, promotion: { ...(promotion ?? blank), ...patch } } });
  }
  const heading = <h3><Icon name="panel" size={17} />{l("推荐卡片", "Promotion")}</h3>;
  if (!promotion) return <div className="ed-detail">
    {heading}
    <div className="ed-promo-preview">
      <strong>{l("沿用站点默认卡片", "Using the site default")}</strong>
      <p>{l("卡片文案和链接由站点模板提供。可自行填写内容，也可以隐藏这张卡片。",
        "The site template supplies the card and its link. Customize the content or hide the card.")}</p>
    </div>
    <div className="actions">
      <button type="button" className="btn primary" onClick={() => change({})}>
        <Icon name="draft" size={16} />{l("自定义卡片", "Customize card")}
      </button>
      <button type="button" className="btn" onClick={() => change({ hidden: true })}>{l("隐藏卡片", "Hide card")}</button>
    </div>
  </div>;

  const invalidHref = (!promotion.hidden || !!promotion.href) && !safeEditorialHref(promotion.href);
  const field = (key: "name" | "label" | "title", name: string, max: number) => <label className="ed-field">{name}
    <input aria-label={name} maxLength={max} value={promotion[key]} aria-invalid={!promotion.hidden && !promotion[key].trim()}
      onChange={e => change({ [key]: e.target.value })} />
  </label>;
  return <div className="ed-detail">
    <div className="ed-line">
      {heading}
      <label><input type="checkbox" checked={promotion.hidden} onChange={e => change({ hidden: e.target.checked })} />
        {l("隐藏卡片", "Hide card")}
      </label>
    </div>
    <small>{promotion.hidden ? l("卡片已隐藏，将保留填写的内容。", "Card hidden. Your custom content is kept.") :
      l("请填写名称、标签、标题和链接。简介可选。", "Enter a name, label, title and destination. Description is optional.")}</small>
    <div className="ed-fields">
      {field("name", l("卡片名称", "Card name"), 60)}
      {field("label", l("卡片标签", "Card label"), 60)}
    </div>
    {field("title", l("推荐标题", "Promotion title"), 120)}
    <label className="ed-field">{l("推荐简介", "Promotion description")}
      <textarea rows={3} maxLength={600} value={promotion.description}
        onChange={e => change({ description: e.target.value })} />
    </label>
    <label className="ed-field">{l("推荐链接", "Promotion URL")}
      <input aria-label={l("推荐链接", "Promotion URL")} maxLength={1024} spellCheck={false} value={promotion.href}
        placeholder={l("站内路径或 HTTPS 网址", "Root-relative path or HTTPS URL")}
        aria-invalid={invalidHref} onChange={e => change({ href: e.target.value })} />
      {invalidHref && <small className="ed-alert">
        {l("请填写以 / 开头的站内路径或有效 HTTPS 链接", "Enter a root-relative path or a valid HTTPS URL")}
      </small>}
    </label>
    {!promotion.hidden && <div className="ed-promo-preview" aria-label={l("卡片预览", "Card preview")}>
      <div className="ed-line"><strong>{promotion.name || l("卡片名称", "Card name")}</strong>
        {promotion.label && <span>{promotion.label}</span>}
      </div>
      <h3>{promotion.title || l("推荐标题", "Promotion title")}</h3>
      {promotion.description && <p>{promotion.description}</p>}
      {!invalidHref && <code><Icon name="link" size={14} /> {promotion.href}</code>}
    </div>}
    <Confirm action={l("恢复站点默认", "Restore site default")}
      note={l("清除自定义内容并恢复模板卡片？", "Discard custom content and restore the template card?")}
      onConfirm={() => update({ placements: defaults })} />
  </div>;
}
