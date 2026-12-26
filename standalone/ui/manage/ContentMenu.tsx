import { useState } from "react";
import { l } from "../api";
import { Icon } from "../Icon";
import { destinations, localRoute, TargetPicker, validLink } from "./ContentTargets";
import { MapRefresh } from "./SitemapPanel";
import type { MenuItem, PanelProps } from "./types";

type Location = "header" | "footer";

export function ContentMenu(props: PanelProps) {
  const { value, update } = props;
  const [location, setLocation] = useState<Location>("header");
  const [cursors, setCursors] = useState({ header: 0, footer: 0 });
  const items = value.menu[location];
  const index = items[cursors[location]] ? cursors[location] : 0;
  const item = items[index];
  const targets = destinations(props);
  const route = item && localRoute(item.href, props.origin);
  const offline = value.pages.some(page => page.hidden && "/" + page.slug === route);
  const visible = items.map((entry, i) => ({ entry, i })).filter(({ entry }) => !entry.hidden);

  function select(next: number) {
    setCursors({ ...cursors, [location]: next });
  }
  function write(next: MenuItem[]) {
    update({ menu: { ...value.menu, [location]: next } });
  }
  function change(patch: Partial<MenuItem>) {
    write(items.map((entry, i) => i === index ? { ...entry, ...patch } : entry));
  }
  function move(offset: number) {
    const next = [...items];
    next.splice(index, 1);
    next.splice(index + offset, 0, item);
    write(next);
    select(index + offset);
  }
  function add() {
    write([...items, { label: "", href: "", hidden: false }]);
    select(items.length);
  }
  function remove() {
    write(items.filter((_, i) => i !== index));
    select(Math.max(0, index - 1));
  }

  return <div className="cs-stack">
    <div className="cs-bar">
      <div className="cs-segment" role="group" aria-label={l("菜单位置", "Menu location")}>
        <button type="button" aria-pressed={location === "header"} onClick={() => setLocation("header")}>
          {l("页头", "Header")} · {value.menu.header.length}
        </button>
        <button type="button" aria-pressed={location === "footer"} onClick={() => setLocation("footer")}>
          {l("页脚", "Footer")} · {value.menu.footer.length}
        </button>
      </div>
      <button type="button" className="btn primary cs-last" onClick={add}><Icon name="add" size={16} />{l("添加菜单项", "Add item")}</button>
    </div>
    <div className="cs-panel">
      <div className="cs-bar">
        <h3>{location === "header" ? l("页头预览", "Header preview") : l("页脚预览", "Footer preview")}</h3>
        <small>{l("显示", "Visible")} {visible.length} / {items.length}</small>
      </div>
      <div className="cs-nav">
        {location === "header" && <b>{value.seo.siteTitle || l("站点首页", "Home")}</b>}
        {visible.map(({ entry, i }) => <button key={i} type="button" className="text-btn"
          aria-pressed={index === i} title={entry.href} onClick={() => select(i)}>
          {entry.label || l("未命名", "Untitled")}
        </button>)}
        {!visible.length && <small>{l("暂无可见菜单项", "No visible items")}</small>}
      </div>
    </div>

    {item && <div className="cs-split">
      <div className="cs-list cs-scroll" role="group" aria-label={l("菜单项", "Menu items")}>
        {items.map((entry, i) =>
          <button type="button" key={i} className="cs-choice" aria-pressed={index === i} onClick={() => select(i)}>
            <span><b>{i + 1}. {entry.label || l("未命名", "Untitled")}</b>{entry.hidden && <small className="cs-off">{l("已隐藏", "Hidden")}</small>}</span>
            <code>{entry.href || l("尚未指定地址", "No destination")}</code>
          </button>)}
      </div>
      <div className="cs-stack">
        <div className="cs-bar">
          <h3>{l("编辑菜单项", "Edit item")}</h3>
          <button type="button" className="btn cs-last cs-up" disabled={index === 0} onClick={() => move(-1)}>
            <Icon name="down" size={14} />{l("上移", "Move up")}
          </button>
          <button type="button" className="btn" disabled={index === items.length - 1} onClick={() => move(1)}>
            <Icon name="down" size={14} />{l("下移", "Move down")}
          </button>
        </div>
        <label className="cs-field">{l("显示名称", "Label")}
          <input required maxLength={60} value={item.label} onChange={event => change({ label: event.target.value })} />
        </label>
        <label className="cs-field">{l("链接地址", "Destination URL")}
          <input required spellCheck={false} placeholder="/about/" maxLength={1024} value={item.href}
            aria-invalid={!!item.href && !validLink(item.href)} onChange={event => change({ href: event.target.value })} />
        </label>
        {item.href && !validLink(item.href) && <small role="alert" className="cs-error">
          {l("请使用以 / 开头的站内地址或完整 HTTPS 链接。", "Enter a root-relative path or an HTTPS URL.")}
        </small>}
        {offline && !item.hidden && <small className="cs-error" role="alert">
          {l("这个页面已下线。请修改地址或隐藏此项。", "This page is offline. Change the destination or hide this item.")}
        </small>}
        <MapRefresh panel={props} />
        <TargetPicker key={location + index} targets={targets} onPick={target => {
          const previous = targets.find(entry => entry.href === item.href);
          const autoLabel = !item.label.trim() || item.label === previous?.title.slice(0, 60);
          change({ href: target.href, label: autoLabel ? target.title.slice(0, 60) : item.label });
        }} />
        <div className="cs-bar cs-danger">
          <label><input type="checkbox" checked={item.hidden} onChange={event => change({ hidden: event.target.checked })} />{l("隐藏此项", "Hide item")}</label>
          <button type="button" className="text-btn cs-error cs-last" onClick={remove}>{l("移除菜单项", "Remove item")}</button>
        </div>
      </div>
    </div>}
  </div>;
}
