import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";
import { l } from "../api";

export function moveItem<T>(values: T[], from: number, to: number) {
  if (from === to || from < 0 || from >= values.length || to < 0 || to >= values.length) return values;
  const next = values.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function Search({ label, value, onChange }: {
  label: string; value: string; onChange: (text: string) => void;
}) {
  return <label className="ed-search">
    <Icon name="search" size={16} />
    <input type="search" aria-label={label} placeholder={label} value={value}
      onChange={event => onChange(event.target.value)} />
  </label>;
}

export function Pager({ name, total, page, size, go }: {
  name: string; total: number; page: number; size: number; go: (n: number) => void;
}) {
  const pages = Math.ceil(total / size);
  const first = page * size + 1;
  if (pages <= 1) return null;
  return <nav className="ed-pages" aria-label={name}>
    <small>{first}–{Math.min(first + size - 1, total)} / {total}</small>
    <button type="button" className="icon-btn ed-back" aria-label={l("上一页", "Previous") + " · " + name}
      disabled={page <= 0} onClick={() => go(page - 1)}><Icon name="right" size={16} /></button>
    <button type="button" className="icon-btn" aria-label={l("下一页", "Next") + " · " + name}
      disabled={page >= pages - 1} onClick={() => go(page + 1)}><Icon name="right" size={16} /></button>
  </nav>;
}

export function Reorder({ name, index, count, move }: {
  name: string; index: number; count: number; move: (index: number) => void;
}) {
  if (count <= 1) return null;
  return <span className="ed-order">
    {[-1, 1].map(step => {
      const label = (step < 0 ? l("上移", "Move up") : l("下移", "Move down")) + " · " + name;
      return <button key={step} type="button" className={step < 0 ? "icon-btn ed-back" : "icon-btn"}
        aria-label={label} title={label} disabled={index + step < 0 || index + step >= count}
        onClick={() => move(index + step)}><Icon name="down" size={15} /></button>;
    })}
  </span>;
}

export function Confirm({ action, note, onConfirm }: { action: string; note: string; onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return open ? <div className="ed-confirm" role="group" aria-label={action}>
    <span>{note}</span>
    <button type="button" className="btn" onClick={() => setOpen(false)}>{l("取消", "Cancel")}</button>
    <button type="button" className="btn ed-alert" onClick={() => { setOpen(false); onConfirm(); }}>
      {l("确认", "Confirm") + " · " + action}
    </button>
  </div> : <button type="button" className="text-btn ed-alert" onClick={() => setOpen(true)}>{action}</button>;
}

type Entry = { name: string; search: string; count: number; featured: boolean; hidden: boolean };
export const directorySize = 8;

export function useDirectory() {
  const [index, setIndex] = useState(0);
  const [session, begin] = useState(0);
  const titleRef = useRef<HTMLInputElement>(null);
  const shouldFocus = useRef(false);
  useEffect(() => {
    if (shouldFocus.current) {
      titleRef.current?.focus();
      titleRef.current?.select();
    }
    shouldFocus.current = false;
  }, [session]);
  const [page, go] = useState(0);
  const [query, setQuery] = useState("");
  function select(n: number) {
    if (n !== index) begin(id => id + 1);
    setIndex(n);
  }
  // A reorder or first edit of an automatically derived term can change its
  // index without changing the current entry. Keep the article search intact.
  function focus(n: number, reason?: "create" | "remove") {
    setQuery("");
    setIndex(n);
    if (reason) {
      shouldFocus.current = reason === "create";
      begin(id => id + 1);
    }
    go(Math.floor(n / directorySize));
  }
  return { index, select, page, go, query, setQuery, focus, session, titleRef };
}

export function Directory({ name, entries, state, create }: {
  name: string; entries: Entry[]; state: ReturnType<typeof useDirectory>; create: () => void;
}) {
  const { index, select, page, go, query, setQuery } = state;
  const matches = entries.map((entry, i) => ({ ...entry, i }))
    .filter(entry => entry.search.toLowerCase().includes(query.trim().toLowerCase()));
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / directorySize) - 1));
  const start = current * directorySize;
  return <div className="ed-directory">
    <div className="ed-line">
      <h3>{name} <span className="ed-count">{entries.length}</span></h3>
      <button type="button" className="btn" onClick={create}><Icon name="add" size={15} />{l("新建", "New ") + name}</button>
    </div>
    <Search label={l("搜索", "Search ") + name} value={query} onChange={s => { setQuery(s); go(0); }} />
    <div className="ed-items">
      {matches.slice(start, start + directorySize).map(item =>
        <button className="ed-item" type="button" aria-pressed={index === item.i} key={item.i} onClick={() => select(item.i)}>
          <span className="ed-cut" title={item.name}>{item.name || l("未命名", "Untitled")}</span>
          {item.hidden ? <small>{l("隐藏", "Hidden")}</small> :
            item.featured && <span className="ed-star" aria-label={l("推荐中", "Featured")}><Icon name="star" size={15} solid /></span>}
          <span className="ed-count">{item.count}</span>
        </button>)}
    </div>
    {!matches.length && <p className="ed-empty">{entries.length ? l("没有匹配项", "No matches") : l("暂无内容", "Nothing here yet")}</p>}
    <Pager name={name} total={matches.length} page={current} size={directorySize} go={go} />
  </div>;
}

type Flags = { featured: boolean; hidden: boolean };
export function Visibility({ item, label, change }: {
  item: Flags; label: string; change: (patch: Partial<Flags>) => void;
}) {
  return <div className="ed-switches">
    <label><input type="checkbox" checked={item.featured} onChange={e => change({ featured: e.target.checked })} />{label}</label>
    <label><input type="checkbox" checked={item.hidden} onChange={e => change({ hidden: e.target.checked })} />{l("隐藏", "Hidden")}</label>
    {item.hidden && <small>{l("隐藏时不参与展示", "Hidden entries are excluded from display")}</small>}
  </div>;
}
