import { useState } from "react";
import { t } from "@zicode/studio-sdk";

// Editorial defaults distilled from zicode-blog-workflow, zicode-blog-hero and
// wechat-tech-article. Only user-reviewed text goes to the model.
export const defaults = {
  crop: true, title: true,
  writing: "默认写中文技术博客。标题用短而完整的主题短语，说清对象和任务。首段用具体场景和问题概括全文。先讲事实和数据，再给出有依据的工程判断。用短句和具体名词，不设悬念，不堆形容词。\n教程用 ## 分章、### 拆步骤，写清环境前提、可运行的代码或命令、结果和验证方法。只使用提供的素材，不编造经历、版本、数字、引用或测试结论。缺证据处标记待核实。隐去凭据、个人信息和机器路径。",
  cover: "现代 2D 平面编辑插画。围绕文章核心对象或技术流程设计一个主视觉，缩略图也能读懂。用清晰形状、少量纹理和柔和阴影，避免无关人物、素材拼贴和塑料感 3D。\n为 21:9 横幅（建议 1680×720）构图，主体放在画面中央横带的右侧。左侧约 60% 留出低复杂度标题区，不画穿过标题的箭头或连线，右上留约 20% 专栏角标安全区。生成无字底图，不画伪文字、标题底板或水印。",
  body: "紧扣当前段落，用一张现代 2D 平面图解释一个具体示例、步骤或对比。主次清楚，流程方向明确，不重复封面。按手机正文宽度约 335px 检查可读性，避免密集分栏和细小标签。不要伪造截图、数据或文字。建议最长边不超过 1400px。右下留空，由站点脚本后加透明水印，图中不要生成水印。",
};
type Rules = typeof defaults;
const fields = ["writing", "cover", "body"] as const;
const key = (site: string) => "blog.authoring.v1." + site;
export function rulesFor(site: string): Rules {
  try {
    const rules = JSON.parse(localStorage.getItem(key(site)) || "null");
    if (typeof rules?.crop === "boolean" && fields.every(field => typeof rules?.[field] === "string" && rules[field].length <= 1200)) return { ...rules, title: rules.title !== false };
  } catch { /* Storage can be unavailable in a restricted webview. */ }
  return defaults;
}

export function AuthoringSettings({ site }: { site: string }) {
  const [rules, setRules] = useState(() => rulesFor(site));
  const [field, setField] = useState<typeof fields[number]>("writing");
  const [status, setStatus] = useState("");
  function change(value: string) { save({ ...rules, [field]: value }); }
  function save(next: Rules) {
    setRules(next);
    try {
      localStorage.setItem(key(site), JSON.stringify(next));
      setStatus(t("Saved locally"));
    } catch { setStatus(t("Rules could not be saved. Keep a copy before leaving.")); }
  }
  const labels = { writing: t("Writing"), cover: t("Blog cover"), body: t("Body illustration") };
  return <section className="profile author-rules" aria-label={t("Writing and image rules")}>
    <h2>{t("Writing and image rules")}</h2>
    <p>{t("Saved for this site in this app. Review the rules before sending. Clear a field to omit its instructions.")}</p>
    <div className="art-choices">{fields.map(id => <button type="button" className="btn" aria-pressed={field === id}
      key={id} onClick={() => setField(id)}>{labels[id]}</button>)}</div>
    <textarea aria-label={labels[field]} value={rules[field]} rows={7} maxLength={1200} onChange={e => change(e.target.value)} />
    {field === "cover" && <label className="inline"><input type="checkbox" checked={rules.crop}
      onChange={e => save({ ...rules, crop: e.target.checked })} />{t("Crop cover to 21:9")}</label>}
    {field === "cover" && <label className="inline"><input type="checkbox" checked={rules.title}
      onChange={e => save({ ...rules, title: e.target.checked })} />{t("Overlay the exact article title locally")}</label>}
    <footer><button className="text-btn" type="button" disabled={rules[field] === defaults[field] && (field !== "cover" || (rules.crop === defaults.crop && rules.title === defaults.title))}
      onClick={() => save({ ...rules, [field]: defaults[field], ...(field === "cover" && { crop: defaults.crop, title: defaults.title }) })}>{t("Restore this rule")}</button>
      <small role="status">{status}</small><small>{rules[field].length} / 1200</small></footer>
    {field !== "writing" && <p>{t("Image rules guide the model. Check dimensions, typography and watermarking before publication.")}</p>}
  </section>;
}
