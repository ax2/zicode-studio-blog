// Follow the ZiCode Astro collection's public route rules without importing site code.
export function isPrivate(item) {
  return item.tags?.some(tag => tag.trim() === "私密") ?? false;
}

export function isHidden(item, framework) {
  return item.draft || item.offline ||
    (framework === "astro" && (isPrivate(item) || Date.parse(item.pubDate) > Date.now()));
}
