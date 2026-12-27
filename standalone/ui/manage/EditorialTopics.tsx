import { l } from "../api";
import { Confirm, Directory, moveItem, Reorder, useDirectory, Visibility } from "./EditorialControls";
import { EditorialPosts } from "./EditorialPosts";
import type { PanelProps, Topic } from "./types";

export function safeEditorialHref(href: string) {
  if (!href || href.length > 1024 || /[\s\\\p{Cc}\p{Cf}]/u.test(href)) return false;
  if (!/^(?:\/(?!\/)|https:\/\/[^/?#])/i.test(href)) return false;
  try {
    const url = new URL(href, "https://preview.invalid");
    const raw = href.split(/[?#]/, 1)[0].replace(/^https:\/\/[^/]+/i, "");
    if (/%(?:2f|5c|25)/i.test(raw)) return false;
    const path = decodeURIComponent(raw);
    return !!url.hostname && !url.password && !url.username && !/[\p{Cc}\p{Cf}\\]/u.test(path) &&
      !path.split("/").some(segment => segment === "." || segment === "..");
  } catch { return false; }
}

export function EditorialTopics({ value, posts, update }: PanelProps) {
  const { topics } = value;
  const state = useDirectory();
  const index = Math.min(state.index, topics.length - 1);
  const topic = topics[index];
  const name = l("专题", "Topic");
  function create() {
    let n = 1;
    while (topics.some(t => t.slug === "topic-" + n)) n++;
    const next: Topic = {
      slug: "topic-" + n, title: l("新专题 ", "New topic ") + n, description: "",
      href: "", featured: false, hidden: false, posts: [],
    };
    update({ topics: [next, ...topics] });
    state.focus(0, "create");
  }
  function change(patch: Partial<Topic>) {
    update({ topics: topics.map((t, i) => i === index ? { ...t, ...patch } : t) });
  }
  const invalidSlug = topic && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(topic.slug) || topic.slug.length > 80);
  const duplicate = topic && topics.some((t, i) => i !== index && t.slug === topic.slug);
  const badLink = topic && !!topic.href && !safeEditorialHref(topic.href);
  return <div className="ed-layout">
    <Directory name={name} state={{ ...state, index }} create={create} entries={topics.map(t => ({
      name: t.title, search: [t.title, t.slug, t.href, t.description].join(" "),
      count: t.posts.length, featured: t.featured, hidden: t.hidden,
    }))} />
    {!topic ? <div className="ed-welcome">
      <h3>{l("用专题串联一组文章", "Group articles into a topic")}</h3>
      <p>{l("新建专题后选择文章，也可填写已有专题页的链接。", "Create a collection of articles or link to an existing topic page.")}</p>
    </div> : <div className="ed-detail">
      <div className="ed-line">
        <h3>{l("专题设置", "Topic settings")} <span className="ed-count">{index + 1} / {topics.length}</span></h3>
        <Reorder name={topic.title} index={index} count={topics.length} move={to => {
          update({ topics: moveItem(topics, index, to) });
          state.focus(to);
        }} />
      </div>
      <div className="ed-fields">
        <label>{l("专题标题", "Topic title")}
          <input ref={state.titleRef} maxLength={120} value={topic.title} aria-invalid={!topic.title.trim()}
            onChange={e => change({ title: e.target.value })} />
          {!topic.title.trim() && <small className="ed-alert">{l("请填写标题", "A title is required")}</small>}
        </label>
        <label>{l("路径标识", "Slug")}
          <input maxLength={80} value={topic.slug} aria-invalid={invalidSlug || duplicate}
            autoCapitalize="none" spellCheck={false} onChange={e => change({ slug: e.target.value })} />
          {invalidSlug && <small className="ed-alert">{l("使用小写字母、数字，单词间可用连字符", "Use lowercase letters or digits with single hyphens")}</small>}
          {duplicate && <small className="ed-alert">{l("标识已存在", "This slug is already in use")}</small>}
        </label>
      </div>
      <label className="ed-field">{l("专题简介", "Topic description")}
        <textarea rows={2} maxLength={600} value={topic.description} onChange={e => change({ description: e.target.value })} />
      </label>
      <label className="ed-field">{l("已有页面链接（可选）", "Existing page URL (optional)")}
        <input value={topic.href} maxLength={1024} spellCheck={false} aria-invalid={badLink}
          placeholder={l("留空则根据选文生成专题页", "Leave empty to build a page from selected posts")}
          onChange={e => change({ href: e.target.value })} />
        {badLink && <small className="ed-alert">{l("使用以 / 开头的站内路径或有效 HTTPS 链接", "Enter a root-relative path or a valid HTTPS URL")}</small>}
      </label>
      {!badLink && !invalidSlug && !duplicate && <div className="ed-preview">
        <small>{topic.href ? l("指向已有页面", "Existing page") : l("生成页面", "Generated page")}</small>
        <code>{topic.href || "/topics/" + topic.slug + "/"}</code>
      </div>}
      <Visibility item={topic} label={l("重点专题", "Featured topic")} change={change} />
      <EditorialPosts key={state.session} posts={posts} selected={topic.posts} onChange={slugs => change({ posts: slugs })} />
      <Confirm key={"delete:" + state.session + topic.slug + topic.title} action={l("删除专题", "Delete topic")}
        note={l("删除专题「", "Delete “") + topic.title + l("」？原文会保留。", "”? Original articles are kept.")}
        onConfirm={() => {
          update({ topics: topics.filter((_, i) => i !== index) });
          state.focus(Math.max(0, index - 1), "remove");
        }} />
    </div>}
  </div>;
}
