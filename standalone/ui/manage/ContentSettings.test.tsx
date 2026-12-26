import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ContentSettings } from "./ContentSettings";
import { validLink } from "./ContentTargets";
import type { PanelProps, SiteConfig, SiteSection, StaticPage } from "./types";

const about: StaticPage = {
  slug: "about", title: "About me", description: "My notes", body: "**Plain reference**", hidden: false, noindex: false,
};
const guide = { ...about, slug: "guide", title: "Guide", body: "Guide text" };
const data: SiteConfig = {
  version: 1,
  placements: { hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [], popularHidden: [], popularLimit: 10, latestLimit: 5 },
  topics: [
    { slug: "writing", title: "Writing", description: "", href: "", featured: true, hidden: false, posts: [] },
    { slug: "secret", title: "Secret", description: "", href: "", featured: false, hidden: true, posts: [] },
  ],
  categories: [], tags: [], pages: [guide, { ...guide, title: "Draft", slug: "draft", hidden: true }],
  menu: { header: [{ label: "Home", href: "/", hidden: false }], footer: [] },
  seo: { siteTitle: "A journal", description: "Articles", author: "", summary: "", llms: false, rules: [] },
};

function Fixture({ section, disabled = false, builtins = [about] }: Pick<PanelProps, "section"> & Partial<Pick<PanelProps, "disabled" | "builtins">>) {
  const [value, setValue] = useState(data);
  return <>
    <ContentSettings section={section} value={value} update={patch => setValue({ ...value, ...patch })} builtins={builtins}
      origin="https://journal.example/" disabled={disabled}
      posts={[{ slug: "first-post", title: "First post", path: "private/path.md", date: "", description: "An article", categories: [], tags: [], column: "" }]} />
    <output data-testid="draft">{JSON.stringify(value)}</output>
  </>;
}
const draft = (): SiteConfig => JSON.parse(screen.getByTestId("draft").textContent!);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
function switchTo(section: SiteSection) { return <Fixture section={section} />; }

beforeEach(() => { document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = ""; });

it("filters body text, creates offline, publishes, duplicates and deletes only after confirmation", () => {
  render(switchTo("pages"));
  change("Search pages", "reference");
  expect(screen.queryByText("Guide")).toBeNull();
  click("New page");
  expect(field("Search pages").value).toBe("");
  expect(draft().pages[2].hidden).toBe(true);
  change("Page title", "My links");
  change("Page slug", "my-links");
  change("Markdown body", "Useful links");
  fireEvent.click(field("Publish page"));
  fireEvent.click(field("No indexing (noindex)"));
  expect(draft().pages[2]).toMatchObject({ title: "My links", slug: "my-links", hidden: false, noindex: true });
  click("Duplicate page");
  expect(draft().pages[3]).toMatchObject({ title: "My links copy", slug: "my-links-copy", hidden: true, body: "Useful links" });
  click("Delete page");
  click("Cancel");
  expect(draft().pages).toHaveLength(4);
  click("Delete page");
  click("Confirm delete");
  expect(draft().pages).toHaveLength(3);
  expect(field("Page title").value).toBe("My links");
});

it("treats built-ins as plain references until explicitly overridden and restores the original", () => {
  render(switchTo("pages"));
  click(/About me/);
  expect(screen.getByText("**Plain reference**")).toBeTruthy();
  expect(screen.queryByLabelText("Page title")).toBeNull();
  expect(screen.queryByText("Delete page")).toBeNull();
  click("Customize page");
  expect(field("Page slug").readOnly).toBe(true);
  change("Markdown body", "Override");
  expect(draft().pages[2]).toMatchObject({ slug: "about", body: "Override" });
  click("Restore template");
  click("Confirm restore");
  expect(draft().pages).toEqual(data.pages);
  expect(screen.getByText("**Plain reference**")).toBeTruthy();
});

it("keeps unfinished edits when switching sections and prevents accidental overrides", () => {
  const { rerender } = render(switchTo("pages"));
  change("Page slug", "Bad URL");
  expect(field("Page slug").getAttribute("aria-invalid")).toBe("true");
  change("Page slug", "blog");
  expect(screen.getByRole("alert").textContent).toContain("reserves");
  change("Page slug", "draft");
  expect(screen.getByRole("alert").textContent).toContain("already");
  change("Page slug", "about");
  expect(field("Page slug").value).toBe("about");
  expect(draft().pages.some(entry => entry.slug === "about")).toBe(false);
  change("Page slug", "about-us");
  change("Page title", "Unpublished");
  rerender(switchTo("menu"));
  rerender(switchTo("pages"));
  expect(field("Page title").value).toBe("Unpublished");
  expect(field("Page slug").value).toBe("about-us");
});

it("renders a Markdown subset without executing HTML, loading resources or embedding active links", () => {
  render(switchTo("pages"));
  change("Markdown body", [
    "## Welcome", "", "**Bold** and [unsafe](javascript:alert) [good](/about/)", "", "- One", "- Two", "",
    "<script>alert(1)</script>", "", "![pic](https://outside.example/watch.png)", "", "<img src=x onerror=alert(1)>",
  ].join("\n"));
  click("Preview");
  const preview = screen.getByRole("article", { name: "Page preview" });
  expect(preview.querySelector("h3")?.textContent).toBe("Welcome");
  expect(preview.querySelector("strong")?.textContent).toBe("Bold");
  expect(preview.querySelectorAll("li")).toHaveLength(2);
  expect(preview.querySelector("script,img,iframe,a")).toBeNull();
  expect(preview.querySelectorAll(".cs-link")).toHaveLength(1);
  expect(preview.textContent).toContain("<script>");
  click("Edit");
  expect(field("Markdown body").value).toContain("onerror");
});

