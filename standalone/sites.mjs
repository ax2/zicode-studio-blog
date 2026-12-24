import { join } from "node:path";
import { readFileSync } from "node:fs";
import { stringify } from "yaml";
import { directory, writeNew } from "./files.mjs";
import { illustration } from "./illustration.mjs";

const essays = [
  {
    slug: "winter-ferry", date: "2026-12-18", title: "冬日渡口，等一场雾散",
    description: "在江边坐了一个早晨，看对岸的小城一点点浮出水面。",
    category: "旅行随笔", tags: ["渡口", "冬天"], cover: "river", featured: true,
    body: [
      "天还没有亮透，我就到了渡口。沿江的早点铺刚刚掀起门板，蒸笼里冒出来的白汽，与江面上的雾混在一起。",
      "去对岸的第一班船要等到七点。售票窗前放着一只旧搪瓷杯，杯子里插着两枝腊梅。守船的人说，今天的雾散得慢。",
      "## 江面上的第一束光",
      "我在木头长椅上坐下来，把相机放在膝盖上。先是远处传来两声短促的汽笛，然后，江水里多了一条细细的金线。",
      "> 等雾散开的时候，才发现对岸比想象中近得多。",
      "![雾中驶向群山的小船](/images/winter-ferry/river.svg)",
      "船开到江心时，靠窗的孩子伸出手，指着山腰上一间白色的小屋。船身微微一晃，那间屋子就落到了我的取景框里。",
      "## 到达之前",
      "后来整理照片，才发现这一个早晨只按了三次快门。我最喜欢的是最后一张。画面里没有山，也没有渡船，只有一根系在岸边的缆绳，水珠挂在上面，正好接住了太阳。",
      "回到城里的路上，我又绕去看了看[旧书店](/blog/bookshop/)。",
    ],
  },
  {
    slug: "bookshop", date: "2026-12-12", title: "巷子尽头的旧书店",
    description: "一本夹着车票的诗集，和书店老板的午后。", category: "城市漫步",
    tags: ["阅读", "街巷"], cover: "town",
    body: [
      "拐过早餐摊，街道忽然收窄。最里头的那家店没有招牌，只有两只漆成绿色的木箱摆在门口，写着每本五元。",
      "## 一张过期的车票",
      "从架子上抽出一本诗集的时候，掉下来一张二十年前的车票。出发站是这里，目的地的字已经看不清了。",
      "![屋顶与傍晚的灯](/images/bookshop/town.svg)",
      "老板让我把票留在书里。他说有人在旧地图里夹过一封信，十几年后，寄信人的女儿来这里买走了地图。",
    ],
  },
  {
    slug: "coast", date: "2026-12-05", title: "沿着海岸线向北",
    description: "从渔港出发，记下公路转弯时出现的三种蓝。", category: "旅行随笔",
    tags: ["海边", "徒步"], cover: "coast", draft: true,
    body: [
      "旧公路早已不通车。沿着白色的路标走，左边是黑色礁石，右边是刚刚收割完的田。",
      "## 潮水退去之后",
      "滩涂上有许多细小的洞。走近时，几只招潮蟹匆忙躲了进去。",
      "![海岸的灯塔](/images/coast/coast.svg)",
    ],
  },
  {
    slug: "light-on-film", date: "2026-11-27", title: "留在底片上的秋天",
    description: "一卷过期胶片，三十六次关于光的练习。", category: "摄影笔记",
    tags: ["胶片", "秋天"], cover: "autumn",
    body: ["十一月的最后几天，我把手里最后一卷胶片装进相机。", "## 逆光", "选择公园长椅作为固定的机位。从傍晚四点拍到五点，看同一片叶子慢慢变成半透明。", "![傍晚的山林](/images/light-on-film/autumn.svg)"],
  },
  {
    slug: "mountain-path", date: "2026-11-16", title: "山径上的松针与雨声",
    description: "跟着雨水走过一段安静的山路。", category: "旅行随笔",
    tags: ["山野", "徒步"], cover: "forest",
    body: ["山路上铺着一层厚厚的松针，鞋底踩上去，比家里的地毯还要软。", "![雾气中的松林](/images/mountain-path/forest.svg)", "背包里的保温杯还剩半壶茶。等到雨停时，我已经能分清松针上落下的雨和溪水撞在石头上的声音。"],
  },
  {
    slug: "field-kit", date: "2026-11-03", title: "我的轻装出行清单",
    description: "背包里留下的几件常用小物。", category: "摄影笔记", tags: ["器材", "旅行"], draft: true,
    body: ["今年试着把所有行李装进一个小背包。", "## 随身携带", "- 一台定焦相机和备用电池\n- 一本能塞进口袋的笔记本\n- 折叠雨伞和一块擦镜布"],
  },
  {
    slug: "first-note", date: "2026-10-21", title: "从一张手绘地图开始",
    description: "在纸上标记那些想再去一次的地方。", category: "城市漫步", tags: ["手记", "街巷"],
    body: ["摊开地图，才发现过去半年里拍下的街道大多沿着一条旧河道。如今河面上盖起了商店和住宅，只留下几条带着水字的巷名。"],
  },
];

export const starterSites = [
  { name: "山海手记", framework: "astro", starter: true },
  { name: "北岸通讯", framework: "hugo", starter: true },
];

// Seed only newly created sites. Never rewrite an existing author's templates or content.
export function seedSite(dir, { name, framework, starter }) {
  const hugo = framework === "hugo";
  const collection = hugo ? "content/posts" : "src/content/blog";
  directory(join(dir, collection));
  const template = path => readFileSync(new URL("./templates/" + path, import.meta.url), "utf8");
  writeNew(dir, (hugo ? "static" : "public") + "/journal.css", readFileSync(new URL("./theme.css", import.meta.url)));
  if (hugo) {
    writeNew(dir, "layouts/home.html", template("hugo/home.html"));
    writeNew(dir, "layouts/single.html", template("hugo/single.html"));
    writeNew(dir, "hugo.toml", 'baseURL = "/"\ntitle = ' + JSON.stringify(name) + '\nlanguageCode = "zh-cn"\n');
  } else {
    writeNew(dir, "src/pages/index.astro", template("astro/index.astro"));
    writeNew(dir, "src/pages/blog/[...slug].astro", template("astro/post.astro"));
    writeNew(dir, "src/content.config.ts", template("astro/content.config.ts"));
    writeNew(dir, "src/lib/site.ts", template("astro/site.ts") + "\nexport const siteName = " + JSON.stringify(name) + ";\n");
    writeNew(dir, "astro.config.mjs", 'export default { output: "static" };\n');
    writeNew(dir, "src/lib/homepagePicks.ts", "export const HOME_PICKS: string[] = [\n" + (starter ? "\t'winter-ferry',\n" : "") + "];\n");
  }
  if (!starter) return;
  const notes = hugo ? [essays[2], essays[4], essays[5], essays[6]] : essays;
  for (const note of notes) {
    const { slug, title, description, category, tags, date, body, cover } = note;
    const frontmatter = {
      title, description, slug, [hugo ? "date" : "pubDate"]: date,
      [hugo ? "categories" : "category"]: [category], tags,
      draft: hugo ? slug === "field-kit" : Boolean(note.draft),
    };
    if (cover) {
      const path = "/images/" + slug + "/" + cover + ".svg";
      frontmatter.heroImage = path;
      writeNew(dir, (hugo ? "static" : "public") + path, illustration(cover));
    }
    writeNew(dir, collection + "/" + slug + ".md", "---\n" + stringify(frontmatter) + "---\n" + body.join("\n\n") + "\n");
  }
}
