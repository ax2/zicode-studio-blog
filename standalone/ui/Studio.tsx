import { lazy, Suspense, useState } from "react";
import { setLocale } from "@zicode/studio-sdk";
import { useBlogWorkspace } from "../../src";
import { BlogWorkbench } from "../../src/BlogWorkbench";
import { LocalImageSource } from "../../sdk/ReadOnlyMarkdown";
import { asset, invoke, l, preference, remember } from "./api";
import { SitePicker } from "./SitePicker";
import { ImagePicker } from "./ImagePicker";
import { Tools, useSchedule } from "./Tools";

const SiteManager = lazy(() => import("./manage/SiteManager").then(module => ({ default: module.SiteManager })));
const media = { asset, ImagePicker };
const recent = {
  read: (root: string) => preference("article." + root, ""),
  remember: (root: string, path: string) => remember("article." + root, path),
};

export function Studio() {
  const model = useBlogWorkspace(invoke);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "light");
  const [, setLanguage] = useState(document.documentElement.lang);
  useSchedule(model);
  function locale(language: string) {
    document.documentElement.lang = language;
    setLocale(language);
    setLanguage(language);
    remember("locale", language);
    const url = new URL(location.href);
    url.searchParams.set("lang", language);
    history.replaceState(history.state, "", url);
  }
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    remember("theme", next);
  }
  return <LocalImageSource.Provider value={name => asset(model.root, name)}>
    <BlogWorkbench model={model} SitePicker={SitePicker} media={media} recent={recent} theme={theme} toggleTheme={toggleTheme}>
      {(view, lock) => model.site && (view.panel === "manage" ?
        <Suspense fallback={<p role="status">{l("正在打开站点管理…", "Opening site manager…")}</p>}>
          <SiteManager key={model.siteKey} model={model} view={view} lock={lock} />
        </Suspense> :
        <Tools key={model.siteKey} model={model} view={view} locale={locale} />
      )}
    </BlogWorkbench>
  </LocalImageSource.Provider>;
}