it("chooses known destinations by public URL, retains custom labels and filters hidden content", () => {
  render(switchTo("menu"));
  click("Add item");
  click("Choose a page, article or topic");
  expect(screen.queryByText("Secret")).toBeNull();
  expect(screen.queryByText("Draft")).toBeNull();
  change("Search destinations", "first");
  click(/First post/);
  expect(draft().menu.header[1]).toEqual({ label: "First post", href: "/blog/first-post/", hidden: false });
  change("Label", "Selected");
  click("Choose a page, article or topic");
  click(/Writing/);
  expect(draft().menu.header[1]).toMatchObject({ label: "Selected", href: "/topics/writing/" });
  click("Choose a page, article or topic");
  click(/About me/);
  expect(draft().menu.header[1].href).toBe("/about/");
  expect(document.body.textContent).not.toContain("private/path.md");
});

it("keeps header and footer independent and updates the preview on reorder, hide and removal", () => {
  render(switchTo("menu"));
  click("Add item");
  change("Label", "External");
  change("Destination URL", "//outside.example/");
  expect(screen.getByRole("alert")).toBeTruthy();
  change("Destination URL", "https://outside.example/");
  click("Move up");
  expect(draft().menu.header[0].label).toBe("External");
  expect(button("External")).toBeTruthy();
  fireEvent.click(field("Hide item"));
  expect(screen.queryByRole("button", { name: "External" })).toBeNull();
  click(/Footer/);
  click("Add item");
  change("Label", "Credits");
  change("Destination URL", "/credits/");
  click(/Header/);
  expect(field("Label").value).toBe("External");
  click("Move down");
  click("Remove item");
  expect(draft().menu.header).toEqual(data.menu.header);
  expect(draft().menu.footer[0].href).toBe("/credits/");
});

it("counts same-site references and warns about visible menu links to an offline page", () => {
  const { rerender } = render(switchTo("menu"));
  change("Destination URL", "https://journal.example/guide/?ref=nav#summary");
  click("Add item");
  change("Label", "External");
  change("Destination URL", "https://others.example/guide/");
  rerender(switchTo("seo"));
  click("Add rule");
  change("Page path", "/guide");
  rerender(switchTo("pages"));
  expect(screen.getByText(/Menu references · 1 SEO rules · 1/)).toBeTruthy();
  fireEvent.click(field("Publish page"));
  rerender(switchTo("menu"));
  expect(screen.getByRole("alert").textContent).toContain("offline");
  fireEvent.click(field("Hide item"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(draft().menu.header[0].href).toBe("https://journal.example/guide/?ref=nav#summary");
});

it("previews author, structured summary, SEO metadata and noindex exclusions", () => {
  render(switchTo("seo"));
  change("Site title", "Journal");
  change("Site description", "Our research");
  change("Author or organization", "Authors");
  change("Structured summary", "Technical reviews");
  fireEvent.click(field("Generate llms.txt"));
  expect(draft().seo).toMatchObject({ siteTitle: "Journal", description: "Our research", author: "Authors", summary: "Technical reviews", llms: true });
  click("Add rule");
  click("Choose a page, article or topic");
  click(/First post/);
  expect(field("Page path").value).toBe("/blog/first-post/");
  change("Title override", "First edition");
  change("Description override", "Updated");
  change("Canonical URL", "javascript:link");
  expect(field("Canonical URL").getAttribute("aria-invalid")).toBe("true");
  change("Canonical URL", "/canonical/");
  expect(screen.getByText("https://journal.example/canonical/")).toBeTruthy();
  const map = within(screen.getByRole("group", { name: "Indexable URLs" }));
  expect(map.queryByText("First edition")).toBeNull();
  change("Canonical URL", "https://journal.example/blog/first-post/");
  expect(map.getByText("First edition")).toBeTruthy();
  expect(map.queryByText("Draft")).toBeNull();
  fireEvent.click(field("No indexing (noindex)"));
  expect(map.queryByText("First edition")).toBeNull();
  expect(draft().seo.rules[0].noindex).toBe(true);
  click("Add rule");
  change("Page path", "/blog/first-post");
  expect(screen.getByRole("alert").textContent).toContain("already");
  change("Page path", "https://outside.example/");
  expect(screen.getByRole("alert").textContent).toContain("root-relative");
  click("Remove rule");
  click("Remove rule");
  expect(map.getByText("First post")).toBeTruthy();
  change("Filter sitemap", "guide");
  expect(map.queryByText("First post")).toBeNull();
  expect(map.getByText("Guide")).toBeTruthy();
});

it("honors the parent lock and Chinese labels", () => {
  document.documentElement.lang = "zh-CN";
  render(<Fixture section="pages" disabled />);
  expect(button("新建页面").matches(":disabled")).toBe(true);
  expect(field("页面标题").matches(":disabled")).toBe(true);
});

it("rejects unsafe schemes, protocol-relative and ambiguous paths", () => {
  for (const href of ["javascript:alert(1)", "http://example.org", "//example.org", "/\\example.org", "https:///bad", "/a\n/b", "https://user@example.org"]) {
    expect(validLink(href)).toBe(false);
  }
  for (const href of ["/", "/blog/post/?foo=yes#part", "https://example.org/article", "/中文/"]) expect(validLink(href)).toBe(true);
});
