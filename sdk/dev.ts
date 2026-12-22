import blog from "../zh-CN.js";
import shared from "./shared.json";

export * from "./index";
export * from "./ime";
export * from "./articles";
export * from "./ReadOnlyMarkdown";
export * from "./markdownFormatting";
export * from "./markdownTextarea";

const dictionary: Record<string, string> = { ...shared, ...blog };
let language = "en";
export function setLocale(locale: string) { language = locale; }
export function t(text: string) {
  return language === "zh-CN" ? dictionary[text.trim().replace(/\s+/g, " ")] ?? text : text;
}
export function friendlyPluginError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
