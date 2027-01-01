import { loadStudioSettings, addStudioSettingsButton, standaloneModels } from "../sdk/standalone-settings";
import { setupBlogApp, type Invoke } from "../src";
import { setLocale } from "@zicode/studio-sdk";
import { memorySite } from "./memory";

const studio = await loadStudioSettings();
if (studio.theme) {
  document.documentElement.dataset.theme = studio.theme;
  document.documentElement.style.colorScheme = ["night", "midnight", "dawn"].includes(studio.theme) ? "dark" : "light";
}
const native = import.meta.env.MODE === "native";
const zh = (new URLSearchParams(location.search).get("lang") ?? studio.locale) === "zh-CN";
setLocale(zh ? "zh-CN" : "en");
document.documentElement.lang = zh ? "zh-CN" : "en";
const link = document.querySelector<HTMLAnchorElement>("#language")!;
link.href = zh ? "?lang=en" : "?lang=zh-CN";
link.textContent = zh ? "English" : "简体中文";
document.querySelector("#mode")!.textContent = [
  native ? "Rust" : "Memory",
  zh ? "隔离示例站点 · 已禁用对外发布" : "Isolated sample site · External publishing disabled",
].join(" / ");
const invoke: Invoke = native ? async request => {
  const response = await fetch("/__studio/blog", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });
  if (response.status === 413) throw Error("blog_file_too_large");
  if (!response.ok) throw Error("Native debug host unavailable");
  const result = await response.json();
  if (result.error) throw Error(result.error);
  return result.data;
} : memorySite();
const app = setupBlogApp(invoke, () => "dev", { isolated: true, models: { ...standaloneModels(), imageV1: standaloneModels("image") } });
app.renderContent(document.getElementById("app")!);
import.meta.hot?.dispose(() => app.destroy());

const removeSettings = addStudioSettingsButton(document.querySelector("aside")!);
import.meta.hot?.dispose(removeSettings);
