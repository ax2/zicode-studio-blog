import { createRoot } from "react-dom/client";
import { setLocale } from "@zicode/studio-sdk";
import { preference } from "./api";
import { Studio } from "./Studio";
import "./studio.css";

const url = new URL(location.href);
const locale = url.searchParams.get("lang") ?? preference("locale", "zh-CN");
document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
document.documentElement.dataset.theme = preference("theme", "light");
setLocale(document.documentElement.lang);
createRoot(document.getElementById("app")!).render(<Studio />);
