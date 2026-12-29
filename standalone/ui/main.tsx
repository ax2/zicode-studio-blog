import { loadStudioSettings } from "../../sdk/standalone-settings";
import { createRoot } from "react-dom/client";
import { setLocale } from "@zicode/studio-sdk";
import { preference } from "./api";
import { Studio } from "./Studio";
import "./studio.css";

const studio = await loadStudioSettings();
const url = new URL(location.href);
const locale = url.searchParams.get("lang") ?? preference("locale", studio.locale ?? "zh-CN");
document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
document.documentElement.dataset.theme = preference("theme", studio.theme && ["night", "midnight", "dawn"].includes(studio.theme) ? "dark" : "light");
setLocale(document.documentElement.lang);
createRoot(document.getElementById("app")!).render(<Studio />);
